import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { mcpTools } from "@soulstream/mcp-contract";
import { registerOrchestratorTools } from "../orchestrator_tools.js";
import type { McpRuntime } from "../runtime.js";

import { createCallerInfoPreprocessor } from "./cluster_caller_info.js";
export function registerDeliveryTools(server: McpServer, runtime: McpRuntime): void {
  registerOrchestratorTools(server, runtime, [
    mcpTools.get_delivery, mcpTools.list_deliveries, mcpTools.send_message_to_coordinator, mcpTools.close_request,
  ], createCallerInfoPreprocessor(runtime));
}
