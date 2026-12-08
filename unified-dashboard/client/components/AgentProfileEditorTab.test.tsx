/**
 * @vitest-environment jsdom
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildAgentPortraitDictionary, useAgentPortraitStore } from "@seosoyoung/soul-ui";

import { useOrchestratorStore } from "../store/orchestrator-store";
import { AgentProfileEditorTab } from "./AgentProfileEditorTab";
import { ContextBundleSettingsTab } from "./ContextBundleSettingsTab";
import { createDomView, jsonResponse, macrotasks, selectOptionSync, typeIntoSync, type DomView } from "../tests/dom_test_helpers";

const sampleContext = {
  node_id: "11111111-2222-3333-4444-555555555555",
  mode: "full",
  depth: 2,
  applies_when: {
    source: ["browser", "agent"],
    future_field: ["keep-me"],
  },
};

const profile = {
  agent_id: "agent-s",
  name: "새마음",
  context_bundles: [],
  atom_contexts: [sampleContext],
  effective_atom_contexts: [sampleContext],
  default_preset: "codex-sol",
  aliases: [{ id: "soy", default_preset: "codex-terra" }],
  has_portrait: false,
  portrait: null,
  version: 3,
  created_at: "2026-08-07T00:00:00.000Z",
  updated_at: "2026-08-07T00:00:00.000Z",
};

function bundle(bundle_id: string, description: string, context: Record<string, unknown>, version = 1) {
  return {
    bundle_id,
    description,
    atom_contexts: [context],
    version,
    created_at: "2026-09-28T00:00:00.000Z",
    updated_at: "2026-09-28T00:00:00.000Z",
  };
}

const bundles = [
  bundle("common-rules", "공통 규칙", { node_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", mode: "index" }),
  bundle("coding", "코딩 지침", { node_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", mode: "full", depth: 3 }, 2),
  bundle("human-facing", "대화 지침", { node_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", mode: "titles" }),
  bundle("windows-host", "윈도우 노드", { node_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", mode: "index", applies_when: { os: ["windows"] } }),
];

const bundledProfile = {
  ...profile,
  context_bundles: ["common-rules", "coding", "human-facing"],
  effective_atom_contexts: [...bundles.slice(0, 3).flatMap((bundle) => bundle.atom_contexts), ...profile.atom_contexts],
};

function portraitList(...entries: Array<[string, string]>) {
  return {
    portraits: entries.map(([agent_id, sha256]) => ({
      agent_id, sha256, mime: "image/png", byte_size: 12, updated_at: "2026-11-25T00:00:00.000Z",
      url: `/api/agent-portraits/${agent_id}?v=${sha256}`,
    })),
  };
}

function loadPortraits(...entries: Array<[string, string]>) {
  useAgentPortraitStore.setState({
    loaded: true, etag: null, lastFetchedAt: 0,
    dictionary: buildAgentPortraitDictionary(portraitList(...entries)),
  });
}

const portraitProfile = {
  ...profile,
  has_portrait: true,
  portrait: { mime: "image/png", size: 12, sha256: "old-sha" },
};

describe("AgentProfileEditorTab", () => {
  let view: DomView | undefined;

  beforeEach(() => {
    useAgentPortraitStore.setState({ loaded: false, etag: null, lastFetchedAt: 0, dictionary: new Map() });
    useOrchestratorStore.setState({
      nodes: new Map([[
        "node-a",
        {
          nodeId: "node-a",
          host: "127.0.0.1",
          port: 4105,
          status: "connected",
          capabilities: {},
          connectedAt: 1,
          sessionCount: 0,
        },
      ]]),
      connectionStatus: "connected",
    });
  });

  afterEach(() => {
    view?.disposeSync();
    document.body.innerHTML = "";
    view = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the saved portrait in the list and form, and a placeholder for profiles without one", async () => {
    const withoutPortrait = { ...profile, agent_id: "agent-q", name: "라온빈" };
    loadPortraits(["agent-s", "old-sha"]);
    stubEditorFetch({ bundles: [], profiles: [portraitProfile, withoutPortrait] });
    await renderEditor();

    const expectedUrl = "/api/agent-portraits/agent-s?v=old-sha";
    expect(profileButton("새마음").querySelector("img")?.getAttribute("src")).toBe(expectedUrl);
    expect(profileButton("새마음").querySelector("img")?.getAttribute("alt")).toBe("새마음");
    expect(editorImage()?.getAttribute("src"))
      .toBe(expectedUrl);
    expect(profileButton("라온빈").querySelector("img")).toBeNull();
    expect(profileButton("라온빈").textContent).toContain("라");

    const removeCheckbox = document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
    flushSync(() => removeCheckbox?.click());
    expect(editorImage()).toBeNull();
    expect(document.body.querySelector('[data-testid="profile-portrait-placeholder"]')).not.toBeNull();

    flushSync(() => profileButton("라온빈").click());
    expect(editorImage()).toBeNull();
    expect(document.body.querySelector('[data-testid="profile-portrait-placeholder"]')).not.toBeNull();
  });

  it("previews a selected portrait immediately and uses the returned sha after saving", async () => {
    const { createObjectURL, revokeObjectURL } = stubObjectUrl("blob:selected-portrait");
    loadPortraits(["agent-s", "old-sha"]);
    const calls = stubEditorFetch({ bundles: [], profiles: [portraitProfile], handle: ({ url, method }) => {
      if (url === "/api/agent-portraits" && method === "GET") return jsonResponse(portraitList(["agent-s", "new-sha"]));
      if (method === "PUT" && url === "/api/agent-portraits/agent-s") {
        return jsonResponse(portraitList(["agent-s", "new-sha"]).portraits[0]);
      }
      if (method === "PUT") return jsonResponse({ ...portraitProfile, version: 4 });
    } });
    await renderEditor();

    const fileInput = document.body.querySelector<HTMLInputElement>('input[aria-label="초상화"]');
    expect(fileInput).not.toBeNull();
    const file = new File(["new image"], "new.png", { type: "image/png" });
    await selectFile(fileInput!, file);
    expect(createObjectURL).toHaveBeenCalledWith(file);
    expect(editorImage()?.getAttribute("src"))
      .toBe("blob:selected-portrait");

    clickButton("프로필 저장");
    await vi.waitFor(() => {
      expect(document.body.querySelector('[role="status"]')?.textContent).toContain("프로필을 저장했습니다.");
    });
    expect(requestLines(calls)).toContain("PUT /api/agent-portraits/agent-s");
    expect(requestLines(calls)).toContain("GET /api/agent-portraits");
    // 미리보기 URL 해제와 img src 교체는 저장 뒤 passive effect에서 일어난다.
    // 상태 문구가 먼저 보일 수 있으므로 effect가 반영될 때까지 기다린다.
    await vi.waitFor(() => {
      expect(editorImage()?.getAttribute("src"))
        .toBe("/api/agent-portraits/agent-s?v=new-sha");
      expect(profileButton("새마음").querySelector("img")?.getAttribute("src"))
        .toBe("/api/agent-portraits/agent-s?v=new-sha");
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:selected-portrait");
    });
  });

  it("explains where context bundles are edited", async () => {
    stubEditorFetch({ bundles, profiles: [profile] });
    await renderEditor();

    expect(document.body.textContent).toContain("번들 내용은 설정의 「컨텍스트 번들」에서 고칩니다.");
  });

  it("keeps an unsaved bundle draft while the overview is open", async () => {
    stubEditorFetch({ bundles, profiles: [profile] });
    await renderBundles();
    clickButtonByLabel("coding");
    setInput("설명", "저장 전 초안");
    clickButton("한눈에");
    clickButton("← 번들 편집으로");
    expect(inputValue("설명")).toBe("저장 전 초안");
  });

  it("saves the edited profile with its optimistic version and preserved conditions", async () => {
    const requests = stubEditorFetch({ handle: ({ method }) =>
      method === "PUT" ? jsonResponse({ ...profile, name: "새 이름", version: 4 }) : undefined });
    await renderEditor();

    setInput("이름", "새 이름");
    await clickAndSettle("프로필 저장");

    const saveRequest = requests.find((request) => request.method === "PUT");
    expect(saveRequest).toMatchObject({
      url: "/api/agent-profiles/agent-s",
      body: {
        name: "새 이름",
        expected_version: 3,
        atom_contexts: [sampleContext],
      },
    });
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("프로필을 저장했습니다.");
  });

  it("starts a new profile with an empty bundle list", async () => {
    const created = { ...profile, agent_id: "new-agent", name: "새 에이전트", atom_contexts: [], effective_atom_contexts: [], version: 1 };
    const calls = stubEditorFetch({ bundles, handle: ({ method }) => method === "PUT" ? jsonResponse(created) : undefined });
    await renderEditor();
    clickButton("새 프로필");
    setInput("에이전트 ID", "new-agent");
    setInput("이름", "새 에이전트");
    await clickAndSettle("프로필 저장");
    expect(calls.find((call) => call.method === "PUT")?.body?.context_bundles).toEqual([]);
  });

  it("preserves three bundle references when only the profile name changes", async () => {
    let persistedBundles = [...bundledProfile.context_bundles];
    const requests = stubEditorFetch({ bundles, profiles: [bundledProfile], handle: ({ url, method, body }) => {
      if (method === "PUT") {
        persistedBundles = Array.isArray(body.context_bundles) ? body.context_bundles as string[] : [];
        return jsonResponse({
          ...bundledProfile,
          name: body.name,
          context_bundles: persistedBundles,
          effective_atom_contexts: [
            ...persistedBundles.flatMap((id) => bundles.find((bundle) => bundle.bundle_id === id)?.atom_contexts ?? []),
            ...profile.atom_contexts,
          ],
          version: 4,
        });
      }
      if (url === "/api/agent-profiles/agent-s") {
        return jsonResponse({ ...bundledProfile, name: "새 이름", context_bundles: persistedBundles, version: 4 });
      }
    } });
    await renderEditor();

    setInput("이름", "새 이름");
    await clickAndSettle("프로필 저장");

    expect(requests.find((request) => request.method === "PUT")).toMatchObject({
      url: "/api/agent-profiles/agent-s",
      body: {
        name: "새 이름",
        context_bundles: ["common-rules", "coding", "human-facing"],
        expected_version: 3,
      },
    });
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("프로필을 저장했습니다.");
    const afterSave = await (await fetch("/api/agent-profiles/agent-s")).json() as typeof bundledProfile;
    expect(afterSave.context_bundles).toEqual(["common-rules", "coding", "human-facing"]);
  });

  it("updates assembly order and request when bundle references change", async () => {
    const requests = stubEditorFetch({ bundles, profiles: [bundledProfile], handle: (call) => assemblyRoutes(call)
      ?? (call.method === "PUT" ? jsonResponse({ ...bundledProfile, version: 4 }) : undefined) });
    await renderEditor();
    clickButtonByLabel("common-rules 아래로");
    clickButtonByLabel("human-facing 제거");
    setSelect("추가할 번들", "windows-host");
    clickButton("번들 추가");
    clickButton("구성");
    await settle();
    const assembly = document.body.querySelector('[data-testid="agent-context-assembly"]')!;
    const rows = Array.from(assembly.querySelectorAll("button")).filter(button => button.textContent?.includes("깊이"));
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining("coding"), expect.stringContaining("common-rules"),
      expect.stringContaining("windows-host"), expect.stringContaining("프로필"),
    ]);
    expect(assembly.textContent).toContain("os: windows");
    clickButtonByLabel("다시 조립");
    await settle();
    expect(requests.filter(request => request.url.includes("context-preview")).at(-1)?.body?.atom_contexts)
      .toEqual([bundles[1].atom_contexts[0], bundles[0].atom_contexts[0], bundles[3].atom_contexts[0], profile.atom_contexts[0]]);
    clickButton("편집");
    await clickAndSettle("프로필 저장");
    expect(requests.find(request => request.url === "/api/agent-profiles/agent-s")?.body?.context_bundles)
      .toEqual(["coding", "common-rules", "windows-host"]);
  });

  it("creates, edits and deletes a bundle with applies_when fields", async () => {
    let stored = [...bundles];
    const writes: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
    stubEditorFetch({ handle: ({ url, method, body }) => {
      if (url === "/api/context-bundles" && method === "GET") return jsonResponse({ bundles: stored });
      if (url.startsWith("/api/context-bundles/") && method === "PUT") {
        writes.push({ url, method, body });
        const bundle_id = decodeURIComponent(url.split("/").pop() ?? "");
        const previous = stored.find((bundle) => bundle.bundle_id === bundle_id);
        const saved = {
          bundle_id,
          description: body.description as string,
          atom_contexts: body.atom_contexts as typeof bundles[0]["atom_contexts"],
          version: (previous?.version ?? 0) + 1,
          created_at: previous?.created_at ?? "2026-09-29T00:00:00.000Z",
          updated_at: "2026-09-29T00:00:00.000Z",
        };
        stored = [...stored.filter((bundle) => bundle.bundle_id !== bundle_id), saved];
        return jsonResponse(saved);
      }
      if (url.startsWith("/api/context-bundles/") && method === "DELETE") {
        writes.push({ url, method, body });
        stored = stored.filter((bundle) => bundle.bundle_id !== decodeURIComponent(url.split("/").pop() ?? ""));
        return new Response(null, { status: 204 });
      }
    } });
    await renderBundles();
    clickButton("새 번들");
    setInput("번들 ID", "new-bundle");
    setInput("설명", "새 번들");
    clickButton("소스 추가");
    setInput("Atom node UUID", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    setInput("조건 · OS", "linux, windows");
    setInput("조건 · 백엔드", "codex");
    setInput("조건 · 카드 역할", "assignee");
    setInput("조건 · 폴더 ID", "folder-a");
    await clickAndSettle("번들 저장");

    expect(writes[0]).toMatchObject({
      url: "/api/context-bundles/new-bundle",
      method: "PUT",
      body: {
        description: "새 번들",
        expected_version: null,
        atom_contexts: [{
          node_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          applies_when: { os: ["linux", "windows"], backend: ["codex"], card_role: ["assignee"], folder_id: ["folder-a"] },
        }],
      },
    });
    expect(document.body.querySelector('button[aria-label="new-bundle"]')).not.toBeNull();
    setInput("설명", "수정한 번들");
    await clickAndSettle("번들 저장");
    expect(writes[1]?.body).toMatchObject({ description: "수정한 번들", expected_version: 1 });
    await clickAndSettle("번들 삭제");
    expect(writes[2]).toMatchObject({
      url: "/api/context-bundles/new-bundle",
      method: "DELETE",
      body: { expected_version: 2 },
    });
    expect(document.body.querySelector('button[aria-label="new-bundle"]')).toBeNull();
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("번들을 삭제했습니다.");
  });

  it("shows referencing profiles when bundle deletion is rejected", async () => {
    const rejection = { detail: "Context bundle is referenced by agent profiles", referenced_by: ["agent-s", "agent-q"] };
    stubEditorFetch({ bundles, profiles: [bundledProfile], handle: ({ method }) =>
      method === "DELETE" ? jsonResponse(rejection, 409) : undefined });
    await renderBundles();
    clickButtonByLabel("coding");
    await clickAndSettle("번들 삭제");
    expect(document.body.querySelector('[role="alert"]')?.textContent)
      .toContain("agent-s, agent-q");
  });

  it("keeps an edited bundle draft on version conflict", async () => {
    stubEditorFetch({ bundles, handle: ({ method }) => method === "PUT"
      ? jsonResponse({ code: "context_bundle_version_conflict", detail: "Context bundle changed" }, 409)
      : undefined });
    await renderBundles();
    clickButtonByLabel("coding");
    setInput("설명", "충돌할 초안");
    await clickAndSettle("번들 저장");
    expect(document.body.querySelector('[role="alert"]')?.textContent)
      .toContain("다른 사용자가 먼저 수정했습니다.");
    expect(document.body.textContent).toContain("최신 버전 다시 불러오기");
    expect(inputValue("설명"))
      .toBe("충돌할 초안");
  });

  it("explains optimistic version conflicts without discarding the draft", async () => {
    stubEditorFetch({ handle: ({ method }) => method === "PUT"
      ? jsonResponse({ code: "agent_profile_version_conflict", detail: "Agent profile changed" }, 409)
      : undefined });
    await renderEditor();

    setInput("이름", "충돌할 초안");
    await clickAndSettle("프로필 저장");

    expect(document.body.textContent).toContain("다른 사용자가 먼저 수정했습니다.");
    expect(document.body.textContent).toContain("최신 버전 다시 불러오기");
    expect(inputValue("이름"))
      .toBe("충돌할 초안");
  });

  it("assembles the current spec and shows title, status and character counts", async () => {
    const requests = stubEditorFetch({ handle: assemblyRoutes });
    await renderEditor(false);
    await vi.waitFor(() => expect(requests.filter(request => request.url.includes("context-preview"))).toHaveLength(1));
    const preview = requests.filter(request => request.url.includes("context-preview"));
    expect(preview).toHaveLength(1);
    expect(preview[0]).toMatchObject({ url: "/api/nodes/node-a/agents/context-preview", body: {
      atom_contexts: profile.atom_contexts, session: { source: "browser", backend: "claude", agent: "agent-s" },
    } });
    await vi.waitFor(() => expect(document.body.textContent).toContain("운영 지침"));
    // 목록의 수는 글자 수 하나로 적고, 토큰은 소스 상세 머리의 「예상 N 토큰」에만 남는다.
    const assembly = document.body.querySelector('[data-testid="agent-context-assembly"]')!;
    expect(assembly.textContent).toContain("345자");
    expect(assembly.textContent).not.toContain("87");
    const row = Array.from(document.body.querySelectorAll("button")).find(button => button.textContent?.includes("운영 지침"));
    expect(row).toBeDefined();
    // 실린 문서를 주지 않은 옛 응답은 펼치지 않고 줄을 누르면 본문으로 들어간다.
    expect(row!.hasAttribute("aria-expanded")).toBe(false);
    flushSync(() => row!.click());
    expect(document.body.textContent).toContain("345자");
    expect(document.body.textContent).not.toContain("예상 87 토큰");
  });

  it("opens the MCP tab for a node-only YAML agent and keeps its edit tab for the portrait", async () => {
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/agents")) return jsonResponse({ agents: [{ id: "yaml-agent", name: "YAML 에이전트", source: "yaml" }] });
      if (url === "/api/mcp/config") return jsonResponse(mcpConfig("node-a"));
      if (url.includes("/preview?")) return jsonResponse(MCP_PREVIEW);
      if (url === "/api/context-bundles") return jsonResponse({ bundles: [] });
      return jsonResponse({ profiles: [profile] });
    });
    mountEditor({ request: request as typeof fetch, initialMcpTarget: { agentId: "yaml-agent", nodeId: "node-a" } });
    await vi.waitFor(() => expect(document.body.textContent).toContain("로컬 설정 사용 중"));
    expect([...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === "편집")?.disabled).toBe(false);
    expect(request).toHaveBeenCalledWith("/api/mcp/agents/yaml-agent/preview?node_id=node-a", expect.any(Object));
  });

  it("uploads and deletes the portrait of a node-only YAML agent through the central store", async () => {
    stubObjectUrl("blob:yaml-portrait");
    loadPortraits(["agent-s", "old-sha"]);
    const requests: string[] = [];
    let listed = portraitList(["agent-s", "old-sha"]);
    const handle = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/agents")) return jsonResponse({ agents: [{ id: "yaml-agent", name: "YAML 에이전트", source: "yaml" }] });
      if (url === "/api/context-bundles") return jsonResponse({ bundles: [] });
      if (url.endsWith("/context-preview")) return jsonResponse(previewFor([]));
      if (url === "/api/agent-portraits" && !init?.method) return jsonResponse(listed);
      if (init?.method === "PUT" && url === "/api/agent-portraits/yaml-agent") {
        listed = portraitList(["agent-s", "old-sha"], ["yaml-agent", "yaml-sha"]);
        return jsonResponse(listed.portraits[1]);
      }
      if (init?.method === "DELETE" && url === "/api/agent-portraits/yaml-agent") {
        listed = portraitList(["agent-s", "old-sha"]);
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ profiles: [profile] });
    };
    vi.stubGlobal("fetch", vi.fn(handle));
    mountEditor({ request: handle as typeof fetch });
    await vi.waitFor(() => expect(profileButtons("YAML 에이전트")).toHaveLength(1));
    flushSync(() => profileButton("YAML 에이전트").click());
    await vi.waitFor(() => expect([...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')].some(tab => tab.textContent === "편집")).toBe(true));
    clickButton("편집");
    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="profile-portrait-placeholder"]')).not.toBeNull());

    const editor = () => document.body.querySelector('[data-testid="agent-profile-editor"]')!;
    expect(editor().querySelector('[data-testid="profile-portrait-placeholder"]')).not.toBeNull();
    expect(editor().querySelector('input[type="checkbox"]')).toBeNull();
    const save = () => [...editor().querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "초상화 저장")!;
    expect(save().disabled).toBe(true);

    const fileInput = editor().querySelector<HTMLInputElement>('input[aria-label="초상화"]')!;
    await selectFile(fileInput, new File(["png"], "p.png", { type: "image/png" }));
    expect(editor().querySelector("img")?.getAttribute("src")).toBe("blob:yaml-portrait");
    flushSync(() => save().click());
    await vi.waitFor(() => expect(editor().querySelector('[role="status"]')?.textContent).toContain("초상화를 저장했습니다."));
    expect(requests).toContain("PUT /api/agent-portraits/yaml-agent");
    expect(requests.filter(request => request === "GET /api/agent-portraits").length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(editor().querySelector("img")?.getAttribute("src")).toBe("/api/agent-portraits/yaml-agent?v=yaml-sha"));
    expect(requests.some(request => request.startsWith("PUT /api/agent-profiles"))).toBe(false);

    flushSync(() => editor().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    flushSync(() => save().click());
    await vi.waitFor(() => expect(requests).toContain("DELETE /api/agent-portraits/yaml-agent"));
    await vi.waitFor(() => expect(editor().querySelector('[data-testid="profile-portrait-placeholder"]')).not.toBeNull());
  });

  it("shows an explicit notice on the MCP tab when no node is connected", async () => {
    useOrchestratorStore.setState({ nodes: new Map() });
    stubEditorFetch({ bundles: [], profiles: [profile] });
    await renderEditor(false);
    clickButton("MCP"); await settle();
    expect(document.body.textContent).toContain("연결된 노드가 없습니다.");
    expect(document.body.textContent).not.toContain("미리보기를 불러오는 중");
  });

  it.each(["slow", "unavailable", "missing"])("keeps the requested agent for %s node lookup", async mode => {
    let release: (response: Response) => void = () => {};
    const target = mode === "missing" ? "ghost-agent" : "yaml-worker";
    const previews: string[] = [];
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/agent-profiles") return jsonResponse({ profiles: [profile] });
      if (url === "/api/context-bundles") return jsonResponse({ bundles: [] });
      if (url.endsWith("/agents")) {
        if (mode === "slow") return new Promise<Response>(resolve => { release = resolve; });
        return mode === "unavailable" ? jsonResponse({}, 503) : jsonResponse({ agents: [] });
      }
      if (url === "/api/mcp/config") return jsonResponse(mcpConfig("node-a"));
      if (url.includes("/preview?")) { previews.push(url); return jsonResponse(MCP_PREVIEW); }
      return jsonResponse({});
    });
    const container = mountEditor({ request: request as typeof fetch, initialMcpTarget: { agentId: target, nodeId: "node-a" } });
    await settle();
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="프로필"]')?.selectedOptions[0]?.value).toBe(`node:${target}`);
    expect(previews.every(url => url.includes(`/${target}/`))).toBe(true);
    if (mode === "slow") expect(container.textContent).not.toContain("에이전트 MCP 연결 (node-a)");
    if (mode === "slow") { release(jsonResponse({ agents: [{ id: "yaml-worker", name: "YAML 작업자", source: "yaml" }] })); await settle(); }
    await vi.waitFor(() => expect(previews.some(url => url.includes(`/${target}/`))).toBe(true));
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="프로필"]')?.selectedOptions[0]?.value).toBe(`node:${target}`);
    expect(previews.every(url => url.includes(`/${target}/`))).toBe(true);
  });

  it("applies the navigation target once when a manually selected agent changes nodes", async () => {
    const nodes = new Map(useOrchestratorStore.getState().nodes);
    nodes.set("node-b", { ...nodes.get("node-a")!, nodeId: "node-b" });
    useOrchestratorStore.setState({ nodes });
    const previews: string[] = [];
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/agent-profiles") return jsonResponse({ profiles: [profile] });
      if (url === "/api/context-bundles") return jsonResponse({ bundles: [] });
      if (url.endsWith("/agents")) return jsonResponse({ agents: [{ id: "yaml-worker", name: "YAML 작업자", source: "yaml" }] });
      if (url === "/api/mcp/config") return jsonResponse(mcpConfig("node-a", "node-b"));
      if (url.includes("/preview?")) { previews.push(url); return jsonResponse(MCP_PREVIEW); }
      return jsonResponse({});
    });
    mountEditor({ request: request as typeof fetch, initialMcpTarget: { agentId: "yaml-worker", nodeId: "node-a" } });
    await vi.waitFor(() => expect(previews.some(url => url.includes("/yaml-worker/"))).toBe(true));
    flushSync(() => profileButton("새마음").click());
    await vi.waitFor(() => expect(previews.some(url => url.includes("/agent-s/preview?node_id=node-a"))).toBe(true));
    setSelect("실행 노드", "node-b");
    await vi.waitFor(() => expect(previews.some(url => url.includes("/agent-s/preview?node_id=node-b"))).toBe(true));
    setSelect("실행 노드", "node-a");
    await vi.waitFor(() => expect(previews.filter(url => url.includes("/agent-s/preview?node_id=node-a")).length).toBe(2));
    expect(previews.filter(url => url.includes("/yaml-worker/")).length).toBe(1);
  });

  const toolLimitProfile = {
    ...profile,
    allowed_tools: null,
    disallowed_tools: [],
    claude_permission_mode: "dontAsk",
  };

  function stubProfiles(profiles: unknown[]) {
    const writes: Array<Record<string, unknown>> = [];
    stubEditorFetch({ bundles: [], profiles, handle: ({ method, body }) => {
      if (method !== "PUT") return undefined;
      writes.push(body);
      return jsonResponse({ ...(profiles[0] as object), ...body, version: 3 + writes.length });
    } });
    return writes;
  }

  it("shows follow-node, empty custom list and permission mode from the loaded profile", async () => {
    stubProfiles([toolLimitProfile, { ...profile, agent_id: "agent-q", name: "라온빈" }]);
    await renderEditor();

    expect(choiceText("허용 도구")).toBe("미설정");
    expect(choiceText("금지 도구")).toBe("직접 정함");
    expect(toolInputs("금지 도구")).toEqual([]);
    expect(choiceText("권한 모드")).toBe("dontAsk");

    flushSync(() => profileButton("라온빈").click());
    expect(choiceText("허용 도구")).toBe("미설정");
    expect(choiceText("금지 도구")).toBe("미설정");
    expect(choiceText("권한 모드")).toBe("미설정");
  });

  it("sends the three tool limit fields unchanged when the loaded values are not edited", async () => {
    const writes = stubProfiles([{ ...toolLimitProfile, allowed_tools: ["Read", "Bash"] }]);
    await renderEditor();
    await clickAndSettle("프로필 저장");

    expect(writes[0]).toMatchObject({ allowed_tools: ["Read", "Bash"], disallowed_tools: [], claude_permission_mode: "dontAsk" });
  });

  it("separates follow-node, empty custom list and trimmed items in the saved body", async () => {
    const writes = stubProfiles([profile]);
    await renderEditor();
    await clickAndSettle("프로필 저장");
    expect(writes[0]).toMatchObject({ allowed_tools: null, disallowed_tools: null, claude_permission_mode: null });

    await chooseOption("허용 도구", "직접 정함");
    await chooseOption("금지 도구", "직접 정함");
    for (const value of ["  Write  ", "   ", "mcp__soulstream__create_agent_session"]) {
      clickButtonByLabel("금지 도구: 도구 추가");
      setInput(`금지 도구 ${toolInputs("금지 도구").length}`, value);
    }
    await chooseOption("권한 모드", "plan");
    await clickAndSettle("프로필 저장");
    expect(writes[1]).toMatchObject({
      allowed_tools: [],
      disallowed_tools: ["Write", "mcp__soulstream__create_agent_session"],
      claude_permission_mode: "plan",
    });

    clickButtonByLabel("금지 도구 1 삭제");
    await chooseOption("허용 도구", "미설정");
    await chooseOption("권한 모드", "미설정");
    await clickAndSettle("프로필 저장");
    expect(writes[2]).toMatchObject({
      allowed_tools: null,
      disallowed_tools: ["mcp__soulstream__create_agent_session"],
      claude_permission_mode: null,
    });
  });

  it("shows the always-loaded tools list and sends it in the saved body", async () => {
    const writes = stubProfiles([{ ...toolLimitProfile, always_load_tools: ["mcp__soulstream__load_skill"] }]);
    await renderEditor();

    expect(choiceText("처음부터 싣는 도구")).toBe("직접 정함");
    expect(toolInputs("처음부터 싣는 도구")).toEqual(["mcp__soulstream__load_skill"]);

    clickButtonByLabel("처음부터 싣는 도구: 도구 추가");
    setInput("처음부터 싣는 도구 2", "  mcp__soulstream__create_card  ");
    await clickAndSettle("프로필 저장");
    expect(writes[0]).toMatchObject({
      always_load_tools: ["mcp__soulstream__load_skill", "mcp__soulstream__create_card"],
    });
  });

  it("shows an unset always-loaded tools list and sends null for it", async () => {
    const writes = stubProfiles([profile]);
    await renderEditor();

    expect(choiceText("처음부터 싣는 도구")).toBe("미설정");
    await clickAndSettle("프로필 저장");
    expect(writes[0]).toMatchObject({ always_load_tools: null });
  });

  it("deletes list rows and alias rows with named icon buttons and keeps focus on the same row", async () => {
    const writes = stubProfiles([{
      ...toolLimitProfile,
      aliases: [{ id: "first", default_preset: "" }, { id: "second", default_preset: "p" }],
      disallowed_tools: ["Write", "Read"],
    }]);
    await renderEditor();
    for (const label of ["별칭 1 삭제", "금지 도구 1 삭제"]) {
      const button = document.body.querySelector(`button[aria-label="${label}"]`);
      expect(button?.getAttribute("data-slot"), label).toBe("dashboard-icon-cap");
      expect(button?.textContent, label).toBe("");
    }

    clickButtonByLabel("별칭 1 삭제");
    expect((document.activeElement as HTMLInputElement).value).toBe("second");
    clickButtonByLabel("금지 도구 1 삭제");
    expect((document.activeElement as HTMLInputElement).value).toBe("Read");
    await clickAndSettle("프로필 저장");
    expect(writes[0]).toMatchObject({ aliases: [{ id: "second", default_preset: "p" }], disallowed_tools: ["Read"] });
  });

  it("focuses a newly added alias or atom source and returns to the add button after deleting it", async () => {
    stubProfiles([{ ...profile, aliases: [], atom_contexts: [] }]);
    await renderEditor();
    const focused = () => document.activeElement as HTMLElement;

    clickButton("별칭 추가");
    expect(focused().getAttribute("aria-label")).toBe("별칭 ID");
    clickButton("소스 추가");
    clickButton("소스 추가");
    const sources = document.body.querySelectorAll('input[aria-label="Atom node UUID"]');
    expect(focused()).toBe(sources[1]);

    const remove = document.body.querySelector('button[aria-label="Atom 컨텍스트 1 삭제"]');
    expect(remove?.getAttribute("data-slot")).toBe("dashboard-icon-cap");
    expect(remove?.textContent).toBe("");
    clickButtonByLabel("Atom 컨텍스트 1 삭제");
    expect(focused().getAttribute("aria-label")).toBe("Atom node UUID");
    clickButtonByLabel("Atom 컨텍스트 1 삭제");
    expect(focused().textContent).toBe("소스 추가");
  });

  it("moves focus the same way when atom sources are added or deleted in the bundle editor", async () => {
    stubProfiles([profile]);
    await renderBundles();
    clickButton("새 번들");
    const focused = () => document.activeElement as HTMLElement;
    const sources = () => document.body.querySelectorAll('input[aria-label="Atom node UUID"]');

    clickButton("소스 추가");
    expect(focused()).toBe(sources()[0]);
    clickButton("소스 추가");
    expect(focused()).toBe(sources()[1]);
    clickButtonByLabel("Atom 컨텍스트 1 삭제");
    expect(focused()).toBe(sources()[0]);
    clickButtonByLabel("Atom 컨텍스트 1 삭제");
    expect(focused().textContent).toBe("소스 추가");
  });

  it("offers the same permission modes as the agent profile contract", async () => {
    const contract = readFileSync(path.resolve(__dirname, "../../../packages/agent-profile-contract/src/profile_schema.ts"), "utf8");
    const declared = contract.match(/CLAUDE_PERMISSION_MODES = \[([^\]]*)\]/)?.[1];
    const modes = Array.from(declared!.matchAll(/"([^"]+)"/g), (match) => match[1]);
    stubProfiles([profile]);
    await renderEditor();

    expect(await openOptions("권한 모드")).toEqual(["미설정", ...modes]);
  });

  it("states which backends each tool limit applies to", async () => {
    stubProfiles([profile]);
    await renderEditor();

    expect(document.body.textContent).toContain("Claude는 네 칸이 모두 걸리며, 처음부터 싣는 도구는 Claude 세션의 소울스트림 MCP 도구에만 해당합니다. Gemini는 권한 모드가 dontAsk일 때만 걸리고, Codex는 MCP 도구 금지와 Bash 항목만, OpenCode는 소울스트림 MCP 도구 금지만 걸립니다. 비워 두면 해당 제한을 지정하지 않습니다. 바꾼 값은 새 세션부터 걸립니다.");
  });

  const executionProfile = {
    agent_id: "agent-a", name: "Agent A", context_bundles: [], atom_contexts: [], effective_atom_contexts: [],
    default_preset: "preset-a", aliases: [], has_portrait: false, portrait: null, version: 7,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    backend: "claude", model: "model-a", max_turns: 12, context_scope: "full",
    dedicated_purpose: "card_orchestration_decision", claude_auto_memory_enabled: true,
    requires_trusted_execution: false,
    node_bindings: [{ node_id: "node-a", workspace_dir: "/workspace/a" }, { node_id: "node-b", workspace_dir: "/workspace/b" }],
    env: { KEY: "value" }, mcp_profile: "profile-a", agents_sdk: { entry_agent: "agent-a" },
  };

  it("edits execution fields and preserves both node bindings in a versioned PUT", async () => {
    const writes = stubProfiles([executionProfile]);
    await renderEditor();
    expect(choiceText("백엔드")).toBe("claude");
    expect(choiceText("컨텍스트 범위")).toBe("full");
    expect(choiceText("전용 목적")).toBe("card_orchestration_decision");
    expect(choiceText("자동 메모리")).toBe("켬");
    expect(choiceText("신뢰 실행 필요")).toBe("끔");
    expect(inputValue("모델")).toBe("model-a");
    expect(inputValue("최대 턴")).toBe("12");
    expect(choiceText("노드 1")).toBe("node-a");
    expect(choiceText("노드 2")).toBe("node-b");
    expect(inputValue("작업 폴더 2")).toBe("/workspace/b");
    await chooseOption("백엔드", "codex");
    await chooseOption("컨텍스트 범위", "focused");
    setInput("작업 폴더 1", "/workspace/changed");
    await clickAndSettle("프로필 저장");
    expect(writes[0]).toMatchObject({ backend: "codex", model: "model-a", max_turns: 12, context_scope: "focused",
      dedicated_purpose: "card_orchestration_decision", claude_auto_memory_enabled: true, requires_trusted_execution: false,
      node_bindings: [{ node_id: "node-a", workspace_dir: "/workspace/changed" }, { node_id: "node-b", workspace_dir: "/workspace/b" }], expected_version: 7 });
    for (const key of ["env", "mcp_profile", "agents_sdk"]) expect(writes[0]).not.toHaveProperty(key);
  });

  it("sends null when an execution field returns to following the node", async () => {
    const writes = stubProfiles([executionProfile]);
    await renderEditor();
    await chooseOption("백엔드", "미설정");
    setInput("모델", "");
    await chooseOption("자동 메모리", "미설정");
    await clickAndSettle("프로필 저장");
    expect(writes[0]).toMatchObject({ backend: null, model: null, claude_auto_memory_enabled: null });
  });

  it("removes one binding, preserves the disconnected one, and blocks incomplete rows", async () => {
    const writes = stubProfiles([executionProfile]);
    await renderEditor();
    clickButtonByLabel("노드 연결 1 삭제");
    await clickAndSettle("프로필 저장");
    expect(writes[0]).toMatchObject({ node_bindings: [{ node_id: "node-b", workspace_dir: "/workspace/b" }] });
    clickButton("노드 연결 추가");
    await clickAndSettle("프로필 저장");
    expect(writes).toHaveLength(1);
    expect(document.body.textContent).toContain("노드를 선택하세요");
    expect(document.body.textContent).toContain("작업 폴더를 입력하세요");
    await chooseOption("노드 2", "node-a");
    await clickAndSettle("프로필 저장");
    expect(writes).toHaveLength(1);
    expect(document.body.textContent).toContain("작업 폴더를 입력하세요");
  });

  function mountEditor(props: ComponentProps<typeof AgentProfileEditorTab> = {}) {
    view = createDomView();
    view.renderSync(createElement(AgentProfileEditorTab, props));
    return view.container;
  }

  async function renderBundles() {
    view = createDomView();
    view.renderSync(createElement(ContextBundleSettingsTab));
    await settle();
  }

  async function renderEditor(edit = true) {
    mountEditor();
    await settle();
    if (edit && document.body.querySelector('[role="tab"]')) { clickButton("편집"); await settle(); }
  }
});

function previewFor(specs: Array<{node_id: string}>) {
  return { manifest: { sources: specs.map(spec => ({ ...spec, status: "ok", chars: 345, token_estimate: 87 })) }, sections: specs.map((_, spec_index) => ({ spec_index, title: "운영 지침", markdown: "본문" })), assembled: "본문", atom_base_url: null };
}

type EditorCall = { url: string; method: string; body?: any };

function stubEditorFetch({ profiles = [profile], bundles: listedBundles, handle }: {
  profiles?: unknown[];
  bundles?: unknown[];
  handle?: (call: EditorCall) => Response | undefined;
}) {
  const calls: EditorCall[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: String(input),
      method: init?.method ?? "GET",
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
    };
    calls.push(call);
    if (listedBundles && call.url === "/api/context-bundles") return jsonResponse({ bundles: listedBundles });
    return handle?.(call) ?? jsonResponse({ profiles });
  }));
  return calls;
}

function assemblyRoutes({ url, body }: EditorCall) {
  if (url.endsWith("/agents")) return jsonResponse({ agents: [{ id: "agent-s", backend: "claude", source: "db" }] });
  if (url.includes("context-preview")) return jsonResponse(previewFor(body.atom_contexts));
  return undefined;
}

function requestLines(calls: EditorCall[]) {
  return calls.map((call) => `${call.method} ${call.url}`);
}

const MCP_PREVIEW = { applied_mode: "local", applied_revision: 0, current_revision: 1, effective_backend: "sample", default_preset: null, isolation_enabled: false, normal: { runnable: true, servers: [] }, restricted: { runnable: true, servers: [] } };

function mcpConfig(...nodeIds: string[]) {
  return { current_revision: 1, servers: [], profiles: [], secrets: [], bindings: [],
    managed_nodes: nodeIds.map((node_id) => ({ node_id, connected: true, central_sync_supported: true, applied_revision: 1, ack: null })) };
}

function stubObjectUrl(url: string) {
  const createObjectURL = vi.fn(() => url);
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  });
  return { createObjectURL, revokeObjectURL };
}

async function selectFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
}

function editorImage() {
  return document.body.querySelector('[data-testid="agent-profile-editor"] img');
}

function inputValue(label: string) {
  return document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value;
}

async function clickAndSettle(label: string) {
  clickButton(label);
  await settle();
}

function setInput(label: string, value: string) {
  const input = document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  expect(input).not.toBeNull();
  typeIntoSync(input!, value);
}

function clickButton(label: string) {
  const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
    .find((candidate) => candidate.textContent === label);
  expect(button).not.toBeUndefined();
  flushSync(() => button?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

function clickButtonByLabel(label: string) {
  const button = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button).not.toBeNull();
  flushSync(() => button?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

function profileButtons(name: string): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>("aside button"))
    .filter((candidate) => candidate.textContent?.includes(name));
}

function profileButton(name: string): HTMLButtonElement {
  const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>("aside button"))
    .find((candidate) => candidate.textContent?.includes(name));
  expect(button).not.toBeUndefined();
  return button as HTMLButtonElement;
}

function setSelect(label: string, value: string) {
  const select = document.body.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  expect(select).not.toBeNull();
  selectOptionSync(select!, value);
}

function choiceTrigger(label: string): HTMLButtonElement {
  const trigger = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(trigger).not.toBeNull();
  return trigger!;
}

function choiceText(label: string): string {
  return choiceTrigger(label).textContent ?? "";
}

function openPopupOptions(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[data-slot="select-popup"]:not([data-closed]) [role="option"]'));
}

async function openOptions(label: string): Promise<string[]> {
  flushSync(() => choiceTrigger(label).click());
  await settle();
  return openPopupOptions().map((option) => option.textContent ?? "");
}

async function chooseOption(label: string, option: string) {
  await openOptions(label);
  const item = openPopupOptions().find((candidate) => candidate.textContent === option);
  expect(item).not.toBeUndefined();
  const down = new MouseEvent("pointerdown", { bubbles: true });
  Object.defineProperty(down, "pointerType", { value: "touch" });
  flushSync(() => {
    item!.dispatchEvent(down);
    item!.click();
  });
  await settle();
  expect(choiceText(label)).toBe(option);
}

function toolInputs(list: string): string[] {
  return Array.from(document.body.querySelectorAll<HTMLInputElement>(`input[aria-label^="${list} "]`), (input) => input.value);
}

const settle = () => macrotasks(2);
