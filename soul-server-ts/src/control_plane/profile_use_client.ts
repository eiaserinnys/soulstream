import type { OrchProxyConfig } from "../mcp/runtime.js";
import { SOULSTREAM_AGENT_SESSION_HEADER } from "../mcp/request_context.js";
import { fetchOrchResponse } from "./persistence_host_transport.js";

export function requestProfileUse(
  orch: OrchProxyConfig,
  nodeId: string,
  callerSessionId: string,
  agentId: string,
  fetchImpl?: typeof fetch,
  completionTarget?: string,
): Promise<Response> {
  const body = completionTarget ? { completion_target_session_id: completionTarget } : {};
  return fetchOrchResponse(orch, "POST", `/api/agent-profiles/${encodeURIComponent(agentId)}/use`, body, {
    headers: { [SOULSTREAM_AGENT_SESSION_HEADER]: callerSessionId, "x-soulstream-node-id": nodeId },
    fetchImpl,
  });
}
