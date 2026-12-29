/**
 * @vitest-environment happy-dom
 */
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { jsonResponse } from "../../tests/dom_test_helpers";
import { previewFor } from "./__tests__/agent-test-fixtures";
import {
  choiceText, chooseOption, click, clickAndSettle, connectNodes, disposeAgentSettings, editorRoot,
  footer, openAgentSettings, openTab, resetPortraits, sampleProfile, save, setInput, settle,
  stubEditorFetch, tabs, type EditorCall,
} from "./__tests__/agent-test-support";

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => ({
  ...await importOriginal<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({ isLoading: false, authEnabled: true, isAuthenticated: true, user: { email: "admin@example.invalid", isAdmin: true } }),
}));

const bundle = (bundle_id: string, atom_contexts: object[]) =>
  ({ bundle_id, description: `${bundle_id} 설명`, atom_contexts, version: 1, created_at: "", updated_at: "" });
const atom = (digit: string, extra: object = {}) =>
  ({ node_id: `${digit.repeat(8)}-0000-4000-8000-000000000000`, depth: 2, ...extra });

const bundles = [
  bundle("plain", [atom("1")]),
  bundle("talk", [atom("2", { applies_when: { source: ["browser", "slack"] } })]),
  bundle("scoped", [atom("3", { applies_when: { node_id: ["node-a"] } }), atom("4", { applies_when: { backend: ["codex"] } })]),
];

const placed = {
  ...sampleProfile,
  context_bundles: ["plain", "talk", "scoped"],
  atom_contexts: [atom("5")],
  node_bindings: ["node-a", "node-b", "node-off"].map((node_id) => ({ node_id, workspace_dir: "/workspace" })),
};

const region = (testId: string) => editorRoot().querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const nodeRow = (testId: string, nodeId: string) => region(testId).querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)!;
const previews = (calls: EditorCall[]) => calls.filter((call) => call.url.includes("context-preview"));

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a", "node-b");
});
afterEach(disposeAgentSettings);

describe("지침 탭", () => {
  it("노드 고르기 없이, 배치한 노드마다 초안으로 조립한 들어감과 빠짐을 보인다", async () => {
    const { calls } = stubEditorFetch({ profiles: [placed], bundles, handle: ({ url, body }) => {
      if (url === "/api/nodes/node-b/agents/context-preview") return jsonResponse({ detail: "노드가 응답하지 않습니다." }, 503);
      if (!url.includes("context-preview")) return undefined;
      const preview = previewFor(body.atom_contexts);
      preview.manifest.sources = preview.manifest.sources.map((source, index) => index === 0 ? { ...source, status: "filtered" } : source);
      return jsonResponse(preview);
    } });
    await openAgentSettings();
    openTab("지침");
    await settle();

    expect(editorRoot().querySelector('select[aria-label="실행 노드"]')).toBeNull();
    expect(previews(calls)).toHaveLength(0);

    click("talk 제거");
    await clickAndSettle("조립 결과 보기");

    expect(previews(calls).map((call) => call.url).sort()).toEqual([
      "/api/nodes/node-a/agents/context-preview", "/api/nodes/node-b/agents/context-preview",
    ]);
    expect(previews(calls)[0]?.body?.atom_contexts).toEqual([
      bundles[0]!.atom_contexts[0], ...bundles[2]!.atom_contexts, placed.atom_contexts[0],
    ]);
    expect(nodeRow("agent-assembly-nodes", "node-a").textContent).toContain("들어감 3");
    expect(nodeRow("agent-assembly-nodes", "node-a").textContent).toContain("빠짐 1");
    expect(nodeRow("agent-assembly-nodes", "node-b").textContent).toContain("노드가 응답하지 않습니다.");
    expect(nodeRow("agent-assembly-nodes", "node-a").textContent).not.toContain("노드가 응답하지 않습니다.");
    expect(nodeRow("agent-assembly-nodes", "node-off").textContent).toContain("연결 끊김");
  });

  it("번들 행에 조건 칩을 보이고 「번들 관리」가 컨텍스트 번들 탭으로 옮긴다", async () => {
    stubEditorFetch({ profiles: [placed], bundles });
    await openAgentSettings();
    openTab("지침");
    await settle();

    const chips = (bundleId: string) => Array.from(
      editorRoot().querySelectorAll(`[data-bundle-id="${bundleId}"] [data-testid="bundle-condition"]`), (chip) => chip.textContent);
    expect(chips("plain")).toEqual([]);
    expect(chips("talk")).toEqual(["호출 소스 browser, slack"]);
    expect(chips("scoped")).toEqual(["노드 node-a", "백엔드 codex"]);

    click("번들 관리", editorRoot());
    await settle();
    expect(document.body.querySelector('[data-testid="context-bundle-settings"]')).not.toBeNull();
  });
});

describe("도구와 권한 탭", () => {
  it("접두사 묶음과 개수를 보이고 찾기, 추가, 빼기가 저장에 실린다", async () => {
    const disallowed = ["Read", "Agent", "Bash(git push:*)", "mcp__atom__delete_card", "mcp__atom__move_node", "mcp__soulstream__archive_folder"];
    const profile = { ...sampleProfile, disallowed_tools: disallowed, allowed_tools: ["Read"] };
    const { calls } = stubEditorFetch({ profiles: [profile], handle: ({ method, body }) =>
      method === "PUT" ? jsonResponse({ ...profile, ...body, version: 4 }) : undefined });
    await openAgentSettings();
    openTab("도구와 권한");

    const list = () => editorRoot().querySelector<HTMLElement>('[data-testid="tool-list-disallowed"]')!;
    const groups = () => Array.from(list().querySelectorAll("[data-tool-group]"), (group) =>
      [group.getAttribute("data-tool-group"), group.querySelector('[data-testid="tool-group-count"]')?.textContent]);
    const shown = () => Array.from(list().querySelectorAll("[data-tool]"), (item) => item.getAttribute("data-tool"));
    expect(groups()).toEqual([["내장 도구", "2"], ["Bash(…)", "1"], ["mcp__atom__", "2"], ["mcp__soulstream__", "1"]]);

    setInput("금지 도구 6개 중 찾기", "move");
    expect(shown()).toEqual(["mcp__atom__move_node"]);
    expect(groups()).toEqual([["mcp__atom__", "1"]]);
    expect(footer().textContent).not.toContain("바뀜");

    setInput("금지 도구 6개 중 찾기", "");
    click("Read 빼기", list());
    setInput("금지 도구에 추가할 도구", "  Write  ");
    click("금지 도구: 도구 추가");
    click("Read 빼기", editorRoot().querySelector<HTMLElement>('[data-testid="tool-list-allowed"]')!);
    expect(footer().textContent).toContain("도구와 권한 2곳");

    await save();
    expect(calls.find((call) => call.method === "PUT")?.body).toMatchObject({
      allowed_tools: [],
      disallowed_tools: ["Agent", "Bash(git push:*)", "mcp__atom__delete_card", "mcp__atom__move_node", "mcp__soulstream__archive_folder", "Write"],
    });
  });
});

const mcpProfile = (id: string) => ({ id, name: id, description: null, mcp_servers: [], hosted_tools: [], node_scope: [], version: 1 });
const managed = (node_id: string, connected = true) => ({ node_id, connected, central_sync_supported: true, applied_revision: 4, ack: null });
const config = {
  current_revision: 4,
  servers: [],
  secrets: [],
  profiles: [mcpProfile("mcp-a"), mcpProfile("mcp-b"), mcpProfile("mcp-c")],
  bindings: [
    { agent_id: "agent-s", node_id: "node-a", mcp_profile_id: "mcp-a", version: 2 },
    { agent_id: "agent-s", node_id: "node-b", mcp_profile_id: "mcp-a", version: 7 },
  ],
  managed_nodes: [managed("node-a"), managed("node-b"), managed("node-off", false)],
};
const preview = {
  applied_mode: "central", applied_revision: 4, current_revision: 4, effective_backend: "sample", default_preset: null, isolation_enabled: false,
  normal: { runnable: true, servers: [{ server_id: "s", name: "표본 서버", type: "stdio", included: true }] },
  restricted: { runnable: true, servers: [] },
};

const mcpWrites = (calls: EditorCall[]) => calls.filter((call) => call.method === "PUT");

async function openMcp(handle: (call: EditorCall) => Response | undefined) {
  const stubbed = stubEditorFetch({ profiles: [placed], handle: (call) => handle(call)
    ?? (call.url === "/api/mcp/config" ? jsonResponse(config) : undefined)
    ?? (call.url.includes("/preview?") ? jsonResponse(preview) : undefined) });
  await openAgentSettings();
  openTab("MCP");
  await settle();
  return stubbed;
}

describe("MCP 탭", () => {
  it("관리 노드마다 줄을 보이고, 바닥 줄 저장이 프로필 뒤에 MCP를 판을 이어 두 번 쓴다", async () => {
    let revision = 4;
    const { calls } = await openMcp(({ url, method, body }) => {
      if (method !== "PUT") return undefined;
      if (url.startsWith("/api/agent-profiles/")) return jsonResponse({ ...placed, ...body, version: 4 });
      revision += 3;
      return jsonResponse({ current_revision: revision, bindings: [] });
    });

    expect(Array.from(region("agent-mcp-nodes").querySelectorAll("[data-node-id]"), (row) => row.getAttribute("data-node-id")))
      .toEqual(["node-a", "node-b", "node-off"]);
    expect(editorRoot().querySelector('select[aria-label="실행 노드"]')).toBeNull();
    expect(Array.from(editorRoot().querySelectorAll("button"), (item) => item.textContent)).not.toContain("연결 저장");

    await chooseOption("node-a MCP 프로필", "mcp-b");
    await chooseOption("node-b MCP 프로필", "mcp-c");
    expect(tabs().find((tab) => tab.textContent === "MCP")?.querySelector('[aria-label="바뀜"]')).not.toBeNull();
    expect(footer().textContent).toContain("MCP 2곳");

    await save();
    expect(mcpWrites(calls).map((call) => [call.url, call.body?.node_ids ?? null, call.body?.mcp_profile_id ?? null])).toEqual([
      ["/api/agent-profiles/agent-s", null, null],
      ["/api/mcp/agents/agent-s", ["node-a"], "mcp-b"],
      ["/api/mcp/agents/agent-s", ["node-b"], "mcp-c"],
    ]);
    expect(mcpWrites(calls)[1]?.body).toMatchObject({ expected_version: 2, expected_revision: 4 });
    expect(mcpWrites(calls)[2]?.body).toMatchObject({ expected_version: 7, expected_revision: 7 });
  });

  it("MCP 저장이 409면 프로필 저장은 두고 초안을 남긴 채 충돌 문구와 「새로 읽기」를 보인다", async () => {
    const { calls } = await openMcp(({ url, method, body }) => {
      if (method !== "PUT") return undefined;
      if (url.startsWith("/api/agent-profiles/")) return jsonResponse({ ...placed, ...body, version: 4 });
      return jsonResponse({ code: "MCP_REVISION_CONFLICT", message: "revision does not match" }, 409);
    });
    openTab("개요");
    setInput("이름", "고친 이름");
    openTab("MCP");
    await settle();
    await chooseOption("node-a MCP 프로필", "mcp-b");

    await save();
    expect(footer().textContent).toContain("다른 곳에서 변경됐습니다.");
    expect(footer().textContent).toContain("새로 읽기");
    expect(footer().textContent).toContain("MCP 1곳");
    expect(footer().textContent).not.toContain("개요 1곳");
    expect(choiceText("node-a MCP 프로필")).toBe("mcp-b");

    await save();
    expect(mcpWrites(calls).filter((call) => call.url === "/api/mcp/agents/agent-s")).toHaveLength(1);

    await clickAndSettle("새로 읽기", footer());
    expect(footer().textContent).not.toContain("다른 곳에서 변경됐습니다.");
    await save();
    expect(mcpWrites(calls).filter((call) => call.url === "/api/mcp/agents/agent-s")).toHaveLength(2);
  });

  it("설정이 403이면 관리자 전용 안내만 보인다", async () => {
    await openMcp(({ url }) => url === "/api/mcp/config" ? jsonResponse({ detail: "forbidden" }, 403) : undefined);
    const panel = editorRoot().querySelector<HTMLElement>("#agent-profile-pane-panel")!;
    expect(panel.textContent).toBe("관리자만 볼 수 있습니다.");
    expect(panel.querySelector("button")).toBeNull();
  });

  it("미리보기가 503이면 펼친 그 줄에만 「연결 끊김」을 보인다", async () => {
    await openMcp(({ url }) => url.includes("node_id=node-b")
      ? jsonResponse({ code: "MCP_NODE_UNAVAILABLE", message: "unavailable" }, 503) : undefined);
    const toggle = (nodeId: string) => nodeRow("agent-mcp-nodes", nodeId).querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    flushSync(() => toggle("node-a").click());
    flushSync(() => toggle("node-b").click());
    await settle();
    expect(nodeRow("agent-mcp-nodes", "node-b").textContent).toContain("연결 끊김");
    expect(nodeRow("agent-mcp-nodes", "node-a").textContent).toContain("표본 서버");
    expect(nodeRow("agent-mcp-nodes", "node-a").textContent).not.toContain("연결 끊김");
  });
});
