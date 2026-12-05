import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpConfigService } from "../../mcp_config_service.js";
import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import type { McpRuntime } from "../runtime.js";

export function registerAgentConfigTools(
  server: McpServer,
  runtime: McpRuntime,
): void {
  const mcpConfig = runtime.mcpConfigService ?? new McpConfigService({
    agentsConfigPath: runtime.agentsConfigPath,
  });

  server.registerTool(
    "list_mcp_registry",
    {
      description:
        "mcp-registry.yaml의 MCP 서버 정본 목록을 조회한다. 민감 URL query/header/env 값은 노출하지 않는다.",
      inputSchema: {},
    },
    async () => {
      try {
        return jsonResult(mcpConfig.listRegistry());
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "list_mcp_profiles",
    {
      description:
        "mcp-profiles.yaml의 agent별/용도별 MCP 노출 프리셋 목록을 조회한다.",
      inputSchema: {},
    },
    async () => {
      try {
        return jsonResult(mcpConfig.listProfiles());
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
