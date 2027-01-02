import { z } from "zod";

import { USAGE_SUMMARY_PROVIDER_NAMES } from "../usage/usage_summary_service.js";

export const CENTRAL_RUNTIME_CONFIG_KEY = "central_runtime_config";
export const NODE_RUNTIME_CONFIGS_KEY = "node_runtime_configs";

const DEFAULT_MCP_ALLOWED_HOSTS = ["localhost", "127.0.0.1"];

export type WorkerLogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace";
export const WORKER_LOG_LEVELS = "fatal error warn info debug trace".split(" ") as [
  WorkerLogLevel,
  ...WorkerLogLevel[],
];
export const SOULSTREAM_BACKENDS = ["claude", "codex", "antigravity"] as const;
export const SESSION_ISOLATION_MODES = ["off", "enforce"] as const;
export const WORKTREE_CREATE_TIMEOUT_MS_MAX = 1_800_000;

const nullablePathSchema = z.string().min(1).nullable();

const atomConfigSchema = z.object({
  enabled: z.boolean(),
  serverUrl: z.string(),
  publicUrl: z.string().nullable(),
  rootNodeId: z.string().nullable(),
  ruleRootIds: z.array(z.string().uuid()),
});

const authBoundarySchema = z.object({
  allowedEmail: z.string(),
  corsAllowedOrigins: z.array(z.string()),
  soulstreamPublicUrl: z.string(),
  legacyServiceAccess: z.enum(["on", "off"]),
  jwtSecret: z.string(),
  systemBearerToken: z.string(),
  dashboardAdminPassword: z.string(),
  tailscaleAuthEnabled: z.boolean(),
  tailscaleAllowedLogin: z.string(),
});

const externalIngressSchema = z.object({
  enabled: z.boolean(),
  path: z.string(),
  source: z.string(),
  displayName: z.string(),
  bearerToken: z.string(),
  nodeName: z.string().nullable(),
  mcpAllowedHosts: z.array(z.string()),
  eventsStateFile: nullablePathSchema,
});

const claudeOauthSchema = z.object({
  clientId: z.string(),
  callbackUrl: z.string(),
});

const integrationsSchema = z.object({
  typesafeApiKey: z.string(),
  turnSummaryOpenaiKey: z.string(),
  llmOpenaiApiKey: z.string(),
  llmAnthropicApiKey: z.string(),
  codexApiKey: z.string(),
  hanielOrchUrl: z.string().nullable(),
  hanielOrchToken: z.string(),
});

const sharedAccountsSchema = z.array(z.array(z.string())).refine(
  (groups) => groups.every((group) => {
    const [provider, ...nodeIds] = group;
    return provider !== undefined
      && (USAGE_SUMMARY_PROVIDER_NAMES as readonly string[]).includes(provider)
      && nodeIds.length >= 2
      && nodeIds.every((nodeId) => nodeId.length > 0)
      && new Set(nodeIds).size === nodeIds.length;
  }),
  "usageSummary.sharedAccounts entries must be [provider, nodeA, nodeB, ...] with a known provider and at least two unique node IDs",
);

const usageSummarySchema = z.object({
  pollIntervalSeconds: z.number().int().positive(),
  sharedAccounts: sharedAccountsSchema,
});

const orchestratorSchema = z.object({
  dashboardDir: z.string(),
  agentCharactersDir: nullablePathSchema,
  portableNodeReleasesDir: nullablePathSchema,
  agyCliPath: nullablePathSchema,
  codexCliPath: nullablePathSchema,
  defaultPasAgentId: z.string().nullable(),
  persistentSessionBootstrap: z.boolean(),
  installLanguage: z.string().nullable(),
  soulRunnerProcessEnabled: z.boolean(),
  soulRunnerLeaseTimeoutMs: z.number().int().positive(),
});

const workerDefaultsSchema = z.object({
  logLevel: z.enum(WORKER_LOG_LEVELS),
  dashUserName: z.string(),
  mcpEnabled: z.boolean(),
  mcpPath: z.string(),
  mcpRequireAuth: z.boolean(),
  mcpAllowedHosts: z.array(z.string()),
  claudeAccountPoolEnabled: z.boolean(),
  claudeSessionRuntimeV2Enabled: z.boolean(),
  claudeSessionRuntimeIdleTtlMs: z.number().int().positive(),
  claudeSessionRuntimeMaxEntries: z.number().int().positive(),
  claudeSessionRuntimeTurnTimeoutMs: z.number().int().positive(),
  claudeBackgroundFollowupDeadlineMs: z.number().int().positive(),
  claudeBackgroundRetentionCapMs: z.number().int().positive(),
  codexAppServerRequestTimeoutMs: z.number().int().positive().nullable(),
  codexAppServerStartupTimeoutMs: z.number().int().positive().nullable(),
  codexDetachedResultRetentionMs: z.number().int().positive(),
  soulRunnerLeaseTimeoutMs: z.number().int().positive(),
  soulRunnerReaperIntervalMs: z.number().int().positive(),
  soulRunnerTerminalRetentionMs: z.number().int().positive(),
  sessionIsolationLocalMcp: z.string().nullable(),
  sessionIsolationTestDatabaseUrl: z.string(),
});

export const centralRuntimeConfigSchema = z.object({
  atom: atomConfigSchema,
  authBoundary: authBoundarySchema,
  externalIngress: externalIngressSchema,
  claudeOauth: claudeOauthSchema,
  integrations: integrationsSchema,
  usageSummary: usageSummarySchema,
  orchestrator: orchestratorSchema,
  workerDefaults: workerDefaultsSchema,
});

export const runtimeConfigPatchSchema = z.object({
  workerDefaults: workerDefaultsSchema.partial().optional(),
  atom: atomConfigSchema.partial().optional(),
  integrations: integrationsSchema.partial().optional(),
}).strict();

export type CentralRuntimeConfig = z.infer<typeof centralRuntimeConfigSchema>;
export type WorkerDefaults = z.infer<typeof workerDefaultsSchema>;
export type RuntimeConfigPatch = z.infer<typeof runtimeConfigPatchSchema>;

const nodeRuntimeConfigOverridesSchema = z.object({
  atomEnabled: z.boolean().optional(),
  atomServerUrl: z.string().optional(),
  atomRuleRootIds: z.array(z.string().uuid()).optional(),
  hanielOrchUrl: z.string().nullable().optional(),
  hanielOrchToken: z.string().optional(),
  workerDefaults: workerDefaultsSchema.partial().optional(),
});

export const overridePaths = new Set([
  ...Object.keys(nodeRuntimeConfigOverridesSchema.shape).filter(key => key !== "workerDefaults"),
  ...Object.keys(workerDefaultsSchema.shape).map(key => `workerDefaults.${key}`),
]);

export type NodeRuntimeConfigOverrides = z.infer<typeof nodeRuntimeConfigOverridesSchema>;

export const nodeRuntimeConfigSchema = z.object({
  soulstreamBackends: z.array(z.enum(SOULSTREAM_BACKENDS)).nullable(),
  modelCatalogGroups: z.array(z.string()),
  unitFolderSweepEnabled: z.boolean(),
  worktreeMcpEnabled: z.boolean(),
  worktreeCreateTimeoutMs: z.number().int().positive().max(WORKTREE_CREATE_TIMEOUT_MS_MAX),
  maxConcurrentSessions: z.number().int().positive().nullable().default(null),
  soulRunnerProcessEnabled: z.boolean(),
  sessionIsolationMode: z.enum(SESSION_ISOLATION_MODES),
  agentsConfigPath: nullablePathSchema,
  agentCommonFilesDir: nullablePathSchema,
  agyCliPath: nullablePathSchema,
  codexCliPath: nullablePathSchema,
  claudeAccountsDir: nullablePathSchema,
  claudeAuthTokenPath: nullablePathSchema,
  claudeSharedHomeDir: nullablePathSchema,
  dashUserPortrait: z.string(),
  incomingFileDir: nullablePathSchema,
  soulRunnerStateDir: nullablePathSchema,
  soulRunnerArtifactDir: nullablePathSchema,
  soulRunnerReleasesDir: nullablePathSchema,
  worktreeProjectsRoot: nullablePathSchema,
  sessionIsolationPastaPath: nullablePathSchema,
  sessionIsolationTestDatabase: z.string().nullable(),
  hanielDashboardUrl: z.string().nullable(),
  hanielDashboardToken: z.string(),
  overrides: nodeRuntimeConfigOverridesSchema.optional(),
});

export type NodeRuntimeConfig = z.infer<typeof nodeRuntimeConfigSchema>;

export const nodeRuntimeConfigsDocumentSchema = z.object({
  nodes: z.record(z.string().min(1), nodeRuntimeConfigSchema),
});

export type NodeRuntimeConfigsDocument = z.infer<typeof nodeRuntimeConfigsDocumentSchema>;

export type MaskedAuthBoundary =
  Omit<CentralRuntimeConfig["authBoundary"], "jwtSecret" | "systemBearerToken" | "dashboardAdminPassword"> & {
    jwtSecretConfigured: boolean;
    systemBearerTokenConfigured: boolean;
    dashboardAdminPasswordConfigured: boolean;
  };

export type MaskedExternalIngress =
  Omit<CentralRuntimeConfig["externalIngress"], "bearerToken"> & {
    bearerTokenConfigured: boolean;
  };

export type MaskedIntegrations =
  Omit<CentralRuntimeConfig["integrations"],
    "typesafeApiKey" | "turnSummaryOpenaiKey" | "llmOpenaiApiKey" | "llmAnthropicApiKey" | "codexApiKey" | "hanielOrchToken"> & {
    typesafeApiKeyConfigured: boolean;
    turnSummaryOpenaiKeyConfigured: boolean;
    llmOpenaiApiKeyConfigured: boolean;
    llmAnthropicApiKeyConfigured: boolean;
    codexApiKeyConfigured: boolean;
    hanielOrchTokenConfigured: boolean;
  };

export type MaskedWorkerDefaults =
  Omit<WorkerDefaults, "sessionIsolationTestDatabaseUrl"> & {
    sessionIsolationTestDatabaseUrlConfigured: boolean;
  };

export type MaskedCentralRuntimeConfig = {
  atom: CentralRuntimeConfig["atom"];
  authBoundary: MaskedAuthBoundary;
  externalIngress: MaskedExternalIngress;
  claudeOauth: CentralRuntimeConfig["claudeOauth"];
  integrations: MaskedIntegrations;
  usageSummary: CentralRuntimeConfig["usageSummary"];
  orchestrator: CentralRuntimeConfig["orchestrator"];
  workerDefaults: MaskedWorkerDefaults;
};

export type MaskedWorkerDefaultsOverride =
  Partial<Omit<WorkerDefaults, "sessionIsolationTestDatabaseUrl">> & {
    sessionIsolationTestDatabaseUrlConfigured?: boolean;
  };

export type MaskedNodeRuntimeConfigOverrides = {
  atomEnabled?: boolean;
  atomServerUrl?: string;
  atomRuleRootIds?: string[];
  hanielOrchUrl?: string | null;
  hanielOrchTokenConfigured?: boolean;
  workerDefaults?: MaskedWorkerDefaultsOverride;
};

export type MaskedNodeRuntimeConfig =
  Omit<NodeRuntimeConfig, "hanielDashboardToken" | "overrides"> & {
    hanielDashboardTokenConfigured: boolean;
    overrides?: MaskedNodeRuntimeConfigOverrides;
  };

export function createDefaultCentralRuntimeConfig(): CentralRuntimeConfig {
  return centralRuntimeConfigSchema.parse({
    atom: {
      enabled: false,
      serverUrl: "",
      publicUrl: null,
      rootNodeId: null,
      ruleRootIds: [],
    },
    authBoundary: {
      allowedEmail: "",
      corsAllowedOrigins: [],
      soulstreamPublicUrl: "",
      legacyServiceAccess: "off",
      jwtSecret: "",
      systemBearerToken: "",
      dashboardAdminPassword: "",
      tailscaleAuthEnabled: false,
      tailscaleAllowedLogin: "",
    },
    externalIngress: {
      enabled: false,
      path: "",
      source: "",
      displayName: "",
      bearerToken: "",
      nodeName: null,
      mcpAllowedHosts: [...DEFAULT_MCP_ALLOWED_HOSTS],
      eventsStateFile: null,
    },
    claudeOauth: {
      clientId: "",
      callbackUrl: "",
    },
    integrations: {
      typesafeApiKey: "",
      turnSummaryOpenaiKey: "",
      llmOpenaiApiKey: "",
      llmAnthropicApiKey: "",
      codexApiKey: "",
      hanielOrchUrl: null,
      hanielOrchToken: "",
    },
    usageSummary: {
      pollIntervalSeconds: 300,
      sharedAccounts: [],
    },
    orchestrator: {
      dashboardDir: "",
      agentCharactersDir: null,
      portableNodeReleasesDir: null,
      agyCliPath: null,
      codexCliPath: null,
      defaultPasAgentId: null,
      persistentSessionBootstrap: false,
      installLanguage: null,
      soulRunnerProcessEnabled: false,
      soulRunnerLeaseTimeoutMs: 1_800_000,
    },
    workerDefaults: {
      logLevel: "info",
      dashUserName: "",
      mcpEnabled: false,
      mcpPath: "/mcp",
      mcpRequireAuth: false,
      mcpAllowedHosts: [...DEFAULT_MCP_ALLOWED_HOSTS],
      claudeAccountPoolEnabled: true,
      claudeSessionRuntimeV2Enabled: true,
      claudeSessionRuntimeIdleTtlMs: 300_000,
      claudeSessionRuntimeMaxEntries: 16,
      claudeSessionRuntimeTurnTimeoutMs: 1_200_000,
      claudeBackgroundFollowupDeadlineMs: 120_000,
      claudeBackgroundRetentionCapMs: 3_600_000,
      codexAppServerRequestTimeoutMs: null,
      codexAppServerStartupTimeoutMs: null,
      codexDetachedResultRetentionMs: 1_800_000,
      soulRunnerLeaseTimeoutMs: 1_800_000,
      soulRunnerReaperIntervalMs: 15_000,
      soulRunnerTerminalRetentionMs: 86_400_000,
      sessionIsolationLocalMcp: null,
      sessionIsolationTestDatabaseUrl: "",
    },
  });
}

export function createDefaultNodeRuntimeConfig(): NodeRuntimeConfig {
  return nodeRuntimeConfigSchema.parse({
    soulstreamBackends: null,
    modelCatalogGroups: [],
    unitFolderSweepEnabled: true,
    worktreeMcpEnabled: false,
    worktreeCreateTimeoutMs: 120_000,
    maxConcurrentSessions: null,
    soulRunnerProcessEnabled: false,
    sessionIsolationMode: "off",
    agentsConfigPath: null,
    agentCommonFilesDir: null,
    agyCliPath: null,
    codexCliPath: null,
    claudeAccountsDir: null,
    claudeAuthTokenPath: null,
    claudeSharedHomeDir: null,
    dashUserPortrait: "",
    incomingFileDir: null,
    soulRunnerStateDir: null,
    soulRunnerArtifactDir: null,
    soulRunnerReleasesDir: null,
    worktreeProjectsRoot: null,
    sessionIsolationPastaPath: null,
    sessionIsolationTestDatabase: null,
    hanielDashboardUrl: null,
    hanielDashboardToken: "",
  });
}

export function createDefaultNodeRuntimeConfigsDocument(): NodeRuntimeConfigsDocument {
  return { nodes: {} };
}

export function maskCentralRuntimeConfig(config: CentralRuntimeConfig): MaskedCentralRuntimeConfig {
  const validated = centralRuntimeConfigSchema.parse(config);
  const {
    jwtSecret,
    systemBearerToken,
    dashboardAdminPassword,
    ...authRest
  } = validated.authBoundary;
  const { bearerToken, ...ingressRest } = validated.externalIngress;
  const {
    typesafeApiKey,
    turnSummaryOpenaiKey,
    llmOpenaiApiKey,
    llmAnthropicApiKey,
    codexApiKey,
    hanielOrchToken,
    ...integrationsRest
  } = validated.integrations;
  const { sessionIsolationTestDatabaseUrl, ...workerRest } = validated.workerDefaults;
  return {
    atom: {
      ...validated.atom,
      ruleRootIds: [...validated.atom.ruleRootIds],
    },
    authBoundary: {
      ...authRest,
      corsAllowedOrigins: [...authRest.corsAllowedOrigins],
      jwtSecretConfigured: jwtSecret.length > 0,
      systemBearerTokenConfigured: systemBearerToken.length > 0,
      dashboardAdminPasswordConfigured: dashboardAdminPassword.length > 0,
    },
    externalIngress: {
      ...ingressRest,
      mcpAllowedHosts: [...ingressRest.mcpAllowedHosts],
      bearerTokenConfigured: bearerToken.length > 0,
    },
    claudeOauth: { ...validated.claudeOauth },
    integrations: {
      ...integrationsRest,
      typesafeApiKeyConfigured: typesafeApiKey.length > 0,
      turnSummaryOpenaiKeyConfigured: turnSummaryOpenaiKey.length > 0,
      llmOpenaiApiKeyConfigured: llmOpenaiApiKey.length > 0,
      llmAnthropicApiKeyConfigured: llmAnthropicApiKey.length > 0,
      codexApiKeyConfigured: codexApiKey.length > 0,
      hanielOrchTokenConfigured: hanielOrchToken.length > 0,
    },
    usageSummary: {
      pollIntervalSeconds: validated.usageSummary.pollIntervalSeconds,
      sharedAccounts: validated.usageSummary.sharedAccounts.map((group) => [...group]),
    },
    orchestrator: { ...validated.orchestrator },
    workerDefaults: {
      ...workerRest,
      mcpAllowedHosts: [...workerRest.mcpAllowedHosts],
      sessionIsolationTestDatabaseUrlConfigured: sessionIsolationTestDatabaseUrl.length > 0,
    },
  };
}

export function maskNodeRuntimeConfig(config: NodeRuntimeConfig): MaskedNodeRuntimeConfig {
  const validated = nodeRuntimeConfigSchema.parse(config);
  const { hanielDashboardToken, overrides, ...rest } = validated;
  const masked: MaskedNodeRuntimeConfig = {
    ...rest,
    soulstreamBackends: rest.soulstreamBackends === null ? null : [...rest.soulstreamBackends],
    modelCatalogGroups: [...rest.modelCatalogGroups],
    hanielDashboardTokenConfigured: hanielDashboardToken.length > 0,
  };
  if (overrides !== undefined) {
    const { hanielOrchToken, workerDefaults, ...overrideRest } = overrides;
    const maskedOverrides: MaskedNodeRuntimeConfigOverrides = {
      ...overrideRest,
      ...(overrideRest.atomRuleRootIds === undefined ? {} : { atomRuleRootIds: [...overrideRest.atomRuleRootIds] }),
    };
    if (hanielOrchToken !== undefined) {
      maskedOverrides.hanielOrchTokenConfigured = hanielOrchToken.length > 0;
    }
    if (workerDefaults !== undefined) {
      const { sessionIsolationTestDatabaseUrl, ...workerRest } = workerDefaults;
      const maskedWorkerDefaults: MaskedWorkerDefaultsOverride = { ...workerRest };
      if (workerRest.mcpAllowedHosts !== undefined) {
        maskedWorkerDefaults.mcpAllowedHosts = [...workerRest.mcpAllowedHosts];
      }
      if (sessionIsolationTestDatabaseUrl !== undefined) {
        maskedWorkerDefaults.sessionIsolationTestDatabaseUrlConfigured =
          sessionIsolationTestDatabaseUrl.length > 0;
      }
      maskedOverrides.workerDefaults = maskedWorkerDefaults;
    }
    masked.overrides = maskedOverrides;
  }
  return masked;
}

export function maskNodeRuntimeConfigs(
  nodes: NodeRuntimeConfigsDocument["nodes"],
): Record<string, MaskedNodeRuntimeConfig> {
  return Object.fromEntries(
    Object.entries(nodes).map(([nodeId, config]) => [nodeId, maskNodeRuntimeConfig(config)]),
  );
}
