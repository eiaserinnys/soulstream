import { RuntimeConfigRuleError } from "./runtime_config_issue.js";
import { isAbsolute } from "node:path";

import { isRecord } from "@soulstream/wire-schema/json-record";

import type { OrchServerEnvironmentConfig } from "../config.js";
import type {
  UsageSummaryProviderName,
  UsageSummarySharedAccountGroup,
} from "../usage/usage_summary_service.js";
import {
  SESSION_ISOLATION_MODES,
  SOULSTREAM_BACKENDS,
  WORKER_LOG_LEVELS,
  WORKTREE_CREATE_TIMEOUT_MS_MAX,
  centralRuntimeConfigSchema,
  createDefaultCentralRuntimeConfig,
  createDefaultNodeRuntimeConfig,
  type CentralRuntimeConfig,
  type NodeRuntimeConfig,
  type NodeRuntimeConfigsDocument,
  type WorkerDefaults,
} from "./runtime_config_schema.js";

const MCP_EXTERNAL_INGRESS_PATH_PATTERN = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)$/;
const MCP_EXTERNAL_INGRESS_SOURCE_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

export type ResolvedWorkerRuntimeConfig = {
  nodeId: string;
  atom: CentralRuntimeConfig["atom"];
  authBoundary: { jwtSecret: string };
  integrations: CentralRuntimeConfig["integrations"] & { opencodeGoApiKey: string };
  workerDefaults: WorkerDefaults;
  node: NodeRuntimeConfig;
};

export type ResolveWorkerRuntimeConfigInput = {
  centralConfig: CentralRuntimeConfig;
  nodeConfigs: NodeRuntimeConfigsDocument;
  nodeId: string;
  opencodeGoApiKey: string;
};

function nonEmptyPathOrNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractCentralRuntimeSeedFromEnv(
  env: OrchServerEnvironmentConfig,
): CentralRuntimeConfig {
  const defaults = createDefaultCentralRuntimeConfig();
  return centralRuntimeConfigSchema.parse({
    atom: {
      enabled: env.atom_enabled ?? defaults.atom.enabled,
      serverUrl: env.atom_server_url ?? defaults.atom.serverUrl,
      publicUrl: env.atom_public_url ?? null,
      rootNodeId: env.atom_root_node_id ?? null,
      ruleRootIds: [...defaults.atom.ruleRootIds],
    },
    authBoundary: {
      allowedEmail: env.allowed_email ?? "",
      corsAllowedOrigins: [...(env.cors_allowed_origins ?? [])],
      soulstreamPublicUrl: env.soulstream_public_url ?? "",
      legacyServiceAccess: env.legacy_service_access === "on" ? "on" : "off",
      jwtSecret: env.jwt_secret ?? "",
      systemBearerToken: env.system_bearer_token ?? "",
      dashboardAdminPassword: env.dashboard_admin_password ?? "",
      tailscaleAuthEnabled: env.tailscale_auth_enabled === true,
      tailscaleAllowedLogin: env.tailscale_allowed_login ?? "",
    },
    externalIngress: {
      enabled: env.mcp_external_ingress_enabled ?? false,
      path: env.mcp_external_ingress_path ?? "",
      source: env.mcp_external_ingress_source ?? "",
      displayName: env.mcp_external_ingress_display_name ?? "",
      bearerToken: env.mcp_external_ingress_bearer_token ?? "",
      nodeName: env.node_name,
      mcpAllowedHosts: env.mcp_allowed_hosts === undefined
        ? [...defaults.externalIngress.mcpAllowedHosts]
        : [...env.mcp_allowed_hosts],
      eventsStateFile: nonEmptyPathOrNull(env.mcp_external_events_state_file),
    },
    claudeOauth: {
      clientId: env.claude_oauth_client_id ?? "",
      callbackUrl: env.claude_oauth_callback_url ?? "",
    },
    integrations: {
      ...defaults.integrations,
      typesafeApiKey: env.typesafe_api_key ?? "",
      turnSummaryOpenaiKey: env.turn_summary_openai_key ?? "",
    },
    usageSummary: {
      pollIntervalSeconds: env.usage_summary_poll_interval_seconds ?? defaults.usageSummary.pollIntervalSeconds,
      sharedAccounts: (env.usage_summary_shared_accounts ?? []).map((group) => [
        group.provider,
        ...group.nodeIds,
      ]),
    },
    orchestrator: {
      dashboardDir: env.dashboard_dir ?? "",
      agentCharactersDir: nonEmptyPathOrNull(env.agent_characters_dir),
      portableNodeReleasesDir: nonEmptyPathOrNull(env.portable_node_releases_dir),
      agyCliPath: nonEmptyPathOrNull(env.antigravity_cli_path),
      codexCliPath: nonEmptyPathOrNull(env.codex_cli_path),
      defaultPasAgentId: env.default_pas_agent_id ?? null,
      persistentSessionBootstrap: env.persistent_session_bootstrap ?? false,
      installLanguage: env.install_language ?? null,
      soulRunnerProcessEnabled: env.soul_runner_process_enabled ?? false,
      soulRunnerLeaseTimeoutMs:
        env.soul_runner_lease_timeout_ms ?? defaults.orchestrator.soulRunnerLeaseTimeoutMs,
    },
    workerDefaults: defaults.workerDefaults,
  });
}

function normalizePublicOrigin(value: string): string {
  if (value.trim().length === 0) throw new RuntimeConfigRuleError({ field: "authBoundary.soulstreamPublicUrl", code: "required" }, "SOULSTREAM_PUBLIC_URL must be set");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new RuntimeConfigRuleError({ field: "authBoundary.soulstreamPublicUrl", code: "format" }, "SOULSTREAM_PUBLIC_URL must be an absolute HTTP origin");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash) {
    throw new RuntimeConfigRuleError({ field: "authBoundary.soulstreamPublicUrl", code: "format" }, "SOULSTREAM_PUBLIC_URL must be an absolute HTTP origin");
  }
  return url.origin;
}

export function mergeCentralRuntimeConfigIntoOrchConfig(
  bootstrapEnv: OrchServerEnvironmentConfig,
  dbConfig: CentralRuntimeConfig,
): OrchServerEnvironmentConfig {
  const db = centralRuntimeConfigSchema.parse(dbConfig);
  const environment = bootstrapEnv.environment;
  const isProduction = environment.toLowerCase() === "production";
  const authBearerToken = bootstrapEnv.auth_bearer_token;
  if (isProduction && authBearerToken.trim().length === 0) {
    throw new Error("AUTH_BEARER_TOKEN must be set in production");
  }

  const soulstreamPublicUrl = normalizePublicOrigin(db.authBoundary.soulstreamPublicUrl);
  const corsAllowedOrigins = [...db.authBoundary.corsAllowedOrigins];
  if (isProduction && corsAllowedOrigins.length === 0) {
    throw new RuntimeConfigRuleError({ field: "authBoundary.corsAllowedOrigins", code: "required" }, "CORS_ALLOWED_ORIGINS must be set in production");
  }
  const legacyServiceAccess = db.authBoundary.legacyServiceAccess;
  if (legacyServiceAccess !== "on" && legacyServiceAccess !== "off") {
    throw new RuntimeConfigRuleError({ field: "authBoundary.legacyServiceAccess", code: "format" }, "LEGACY_SERVICE_ACCESS must be on or off");
  }

  const systemBearerToken = db.authBoundary.systemBearerToken.trim();
  if (systemBearerToken && systemBearerToken === authBearerToken.trim()) {
    throw new RuntimeConfigRuleError({ field: "authBoundary.systemBearerToken", code: "different" }, "SYSTEM_BEARER_TOKEN must differ from AUTH_BEARER_TOKEN");
  }
  const jwtSecret = db.authBoundary.jwtSecret;
  const dashboardAdminPassword = db.authBoundary.dashboardAdminPassword;
  const tailscaleAuthEnabled = db.authBoundary.tailscaleAuthEnabled;
  const tailscaleLogin = db.authBoundary.tailscaleAllowedLogin.trim().toLowerCase();
  if (tailscaleAuthEnabled && (!tailscaleLogin || /\s/.test(tailscaleLogin))) {
    throw new RuntimeConfigRuleError({ field: "authBoundary.tailscaleAllowedLogin", code: "format" }, "TAILSCALE_ALLOWED_LOGIN must be a non-empty login without whitespace");
  }
  if (tailscaleAuthEnabled && !["127.0.0.1", "::1", "localhost"].includes(bootstrapEnv.host)) {
    throw new RuntimeConfigRuleError({ field: "authBoundary.tailscaleAuthEnabled", code: "loopback" }, "HOST must be loopback in Tailscale mode");
  }
  if (dashboardAdminPassword.length > 0 && jwtSecret.trim().length === 0) {
    throw new RuntimeConfigRuleError({ field: "authBoundary.jwtSecret", code: "required", relatedField: "authBoundary.dashboardAdminPassword" }, "JWT_SECRET must be set when DASHBOARD_ADMIN_PASSWORD enables password login");
  }

  const dbIngress = db.externalIngress;
  const ingressEnabled = dbIngress.enabled;
  const ingressPath = dbIngress.path;
  const ingressSource = dbIngress.source;
  const ingressDisplayName = dbIngress.displayName;
  const ingressBearerToken = dbIngress.bearerToken;
  const ingressNodeName = dbIngress.nodeName;
  const ingressEventsStateFile = dbIngress.eventsStateFile;
  const mcpAllowedHosts = [...dbIngress.mcpAllowedHosts];
  const hasEventsStateFile = ingressEventsStateFile !== null && ingressEventsStateFile.length > 0;
  if (hasEventsStateFile && !isAbsolute(ingressEventsStateFile)) {
    throw new RuntimeConfigRuleError({ field: "externalIngress.eventsStateFile", code: "absolute" }, "MCP_EXTERNAL_EVENTS_STATE_FILE must be absolute");
  }
  if (ingressPath.length > 0 && !MCP_EXTERNAL_INGRESS_PATH_PATTERN.test(ingressPath)) {
    throw new RuntimeConfigRuleError({ field: "externalIngress.path", code: "format" }, "MCP_EXTERNAL_INGRESS_PATH must be a normalized absolute HTTP path");
  }
  if (ingressSource.length > 0 && !MCP_EXTERNAL_INGRESS_SOURCE_PATTERN.test(ingressSource)) {
    throw new RuntimeConfigRuleError({ field: "externalIngress.source", code: "format" }, "MCP_EXTERNAL_INGRESS_SOURCE must be a lowercase source ID");
  }
  if (ingressDisplayName.trim().length > 120) {
    throw new RuntimeConfigRuleError({ field: "externalIngress.displayName", code: "tooLong" }, "MCP_EXTERNAL_INGRESS_DISPLAY_NAME must be at most 120 characters");
  }
  if (hasEventsStateFile && !ingressEnabled) {
    throw new RuntimeConfigRuleError({ field: "externalIngress.enabled", code: "required", relatedField: "externalIngress.eventsStateFile" }, "MCP_EXTERNAL_INGRESS_ENABLED must be true when MCP_EXTERNAL_EVENTS_STATE_FILE is set");
  }
  if (ingressEnabled) {
    if (ingressNodeName === null || ingressNodeName.trim().length === 0) {
      throw new RuntimeConfigRuleError({ field: "externalIngress.nodeName", code: "required", relatedField: "externalIngress.enabled" }, "NODE_NAME is required when MCP_EXTERNAL_INGRESS_ENABLED=true");
    }
    for (const [key, field, value] of [
      ["MCP_EXTERNAL_INGRESS_PATH", "externalIngress.path", ingressPath],
      ["MCP_EXTERNAL_INGRESS_SOURCE", "externalIngress.source", ingressSource],
      ["MCP_EXTERNAL_INGRESS_DISPLAY_NAME", "externalIngress.displayName", ingressDisplayName.trim()],
      ["MCP_EXTERNAL_INGRESS_BEARER_TOKEN", "externalIngress.bearerToken", ingressBearerToken],
    ] as const) {
      if (value.length === 0) {
        throw new RuntimeConfigRuleError({ field, code: "required", relatedField: "externalIngress.enabled" }, `${key} is required when MCP_EXTERNAL_INGRESS_ENABLED=true`);
      }
    }
    if (["internal", "browser"].includes(ingressSource)) {
      throw new RuntimeConfigRuleError({ field: "externalIngress.source", code: "reserved" }, "MCP_EXTERNAL_INGRESS_SOURCE cannot use the reserved internal or browser source");
    }
    if (["/mcp", "/mcp/internal"].includes(ingressPath)) {
      throw new RuntimeConfigRuleError({ field: "externalIngress.path", code: "different" }, "MCP_EXTERNAL_INGRESS_PATH must differ from the public and internal MCP paths");
    }
    if (ingressBearerToken === authBearerToken) {
      throw new RuntimeConfigRuleError({ field: "externalIngress.bearerToken", code: "different" }, "MCP_EXTERNAL_INGRESS_BEARER_TOKEN must differ from AUTH_BEARER_TOKEN");
    }
  }

  const dbOrchestrator = db.orchestrator;
  const dbIntegrations = db.integrations;
  const usageSummarySharedAccounts: UsageSummarySharedAccountGroup[] =
    db.usageSummary.sharedAccounts.map((group) => {
      const [provider, ...nodeIds] = group;
      return {
        provider: provider as UsageSummaryProviderName,
        nodeIds,
      };
    });
  const atomPublicUrl = db.atom.publicUrl;
  const installLanguage = dbOrchestrator.installLanguage;

  return {
    node_name: ingressNodeName,
    default_execution_node_id: bootstrapEnv.default_execution_node_id,
    default_pas_agent_id: dbOrchestrator.defaultPasAgentId,
    persistent_session_bootstrap: dbOrchestrator.persistentSessionBootstrap,
    host: bootstrapEnv.host,
    port: bootstrapEnv.port,
    trusted_proxy: bootstrapEnv.trusted_proxy,
    database_url: bootstrapEnv.database_url,
    dashboard_dir: dbOrchestrator.dashboardDir,
    agent_characters_dir: dbOrchestrator.agentCharactersDir,
    soulstream_public_url: soulstreamPublicUrl,
    atom_enabled: db.atom.enabled,
    atom_server_url: db.atom.serverUrl,
    ...(atomPublicUrl === null ? {} : { atom_public_url: atomPublicUrl }),
    atom_root_node_id: db.atom.rootNodeId,
    skill_catalog_node_id: bootstrapEnv.skill_catalog_node_id,
    domain_catalog_node_id: bootstrapEnv.domain_catalog_node_id,
    system_timezone: bootstrapEnv.system_timezone,
    legacy_service_access: legacyServiceAccess,
    system_bearer_token: systemBearerToken,
    auth_bearer_token: authBearerToken,
    cors_allowed_origins: corsAllowedOrigins,
    allowed_email: db.authBoundary.allowedEmail,
    jwt_secret: jwtSecret,
    dashboard_admin_password: dashboardAdminPassword,
    ...(tailscaleAuthEnabled
      ? { tailscale_auth_enabled: true, tailscale_allowed_login: tailscaleLogin }
      : {}),
    environment,
    claude_oauth_client_id: db.claudeOauth.clientId,
    claude_oauth_callback_url: db.claudeOauth.callbackUrl,
    codex_cli_path: dbOrchestrator.codexCliPath,
    antigravity_cli_path: dbOrchestrator.agyCliPath,
    typesafe_api_key: dbIntegrations.typesafeApiKey,
    turn_summary_openai_key: dbIntegrations.turnSummaryOpenaiKey,
    usage_summary_poll_interval_seconds: db.usageSummary.pollIntervalSeconds,
    usage_summary_shared_accounts: usageSummarySharedAccounts,
    soul_runner_process_enabled: dbOrchestrator.soulRunnerProcessEnabled,
    soul_runner_lease_timeout_ms: dbOrchestrator.soulRunnerLeaseTimeoutMs,
    portable_node_releases_dir: dbOrchestrator.portableNodeReleasesDir,
    ...(installLanguage === null ? {} : { install_language: installLanguage }),
    mcp_external_ingress_enabled: ingressEnabled,
    mcp_external_ingress_path: ingressPath.length > 0 ? ingressPath : undefined,
    mcp_external_ingress_source: ingressSource.length > 0 ? ingressSource : undefined,
    mcp_external_ingress_display_name:
      ingressDisplayName.length > 0 ? ingressDisplayName.trim() : undefined,
    mcp_external_ingress_bearer_token:
      ingressBearerToken.length > 0 ? ingressBearerToken : undefined,
    mcp_external_events_state_file: hasEventsStateFile ? ingressEventsStateFile : undefined,
    mcp_allowed_hosts: mcpAllowedHosts,
  };
}

export function resolveWorkerRuntimeConfig(
  input: ResolveWorkerRuntimeConfigInput,
): ResolvedWorkerRuntimeConfig {
  const central = centralRuntimeConfigSchema.parse(input.centralConfig);
  const nodeConfig = input.nodeConfigs.nodes[input.nodeId] ?? createDefaultNodeRuntimeConfig();
  const overrides = nodeConfig.overrides;
  const atom: CentralRuntimeConfig["atom"] = {
    ...central.atom,
    enabled: overrides?.atomEnabled ?? central.atom.enabled,
    serverUrl: overrides?.atomServerUrl ?? central.atom.serverUrl,
    ruleRootIds: [...(overrides?.atomRuleRootIds ?? central.atom.ruleRootIds)],
  };
  const integrations: CentralRuntimeConfig["integrations"] & { opencodeGoApiKey: string } = {
    ...central.integrations,
    hanielOrchUrl: overrides?.hanielOrchUrl !== undefined
      ? overrides.hanielOrchUrl
      : central.integrations.hanielOrchUrl,
    hanielOrchToken: overrides?.hanielOrchToken !== undefined
      ? overrides.hanielOrchToken
      : central.integrations.hanielOrchToken,
    opencodeGoApiKey: input.opencodeGoApiKey,
  };
  const workerDefaults: WorkerDefaults = {
    ...central.workerDefaults,
    mcpAllowedHosts: [...central.workerDefaults.mcpAllowedHosts],
  };
  if (overrides?.workerDefaults !== undefined) {
    for (const [key, value] of Object.entries(overrides.workerDefaults)) {
      if (value !== undefined && key in workerDefaults) {
        (workerDefaults as unknown as Record<string, unknown>)[key] = value;
      }
    }
  }
  return {
    nodeId: input.nodeId,
    atom,
    authBoundary: { jwtSecret: central.authBoundary.jwtSecret },
    integrations,
    workerDefaults,
    node: structuredClone(nodeConfig),
  };
}

const CENTRAL_NULLABLE_PATH_KEYS = {
  externalIngress: ["eventsStateFile"],
  orchestrator: ["agentCharactersDir", "portableNodeReleasesDir", "agyCliPath", "codexCliPath"],
} as const;
const NODE_NULLABLE_PATH_KEYS = ["agentsConfigPath", "agentCommonFilesDir", "agyCliPath", "codexCliPath", "claudeAccountsDir", "claudeAuthTokenPath", "claudeSharedHomeDir", "incomingFileDir", "soulRunnerStateDir", "soulRunnerArtifactDir", "soulRunnerReleasesDir", "worktreeProjectsRoot", "sessionIsolationPastaPath"] as const;
const POSITIVE_WORKER_DEFAULT_KEYS = ["claudeSessionRuntimeIdleTtlMs", "claudeBackgroundFollowupDeadlineMs", "claudeBackgroundRetentionCapMs", "codexDetachedResultRetentionMs", "soulRunnerTerminalRetentionMs"] as const;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID_PATTERN.test(value);
const isAllowedEnumValue = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);

function normalizeStoredWorkerDefaults(
  target: Record<string, unknown>,
  defaults: WorkerDefaults,
  replaceInvalid: boolean,
): void {
  if (typeof target.logLevel === "string"
    && !isAllowedEnumValue(WORKER_LOG_LEVELS, target.logLevel)) {
    if (replaceInvalid) target.logLevel = defaults.logLevel;
    else delete target.logLevel;
  }
  for (const key of POSITIVE_WORKER_DEFAULT_KEYS) {
    const current = target[key];
    if (typeof current !== "number" || (Number.isInteger(current) && current > 0)) continue;
    if (replaceInvalid) target[key] = defaults[key];
    else delete target[key];
  }
}

export function normalizeStoredCentralRuntimeConfig(value: unknown, defaults: CentralRuntimeConfig): unknown {
  if (!isRecord(value)) return value;
  const next = structuredClone(value) as Record<string, unknown>;
  for (const [group, keys] of Object.entries(CENTRAL_NULLABLE_PATH_KEYS)) {
    const groupValue = next[group];
    if (!isRecord(groupValue)) continue;
    for (const key of keys) if (groupValue[key] === "") groupValue[key] = null;
  }
  if (isRecord(next.workerDefaults)) {
    normalizeStoredWorkerDefaults(next.workerDefaults, defaults.workerDefaults, true);
  }
  if (isRecord(next.atom) && Array.isArray(next.atom.ruleRootIds)) {
    next.atom.ruleRootIds = next.atom.ruleRootIds.filter(isUuid);
  }
  return next;
}

export function normalizeStoredNodeRuntimeConfig(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const next = structuredClone(value) as Record<string, unknown>;
  for (const key of NODE_NULLABLE_PATH_KEYS) if (next[key] === "") next[key] = null;
  if (Array.isArray(next.soulstreamBackends)) {
    next.soulstreamBackends = next.soulstreamBackends.filter((backend) =>
      isAllowedEnumValue(SOULSTREAM_BACKENDS, backend));
  }
  if (typeof next.worktreeCreateTimeoutMs === "number"
    && next.worktreeCreateTimeoutMs > WORKTREE_CREATE_TIMEOUT_MS_MAX) {
    next.worktreeCreateTimeoutMs = WORKTREE_CREATE_TIMEOUT_MS_MAX;
  }
  if (typeof next.sessionIsolationMode === "string"
    && !isAllowedEnumValue(SESSION_ISOLATION_MODES, next.sessionIsolationMode)) {
    next.sessionIsolationMode = "off";
  }
  if (isRecord(next.overrides)) {
    const overrides = next.overrides;
    if (Array.isArray(overrides.atomRuleRootIds)) {
      overrides.atomRuleRootIds = overrides.atomRuleRootIds.filter(isUuid);
    }
    if (isRecord(overrides.workerDefaults)) {
      const defaults = createDefaultCentralRuntimeConfig().workerDefaults;
      normalizeStoredWorkerDefaults(overrides.workerDefaults as Record<string, unknown>, defaults, false);
    }
  }
  return next;
}
