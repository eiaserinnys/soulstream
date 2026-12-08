const query = () => new URLSearchParams(window.location.search);

const server = (id: string, name: string, extra: Record<string, unknown> = {}) =>
  ({ id, name, type: "streamable_http", config: {}, node_scope: [], node_overrides: {}, icon: null, version: 1, ...extra });
const profile = (id: string, name: string) =>
  ({ id, name, description: null, mcp_servers: ["soulstream"], hosted_tools: [], node_scope: [], version: 1 });
const managed = (node_id: string, connected: boolean) =>
  ({ node_id, connected, central_sync_supported: true, applied_revision: 7, ack: null });

export const SAMPLE_LONG_MCP_PROFILE = "여러 노드가 함께 쓰는 아주 긴 이름의 검수용 MCP 프로필";

export function createAgentMcpSample() {
  let revision = 7;
  let bindings = [
    { agent_id: "agent-q", node_id: "sample-node", mcp_profile_id: "sample-mcp-default", version: 2 },
    { agent_id: "empty-sample", node_id: "sample-node", mcp_profile_id: "sample-mcp-default", version: 1 },
  ];
  const preview = () => ({
    applied_mode: "central", applied_revision: 7, current_revision: revision, effective_backend: "codex", default_preset: "sample-sol", isolation_enabled: true,
    normal: { runnable: true, servers: [
      { server_id: "soulstream", name: "soulstream", type: "streamable_http", included: true },
      { server_id: "sample-docs", name: "아주 긴 이름을 가진 검수용 문서 검색 서버", type: "stdio", included: true, node_override: true },
      { server_id: "sample-off", name: "sample-off", type: "sse", included: false, excluded_reason: "이 노드는 범위에 없습니다" },
    ] },
    restricted: { runnable: true, servers: [{ server_id: "soulstream", name: "soulstream", type: "streamable_http", included: true }] },
  });

  return async function handle(path: string, method: string, body: Record<string, any>, search: URLSearchParams): Promise<Response> {
    const state = query().get("mcpState") ?? "normal";
    if (path === "/api/mcp/config") {
      if (state === "forbidden") return Response.json({ code: "FORBIDDEN", message: "admin only" }, { status: 403 });
      return Response.json({
        current_revision: revision,
        servers: [server("soulstream", "soulstream"), server("sample-docs", "검수 문서 검색"), server("sample-off", "sample-off")],
        profiles: [profile("sample-mcp-default", "기본 도구"), profile("sample-mcp-long", SAMPLE_LONG_MCP_PROFILE)],
        secrets: [],
        bindings,
        managed_nodes: [managed("sample-node", true), managed("sample-usage-node", true), ...(state === "unmanaged" ? [] : [managed("node-b", false)])],
      });
    }
    if (path.endsWith("/preview")) {
      if (state === "previewLoading") await new Promise((resolve) => setTimeout(resolve, 5000));
      if (search.get("node_id") === "node-b") return Response.json({ code: "MCP_NODE_UNAVAILABLE", message: "node unavailable" }, { status: 503 });
      return Response.json(preview());
    }
    if (path.startsWith("/api/mcp/agents/") && method === "PUT") {
      if (state === "saving") await new Promise((resolve) => setTimeout(resolve, 60000));
      if (state === "conflict") return Response.json({ code: "MCP_REVISION_CONFLICT", message: "revision conflict" }, { status: 409 });
      if (state === "failure") return Response.json({ code: "MCP_WRITE_FAILED", message: "MCP 연결을 저장하지 못했습니다. 잠시 뒤 다시 시도하세요." }, { status: 500 });
      const agentId = decodeURIComponent(path.split("/").pop()!);
      const nodeIds = body.node_ids as string[];
      const written = body.mcp_profile_id ? nodeIds.map((node_id) => ({ agent_id: agentId, node_id, mcp_profile_id: String(body.mcp_profile_id), version: 3 })) : [];
      bindings = [...bindings.filter((item) => item.agent_id !== agentId || !nodeIds.includes(item.node_id)), ...written];
      revision += 1;
      return Response.json({ current_revision: revision, bindings: written });
    }
    return Response.json({ code: "NOT_FOUND", message: "sample" }, { status: 404 });
  };
}
