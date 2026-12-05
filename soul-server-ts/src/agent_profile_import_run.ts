import { pino } from "pino";

import {
  assertAgentProfileImportApproval,
  buildAgentProfileImportPlan,
  projectAgentProfileImportDryRun,
} from "./agent_profile_import.js";
import {
  applyAgentProfileImportPlan,
  backupCentralProfiles,
  readCentralProfileState,
} from "./agent_profile_import_central.js";
import { compareNodePlans, writeNodePlan } from "./agent_profile_import_compare.js";
import { readAgentsConfig } from "./agent_registry.js";
import { resolveMcpCentralModePath } from "./mcp_central/state.js";
import { McpConfigService } from "./mcp_config_service.js";

const USAGE = [
  "Usage: --agents-config <path> --orch-url <http-url> [--token <token>] [--plan-out <file>]",
  "[--apply --approved-fingerprint <sha256> --backup-dir <dir>]",
  "| --compare-plans <file> <file> [<file>...]",
].join(" ");

export type AgentProfileImportDependencies = {
  readonly fetch: typeof globalThis.fetch;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly write: (text: string) => void;
};

export async function runAgentProfileImport(
  args: readonly string[],
  dependencies: AgentProfileImportDependencies,
): Promise<number> {
  const print = (value: unknown) => dependencies.write(`${JSON.stringify(value, null, 2)}\n`);
  const value = (name: string) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  if (args.includes("--compare-plans")) {
    const rest = args.slice(args.indexOf("--compare-plans") + 1);
    const end = rest.findIndex((argument) => argument.startsWith("--"));
    const paths = end < 0 ? rest : rest.slice(0, end);
    if (paths.length < 2) throw new Error(USAGE);
    const comparison = await compareNodePlans(paths);
    print(comparison);
    return comparison.conflicts.length > 0 ? 1 : 0;
  }

  const agentsConfigPath = value("--agents-config");
  const baseUrl = value("--orch-url")?.replace(/\/$/, "");
  if (!agentsConfigPath || !baseUrl) throw new Error(USAGE);
  const nodeId = dependencies.env.SOULSTREAM_NODE_ID;
  if (!nodeId) throw new Error("SOULSTREAM_NODE_ID is required");
  const central = { baseUrl, token: value("--token"), nodeId, fetch: dependencies.fetch };
  const cachePath = dependencies.env.AGENT_PROFILE_CACHE_PATH;
  const mcpConfigService = new McpConfigService({
    agentsConfigPath,
    processEnv: dependencies.env,
    modePath: cachePath ? resolveMcpCentralModePath({ AGENT_PROFILE_CACHE_PATH: cachePath }) : undefined,
  });
  const logger = pino({}, process.stderr);
  const profiles = readAgentsConfig(agentsConfigPath).agents;
  const plan = await buildAgentProfileImportPlan({
    nodeId,
    profiles,
    central: await readCentralProfileState(central, profiles),
    resolveProfiles: (entries) => mcpConfigService.resolveProfilesIsolated(entries, logger),
  });
  const planOut = value("--plan-out");
  if (planOut) await writeNodePlan(planOut, plan);
  print(projectAgentProfileImportDryRun(plan));
  if (!args.includes("--apply")) return 0;

  assertAgentProfileImportApproval(plan, value("--approved-fingerprint"));
  const backupDir = value("--backup-dir");
  if (!backupDir) throw new Error("--apply requires --backup-dir");
  await backupCentralProfiles(central, backupDir);
  await applyAgentProfileImportPlan(central, plan);
  return 0;
}
