/**
 * @vitest-environment happy-dom
 */

import { createElement } from "react";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@seosoyoung/soul-ui", async () => {
  const React = await import("react");
  const actual = await vi.importActual<typeof import("@seosoyoung/soul-ui")>("@seosoyoung/soul-ui");
  return {
    ...actual,
    cn: (...parts: unknown[]) => parts.filter(Boolean).join(" "),
    Button: ({ children, variant: _variant, size: _size, ...props }: any) => React.createElement("button", props, children),
    Input: ({ nativeInput: _native, ...props }: any) => React.createElement("input", props),
    FrameLoading: ({ label }: any) => React.createElement("p", { role: "status" }, label),
    NewSessionFolderSelector: ({ folders, selectedFolderId, onFolderChange, triggerId }: any) => React.createElement("select", {
      id: triggerId,
      value: selectedFolderId ?? "",
      onChange: (event: any) => onFolderChange(event.target.value || null),
    }, [React.createElement("option", { key: "empty", value: "" }, "폴더를 선택하세요"), ...folders.map((folder: any) => React.createElement("option", { key: folder.id, value: folder.id }, folder.name))]),
    useDashboardStore: (selector: any) => selector({ catalog: { homeFolderId:"folder-a", folders: [{ id: "folder-a", name: "음악" }, {id:"read",name:"View only"}] }, setPersistentSessionDisplaySettings: () => undefined }),
  };
});

vi.mock("../v3/AgentSelectionField", async () => {
  const React = await import("react");
  return {
    AgentSelectionField: ({ value, disabled, onChange }: any) => React.createElement("select", {
      "aria-label": "에이전트 선택", value, disabled, onChange: (event: any) => onChange(event.target.value),
    }, [React.createElement("option", { key: "", value: "" }, "미지정"), React.createElement("option", { key: "agent-a", value: "agent-a" }, "에이전트 A")]),
  };
});

vi.mock("./NodeModelPresetSelect", async () => {
  const React = await import("react");
  const presets: Record<string, unknown> = {
    "preset-a": { id: "preset-a", supported_efforts: ["low", "high"], default_effort: "high" },
    "preset-b": { id: "preset-b", supported_efforts: ["medium", "max"], default_effort: "medium" },
  };
  return {
    NodeModelPresetSelect: ({ nodeId, value, disabled, onValueChange, onPresetChange }: any) => {
      React.useEffect(() => { onPresetChange?.(presets[value] ?? null); }, [nodeId, value, onPresetChange]);
      return React.createElement("select", {
        "aria-label": "기본 모델", "data-node": nodeId, value, disabled, onChange: (event: any) => onValueChange(event.target.value),
      }, ["", "preset-a", "preset-b"].map((id) => React.createElement("option", { key: id, value: id }, id || "미지정")));
    },
  };
});

vi.mock("./CatalogSelectionField", async () => {
  const React = await import("react");
  return {
    CatalogSelectionField: ({ ariaLabel, value, options, disabled, onValueChange }: any) => React.createElement("select", {
      "aria-label": ariaLabel, value, disabled, onChange: (event: any) => onValueChange(event.target.value),
    }, options.map((option: any) => React.createElement("option", { key: option.value, value: option.value }, option.label))),
  };
});

import { PersistentSessionsTab } from "./PersistentSessionsTab";
import { useOrchestratorStore } from "../store/orchestrator-store";
import { clickButtonSync, createDomView, findButton, findButtonContaining, jsonResponse, macrotasks, selectOptionSync, typeIntoSync, waitFor, type DomView } from "../tests/dom_test_helpers";

const BLANK_MESSAGE = "서버가 정한 빈 첫 메시지 문장";

describe("PersistentSessionsTab", () => {
  let view: DomView | undefined;

  afterEach(() => {
    view?.disposeSync();
    document.body.innerHTML = "";
    view = undefined;
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    useOrchestratorStore.getState().setNodes([]);
    vi.restoreAllMocks();
  });

  it("shows a load failure with a retry instead of an empty list", async () => {
    let attempts = 0;
    const { request } = server({ onList: () => (attempts += 1) <= 2 ? failure(503, "NODE_UNAVAILABLE", "목록을 읽지 못했습니다.") : undefined });
    await renderTab(request);
    await waitFor(() => expect(document.body.textContent).toContain("목록을 읽지 못했습니다."));
    expect(document.body.textContent).not.toContain("등록된 영구 에이전트 세션이 없습니다.");
    expect(findButton("세션 추가")).toBeUndefined();
    expect(document.body.textContent).not.toContain("새 영구 에이전트 세션");
    const retry = findButton("다시 시도")!;
    retry.focus();
    clickButtonSync("다시 시도");
    await waitFor(() => {
      expect(attempts).toBe(2);
      expect(retry.getAttribute("aria-disabled")).not.toBe("true");
    });
    expect(document.activeElement).toBe(retry);
    clickButtonSync("다시 시도");
    await waitFor(() => expect(document.body.textContent).toContain("새마음 관제"));
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement?.textContent).toContain("새마음 관제");
    expect(document.body.textContent).not.toContain("목록을 읽지 못했습니다.");
  });

  it("keeps focus on refresh after a failed retry and a later successful read", async () => {
    let attempts = 0;
    const { request } = server({ onList: () => ++attempts <= 2 ? failure(503, "NODE_UNAVAILABLE", "목록을 읽지 못했습니다.") : undefined });
    await renderTab(request);
    await waitFor(() => expect(findButton("다시 시도")).toBeDefined());
    const retry = findButton("다시 시도")!;
    retry.focus();
    clickButtonSync("다시 시도");
    await waitFor(() => {
      expect(attempts).toBe(2);
      expect(retry.getAttribute("aria-disabled")).not.toBe("true");
    });
    const refresh = document.querySelector<HTMLButtonElement>('[data-testid="persistent-sessions-refresh"]')!;
    refresh.focus();
    refresh.click();
    await waitFor(() => expect(document.body.textContent).toContain("새마음 관제"));
    expect(document.activeElement).toBe(refresh);
  });

  it("saves only the name and default model, keeps the recorded effort, and shows the saved values after re-reading", async () => {
    const { request, calls } = server();
    await openSession(request, "리뷰 관제");
    await waitFor(() => expect(nameInput().value).toBe("리뷰 관제"));
    expect(document.body.textContent).toContain("대기 변경 없음");

    typeIntoSync(nameInput(), "리뷰 관제 수정");
    clickButtonSync("변경 저장");
    await waitFor(() => expect(puts(calls).length).toBeGreaterThan(0));
    // 기본 모델을 그대로 둔 저장은 기록된 추론 수준을 보존하고 숨은 설정은 보내지 않는다.
    expect(puts(calls)[0]?.body).toEqual({
      display_name: "리뷰 관제 수정",
      settings: { default_model: { model_preset: "preset-a", reasoning_effort: "high" }, show_work_details: false },
    });
    await waitFor(() => expect(document.body.textContent).toContain("리뷰 관제 수정"));

    setSelect("기본 모델", "preset-b");
    clickButtonSync("변경 저장");
    await waitForPuts(calls, 2);
    expect(puts(calls)[1]?.body).toEqual({
      display_name: "리뷰 관제 수정",
      settings: { default_model: { model_preset: "preset-b", reasoning_effort: null }, show_work_details: false },
    });
    await waitFor(() => expect(document.body.textContent).toContain("다음 실행부터 preset-b"));

    clickButtonSync("새로고침");
    await waitFor(() => expect(calls.filter((call) => call.method === "GET").length).toBeGreaterThan(1));
    expect(nameInput().value).toBe("리뷰 관제 수정");
    expect((document.body.querySelector('[aria-label="기본 모델"]') as HTMLSelectElement).value).toBe("preset-b");
  });

  it("saves the chosen effort of the default model and starts another model on that model's default", async () => {
    const { request, calls } = server();
    await openSession(request, "리뷰 관제");
    await waitFor(() => expect(effortSelect()?.value).toBe("high"));
    expect([...effortSelect()!.options].map((option) => option.value)).toEqual(["low", "high"]);
    // One node leaves nothing to choose, so the run node stays off the screen.
    expect(nodeSelect()).toBeNull();

    setSelect("추론 강도", "low");
    clickButtonSync("변경 저장");
    await waitFor(() => expect(puts(calls).length).toBeGreaterThan(0));
    expect(puts(calls)[0]?.body?.settings.default_model).toEqual({ model_preset: "preset-a", reasoning_effort: "low" });
    await waitFor(() => expect(findButton("변경 저장")?.disabled).toBe(false));
    expect(effortSelect()?.value).toBe("low");

    setSelect("기본 모델", "preset-b");
    await waitFor(() => expect(effortSelect()?.value).toBe("medium"));
    setSelect("기본 모델", "preset-a");
    await waitFor(() => expect(effortSelect()?.value).toBe("low"));
    setSelect("기본 모델", "preset-b");
    await waitFor(() => expect(effortSelect()?.value).toBe("medium"));
    clickButtonSync("변경 저장");
    await waitForPuts(calls, 2);
    expect(puts(calls)[1]?.body?.settings.default_model).toEqual({ model_preset: "preset-b", reasoning_effort: null });
  });

  it("lists the default model from the chosen run node and saves that node with it", async () => {
    useOrchestratorStore.getState().setNodes(["node-a", "node-b", "node-c"].map((nodeId) => ({
      nodeId, host: "127.0.0.1", port: 4105, status: "connected" as const, capabilities: {}, connectedAt: 0, sessionCount: 0,
    })));
    const { request, calls } = server();
    await openSession(request, "리뷰 관제");
    await waitFor(() => expect(nodeSelect()?.value).toBe("node-a"));
    // node-c lacks the session's profile, so the default model could not run there.
    await waitFor(() => expect([...nodeSelect()!.options].map((option) => option.value)).toEqual(["node-a", "node-b"]));
    expect(modelSelect()?.dataset.node).toBe("node-a");
    await waitFor(() => expect(effortSelect()?.value).toBe("high"));
    setSelect("추론 강도", "low");

    setSelect("실행 노드", "node-b");
    await waitFor(() => expect(modelSelect()?.dataset.node).toBe("node-b"));
    // The saved effort belongs to the saved model on the saved node.
    expect(effortSelect()?.value).toBe("high");
    clickButtonSync("변경 저장");
    await waitFor(() => expect(puts(calls).length).toBeGreaterThan(0));
    expect(puts(calls)[0]?.body?.settings.default_model)
      .toEqual({ model_preset: "preset-a", reasoning_effort: null, node_id: "node-b" });
    await waitFor(() => expect(findButton("변경 저장")?.disabled).toBe(false));
    expect(nodeSelect()?.value).toBe("node-b");

    // Back on the session's own node, the choice is sent explicitly to replace the stored node.
    setSelect("실행 노드", "node-a");
    await waitFor(() => expect(modelSelect()?.dataset.node).toBe("node-a"));
    clickButtonSync("변경 저장");
    await waitForPuts(calls, 2);
    expect(puts(calls)[1]?.body?.settings.default_model)
      .toEqual({ model_preset: "preset-a", reasoning_effort: null, node_id: "node-a" });
  });

  it("adds a session on the effort chosen beside the default model", async () => {
    const { request, calls } = emptyServer();
    await renderTab(request);
    await waitFor(() => expect(effortSelect()?.value).toBe("high"));
    submitNewSession("low");
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    expect(calls.find((call) => call.method === "POST")?.body?.settings).toEqual({ default_model: { model_preset: "preset-a", reasoning_effort: "low" } });
  });

  it("resets the draft when the already selected session row is selected again", async () => {
    const { request } = server();
    await openSession(request, "리뷰 관제");
    await waitFor(() => expect(nameInput().value).toBe("리뷰 관제"));

    typeIntoSync(nameInput(), "버릴 이름 초안");
    flushSync(() => findButtonContaining("리뷰 관제")?.click());

    expect(nameInput().value).toBe("리뷰 관제");
  });

  it("saves each chat display flag at once and preserves a draft name through the account save", async () => {
    const { request, calls } = server();
    await openSession(request, "리뷰 관제");
    await waitFor(() => expect(document.body.textContent).toContain("세대 구분선 표시"));
    const toggle = toggleFor("세대 구분선 표시");
    if (!toggle) throw new Error("세대 구분선 토글을 찾지 못했습니다.");
    const candidateToggle = toggleFor("Jev 후보 표시");
    if (!candidateToggle) throw new Error("Jev 후보 토글을 찾지 못했습니다.");
    typeIntoSync(nameInput(), "토글 중에도 남는 이름");
    // 표시 항목은 누르는 즉시 그 항목만 저장하고, 이름 초안은 그대로 남는다.
    flushSync(() => toggle.click());
    await waitForPuts(calls, 1);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    flushSync(() => candidateToggle.click());
    await waitForPuts(calls, 2);
    expect(puts(calls).map((call) => call.body)).toEqual([
      { settings: { show_generation_separator: false } },
      { settings: { show_jev_candidates: false } },
    ]);
    expect(nameInput().value).toBe("토글 중에도 남는 이름");
    await waitFor(() => expect(candidateToggle.getAttribute("aria-checked")).toBe("false"));
    clickButtonSync("변경 저장");
    await waitForPuts(calls, 3);
    expect(puts(calls)[2]?.body).toEqual({
      display_name: "토글 중에도 남는 이름",
      settings: {
        default_model: { model_preset: "preset-a", reasoning_effort: "high" },
        show_work_details: false,
      },
    });
    await waitFor(() => expect(nameInput().value).toBe("토글 중에도 남는 이름"));
    expect(document.body.textContent).not.toContain("구분선을 보여 줍니다");
    expect(document.body.textContent).not.toContain("Jev가 찾은 후보를");
    expect(document.body.textContent).not.toContain("화면에서만 숨기고 기록은 남습니다");
  });

  it("saves the usage mode and the other display flags at once while the name draft stays", async () => {
    const { request, calls } = server();
    await openSession(request, "리뷰 관제");
    await waitFor(() => expect(document.body.textContent).toContain("턴 끝 사용량"));

    const character = toggleFor("캐릭터 표시");
    const motion = toggleFor("캐릭터 움직임");
    expect(character?.getAttribute("aria-checked")).toBe("true");
    expect(motion?.getAttribute("aria-checked")).toBe("true");
    const modeButtons = [...(fieldRow("턴 끝 사용량")?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    expect(modeButtons.map((button) => button.textContent)).toEqual(["접어서", "펼쳐서", "숨김"]);
    expect(modeButtons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);

    typeIntoSync(nameInput(), "토글 중에도 남는 이름");
    flushSync(() => character?.click());
    await waitForPuts(calls, 1);
    await waitFor(() => expect(character?.getAttribute("aria-checked")).toBe("false"));
    flushSync(() => motion?.click());
    await waitForPuts(calls, 2);
    await waitFor(() => expect(motion?.getAttribute("aria-checked")).toBe("false"));
    flushSync(() => modeButtons[2]?.click());
    await waitForPuts(calls, 3);
    expect(puts(calls).map((call) => call.body)).toEqual([
      { settings: { show_character: false } },
      { settings: { animate_character: false } },
      { settings: { turn_usage_mode: "hidden" } },
    ]);
    await waitFor(() => expect(modeButtons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]));
    expect(nameInput().value).toBe("토글 중에도 남는 이름");
  });

  it("blocks buttons while saving and keeps the input after a failure so it can be saved again", async () => {
    let release!: () => void;
    let attempts = 0;
    const { request, calls } = server({
      onUpdate: () => {
        attempts += 1;
        if (attempts === 1) return new Promise<Response>((resolve) => { release = () => resolve(failure(503, "NODE_UNAVAILABLE", "노드가 응답하지 않습니다.")); });
        return undefined;
      },
    });
    await openSession(request, "리뷰 관제");
    await waitFor(() => expect(nameInput().value).toBe("리뷰 관제"));
    typeIntoSync(nameInput(), "초안 이름");
    clickButtonSync("변경 저장");
    await waitFor(() => expect(findButton("저장 중...")).toBeDefined());
    expect(findButton("저장 중...")?.disabled).toBe(true);
    expect(findButton("영구 세션 해제")?.disabled).toBe(true);
    release();
    await waitFor(() => expect(document.body.textContent).toContain("노드가 응답하지 않습니다. 일부 변경이 저장됐을 수 있습니다. 다시 읽거나 저장해 주세요."));
    expect(nameInput().value).toBe("초안 이름");
    expect(findButton("변경 저장")?.disabled).toBe(false);
    clickButtonSync("변경 저장");
    await waitFor(() => expect(document.body.textContent).not.toContain("노드가 응답하지 않습니다."));
    expect(puts(calls)).toHaveLength(2);
  });

  it("offers a re-save when the default model differs from the running model and no change is pending", async () => {
    const { request } = server({ sessions: [session({ session_id: "s-1", display_name: "새마음 관제", defaultModel: "preset-b", currentModel: "preset-a" })] });
    await openSession(request, "새마음 관제");
    await waitFor(() => expect(document.body.textContent).toContain("기본 모델 변경 요청이 없습니다. 다시 저장해 주세요."));
    expect(findButton("변경 저장")?.disabled).toBe(false);
  });

  it("adds a session with the server's blank-message sentence only as a placeholder", async () => {
    const { request, calls } = emptyServer();
    await renderTab(request);
    await waitFor(() => expect(document.body.textContent).toContain("등록된 영구 에이전트 세션이 없습니다."));
    expect((document.body.querySelector('[aria-label="첫 메시지 (선택)"]') as HTMLTextAreaElement).placeholder).toBe(BLANK_MESSAGE);
    submitNewSession();
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      display_name: "새 세션 이름",
      agent_id: "agent-a",
      folder_id: "folder-a",
      initial_instruction: "",
      settings: { default_model: { model_preset: "preset-a", reasoning_effort: null } },
    });
    await waitFor(() => expect(findButton("영구 세션 해제")).toBeDefined());
    expect(document.body.textContent).toContain("새 세션 이름");
  });

  it("keeps add disabled until a real default model is chosen", async () => {
    const { request } = server({ sessions: [], defaults: { model_preset: null } });
    await renderTab(request);
    await waitFor(() => expect(findButton("세션 추가")).toBeDefined());
    expect(findButton("세션 추가")?.disabled).toBe(true);
    setSelect("기본 모델", "preset-b");
    expect(findButton("세션 추가")?.disabled).toBe(false);
  });

  it("retries only the registration for a created session after a registration failure", async () => {
    let posts = 0;
    const { request, calls } = emptyServer({
      onCreate: () => {
        posts += 1;
        return failure(503, "PERSISTENT_REGISTRATION_FAILED", "등록 실패", { created_session: { session_id: "made-1", display_name: "새 세션 이름" } });
      },
    });
    await renderTab(request);
    await waitFor(() => expect(findButton("세션 추가")).toBeDefined());
    submitNewSession();
    await waitFor(() => expect(document.body.textContent).toContain("세션은 만들어졌으나 등록하지 못했습니다."));
    expect(document.body.textContent).toContain("“새 세션 이름”");
    expect(findButton("세션 추가")).toBeUndefined();
    expect(nameInput().value).toBe("새 세션 이름");

    clickButtonSync("등록 다시 시도");
    await waitFor(() => expect(calls.some((call) => call.method === "PUT" && call.path === "/api/persistent-sessions/made-1")).toBe(true));
    expect(puts(calls)[0]?.body).toEqual({
      display_name: "새 세션 이름",
      enabled: true,
      settings: { default_model: { model_preset: "preset-a", reasoning_effort: null } },
    });
    expect(posts).toBe(1);
    await waitFor(() => expect(findButton("영구 세션 해제")).toBeDefined());
    expect(document.body.textContent).not.toContain("세션은 만들어졌으나 등록하지 못했습니다.");
  });

  it("blocks creating again when the create response was lost, even after pressing New session", async () => {
    let posts = 0;
    const { request } = emptyServer({
      onCreate: () => { posts += 1; throw new TypeError("Failed to fetch"); },
    });
    await renderTab(request);
    await waitFor(() => expect(findButton("세션 추가")).toBeDefined());
    submitNewSession();
    await waitFor(() => expect(document.body.textContent).toContain("세션이 만들어졌는지 알 수 없습니다."));
    expect(findButton("세션 추가")).toBeUndefined();
    expect(findButton("목록 다시 읽기")).toBeDefined();
    // 「새 세션」으로 입력을 되돌려도 제한은 풀리지 않는다.
    clickButtonSync("새 세션");
    expect(findButton("세션 추가")).toBeUndefined();
    expect(findButton("목록 다시 읽기")).toBeDefined();
    clickButtonSync("목록 다시 읽기");
    await macrotasks(1);
    expect(findButton("세션 추가")).toBeUndefined();
    expect(posts).toBe(1);
  });

  it("keeps add available after a clear rejection of the create request", async () => {
    const { request } = emptyServer({
      onCreate: () => failure(422, "INVALID_REQUEST", "이름이 올바르지 않습니다."),
    });
    await renderTab(request);
    await waitFor(() => expect(findButton("세션 추가")).toBeDefined());
    submitNewSession();
    await waitFor(() => expect(document.body.textContent).toContain("이름이 올바르지 않습니다."));
    expect(findButton("세션 추가")?.disabled).toBe(false);
    expect(findButton("목록 다시 읽기")).toBeUndefined();
  });

  it("does not edit a session whose node is unknown and labels a missing agent", async () => {
    const { request, calls } = server({
      sessions: [session({ session_id: "legacy", display_name: "옛 세션", node_id: null, agent_id: null, agent_name: null })],
    });
    await renderTab(request);
    await waitFor(() => expect(findButtonContaining("옛 세션")).toBeDefined());
    expect(findButtonContaining("옛 세션")?.textContent).toContain("에이전트 정보 없음");
    expect(findButtonContaining("옛 세션")?.textContent).not.toContain("null");
    flushSync(() => findButtonContaining("옛 세션")?.click());
    await waitFor(() => expect(document.body.textContent).toContain("이 세션의 노드를 알 수 없어 편집할 수 없습니다."));
    expect(document.body.textContent).toContain("에이전트 정보 없음");
    expect(findButton("변경 저장")?.disabled).toBe(true);
    expect(findButton("영구 세션 해제")?.disabled).toBe(true);
    expect((document.body.querySelector('[aria-label="기본 모델"]') as HTMLSelectElement).disabled).toBe(true);
    expect(nameInput().disabled).toBe(true);
    clickButtonSync("변경 저장");
    expect(puts(calls).length > 0).toBe(false);
  });

  it("compares preset and reasoning effort for the re-save hint", async () => {
    const hint = "기본 모델 변경 요청이 없습니다. 다시 저장해 주세요.";
    const open = async (patch: Parameters<typeof session>[0]) => {
      const { request } = server({ sessions: [session(patch)] });
      await openSession(request, patch.display_name);
      await waitFor(() => expect(findButton("영구 세션 해제")).toBeDefined());
    };
    // 같은 프리셋이어도 저장값 high와 현재 medium은 다르고, 대기도 없다.
    await open({ session_id: "s-1", display_name: "수준만 다름", defaultModel: "preset-a", currentModel: "preset-a", defaultEffort: "high", currentEffort: "medium" });
    expect(document.body.textContent).toContain(hint);
    view?.disposeSync(); document.body.innerHTML = "";
    // 현재와 다르고, 대기 중인 대상도 저장값과 수준이 달라서 요청이 없는 것과 같다.
    await open({ session_id: "s-2", display_name: "대기 수준 다름", defaultModel: "preset-a", currentModel: "preset-b", defaultEffort: "high", currentEffort: "high", pending: { target_model_preset: "preset-a", target_reasoning_effort: "medium" } });
    expect(document.body.textContent).toContain(hint);
    view?.disposeSync(); document.body.innerHTML = "";
    // 대기 대상이 (프리셋, 수준)까지 같으면 안내하지 않는다.
    await open({ session_id: "s-3", display_name: "대기 일치", defaultModel: "preset-a", currentModel: "preset-b", defaultEffort: "high", currentEffort: "high", pending: { target_model_preset: "preset-a", target_reasoning_effort: "high" } });
    expect(document.body.textContent).not.toContain(hint);
    view?.disposeSync(); document.body.innerHTML = "";
    // 다른 노드에 저장한 모델은 이 노드에 대기를 남기지 않는다. 쉬고 있을 때 받는 다음 채팅에서 그 노드로 옮긴다고 알린다.
    await open({ session_id: "s-4", display_name: "다른 노드 저장", defaultModel: "preset-b", currentModel: "preset-a", defaultNode: "node-b" });
    expect(document.body.textContent).not.toContain(hint);
    expect(document.body.textContent).toContain("쉬고 있을 때 받는 다음 채팅부터 node-b 노드로 옮겨 이 모델을 씁니다.");
  });

  it("scrolls the error box into view when a press fails validation", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { request } = emptyServer();
    await renderTab(request);
    await waitFor(() => expect(findButton("세션 추가")).toBeDefined());
    clickButtonSync("세션 추가");
    await waitFor(() => expect(document.body.textContent).toContain("생성 폴더를 선택하세요."));
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(scroll.mock.contexts[0]).toBe(document.body.querySelector('[role="alert"]'));
    clickButtonSync("세션 추가");
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
  });

  it("releases a session only after the confirm dialog and removes it from the list", async () => {
    const { request, calls } = server();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await openSession(request, "리뷰 관제");
    await waitFor(() => expect(findButton("영구 세션 해제")).toBeDefined());

    clickButtonSync("영구 세션 해제");
    expect(confirm.mock.calls[0]?.[0]).toContain("세션과 대화 기록은 남습니다.");
    expect(puts(calls).length > 0).toBe(false);

    clickButtonSync("영구 세션 해제");
    await waitFor(() => expect(puts(calls).length).toBeGreaterThan(0));
    expect(puts(calls)[0]?.body).toEqual({ enabled: false });
    await waitFor(() => expect(document.body.textContent).not.toContain("리뷰 관제"));
    expect(document.body.textContent).toContain("새마음 관제");
  });

  it("preselects home and leaves view-only folders out", async () => {
    await renderTab(server({manageable:["folder-a"]}).request);
    await waitFor(() => expect(document.querySelector<HTMLOptionElement>('option[value="folder-a"]')?.selected).toBe(true));
    expect(document.querySelector('option[value="read"]')).toBeNull();
  });

  it("offers no form without a manageable folder", async () => {
    await renderTab(server({manageable:[]}).request);
    await waitFor(() => expect(document.body.textContent).toContain("모든 권한"));
    expect(findButton("새 세션")).toBeUndefined();
    expect(findButton("추가")).toBeUndefined();
  });

  it.each(["pending", "unreadable"])("hides actions while switch is %s", async state => {
    const row = {...session({session_id:"a", display_name:"Alpha"}), pas_kind:"extra"};
    const {request} = server({sessions:[row]});
    await renderTab((input, init) => String(input).endsWith("/admin/multi-user")
      ? state === "pending" ? new Promise<Response>(()=>{}) : Promise.resolve(new Response(null,{status:503}))
      : request(input,init), true);
    await waitFor(() => expect(findButtonContaining("Alpha")).toBeDefined());
    flushSync(() => findButtonContaining("Alpha")!.click());
    expect(findButton("팀 도우미로 만들기")).toBeUndefined();
  });

  // Team ownership
  it.each(["extra", "team"] as const)("hides ownership actions for %s when multi-user mode is off", async (pas_kind) => {
    const row = { ...session({ session_id: "a", display_name: "Alpha" }), pas_kind };
    await renderTab(server({ sessions: [row], multiUserEnabled: false }).request, true);
    await waitFor(() => expect(findButtonContaining("Alpha")).toBeDefined());
    flushSync(() => findButtonContaining("Alpha")!.click());
    expect(findButton("영구 세션 해제")).toBeDefined();
    expect(findButton("팀 도우미로 만들기")).toBeUndefined();
    expect(findButton("개인에게 넘기기")).toBeUndefined();
  });

  it("warns directly when there is no profile role", async () => {
    const row = session({ session_id: "a", display_name: "Alpha", agent_id: null });
    await renderTab(server({ sessions: [row] }).request, true);
    await waitFor(() => expect(findButtonContaining("Alpha")).toBeDefined());
    flushSync(() => findButtonContaining("Alpha")!.click());
    clickButtonSync("팀 도우미로 만들기");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("프로필에 역할이 없어");
  });

  it.each([["team", false], [null, false], ["main", true]] as const)("checks labels and controls for %s", async (pas_kind, isAdmin) => {
    const row = { ...session({ session_id: "a", display_name: "Alpha" }), pas_kind };
    await renderTab(server({ sessions: [row] }).request, isAdmin);
    await waitFor(() => expect(findButtonContaining("Alpha")).toBeDefined());
    flushSync(() => findButtonContaining("Alpha")!.click());
    if (pas_kind === "main") {
      expect(findButton("영구 세션 해제")).toBeUndefined();
      expect(document.body.textContent).toContain("사용자의 이름");
    }
    expect(findButtonContaining("Alpha")!.textContent?.includes("팀")).toBe(pas_kind === "team");
    expect(document.querySelector("header")?.textContent?.includes("팀")).toBe(pas_kind === "team");
    expect(findButton("팀 도우미로 만들기")).toBeUndefined();
    expect(findButton("개인에게 넘기기")).toBeUndefined();
  });

  it("keeps the draft and recipient through refusals and updates both views on success", async () => {
    const row = { ...session({ session_id: "a", display_name: "Alpha" }), pas_kind: "extra" };
    const base = server({ sessions: [row] });
    const posts: unknown[] = [];
    const statuses = [409, 500, 204, 422, 409, 204];
    await renderTab(async (input, init) => {
      if (!String(input).startsWith("/api/admin/agent-owners")) return base.request(input, init);
      if (!init?.body) return jsonResponse({ users: ["a", "b"].map(id => ({ id, email: id + "@test.org" })) });
      posts.push([input, init.method, JSON.parse(String(init.body))]);
      const status = statuses.shift();
      if (status === 204) row.pas_kind = String(input).endsWith("make-team") ? "team" : "extra";
      return new Response(status === 204 ? null : "Choose an enabled user", { status });
    }, true);
    await waitFor(() => expect(findButtonContaining("Alpha")).toBeDefined());
    flushSync(() => findButtonContaining("Alpha")!.click());
    typeIntoSync(nameInput(), "draft");
    const dialog = () => document.querySelector('[role="dialog"]');
    const submit = () => flushSync(() => dialog()!.querySelectorAll("button")[dialog()!.querySelectorAll("button").length - 1].click());
    async function refusal(text: string) {
      const confirm = dialog()!.querySelector<HTMLButtonElement>('[data-slot="dialog-footer"] button:last-child')!;
      confirm.focus();
      const count = posts.length;
      submit();
      expect(document.activeElement).toBe(confirm);
      expect(confirm.disabled).toBe(false);
      expect(confirm.getAttribute("aria-disabled")).toBe("true");
      submit();
      expect(posts).toHaveLength(count + 1);
      await waitFor(() => expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(text));
      expect(document.activeElement).toBe(confirm);
      expect(confirm.hasAttribute("aria-disabled")).toBe(false);
    }
    clickButtonSync("팀 도우미로 만들기");
    await refusal("인계 페이지");
    await refusal("저장하지 못했습니다");
    submit();
    await waitFor(() => expect(findButton("개인에게 넘기기")).toBeDefined());
    expect(nameInput().value).toBe("draft");
    expect(findButtonContaining("Alpha")?.textContent).toContain("팀");
    clickButtonSync("개인에게 넘기기");
    const select = () => dialog()!.querySelector<HTMLButtonElement>('[role="combobox"]')!;
    await waitFor(() => expect(select()).toBeTruthy());
    async function pick(index: number) {
      flushSync(() => select().click());
      await waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(2));
      const option = document.querySelectorAll<HTMLElement>('[role="option"]')[index];
      flushSync(() => option.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })));
      flushSync(() => option.click());
      await macrotasks(2);
    }
    await pick(0);
    await refusal("다른 사람");
    expect(select().textContent).toContain("a@test.org");
    await refusal("새로고침");
    await pick(1);
    expect(select().textContent).toContain("b@test.org");
    submit();
    await waitFor(() => expect(findButton("팀 도우미로 만들기")).toBeDefined());
    expect(nameInput().value).toBe("draft");
    expect(findButtonContaining("Alpha")?.textContent).not.toContain("팀");
    expect(posts).toEqual([
      ...Array(3).fill(["/api/admin/agent-owners/make-team", "POST", { id: "a" }]),
      ...["a", "a", "b"].map(owner_user_id => ["/api/admin/agent-owners/hand-over", "POST", { kind: "persistent_session", id: "a", owner_user_id }]),
    ]);
  });

  async function renderTab(request: typeof fetch, isAdmin = false) {
    view = createDomView();
    view.renderSync(createElement(PersistentSessionsTab, { request, isAdmin }));
    await macrotasks(1);
  }

  async function openSession(request: typeof fetch, name: string) {
    await renderTab(request);
    await waitFor(() => expect(findButtonContaining(name)).toBeDefined());
    flushSync(() => findButtonContaining(name)?.click());
  }
});

type ServerOptions = {
  manageable?: string[];
  multiUserEnabled?: boolean;
  sessions?: ReturnType<typeof session>[];
  defaults?: { preferred_agent_id?: string | null; model_preset?: string | null };
  onList?: () => Response | undefined;
  onUpdate?: () => Promise<Response> | Response | undefined;
  onCreate?: () => Response | undefined;
};

function session({ session_id, display_name, defaultModel = "preset-a", currentModel = "preset-a", defaultEffort = "high", currentEffort = "high", defaultNode, pending = null, node_id = "node-a", agent_id = "agent-a", agent_name = "에이전트 A" }: {
  session_id: string; display_name: string; defaultModel?: string; currentModel?: string;
  defaultEffort?: string | null; currentEffort?: string | null; defaultNode?: string;
  pending?: { target_model_preset: string; target_reasoning_effort: string | null } | null;
  node_id?: string | null; agent_id?: string | null; agent_name?: string | null;
}) {
  return {
    session_id, display_name, node_id, folder_id: "folder-a", agent_id, agent_name, persistent: true,
    settings: { default_model: { model_preset: defaultModel, reasoning_effort: defaultEffort, ...(defaultNode ? { node_id: defaultNode } : {}) }, fallback_models: [], show_generation_separator: true, show_character: true, show_jev_candidates: true, animate_character: true, turn_usage_mode: "collapsed", show_turn_usage: true },
    runtime: { current_model: { model_preset: currentModel, reasoning_effort: currentEffort, model: `${currentModel}-model` }, pending },
  };
}

/** 저장 뒤 목록이 저장값을 돌려주는 정도의 전송 모의. 실제 서버 저장의 증거가 아니다. */
function server(options: ServerOptions = {}) {
  const sessions = options.sessions ?? [
    session({ session_id: "s-1", display_name: "새마음 관제" }),
    session({ session_id: "s-2", display_name: "리뷰 관제" }),
  ];
  const calls: Array<{ path: string; method: string; body?: Record<string, any> }> = [];
  const request = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path === "/api/admin/multi-user" && method === "GET") return jsonResponse({ enabled: options.multiUserEnabled ?? true });
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, any> : undefined;
    if (path === "/api/nodes/node-a/agents" || path === "/api/nodes/node-b/agents") return jsonResponse({ agents: [{ id: "agent-a", name: "에이전트 A" }] });
    if (path === "/api/nodes/node-c/agents") return jsonResponse({ agents: [{ id: "agent-other", name: "다른 에이전트" }] });
    // 선택한 세션의 상세가 함께 읽는 지속 지시, 기록, 줄거리, 모델 목록. 이 시험들의 관심사가 아니라 빈 응답으로 둔다.
    if (method === "GET" && /^\/api\/persistent-sessions\/[^/]+\/instructions$/.test(path)) return jsonResponse({ instructions: [] });
    if (method === "GET" && /^\/api\/sessions\/[^/]+\/timeline/.test(path)) return jsonResponse({ messages: [], next_cursor: null });
    if (method === "GET" && /^\/api\/sessions\/[^/]+\/story$/.test(path)) return jsonResponse({ highlight: null, narrative: null, unfolded_turn_summaries: [], narrative_through_event_id: null, fold_count: 0, updated_at: null });
    if (method === "GET" && path === "/api/nodes/node-a/model-presets") return jsonResponse({ model_presets: [] });
    calls.push({ path, method, body });
    if (path === "/api/persistent-sessions" && method === "GET") {
      const early = options.onList?.();
      if (early) return early;
      const active = sessions.filter((item) => item.persistent);
      return jsonResponse({
        sessions: active, total: active.length,
        create_defaults: {
          manageable_folder_ids: options.manageable,
          main_pas_missing: options.manageable ? false : undefined,
          node_id: "node-a",
          preferred_agent_id: options.defaults?.preferred_agent_id ?? null,
          settings: {
            default_model: { model_preset: options.defaults && "model_preset" in options.defaults ? options.defaults.model_preset : "preset-a", reasoning_effort: null },
            fallback_models: [], show_generation_separator: true, show_character: true, show_jev_candidates: true, animate_character: true, turn_usage_mode: "collapsed", show_turn_usage: true,
          },
          initial_instruction: BLANK_MESSAGE,
          unavailable_reason: null,
        },
      });
    }
    if (path === "/api/persistent-sessions" && method === "POST") {
      const early = options.onCreate?.();
      if (early) return early;
      const created = session({ session_id: "made-1", display_name: body?.display_name, defaultModel: body?.settings.default_model.model_preset, currentModel: body?.settings.default_model.model_preset });
      sessions.push(created);
      return jsonResponse({ session: created, creation: "started", warnings: [] }, 201);
    }
    const target = sessions.find((item) => path === `/api/persistent-sessions/${item.session_id}`);
    if (method === "GET" && target) return jsonResponse({ session: target });
    if (method === "PUT") {
      const early = await options.onUpdate?.();
      if (early) return early;
      const saved = target ?? session({ session_id: path.split("/").pop()!, display_name: body?.display_name ?? "" });
      if (!target) sessions.push(saved);
      if (body?.enabled === false) { saved.persistent = false; return jsonResponse({ session: saved, model_change: "none" }); }
      if (body?.enabled === true) saved.persistent = true;
      if (body?.display_name) saved.display_name = body.display_name;
      const requested = body?.settings?.default_model;
      for (const flag of ["show_generation_separator", "show_character", "animate_character", "show_jev_candidates", "show_turn_usage"] as const) {
        if (typeof body?.settings?.[flag] === "boolean") saved.settings[flag] = body.settings[flag];
      }
      const requestedTurnUsageMode = body?.settings?.turn_usage_mode;
      if (requestedTurnUsageMode === "collapsed" || requestedTurnUsageMode === "expanded" || requestedTurnUsageMode === "hidden") {
        saved.settings.turn_usage_mode = requestedTurnUsageMode;
        saved.settings.show_turn_usage = requestedTurnUsageMode !== "hidden";
      }
      let change = "none";
      if (requested) {
        saved.settings.default_model = {
          model_preset: requested.model_preset, reasoning_effort: requested.reasoning_effort ?? "high",
          ...(requested.node_id ? { node_id: requested.node_id } : {}),
        } as typeof saved.settings.default_model;
        if (requested.model_preset !== saved.runtime.current_model.model_preset) {
          saved.runtime.pending = { target_model_preset: requested.model_preset, target_reasoning_effort: null };
          change = "next_execution_start";
        }
      }
      return jsonResponse({ session: saved, model_change: change });
    }
    throw new Error(`unexpected request ${method} ${path}`);
  }) as typeof fetch;
  return { request, calls };
}

function failure(status: number, code: string, message: string, extra: Record<string, unknown> = {}): Response {
  return jsonResponse({ error: { code, message }, ...extra }, status);
}

function nodeSelect(): HTMLSelectElement | null {
  return document.body.querySelector<HTMLSelectElement>('select[aria-label="실행 노드"]');
}

function modelSelect(): HTMLSelectElement | null {
  return document.body.querySelector<HTMLSelectElement>('select[aria-label="기본 모델"]');
}

function effortSelect(): HTMLSelectElement | null {
  return document.body.querySelector<HTMLSelectElement>('select[aria-label="추론 강도"]');
}

function nameInput(): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>('[data-testid="config-field-row"] input');
  expect(input).not.toBeNull();
  return input!;
}

function setSelect(label: string, value: string) {
  const labelled = [...document.body.querySelectorAll("label")].find((item) => item.textContent === label)?.control;
  const select = document.body.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`) ?? labelled as HTMLSelectElement | undefined;
  expect(select).toBeInstanceOf(HTMLSelectElement);
  selectOptionSync(select!, value);
}

function puts<T extends { method: string }>(calls: T[]): T[] {
  return calls.filter((call) => call.method === "PUT");
}

async function waitForPuts(calls: Array<{ method: string }>, count: number) {
  await waitFor(() => expect(puts(calls)).toHaveLength(count));
}

function emptyServer(options: ServerOptions = {}) {
  return server({ sessions: [], defaults: { preferred_agent_id: "agent-a" }, ...options });
}

function submitNewSession(effort?: string) {
  typeIntoSync(nameInput(), "새 세션 이름");
  setSelect("생성 폴더", "folder-a");
  if (effort) setSelect("추론 강도", effort);
  clickButtonSync("세션 추가");
}

function fieldRow(label: string) {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-testid=config-field-row]"))
    .find((element) => element.textContent?.includes(label));
}

function toggleFor(label: string) {
  return fieldRow(label)?.querySelector<HTMLButtonElement>("[role=switch]");
}
