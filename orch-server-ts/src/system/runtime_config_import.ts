import { isDeepStrictEqual } from "node:util";

import { isRecord } from "@soulstream/wire-schema/json-record";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import { loadOrchServerEnvironment } from "../config.js";
import { seedWorkerConfig } from "../runtime/worker_runtime_config_routes.js";
import { DefaultExecutionNodeSettings } from "../settings/default_execution_node_settings.js";
import { InstallationSettings } from "../settings/installation_settings.js";
import type { RuntimeConfigImportOverwrite } from "./runtime_config_recovery.js";
import {
  extractCentralRuntimeSeedFromEnv,
  mergeCentralRuntimeConfigIntoOrchConfig,
} from "./runtime_config_resolver.js";
import {
  centralRuntimeConfigSchema,
  nodeRuntimeConfigSchema,
  runtimeConfigPatchSchema,
  type CentralRuntimeConfig,
} from "./runtime_config_schema.js";
import {
  getCentralRuntimeConfig,
  getNodeRuntimeConfigs,
  seedCentralRuntimeConfigIfAbsent,
  upsertCentralRuntimeConfig,
  upsertNodeRuntimeConfig,
} from "./runtime_config_store.js";

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export type RuntimeConfigImportInput = {
  env: Record<string, string | undefined>;
  workerSeed: unknown;
  adminPassword?: string;
  overwrite: RuntimeConfigImportOverwrite;
};

export type RuntimeConfigImportResult = {
  centralSeeded: boolean;
  workerDefaultsFilled: boolean;
  nodeSeeded: boolean;
  updatedCentral: boolean;
  updatedBackends: boolean;
  conflictKeys: string[];
};

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validationPaths(error: { issues: { path: PropertyKey[] }[] }): string {
  return error.issues.map((issue) => issue.path.map(String).join(".") || "(root)").join(", ");
}

function validateWorkerSeed(input: unknown): {
  nodeId: string;
  body: Record<string, unknown>;
  soulstreamBackends: unknown;
} {
  if (!isRecord(input)) throw new Error("Worker seed payload is invalid: expected a JSON object.");
  const nodeId = nonEmpty(input.nodeId);
  if (nodeId === undefined) throw new Error("Worker seed payload is invalid: nodeId is required.");
  const patch: Record<string, unknown> = {};
  if (input.workerDefaults !== undefined) patch.workerDefaults = input.workerDefaults;
  if (input.atom !== undefined) patch.atom = input.atom;
  if (input.integrations !== undefined) patch.integrations = input.integrations;
  const parsedPatch = runtimeConfigPatchSchema.safeParse(patch);
  if (!parsedPatch.success) {
    throw new Error(`Worker seed payload is invalid: ${validationPaths(parsedPatch.error)}`);
  }
  let nodeConfig: unknown = input.nodeConfig;
  if (nodeConfig !== undefined) {
    if (!isRecord(nodeConfig)) throw new Error("Worker seed payload is invalid: nodeConfig must be an object.");
    const withoutOverrides = structuredClone(nodeConfig);
    delete withoutOverrides.overrides;
    const parsedNode = nodeRuntimeConfigSchema.partial().strict().safeParse(withoutOverrides);
    if (!parsedNode.success) {
      throw new Error(`Worker seed payload is invalid: ${validationPaths(parsedNode.error)}`);
    }
    nodeConfig = nodeConfig;
  }
  const soulstreamBackends = isRecord(nodeConfig) ? nodeConfig.soulstreamBackends : undefined;
  return {
    nodeId,
    body: {
      workerDefaults: input.workerDefaults,
      atom: input.atom,
      integrations: input.integrations,
      nodeConfig,
    },
    soulstreamBackends,
  };
}

function validateSkillNodeId(name: string, value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!UUID_RE.test(trimmed)) throw new Error(`${name} must be a UUID.`);
  return trimmed;
}

function validateTimezone(value: string | undefined): void {
  if (value === undefined || value.trim().length === 0) return;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
  } catch {
    throw new Error("Invalid SYSTEM_TIMEZONE install input");
  }
}

function applyCentralOverwrites(
  base: CentralRuntimeConfig,
  seed: CentralRuntimeConfig,
  overwrite: RuntimeConfigImportOverwrite,
  adminPassword: string | undefined,
): CentralRuntimeConfig {
  const next = structuredClone(base);
  if (overwrite.publicUrl) {
    next.authBoundary.soulstreamPublicUrl = seed.authBoundary.soulstreamPublicUrl;
    next.authBoundary.corsAllowedOrigins = [...seed.authBoundary.corsAllowedOrigins];
  }
  if (overwrite.atomPublicUrl) {
    next.atom.publicUrl = seed.atom.publicUrl;
  }
  if (overwrite.tailscale) {
    next.authBoundary.tailscaleAuthEnabled = seed.authBoundary.tailscaleAuthEnabled;
    next.authBoundary.tailscaleAllowedLogin = seed.authBoundary.tailscaleAllowedLogin;
    next.authBoundary.soulstreamPublicUrl = seed.authBoundary.soulstreamPublicUrl;
    next.authBoundary.corsAllowedOrigins = [...seed.authBoundary.corsAllowedOrigins];
    next.atom.publicUrl = seed.atom.publicUrl;
  }
  if (overwrite.adminPassword && adminPassword !== undefined) {
    next.authBoundary.dashboardAdminPassword = adminPassword;
  }
  return next;
}

export async function runRuntimeConfigImport(
  sql: SqlClient,
  input: RuntimeConfigImportInput,
): Promise<RuntimeConfigImportResult> {
  const orchEnv = loadOrchServerEnvironment(input.env, { deferNonBootstrapValidation: true });
  const seedCentral = extractCentralRuntimeSeedFromEnv(orchEnv);
  const worker = validateWorkerSeed(input.workerSeed);
  const overwritePassword = input.overwrite.adminPassword
    ? (input.adminPassword ?? orchEnv.dashboard_admin_password)
    : undefined;
  if (input.overwrite.adminPassword && (overwritePassword === undefined || overwritePassword.trim().length === 0)) {
    throw new Error("DASHBOARD_ADMIN_PASSWORD must be configured in the admin password env file before enabling password login.");
  }
  if (input.overwrite.backends) {
    if (!Array.isArray(worker.soulstreamBackends) || worker.soulstreamBackends.length === 0) {
      throw new Error("SOULSTREAM_BACKENDS must be configured in the worker env file when overwriting backends.");
    }
  }
  const installNodeId = nonEmpty(orchEnv.default_execution_node_id);
  if (installNodeId === undefined) throw new Error("DEFAULT_EXECUTION_NODE_ID must be configured for the default execution node setting.");
  const skillCatalogNodeId = validateSkillNodeId("SKILL_CATALOG_NODE_ID", orchEnv.skill_catalog_node_id);
  const domainCatalogNodeId = validateSkillNodeId("DOMAIN_CATALOG_NODE_ID", orchEnv.domain_catalog_node_id);
  validateTimezone(orchEnv.system_timezone);

  const freshSeed = structuredClone(seedCentral);
  if (input.overwrite.adminPassword && overwritePassword !== undefined) {
    freshSeed.authBoundary.dashboardAdminPassword = overwritePassword;
  }
  centralRuntimeConfigSchema.parse(freshSeed);

  const initial = await getCentralRuntimeConfig(sql);
  const planned = initial.config === null
    ? freshSeed
    : applyCentralOverwrites(initial.config, seedCentral, input.overwrite, overwritePassword);
  mergeCentralRuntimeConfigIntoOrchConfig(orchEnv, planned);

  const seeded = await seedCentralRuntimeConfigIfAbsent(sql, freshSeed, "system:env-seed");
  const workerResult = await seedWorkerConfig(sql, worker.body, worker.nodeId);

  let updatedCentral = false;
  if (!seeded.seeded) {
    const current = await getCentralRuntimeConfig(sql);
    if (current.config === null) throw new Error("Central runtime config is unavailable after import.");
    const next = applyCentralOverwrites(current.config, seedCentral, input.overwrite, overwritePassword);
    if (!isDeepStrictEqual(next, current.config)) {
      await upsertCentralRuntimeConfig(sql, next, current.version, "cli:runtime-config-recovery");
      updatedCentral = true;
    }
  }

  let updatedBackends = false;
  if (input.overwrite.backends) {
    const target = worker.soulstreamBackends as string[];
    const nodes = await getNodeRuntimeConfigs(sql);
    const existing = nodes.nodes[worker.nodeId];
    if (existing === undefined) throw new Error("Worker runtime config was not seeded for the imported node.");
    if (!isDeepStrictEqual(existing.soulstreamBackends, target)) {
      await upsertNodeRuntimeConfig(
        sql,
        worker.nodeId,
        { ...existing, soulstreamBackends: target },
        nodes.version,
        "cli:runtime-config-recovery",
      );
      updatedBackends = true;
    }
  }

  const warnings: string[] = [];
  const sqlProvider = async () => sql;
  const warn = (message: string) => { warnings.push(message); };
  const executionNode = new DefaultExecutionNodeSettings(sqlProvider, warn, installNodeId);
  const installation = new InstallationSettings(
    sqlProvider,
    warn,
    { skillCatalogNodeId, domainCatalogNodeId },
    orchEnv.system_timezone,
  );
  try {
    await executionNode.start();
    await installation.start();
  } finally {
    installation.close();
    executionNode.close();
  }
  if (warnings.length > 0) {
    throw new Error(`Installation settings could not be saved: ${warnings.join("; ")}`);
  }

  return {
    centralSeeded: seeded.seeded,
    workerDefaultsFilled: workerResult.fill.updated,
    nodeSeeded: workerResult.nodeSeeded,
    updatedCentral,
    updatedBackends,
    conflictKeys: workerResult.conflictKeys,
  };
}
