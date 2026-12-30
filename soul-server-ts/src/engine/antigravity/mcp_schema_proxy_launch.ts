import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
  return resolveLaunch(moduleUrl, nodeExecutable, ANTIGRAVITY_MCP_PROXY_FLAG);
}

export function resolveAntigravityMcpGatewayLaunch(moduleUrl: string, nodeExecutable: string): AntigravityMcpProxyLaunch {
  return resolveLaunch(moduleUrl, nodeExecutable, ANTIGRAVITY_MCP_GATEWAY_FLAG);
}

function resolveLaunch(moduleUrl: string, nodeExecutable: string, flag: string): AntigravityMcpProxyLaunch {
  const modulePath = fileURLToPath(moduleUrl);
  if (extname(modulePath) === ".ts") {
    const runnerEntry = fileURLToPath(new URL("../../runner/runner_entry.ts", moduleUrl));
    const tsxEsm = pathToFileURL(createRequire(moduleUrl).resolve("tsx/esm")).href;
    return { command: nodeExecutable, args: ["--import", tsxEsm, runnerEntry, flag] };
  }

  const moduleDirectory = dirname(modulePath);
  const siblingEntry = join(moduleDirectory, "runner_entry.js");
  const runnerDirectory = basename(moduleDirectory) === "runner" || basename(modulePath) === "runner_entry.js" || existsSync(siblingEntry)
    ? moduleDirectory
    : join(moduleDirectory, "runner");
  return { command: nodeExecutable, args: [join(runnerDirectory, "runner_entry.js"), flag] };
}
