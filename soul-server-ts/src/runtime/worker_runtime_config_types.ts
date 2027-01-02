import { z } from "zod";

export const workerRuntimeAtomSchema = z.object({
  enabled: z.boolean(),
  serverUrl: z.string(),
  publicUrl: z.string().nullable(),
  rootNodeId: z.string().nullable(),
  ruleRootIds: z.array(z.string()),
});

export const workerRuntimeIntegrationsSchema = z.object({
  typesafeApiKey: z.string(),
  turnSummaryOpenaiKey: z.string(),
  llmOpenaiApiKey: z.string(),
  llmAnthropicApiKey: z.string(),
  codexApiKey: z.string(),
  hanielOrchUrl: z.string().nullable(),
  hanielOrchToken: z.string(),
  opencodeGoApiKey: z.string(),
});

export const workerRuntimeWorkerDefaultsSchema = z.object({
  logLevel: z.string(),
  dashUserName: z.string(),
  mcpEnabled: z.boolean(),
  mcpPath: z.string(),
  mcpRequireAuth: z.boolean(),
  mcpAllowedHosts: z.array(z.string()),
  claudeAccountPoolEnabled: z.boolean(),
  claudeSessionRuntimeV2Enabled: z.boolean(),
  claudeSessionRuntimeIdleTtlMs: z.number().int().nonnegative(),
  claudeSessionRuntimeMaxEntries: z.number().int().positive(),
  claudeSessionRuntimeTurnTimeoutMs: z.number().int().positive(),
  claudeBackgroundFollowupDeadlineMs: z.number().int().nonnegative(),
  claudeBackgroundRetentionCapMs: z.number().int().nonnegative(),
  codexAppServerRequestTimeoutMs: z.number().int().positive().nullable(),
  codexAppServerStartupTimeoutMs: z.number().int().positive().nullable(),
  codexDetachedResultRetentionMs: z.number().int().nonnegative(),
  soulRunnerLeaseTimeoutMs: z.number().int().positive(),
  soulRunnerReaperIntervalMs: z.number().int().positive(),
  soulRunnerTerminalRetentionMs: z.number().int().nonnegative(),
  sessionIsolationLocalMcp: z.string().nullable(),
  sessionIsolationTestDatabaseUrl: z.string(),
});

export const workerRuntimeNodeOverridesSchema = z.object({
  atomEnabled: z.boolean().optional(),
  atomServerUrl: z.string().optional(),
  atomRuleRootIds: z.array(z.string()).optional(),
  hanielOrchUrl: z.string().nullable().optional(),
  hanielOrchToken: z.string().optional(),
  workerDefaults: workerRuntimeWorkerDefaultsSchema.partial().optional(),
});

export const workerRuntimeNodeConfigSchema = z.object({
  soulstreamBackends: z.array(z.string()).nullable(),
  modelCatalogGroups: z.array(z.string()),
  unitFolderSweepEnabled: z.boolean().default(true),
  worktreeMcpEnabled: z.boolean(),
  worktreeCreateTimeoutMs: z.number().int().positive(),
  maxConcurrentSessions: z.number().int().positive().nullable().default(null),
  soulRunnerProcessEnabled: z.boolean(),
  sessionIsolationMode: z.enum(["off", "observe", "enforce"]),
  agentsConfigPath: z.string().nullable(),
  agentCommonFilesDir: z.string().nullable(),
  agyCliPath: z.string().nullable(),
  codexCliPath: z.string().nullable(),
  claudeAccountsDir: z.string().nullable(),
  claudeAuthTokenPath: z.string().nullable(),
  claudeSharedHomeDir: z.string().nullable(),
  dashUserPortrait: z.string(),
  incomingFileDir: z.string().nullable(),
  soulRunnerStateDir: z.string().nullable(),
  soulRunnerArtifactDir: z.string().nullable(),
  soulRunnerReleasesDir: z.string().nullable(),
  worktreeProjectsRoot: z.string().nullable(),
  sessionIsolationPastaPath: z.string().nullable(),
  sessionIsolationTestDatabase: z.string().nullable(),
  hanielDashboardUrl: z.string().nullable(),
  hanielDashboardToken: z.string(),
  overrides: workerRuntimeNodeOverridesSchema.optional(),
});

export const resolvedWorkerRuntimeConfigSchema = z.object({
  nodeId: z.string(),
  atom: workerRuntimeAtomSchema,
  authBoundary: z.object({ jwtSecret: z.string() }),
  integrations: workerRuntimeIntegrationsSchema,
  workerDefaults: workerRuntimeWorkerDefaultsSchema,
  node: workerRuntimeNodeConfigSchema,
});

export const workerRuntimeConfigResponseSchema = z.object({
  version: z.number().int().nonnegative(),
  centralVersion: z.number().int().nonnegative(),
  nodeConfigsVersion: z.number().int().nonnegative(),
  nodeId: z.string(),
  config: resolvedWorkerRuntimeConfigSchema,
});

export type ResolvedWorkerRuntimeConfig = z.infer<typeof resolvedWorkerRuntimeConfigSchema>;
export type WorkerRuntimeConfigResponse = z.infer<typeof workerRuntimeConfigResponseSchema>;
export type WorkerRuntimeAtomConfig = z.infer<typeof workerRuntimeAtomSchema>;
export type WorkerRuntimeIntegrations = z.infer<typeof workerRuntimeIntegrationsSchema>;
export type WorkerRuntimeWorkerDefaults = z.infer<typeof workerRuntimeWorkerDefaultsSchema>;
export type WorkerRuntimeNodeConfig = z.infer<typeof workerRuntimeNodeConfigSchema>;

/** 1단계 시드(`POST /api/worker-config/seed`) 요청 본문. */
export type WorkerSeedPayload = {
  nodeId: string;
  workerDefaults?: Partial<WorkerRuntimeWorkerDefaults>;
  atom?: Partial<WorkerRuntimeAtomConfig>;
  integrations?: Partial<Omit<WorkerRuntimeIntegrations, "opencodeGoApiKey">>;
  nodeConfig?: Partial<WorkerRuntimeNodeConfig>;
};
