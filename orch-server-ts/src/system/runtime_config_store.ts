import { ZodError } from "zod";
import type { RuntimeConfigIssue } from "./runtime_config_issue.js";
import { isRecord } from "@soulstream/wire-schema/json-record";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import {
  normalizeStoredCentralRuntimeConfig,
  normalizeStoredNodeRuntimeConfig,
} from "./runtime_config_resolver.js";
import {
  CENTRAL_RUNTIME_CONFIG_KEY,
  NODE_RUNTIME_CONFIGS_KEY,
  centralRuntimeConfigSchema,
  createDefaultCentralRuntimeConfig,
  createDefaultNodeRuntimeConfig,
  nodeRuntimeConfigSchema,
  overridePaths,
  runtimeConfigPatchSchema,
  type CentralRuntimeConfig,
  type NodeRuntimeConfig,
  type NodeRuntimeConfigsDocument,
  type RuntimeConfigPatch,
} from "./runtime_config_schema.js";

const MAX_CAS_ATTEMPTS = 3;
const ENV_SEED_UPDATED_BY = "system:env-seed";
const WORKER_SEED_PHASE_UPDATED_BY = "system:worker-env-seed";
export const GLOBAL_INTEGRATION_SECRET_KEYS = ["llmOpenaiApiKey", "llmAnthropicApiKey", "codexApiKey"] as const;
const NODE_LOCAL_WORKER_DEFAULT_KEYS = new Set(["sessionIsolationTestDatabaseUrl"]);

export class RuntimeConfigError extends Error {
  constructor(
    readonly statusCode: 404 | 409 | 422 | 503,
    readonly code: string,
    message: string,
    readonly issues?: RuntimeConfigIssue[],
  ) {
    super(message);
    this.name = "RuntimeConfigError";
  }
}

export type CentralRuntimeConfigReadResult = {
  exists: boolean;
  version: number;
  config: CentralRuntimeConfig | null;
};

export type CentralRuntimeConfigWriteResult = {
  version: number;
  config: CentralRuntimeConfig;
};

export type CentralRuntimeConfigValidator = (
  config: CentralRuntimeConfig,
) => void | Promise<void>;

export type NodeRuntimeConfigsReadResult = {
  version: number;
  nodes: NodeRuntimeConfigsDocument["nodes"];
};

export type NodeRuntimeConfigWriteResult = {
  version: number;
  config: NodeRuntimeConfig;
};

export type SeedResult = { seeded: boolean };
export type FillResult = { updated: boolean; version: number };

function invalid(message: string): RuntimeConfigError {
  return new RuntimeConfigError(422, "RUNTIME_CONFIG_INVALID", message);
}

export function runtimeConfigUnavailable(): RuntimeConfigError {
  return new RuntimeConfigError(
    503,
    "RUNTIME_CONFIG_UNAVAILABLE",
    "Runtime configuration is unavailable. Check the central database settings.",
  );
}

function conflict(message = "Runtime configuration changed. Reload before saving."): RuntimeConfigError {
  return new RuntimeConfigError(409, "RUNTIME_CONFIG_CONFLICT", message);
}

function mergeDefined(base: unknown, input: unknown): unknown {
  if (input === undefined) return structuredClone(base);
  if (isRecord(base) && isRecord(input)) {
    const result: Record<string, unknown> = structuredClone(base);
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined) continue;
      result[key] = key in result ? mergeDefined(result[key], value) : structuredClone(value);
    }
    return result;
  }
  return structuredClone(input);
}

function validateInput<T>(schema: { parse(value: unknown): T }, value: unknown, label: string): T {
  try {
    return schema.parse(value);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    throw new RuntimeConfigError(422, "RUNTIME_CONFIG_INVALID", `${label} is invalid`,
      error.issues.map(issue => ({ field: issue.path.join("."), code: "format" })));
  }
}

function parseStoredCentral(value: unknown): CentralRuntimeConfig {
  try {
    const defaults = createDefaultCentralRuntimeConfig();
    const normalized = normalizeStoredCentralRuntimeConfig(value, defaults);
    const merged = mergeDefined(defaults, normalized);
    return centralRuntimeConfigSchema.parse(merged);
  } catch {
    throw runtimeConfigUnavailable();
  }
}

function parseStoredNodeDocument(value: unknown): NodeRuntimeConfigsDocument {
  try {
    const nodeValues = isRecord(value) && isRecord(value.nodes) ? value.nodes : null;
    if (nodeValues === null) throw new Error("nodes missing");
    const nodes: Record<string, NodeRuntimeConfig> = {};
    for (const [nodeId, nodeValue] of Object.entries(nodeValues)) {
      if (nodeId.trim().length === 0) throw new Error("node id empty");
      const normalized = normalizeStoredNodeRuntimeConfig(nodeValue);
      const merged = mergeDefined(createDefaultNodeRuntimeConfig(), normalized);
      nodes[nodeId] = nodeRuntimeConfigSchema.parse(merged);
    }
    return { nodes };
  } catch {
    throw runtimeConfigUnavailable();
  }
}

function validateCentralInput(input: unknown, base: CentralRuntimeConfig): CentralRuntimeConfig {
  const merged = mergeDefined(base, input ?? {});
  return validateInput(centralRuntimeConfigSchema, merged, "Central runtime config");
}

function validateNodeInput(input: unknown, base: NodeRuntimeConfig, unsetOverrides: unknown = []): NodeRuntimeConfig {
  if (!Array.isArray(unsetOverrides) || unsetOverrides.some(path => !overridePaths.has(path))) {
    throw invalid("Invalid unsetOverrides");
  }
  const merged = mergeDefined(base, input ?? {});
  const overrides = isRecord(merged) ? merged.overrides : undefined;
  if (isRecord(overrides)) {
    for (const path of unsetOverrides) {
      const [group, key] = path.split(".");
      if (!key) delete overrides[group];
      else if (isRecord(overrides.workerDefaults)) delete overrides.workerDefaults[key];
    }
  }
  return validateInput(nodeRuntimeConfigSchema, merged, "Node runtime config");
}

function validatePatch(input: unknown): RuntimeConfigPatch {
  return validateInput(runtimeConfigPatchSchema, input ?? {}, "Runtime config patch");
}

function assertExpectedVersion(expectedVersion: number, allowZero: boolean): void {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < (allowZero ? 0 : 1)) {
    throw invalid(
      allowZero
        ? "expectedVersion must be a non-negative integer"
        : "expectedVersion must be a positive integer",
    );
  }
}

function assertUpdatedBy(updatedBy: string): void {
  if (typeof updatedBy !== "string" || updatedBy.trim().length === 0) {
    throw invalid("updatedBy is required");
  }
}

function normalizeNodeId(nodeId: string): string {
  if (typeof nodeId !== "string" || nodeId.trim().length === 0 || /\s/.test(nodeId.trim())) {
    throw invalid("nodeId is required");
  }
  return nodeId.trim();
}

async function readSettingRow(
  sql: SqlClient,
  key: string,
): Promise<{ value: unknown; version: number; updatedBy: string } | null> {
  let rows: Array<{ value: unknown; version: unknown; updated_by: unknown }>;
  try {
    rows = await sql<{ value: unknown; version: unknown; updated_by: unknown }[]>`
      SELECT value, version, updated_by FROM system_settings WHERE setting_key = ${key}
    `;
  } catch {
    throw runtimeConfigUnavailable();
  }
  const row = rows[0];
  if (!row) return null;
  const version = Number(row.version);
  if (!Number.isSafeInteger(version) || version < 1) throw runtimeConfigUnavailable();
  return {
    value: row.value,
    version,
    updatedBy: typeof row.updated_by === "string" ? row.updated_by : "",
  };
}

async function insertSettingRow(
  sql: SqlClient,
  key: string,
  value: unknown,
  updatedBy: string,
): Promise<{ value: unknown; version: number } | null> {
  let rows: Array<{ value: unknown; version: unknown }>;
  try {
    rows = await sql<{ value: unknown; version: unknown }[]>`
      INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
      VALUES (${key}, ${sql.json(value as never)}, 1, NOW(), ${updatedBy})
      ON CONFLICT (setting_key) DO NOTHING
      RETURNING value, version
    `;
  } catch {
    throw runtimeConfigUnavailable();
  }
  const row = rows[0];
  if (!row) return null;
  return { value: row.value, version: Number(row.version) };
}

async function updateSettingRow(
  sql: SqlClient,
  key: string,
  value: unknown,
  expectedVersion: number,
  updatedBy: string,
): Promise<{ value: unknown; version: number } | null> {
  let rows: Array<{ value: unknown; version: unknown }>;
  try {
    rows = await sql<{ value: unknown; version: unknown }[]>`
      UPDATE system_settings
      SET value = ${sql.json(value as never)}, version = version + 1, updated_at = NOW(), updated_by = ${updatedBy}
      WHERE setting_key = ${key} AND version = ${expectedVersion}
      RETURNING value, version
    `;
  } catch {
    throw runtimeConfigUnavailable();
  }
  const row = rows[0];
  if (!row) return null;
  return { value: row.value, version: Number(row.version) };
}

export async function getCentralRuntimeConfig(
  sql: SqlClient,
): Promise<CentralRuntimeConfigReadResult> {
  const row = await readSettingRow(sql, CENTRAL_RUNTIME_CONFIG_KEY);
  if (!row) return { exists: false, version: 0, config: null };
  return { exists: true, version: row.version, config: parseStoredCentral(row.value) };
}

export async function upsertCentralRuntimeConfig(
  sql: SqlClient,
  input: unknown,
  expectedVersion: number,
  updatedBy: string,
  validateConfig?: CentralRuntimeConfigValidator,
): Promise<CentralRuntimeConfigWriteResult> {
  assertExpectedVersion(expectedVersion, true);
  assertUpdatedBy(updatedBy);
  if (expectedVersion === 0) {
    const config = validateCentralInput(input, createDefaultCentralRuntimeConfig());
    if (validateConfig) {
      const existing = await readSettingRow(sql, CENTRAL_RUNTIME_CONFIG_KEY);
      if (existing) throw conflict("Central runtime config already exists. Reload before saving.");
      await validateConfig(config);
    }
    const inserted = await insertSettingRow(sql, CENTRAL_RUNTIME_CONFIG_KEY, config, updatedBy);
    if (!inserted) throw conflict("Central runtime config already exists. Reload before saving.");
    return { version: inserted.version, config };
  }
  const row = await readSettingRow(sql, CENTRAL_RUNTIME_CONFIG_KEY);
  if (!row) throw conflict("Central runtime config does not exist. Reload before saving.");
  if (row.version !== expectedVersion) throw conflict();
  const config = validateCentralInput(input, parseStoredCentral(row.value));
  if (validateConfig) await validateConfig(config);
  const updated = await updateSettingRow(
    sql,
    CENTRAL_RUNTIME_CONFIG_KEY,
    config,
    expectedVersion,
    updatedBy,
  );
  if (!updated) throw conflict();
  return { version: updated.version, config };
}

export async function seedCentralRuntimeConfigIfAbsent(
  sql: SqlClient,
  seedConfig: CentralRuntimeConfig,
  updatedBy: string,
): Promise<SeedResult> {
  assertUpdatedBy(updatedBy);
  const config = validateCentralInput(seedConfig, createDefaultCentralRuntimeConfig());
  const inserted = await insertSettingRow(sql, CENTRAL_RUNTIME_CONFIG_KEY, config, updatedBy);
  return { seeded: inserted !== null };
}

function isUnsetOrDefault(current: unknown, defaultValue: unknown): boolean {
  if (current === null || current === undefined) return true;
  if (typeof current === "string") {
    return current.trim().length === 0 || current === defaultValue;
  }
  if (Array.isArray(current)) {
    return current.length === 0
      || (Array.isArray(defaultValue) && JSON.stringify(current) === JSON.stringify(defaultValue));
  }
  return current === defaultValue;
}

function applyWorkerDefaultsPatch(
  current: CentralRuntimeConfig,
  patch: RuntimeConfigPatch,
  globalSecretsOnly: boolean,
): CentralRuntimeConfig {
  const defaults = createDefaultCentralRuntimeConfig();
  const next = structuredClone(current);
  for (const group of ["atom", "integrations", "workerDefaults"] as const) {
    if (globalSecretsOnly && group !== "integrations") continue;
    const provided = patch[group];
    if (provided === undefined) continue;
    const defaultGroup = defaults[group] as Record<string, unknown>;
    const target = next[group] as Record<string, unknown>;
    for (const [key, value] of Object.entries(provided)) {
      if (value === undefined || !(key in target)) continue;
      if (globalSecretsOnly && !(GLOBAL_INTEGRATION_SECRET_KEYS as readonly string[]).includes(key)) continue;
      if (group === "workerDefaults" && NODE_LOCAL_WORKER_DEFAULT_KEYS.has(key)) continue;
      if (isUnsetOrDefault(target[key], defaultGroup[key])) {
        target[key] = structuredClone(value);
      }
    }
  }
  return centralRuntimeConfigSchema.parse(next);
}

export async function fillUnsetCentralWorkerDefaults(
  sql: SqlClient,
  partial: unknown,
  updatedBy: string,
): Promise<FillResult> {
  assertUpdatedBy(updatedBy);
  const patch = validatePatch(partial);
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const row = await readSettingRow(sql, CENTRAL_RUNTIME_CONFIG_KEY);
    if (!row) return { updated: false, version: 0 };
    const isEnvSeed = row.updatedBy === ENV_SEED_UPDATED_BY;
    const isWorkerSeed = row.updatedBy === WORKER_SEED_PHASE_UPDATED_BY;
    if (!isEnvSeed && !isWorkerSeed) {
      return { updated: false, version: row.version };
    }
    const current = parseStoredCentral(row.value);
    const next = applyWorkerDefaultsPatch(current, patch, !isEnvSeed);
    if (JSON.stringify(next) === JSON.stringify(current)) {
      if (!isEnvSeed) return { updated: false, version: row.version };
      const marked = await updateSettingRow(
        sql,
        CENTRAL_RUNTIME_CONFIG_KEY,
        current,
        row.version,
        WORKER_SEED_PHASE_UPDATED_BY,
      );
      if (marked) return { updated: false, version: marked.version };
      continue;
    }
    const updated = await updateSettingRow(
      sql,
      CENTRAL_RUNTIME_CONFIG_KEY,
      next,
      row.version,
      WORKER_SEED_PHASE_UPDATED_BY,
    );
    if (updated) return { updated: true, version: updated.version };
  }
  throw conflict();
}

export async function getNodeRuntimeConfigs(
  sql: SqlClient,
): Promise<NodeRuntimeConfigsReadResult> {
  const row = await readSettingRow(sql, NODE_RUNTIME_CONFIGS_KEY);
  if (!row) return { version: 0, nodes: {} };
  const document = parseStoredNodeDocument(row.value);
  return { version: row.version, nodes: document.nodes };
}

export async function upsertNodeRuntimeConfig(
  sql: SqlClient,
  nodeId: string,
  input: unknown,
  expectedVersion: number,
  updatedBy: string,
  unsetOverrides?: unknown,
): Promise<NodeRuntimeConfigWriteResult> {
  const id = normalizeNodeId(nodeId);
  assertExpectedVersion(expectedVersion, true);
  assertUpdatedBy(updatedBy);
  if (expectedVersion === 0) {
    const config = validateNodeInput(input, createDefaultNodeRuntimeConfig(), unsetOverrides);
    const inserted = await insertSettingRow(
      sql,
      NODE_RUNTIME_CONFIGS_KEY,
      { nodes: { [id]: config } },
      updatedBy,
    );
    if (!inserted) throw conflict("Node runtime configs already exist. Reload before saving.");
    return { version: inserted.version, config };
  }
  const row = await readSettingRow(sql, NODE_RUNTIME_CONFIGS_KEY);
  if (!row) throw conflict("Node runtime configs do not exist. Reload before saving.");
  const current = parseStoredNodeDocument(row.value);
  const base = current.nodes[id];
  const config = validateNodeInput(input, base ?? createDefaultNodeRuntimeConfig(), unsetOverrides);
  const next = { nodes: { ...current.nodes, [id]: config } };
  const updated = await updateSettingRow(
    sql,
    NODE_RUNTIME_CONFIGS_KEY,
    next,
    expectedVersion,
    updatedBy,
  );
  if (!updated) throw conflict();
  return { version: updated.version, config };
}

export async function deleteNodeRuntimeConfig(
  sql: SqlClient,
  nodeId: string,
  expectedVersion: number,
  updatedBy: string,
): Promise<{ version: number }> {
  const id = normalizeNodeId(nodeId);
  assertExpectedVersion(expectedVersion, false);
  assertUpdatedBy(updatedBy);
  const row = await readSettingRow(sql, NODE_RUNTIME_CONFIGS_KEY);
  if (!row || row.version !== expectedVersion) throw conflict();
  const current = parseStoredNodeDocument(row.value);
  if (!(id in current.nodes)) {
    throw new RuntimeConfigError(
      404,
      "RUNTIME_CONFIG_NODE_NOT_FOUND",
      "Node runtime config was not found.",
    );
  }
  const nodes = { ...current.nodes };
  delete nodes[id];
  const updated = await updateSettingRow(
    sql,
    NODE_RUNTIME_CONFIGS_KEY,
    { nodes },
    expectedVersion,
    updatedBy,
  );
  if (!updated) throw conflict();
  return { version: updated.version };
}

export async function seedNodeRuntimeConfigIfAbsent(
  sql: SqlClient,
  nodeId: string,
  nodeConfig: unknown,
  updatedBy: string,
): Promise<SeedResult> {
  const id = normalizeNodeId(nodeId);
  assertUpdatedBy(updatedBy);
  const config = validateNodeInput(nodeConfig, createDefaultNodeRuntimeConfig());
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const row = await readSettingRow(sql, NODE_RUNTIME_CONFIGS_KEY);
    if (!row) {
      const inserted = await insertSettingRow(
        sql,
        NODE_RUNTIME_CONFIGS_KEY,
        { nodes: { [id]: config } },
        updatedBy,
      );
      if (inserted) return { seeded: true };
      continue;
    }
    const current = parseStoredNodeDocument(row.value);
    if (id in current.nodes) return { seeded: false };
    const updated = await updateSettingRow(
      sql,
      NODE_RUNTIME_CONFIGS_KEY,
      { nodes: { ...current.nodes, [id]: config } },
      row.version,
      updatedBy,
    );
    if (updated) return { seeded: true };
  }
  throw conflict();
}
