/** @vitest-environment happy-dom */
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";

import { button, choiceTrigger, chooseOption, click, disposeAgentSettings, mountView, openOptions, settle } from "../agent-settings/__tests__/agent-test-support";
import { useAgentMcpDraft } from "./AgentMcpDraft";
import { AgentMcpConnectionPane } from "./AgentMcpConnectionPane";

function Pane({ agentId, placed, request }: { agentId: string; placed: string[]; request: typeof fetch }) {
  const mcp = useAgentMcpDraft({ agentId, active: true, request });
  return (
    <>
      <AgentMcpConnectionPane mcp={mcp} placedNodeIds={placed} onEditProfile={() => {}} />
      <button type="button" onClick={() => void mcp.save()}>harness-save</button>
    </>
  );
}

const row = (nodeId: string) => document.body.querySelector<HTMLElement>(`[data-testid="agent-mcp-nodes"] [data-node-id="${nodeId}"]`);

async function expand(nodeId: string) {
  flushSync(() => row(nodeId)!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  await settle();
}

const managed = (...nodeIds: string[]) => nodeIds.map((node_id) => ({ node_id, connected: true, central_sync_supported: true, applied_revision: 4, ack: null }));

afterEach(disposeAgentSettings);

it("미리보기 실패 뒤 다시 시도하고 관리 밖 노드는 요청하지 않는다", async () => {
  const config = { current_revision: 1, servers: [], profiles: [], secrets: [], bindings: [], managed_nodes: managed("n") };
  const previews: string[] = [];
  const request = vi.fn(async (url: RequestInfo | URL) => {
    if (String(url).endsWith("/config")) return Response.json(config);
    previews.push(String(url));
    if (previews.length === 1) return Response.json({ code: "MCP_NODE_UNAVAILABLE", message: "MCP preview unavailable" }, { status: 503 });
    return Response.json({ applied_mode: "local", applied_revision: 0, current_revision: 1, effective_backend: "sample", default_preset: null, isolation_enabled: false, normal: { runnable: true, servers: [] }, restricted: { runnable: true, servers: [] } });
  });
  await mountView(<Pane agentId="a" placed={["n", "outside"]} request={request as typeof fetch} />);
  await expand("n");
  expect(row("n")!.textContent).toContain("연결 끊김");
  click("다시 시도");
  await settle();
  expect(previews).toHaveLength(2);
  expect(row("n")!.textContent).toContain("로컬 설정 사용 중");
  expect(document.body.textContent).toContain("MCP를 중앙에서 관리하지 않는 노드: outside");
  expect(row("outside")).toBeNull();
  expect(previews.every((url) => url.includes("node_id=n") && !url.includes("outside"))).toBe(true);
});

it("연결 해제 선택은 저장된 미리보기를 숨기고 같은 이름에 ID를 붙인다", async () => {
  const config = { current_revision: 2, servers: [], secrets: [], managed_nodes: managed("n"),
    profiles: ["p1", "p2"].map(id => ({ id, name: "같은 이름", description: null, mcp_servers: [], hosted_tools: [], node_scope: ["n"], version: 1 })),
    bindings: [{ agent_id: "a", node_id: "n", mcp_profile_id: "p1", version: 1 }] };
  const request = vi.fn(async (url: RequestInfo | URL) => String(url).endsWith("/config") ? Response.json(config) : Response.json({ applied_mode: "central", applied_revision: 2, current_revision: 2, effective_backend: "sample", default_preset: null, isolation_enabled: false, normal: { runnable: true, servers: [{ server_id: "s", name: "이전 서버", type: "stdio", included: true }] }, restricted: { runnable: true, servers: [] } }));
  await mountView(<Pane agentId="a" placed={["n"]} request={request as typeof fetch} />);
  await expand("n");
  expect(document.body.textContent).toContain("이전 서버");
  const before = request.mock.calls.filter(([url]) => String(url).includes("/preview?")).length;
  expect(await openOptions("n MCP 프로필")).toEqual(["연결 없음", "p1", "p2"]);
  flushSync(() => choiceTrigger("n MCP 프로필").click());
  await settle();
  await chooseOption("n MCP 프로필", "연결 없음");
  expect(document.body.textContent).toContain("연결을 뗀 뒤의 미리보기는 저장한 뒤에 볼 수 있습니다.");
  expect(document.body.textContent).not.toContain("이전 서버");
  expect(request.mock.calls.filter(([url]) => String(url).includes("/preview?")).length).toBe(before);
});

it("노드의 연결과 미리보기를 보여 주고 바꾼 노드만 판을 확인해 저장한다", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const config = { current_revision: 4, secrets: [], managed_nodes: managed("n1", "n2"),
    servers: [{ id: "s", name: "서버", type: "stdio", config: {}, icon: null, version: 1, node_scope: ["n1"], node_overrides: {} }],
    profiles: ["p", "q"].map(id => ({ id, name: `프로필 ${id}`, description: null, mcp_servers: ["s"], hosted_tools: [], node_scope: ["n1"], version: 1 })),
    bindings: [{ agent_id: "agent", node_id: "n1", mcp_profile_id: "p", version: 2 }, { agent_id: "other", node_id: "n2", mcp_profile_id: "p", version: 1 }] };
  const preview = { applied_mode: "central", applied_revision: 4, current_revision: 4, effective_backend: "sample", default_preset: null, isolation_enabled: true,
    normal: { runnable: true, servers: [{ server_id: "s", name: "서버", type: "stdio", included: true, node_override: true }] },
    restricted: { runnable: false, blocked_reason: "실행할 수 없습니다", servers: [] } };
  const request = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === "/api/mcp/config") return Response.json(config);
    if (String(url).includes("/preview?")) return Response.json(preview);
    if (init?.method === "PUT") return Response.json({ current_revision: 5, bindings: [] });
    throw new Error(String(url));
  });
  await mountView(<Pane agentId="agent" placed={["n1", "n2"]} request={request as typeof fetch} />);
  await expand("n1");
  expect(document.body.textContent).toContain("중앙 판 4 일치");
  expect(document.body.textContent).toContain("노드 덮어쓰기 적용");
  expect(document.body.textContent).toContain("포함");
  expect(row("n1")!.textContent).toContain("other (n2)");
  click("격리");
  expect(document.body.textContent).toContain("실행할 수 없습니다");
  expect(document.body.textContent).not.toContain("노드 덮어쓰기 적용");
  expect(button("이 에이전트 전용으로 분리").disabled).toBe(false);

  await chooseOption("n1 MCP 프로필", "프로필 q");
  expect(request.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  await chooseOption("n1 MCP 프로필", "프로필 p");
  await chooseOption("n2 MCP 프로필", "프로필 q");
  expect(button("이 에이전트 전용으로 분리").disabled).toBe(true);
  expect(row("n1")!.textContent).toContain("저장한 뒤 복제할 수 있습니다");
  await chooseOption("n2 MCP 프로필", "연결 없음");
  await chooseOption("n1 MCP 프로필", "프로필 q");
  click("harness-save");
  await settle();
  expect(request.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  expect(request).toHaveBeenCalledWith("/api/mcp/agents/agent", expect.objectContaining({ method: "PUT", body: JSON.stringify({ node_ids: ["n1"], mcp_profile_id: "q", expected_version: 2, expected_revision: 4 }) }));
});
