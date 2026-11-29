import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ResolvedMcpServer } from "../mcp_config_service.js";
import { READKIT_MCP_FLAG, READKIT_RG_FLAG } from "./launch.js";
import { hostReadkitRg } from "./rg_path.js";

export function appendReadkitMcpServer(
  servers: ResolvedMcpServer[] | undefined,
  setting: string | undefined,
  runnerEntry: string | undefined,
): ResolvedMcpServer[] | undefined {
  if (!servers || setting === "off" || !runnerEntry) return servers;
  const rg = hostReadkitRg();
  return [...servers, {
    type: "stdio", name: "readkit", command: process.execPath,
    args: [runnerEntry, READKIT_MCP_FLAG, ...(rg ? [READKIT_RG_FLAG, rg] : [])],
  }];
}

export function resolveReadkitRunnerEntry(artifactDirectory: string | undefined, moduleUrl: string): string {
  if (artifactDirectory) return resolve(artifactDirectory, "runner_entry.js");
  const modulePath = fileURLToPath(moduleUrl);
  const directory = dirname(modulePath);
  return extname(modulePath) === ".ts"
    ? resolve(directory, "../../dist/runner/runner_entry.js")
    : join(directory, "runner", "runner_entry.js");
}
