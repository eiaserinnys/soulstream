import { errorResult, jsonResult, settingsApiTools, type CallToolResult } from "@soulstream/mcp-contract";
import { forwardOrchestratorTool } from "../orchestrator_tools.js";
import type { McpRuntime } from "../runtime.js";

export async function setCentralAgentBinding(runtime: McpRuntime, agentId: string, profile: string | null): Promise<CallToolResult> {
  const result = await forwardOrchestratorTool(runtime, settingsApiTools.call_settings_api, {
    method: "PUT", path: `/api/mcp/agents/${encodeURIComponent(agentId)}`,
    body: { node_ids: [runtime.nodeId], mcp_profile_id: profile },
  });
  if (result.isError) return result;
  const response = result.structuredContent;
  const body = response?.body;
  if (typeof response?.status !== "number" || response.status >= 400 || !body || typeof body !== "object") {
    return errorResult(`Settings API returned ${JSON.stringify(response)}`);
  }
  return jsonResult({ ok: true, mode: "central", agent_id: agentId, node_ids: [runtime.nodeId], mcp_profile: profile,
    current_revision: (body as Record<string, unknown>).current_revision });
}
