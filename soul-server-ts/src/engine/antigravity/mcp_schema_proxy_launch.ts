import { resolveRunnerModeLaunch } from "../../runner/runner_mode_launch.js";

export const ANTIGRAVITY_MCP_PROXY_FLAG = "--antigravity-mcp-schema-proxy";
export const ANTIGRAVITY_MCP_GATEWAY_FLAG = "--antigravity-mcp-gateway";
export const ANTIGRAVITY_MCP_PROXY_CONFIG_ENV = "SOULSTREAM_ANTIGRAVITY_MCP_UPSTREAM";
export const ANTIGRAVITY_MCP_GATEWAY_CONFIG_ENV = "SOULSTREAM_ANTIGRAVITY_MCP_GATEWAY_CONFIG";

export interface AntigravityMcpProxyLaunch {
  command: string;
  args: string[];
}

/** Resolve a source or packaged runner entry without shell or PATH lookup. */
export function resolveAntigravityMcpProxyLaunch(moduleUrl: string, nodeExecutable: string): AntigravityMcpProxyLaunch {
  return resolveRunnerModeLaunch(moduleUrl, nodeExecutable, ANTIGRAVITY_MCP_PROXY_FLAG);
}

export function resolveAntigravityMcpGatewayLaunch(moduleUrl: string, nodeExecutable: string): AntigravityMcpProxyLaunch {
  return resolveRunnerModeLaunch(moduleUrl, nodeExecutable, ANTIGRAVITY_MCP_GATEWAY_FLAG);
}
