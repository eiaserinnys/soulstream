import { settingsApiTools } from "@soulstream/mcp-contract";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerOrchestratorTools } from "../orchestrator_tools.js";
import type { McpRuntime } from "../runtime.js";

export function registerSettingsApiTools(server: McpServer, runtime: McpRuntime): void {
  registerOrchestratorTools(server, runtime, Object.values(settingsApiTools));
}
