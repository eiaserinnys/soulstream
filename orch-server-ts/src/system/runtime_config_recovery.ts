import { isRecord } from "@soulstream/wire-schema/json-record";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import {
  centralRuntimeConfigSchema,
  createDefaultCentralRuntimeConfig,
  maskCentralRuntimeConfig,
  type CentralRuntimeConfig,
  type MaskedCentralRuntimeConfig,
} from "./runtime_config_schema.js";
import {
  getCentralRuntimeConfig,
  upsertCentralRuntimeConfig,
} from "./runtime_config_store.js";

export type RuntimeConfigSetEntry = { path: string; value: string };

export type RuntimeConfigImportOverwrite = {
  publicUrl: boolean;
  atomPublicUrl: boolean;
  tailscale: boolean;
  backends: boolean;
  adminPassword: boolean;
};

export type ParsedRuntimeConfigRecoveryArgs = {
  show: boolean;
  envFile?: string;
  sets: RuntimeConfigSetEntry[];
  importEnv: boolean;
  workerSeedFile?: string;
  workerSeedStdin: boolean;
  adminPasswordEnvFile?: string;
  overwrite: RuntimeConfigImportOverwrite;
};

const NULLABLE_STRING_PATHS = new Set([
  "atom.publicUrl",
  "atom.rootNodeId",
  "externalIngress.nodeName",
  "externalIngress.eventsStateFile",
  "integrations.hanielOrchUrl",
  "orchestrator.agentCharactersDir",
  "orchestrator.portableNodeReleasesDir",
  "orchestrator.agyCliPath",
  "orchestrator.codexCliPath",
  "orchestrator.defaultPasAgentId",
  "orchestrator.installLanguage",
  "workerDefaults.sessionIsolationLocalMcp",
]);

const NULLABLE_NUMBER_PATHS = new Set([
  "workerDefaults.codexAppServerRequestTimeoutMs",
  "workerDefaults.codexAppServerStartupTimeoutMs",
]);

export function parseRuntimeConfigSetPair(input: string): RuntimeConfigSetEntry {
  const separator = input.indexOf("=");
  if (separator <= 0) throw new Error("--set expects <path>=<value>");
  const path = input.slice(0, separator).trim();
  if (path.length === 0) throw new Error("--set expects <path>=<value>");
  return { path, value: input.slice(separator + 1) };
}

export function parseRuntimeConfigRecoveryArgs(
  argv: readonly string[],
): ParsedRuntimeConfigRecoveryArgs {
  const parsed: ParsedRuntimeConfigRecoveryArgs = {
    show: false,
    sets: [],
    importEnv: false,
    workerSeedStdin: false,
    overwrite: { publicUrl: false, atomPublicUrl: false, tailscale: false, backends: false, adminPassword: false },
  };
  const valueAfter = (index: number, name: string): string => {
    const value = argv[index + 1];
    if (value === undefined || value.trim().length === 0) throw new Error(`${name} requires a value`);
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--show") {
      parsed.show = true;
      continue;
    }
    if (arg === "--env-file") {
      parsed.envFile = valueAfter(index, "--env-file");
      index += 1;
      continue;
    }
    if (arg === "--set") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--set expects <path>=<value>");
      parsed.sets.push(parseRuntimeConfigSetPair(value));
      index += 1;
      continue;
    }
    if (arg === "--import-env") {
      parsed.importEnv = true;
      continue;
    }
    if (arg === "--worker-seed-file") {
      parsed.workerSeedFile = valueAfter(index, "--worker-seed-file");
      index += 1;
      continue;
    }
    if (arg === "--worker-seed-stdin") {
      parsed.workerSeedStdin = true;
      continue;
    }
    if (arg === "--admin-password-env-file") {
      parsed.adminPasswordEnvFile = valueAfter(index, "--admin-password-env-file");
      index += 1;
      continue;
    }
    if (arg === "--overwrite-public-url") {
      parsed.overwrite.publicUrl = true;
      continue;
    }
    if (arg === "--overwrite-atom-public-url") {
      parsed.overwrite.atomPublicUrl = true;
      continue;
    }
    if (arg === "--overwrite-tailscale") {
      parsed.overwrite.tailscale = true;
      continue;
    }
    if (arg === "--overwrite-backends") {
      parsed.overwrite.backends = true;
      continue;
    }
    if (arg === "--overwrite-admin-password") {
      parsed.overwrite.adminPassword = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg ?? ""}`);
  }
  const overwriteUsed = Object.values(parsed.overwrite).some(Boolean)
    || parsed.workerSeedFile !== undefined || parsed.workerSeedStdin || parsed.adminPasswordEnvFile !== undefined;
  if (!parsed.importEnv) {
    if (overwriteUsed) throw new Error("Import options require --import-env.");
    if (!parsed.show && parsed.sets.length === 0) {
      throw new Error("Specify --show or at least one --set.");
    }
    return parsed;
  }
  if (parsed.show || parsed.sets.length > 0) {
    throw new Error("--import-env cannot be combined with --show or --set.");
  }
  if (parsed.envFile === undefined) throw new Error("--import-env requires --env-file.");
  const sources = Number(parsed.workerSeedFile !== undefined) + Number(parsed.workerSeedStdin);
  if (sources !== 1) throw new Error("--import-env requires one of --worker-seed-file or --worker-seed-stdin.");
  return parsed;
}

function parseBooleanLiteral(path: string, value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  throw new Error(`${path} must be true or false`);
}

function parseIntegerLiteral(path: string, value: string): number {
  const normalized = value.trim();
  if (!/^-?\d+$/.test(normalized)) throw new Error(`${path} must be an integer`);
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${path} must be a safe integer`);
  return parsed;
}

function parseStringList(path: string, value: string): string[] {
  const trimmed = value.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`${path} must be a JSON array or comma-separated list`);
    }
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
      throw new Error(`${path} must be an array of strings`);
    }
    return parsed;
  }
  return trimmed.split(",").map((item) => item.trim()).filter((item) => item.length > 0);
}

function parseSharedAccounts(path: string, value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${path} must be a JSON array of [provider, nodeA, nodeB, ...] groups`);
  }
}

export function applyCentralRuntimeConfigSet(
  config: CentralRuntimeConfig,
  path: string,
  value: string,
): CentralRuntimeConfig {
  const segments = path.split(".");
  if (segments.length < 2 || segments.some((segment) => segment.length === 0)) {
    throw new Error(`Unknown runtime config path: ${path}`);
  }
  const next = structuredClone(config);
  let target: Record<string, unknown> = next as unknown as Record<string, unknown>;
  for (const segment of segments.slice(0, -1)) {
    if (!isRecord(target) || !Object.prototype.hasOwnProperty.call(target, segment)) {
      throw new Error(`Unknown runtime config path: ${path}`);
    }
    const child = target[segment];
    if (!isRecord(child)) throw new Error(`Unknown runtime config path: ${path}`);
    target = child;
  }
  const leaf = segments[segments.length - 1]!;
  if (!Object.prototype.hasOwnProperty.call(target, leaf)) {
    throw new Error(`Unknown runtime config path: ${path}`);
  }
  const current = target[leaf];
  let parsed: unknown;
  if (typeof current === "boolean") {
    parsed = parseBooleanLiteral(path, value);
  } else if (typeof current === "number") {
    parsed = parseIntegerLiteral(path, value);
  } else if (Array.isArray(current)) {
    parsed = path === "usageSummary.sharedAccounts"
      ? parseSharedAccounts(path, value)
      : parseStringList(path, value);
  } else if (current === null) {
    if (NULLABLE_NUMBER_PATHS.has(path)) {
      const trimmed = value.trim();
      parsed = trimmed === "" || trimmed === "null" ? null : parseIntegerLiteral(path, value);
    } else {
      const trimmed = value.trim();
      parsed = trimmed === "" || trimmed === "null" ? null : value;
    }
  } else if (typeof current === "string") {
    if (NULLABLE_STRING_PATHS.has(path) && (value === "" || value.trim() === "null")) {
      parsed = null;
    } else {
      parsed = value;
    }
  } else {
    throw new Error(`Runtime config value at ${path} cannot be set as a scalar`);
  }
  target[leaf] = parsed;
  try {
    return centralRuntimeConfigSchema.parse(next);
  } catch {
    throw new Error(`Invalid runtime configuration after setting ${path}`);
  }
}

export async function runRuntimeConfigRecovery(
  sql: SqlClient,
  options: ParsedRuntimeConfigRecoveryArgs,
): Promise<{ version: number; config: MaskedCentralRuntimeConfig }> {
  const current = await getCentralRuntimeConfig(sql);
  let config = current.config ?? createDefaultCentralRuntimeConfig();
  for (const entry of options.sets) {
    config = applyCentralRuntimeConfigSet(config, entry.path, entry.value);
  }
  if (options.sets.length > 0) {
    const saved = await upsertCentralRuntimeConfig(
      sql,
      config,
      current.exists ? current.version : 0,
      "cli:runtime-config-recovery",
    );
    return { version: saved.version, config: maskCentralRuntimeConfig(saved.config) };
  }
  return { version: current.version, config: maskCentralRuntimeConfig(config) };
}
