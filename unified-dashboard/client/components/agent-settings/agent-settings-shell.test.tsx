/**
 * @vitest-environment happy-dom
 */
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { jsonResponse } from "../../tests/dom_test_helpers";
import {
  agentRow, agentRows, button, chooseOption, click, clickAndSettle, connectNodes, disposeAgentSettings,
  editorRoot, field, footer, openAgentSettings, openTab, resetPortraits, sampleProfile, save, setInput,
  settle, shownAgentName, stubEditorFetch, tabs, type EditorCall,
} from "./__tests__/agent-test-support";

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => ({
  ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ isLoading: false, authEnabled: true, isAuthenticated: true, user: { email: "admin@example.invalid", isAdmin: true } }),
}));

const other = { ...sampleProfile, agent_id: "agent-q", name: "라온빈", version: 5 };

function savingFetch(profiles = [sampleProfile, other]) {
  return stubEditorFetch({
    profiles,
    handle: ({ url, method, body }) => {
      if (method !== "PUT" || !url.startsWith("/api/agent-profiles/")) return undefined;
      const current = profiles.find((profile) => url.endsWith(profile.agent_id))!;
      return jsonResponse({ ...current, ...body, version: current.version + 1 });
    },
  });
}

const puts = (calls: EditorCall[]) => calls.filter((call) => call.method === "PUT");
const changedTabs = () => tabs().filter((tab) => tab.querySelector('[aria-label="바뀜"]')).map((tab) => tab.textContent);

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a", "node-b");
});
afterEach(disposeAgentSettings);

describe("에이전트 설정 틀", () => {
  it("keeps Overview editable and retries an incomplete category response", async () => {
    let categoryLoads = 0;
    let catalogAvailable = false;
    stubEditorFetch({
      handle: ({ url }) => {
        if (url !== "/api/admin/agent-categories") return undefined;
        categoryLoads += 1;
        if (!catalogAvailable) return jsonResponse({});
        return jsonResponse({
          categories: [{ id: "team", name: "Team", parentId: null }],
          agents: [{ agentId: sampleProfile.agent_id, categoryId: "team" }],
        });
      },
    });
    await openAgentSettings();
    await vi.waitFor(() => expect(editorRoot().textContent).toContain("다시 시도"));
    expect(field("이름").disabled).toBe(false);
    const beforeRetry = categoryLoads;
    catalogAvailable = true;
    await clickAndSettle("다시 시도", editorRoot());
    const picker = editorRoot().querySelector('button[aria-label="프로필 분류"]');
    expect(picker?.textContent).toBe("Team");
    expect(categoryLoads).toBe(beforeRetry + 1);
  });

  it("여섯 탭을 순서대로 보이고 맨 위에 실행 노드 고르기가 없다", async () => {
    stubEditorFetch();
    await openAgentSettings();

    expect(tabs().map((tab) => tab.textContent)).toEqual(["개요", "실행", "지침", "도구와 권한", "MCP", "노드"]);
    expect(editorRoot().querySelector('select[aria-label="실행 노드"]')).toBeNull();
  });

  it("두 노드의 프리셋을 백엔드별로 합쳐 보이고 한도 소진 프리셋도 골라 저장한다", async () => {
    const preset = (id: string, backend: string, extra: Record<string, unknown> = {}) =>
      ({ id, label: id, backend, available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, ...extra });
    const exhausted = preset("flash-z", "claude", { available: false, reason: "quota_exhausted", reason_label: "월 한도 소진" });
    const catalogs: Record<string, unknown[]> = {
      "node-a": [preset("preset-a", "claude"), preset("sol-y", "codex"), exhausted],
      "node-b": [preset("preset-a", "claude", { available: false, reason: "not_authenticated", reason_label: "로그인 필요" }), exhausted],
    };
    const { calls } = stubEditorFetch({
      handle: ({ url, method, body }) => {
        const nodeId = url.match(/^\/api\/nodes\/([^/]+)\/model-presets$/)?.[1];
        if (nodeId) return jsonResponse({ model_presets: catalogs[nodeId] });
        if (method === "PUT") return jsonResponse({ ...sampleProfile, ...body, version: 4 });
        return undefined;
      },
    });
    await openAgentSettings();
    openTab("실행");
    await clickAndSettle("모델");

    const popup = document.body.querySelector<HTMLElement>('[data-testid="model-preset-popup"]')!;
    const groups = Array.from(popup.querySelectorAll('[role="group"]'));
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["claude", "codex"]);
    const item = (id: string) => popup.querySelector<HTMLButtonElement>(`button[data-preset-id="${id}"]`)!;
    expect(groups[0]!.contains(item("flash-z"))).toBe(true);
    const availability = (id: string) => Array.from(item(id).querySelectorAll('[role="img"]'), (dot) => dot.getAttribute("aria-label"));
    expect(availability("preset-a")).toEqual(["node-a: 가능", "node-b: 로그인 필요"]);
    expect(availability("sol-y")).toEqual(["node-a: 가능", "node-b: 없음"]);
    expect(item("flash-z").textContent).toContain("월 한도 소진");
    expect(item("flash-z").disabled).toBe(false);

    flushSync(() => item("flash-z").click());
    await settle();
    await save();
    expect(puts(calls)[0]?.body?.default_preset).toBe("flash-z");
  });

  it("바뀐 탭에 점을 찍고 바닥 줄에서 한 번에 저장하거나 버린다", async () => {
    const { calls } = savingFetch();
    await openAgentSettings();
    openTab("실행");
    setInput("최대 턴", "20");
    openTab("도구와 권한");
    await chooseOption("권한 모드", "plan");

    expect(changedTabs()).toEqual(["실행", "도구와 권한"]);
    expect(footer().textContent).toContain("실행 1곳, 도구와 권한 1곳");
    expect(footer().textContent).toContain("바뀜");

    await save();
    expect(puts(calls)).toHaveLength(1);
    expect(puts(calls)[0]?.body).toMatchObject({ max_turns: 20, claude_permission_mode: "plan", expected_version: 3 });
    expect(changedTabs()).toEqual([]);
    expect(footer().textContent).not.toContain("실행 1곳");

    openTab("실행");
    setInput("최대 턴", "99");
    click("버리기", footer());
    expect(field("최대 턴").value).toBe("20");
    expect(changedTabs()).toEqual([]);
    expect(puts(calls)).toHaveLength(1);
  });

  it("바꾼 채 옮기면 확인 줄에서 머물거나 버리거나 저장한다", async () => {
    const { calls } = savingFetch();
    await openAgentSettings();
    setInput("이름", "고친 이름");

    click(agentRow("라온빈").textContent!);
    expect(footer().textContent).toContain("저장하지 않은 변경 1곳이 있어요.");
    expect(footer().textContent).toContain("라온빈(으)로 옮기면 사라져요");
    click("계속 편집", footer());
    expect(shownAgentName()).toBe("새마음");
    expect(field("이름").value).toBe("고친 이름");

    click(agentRow("라온빈").textContent!);
    click("버리고 이동", footer());
    expect(shownAgentName()).toBe("라온빈");
    click(agentRow("새마음").textContent!);
    expect(field("이름").value).toBe("새마음");
    expect(puts(calls)).toHaveLength(0);

    setInput("이름", "저장할 이름");
    click(agentRow("라온빈").textContent!);
    await clickAndSettle("저장하고 이동", footer());
    expect(puts(calls)[0]).toMatchObject({ url: "/api/agent-profiles/agent-s", body: { name: "저장할 이름", expected_version: 3 } });
    expect(shownAgentName()).toBe("라온빈");

    setInput("이름", "목차로 가기 전");
    const nav = document.body.querySelector<HTMLElement>('[data-testid="config-category-nav"]')!;
    click("컨텍스트 번들", nav);
    expect(footer().textContent).toContain("컨텍스트 번들(으)로 옮기면 사라져요");
    expect(editorRoot()).not.toBeNull();
    click("버리고 이동", footer());
    await settle();
    expect(document.body.querySelector('[data-testid="agent-profile-settings"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="context-bundle-settings"]')).not.toBeNull();
  });

  it("삭제를 확인하면 버전을 실어 지우고 목록에서 뺀다", async () => {
    const { calls } = stubEditorFetch({
      profiles: [sampleProfile, other],
      handle: ({ method }) => method === "DELETE" ? new Response(null, { status: 204 }) : undefined,
    });
    await openAgentSettings();
    click("에이전트 삭제", editorRoot());
    await settle();
    const dialog = document.body.querySelector<HTMLElement>('[data-testid="agent-delete-dialog"]')!;
    await clickAndSettle("삭제", dialog);

    expect(calls.find((call) => call.method === "DELETE")).toMatchObject({
      url: "/api/agent-profiles/agent-s", body: { expected_version: 3 },
    });
    expect(agentRows().map((row) => row.textContent)).toEqual([expect.stringContaining("라온빈")]);
    expect(shownAgentName()).toBe("라온빈");
  });

  it("저장 안 한 에이전트 변경이 있으면 창 닫기가 확인을 거친다", async () => {
    stubEditorFetch();
    const onOpenChange = vi.fn();
    await openAgentSettings(fetch, { onOpenChange });
    setInput("이름", "닫기 전 변경");

    click("닫기");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(footer().querySelector('[role="alert"]')?.textContent).toContain("저장하지 않은 변경");
    click("계속 편집", footer());
    expect(field("이름").value).toBe("닫기 전 변경");
    click("닫기");
    click("변경 버리기", footer());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(button("닫기")).toBeDefined();
  });
});
