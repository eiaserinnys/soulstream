import {
  DeferredEnvSchema,
  validateEffectiveWorkerEnv,
  type Env,
} from "../config.js";
import type { ResolvedWorkerRuntimeConfig } from "./worker_runtime_config_types.js";

export { validateEffectiveWorkerEnv };

export type EffectiveWorkerEnv = Env & {
  opencodeGoApiKey?: string;
  hanielOrchToken?: string;
  hanielDashboardToken?: string;
  agentCommonFilesDir?: string;
};

export type ApplyCentralWorkerRuntimeConfigOptions = {
  portable?: boolean;
};

const PORTABLE_OVERRIDE_KEYS = [
  "LOG_LEVEL",
  "DASH_USER_NAME",
  "DASH_USER_PORTRAIT",
  "JWT_SECRET",
  "LLM_OPENAI_API_KEY",
  "LLM_ANTHROPIC_API_KEY",
  "CODEX_API_KEY",
  "CODEX_CLI_PATH",
  "AGY_CLI_PATH",
  "CODEX_APP_SERVER_REQUEST_TIMEOUT_MS",
  "CODEX_APP_SERVER_STARTUP_TIMEOUT_MS",
  "CODEX_DETACHED_RESULT_RETENTION_MS",
  "SOUL_RUNNER_PROCESS_ENABLED",
  "SOUL_RUNNER_STATE_DIR",
  "SOUL_RUNNER_ARTIFACT_DIR",
  "SOUL_RUNNER_RELEASES_DIR",
  "SOUL_RUNNER_LEASE_TIMEOUT_MS",
  "SOUL_RUNNER_REAPER_INTERVAL_MS",
  "SOUL_RUNNER_TERMINAL_RETENTION_MS",
  "AGENTS_CONFIG_PATH",
  "MODEL_CATALOG_GROUPS",
  "SOULSTREAM_BACKENDS",
  "INCOMING_FILE_DIR",
  "CLAUDE_AUTH_TOKEN_PATH",
  "CLAUDE_ACCOUNT_POOL_ENABLED",
  "CLAUDE_ACCOUNTS_DIR",
  "CLAUDE_SHARED_HOME_DIR",
  "CLAUDE_SESSION_RUNTIME_V2_ENABLED",
  "CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS",
  "CLAUDE_SESSION_RUNTIME_MAX_ENTRIES",
  "CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS",
  "CLAUDE_BACKGROUND_FOLLOWUP_DEADLINE_MS",
  "CLAUDE_BACKGROUND_RETENTION_CAP_MS",
  "ATOM_ENABLED",
  "ATOM_SERVER_URL",
  "ATOM_RULE_ROOT_IDS",
  "MCP_ENABLED",
  "MCP_PATH",
  "MCP_REQUIRE_AUTH",
  "MCP_ALLOWED_HOSTS",
  "WORKTREE_MCP_ENABLED",
  "WORKTREE_CREATE_TIMEOUT_MS",
  "WORKTREE_PROJECTS_ROOT",
  "SESSION_ISOLATION_MODE",
  "SESSION_ISOLATION_PASTA_PATH",
  "SESSION_ISOLATION_LOCAL_MCP",
  "SESSION_ISOLATION_TEST_DATABASE",
  "SESSION_ISOLATION_TEST_DATABASE_URL",
] as const;

function nonEmpty(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 부트스트랩 env에 중앙 DB 설정을 병합한다.
 * `central`이 있으면 부트스트랩 키만 env에서 유지하고 나머지 필드는 중앙 값을 정본으로 삼는다.
 */
export function applyCentralWorkerRuntimeConfig(
  bootstrapEnv: Env,
  central: ResolvedWorkerRuntimeConfig | null,
  rawEnv: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
  options: ApplyCentralWorkerRuntimeConfigOptions = {},
): EffectiveWorkerEnv {
  const rawOpencodeGoApiKey = rawEnv.OPENCODE_GO_API_KEY;
  const rawAgentCommonFilesDir = rawEnv.AGENT_COMMON_FILES_DIR;
  if (central === null) {
    return {
      ...bootstrapEnv,
      ...(rawOpencodeGoApiKey !== undefined ? { opencodeGoApiKey: rawOpencodeGoApiKey } : {}),
      ...(rawAgentCommonFilesDir !== undefined ? { agentCommonFilesDir: rawAgentCommonFilesDir } : {}),
    };
  }
  const { node, atom, integrations, authBoundary, workerDefaults } = central;

  const envTokens = bootstrapEnv as Env & EffectiveWorkerEnv;
  const envDashboardUrl = nonEmpty(bootstrapEnv.HANIEL_DASHBOARD_URL);
  const envDashboardFile = nonEmpty(bootstrapEnv.HANIEL_DASHBOARD_TOKEN_FILE);
  const envDashboardDirect = nonEmpty(envTokens.hanielDashboardToken);
  const envDashboardTokenSource = envDashboardDirect ?? envDashboardFile;
  const envDashboardComplete = envDashboardUrl !== undefined
    && envDashboardTokenSource !== undefined;
  const envOrchUrl = nonEmpty(bootstrapEnv.HANIEL_ORCH_URL);
  const envOrchFile = nonEmpty(bootstrapEnv.HANIEL_ORCH_TOKEN_FILE);
  const envOrchVaultFile = nonEmpty(bootstrapEnv.HANIEL_ORCH_VAULT_ENV_FILE);
  const envOrchDirect = nonEmpty(envTokens.hanielOrchToken);
  const envOrchSourceCount = [envOrchFile, envOrchVaultFile, envOrchDirect]
    .filter((source) => source !== undefined).length;
  const envOrchComplete = envOrchUrl !== undefined && envOrchSourceCount === 1;

  const centralDashboardUrl = nonEmpty(node.hanielDashboardUrl);
  const centralDashboardToken = nonEmpty(node.hanielDashboardToken);
  const useCentralDashboard = centralDashboardUrl !== undefined
    && centralDashboardToken !== undefined
    && !(options.portable === true && envDashboardComplete);
  let dashboardUrl: string | undefined;
  let dashboardTokenFile: string | undefined;
  let dashboardDirectToken: string | undefined;
  if (useCentralDashboard) {
    dashboardUrl = centralDashboardUrl;
    dashboardDirectToken = centralDashboardToken;
  } else if (envDashboardComplete) {
    dashboardUrl = envDashboardUrl;
    if (envDashboardDirect !== undefined) {
      dashboardDirectToken = envDashboardDirect;
    } else {
      dashboardTokenFile = envDashboardFile;
    }
  }

  const centralOrchUrl = nonEmpty(integrations.hanielOrchUrl);
  const centralOrchToken = nonEmpty(integrations.hanielOrchToken);
  const useCentralOrch = centralOrchUrl !== undefined
    && centralOrchToken !== undefined
    && !(options.portable === true && envOrchComplete);
  let orchUrl: string | undefined;
  let orchTokenFile: string | undefined;
  let orchVaultEnvFile: string | undefined;
  let orchVaultSecretPath: string | undefined;
  let orchVaultSecretKey: string | undefined;
  let orchDirectToken: string | undefined;
  if (useCentralOrch) {
    orchUrl = centralOrchUrl;
    orchDirectToken = centralOrchToken;
  } else if (envOrchComplete) {
    orchUrl = envOrchUrl;
    if (envOrchDirect !== undefined) {
      orchDirectToken = envOrchDirect;
    } else if (envOrchVaultFile !== undefined) {
      orchVaultEnvFile = envOrchVaultFile;
      orchVaultSecretPath = nonEmpty(bootstrapEnv.HANIEL_ORCH_VAULT_SECRET_PATH);
      orchVaultSecretKey = nonEmpty(bootstrapEnv.HANIEL_ORCH_VAULT_SECRET_KEY);
    } else {
      orchTokenFile = envOrchFile;
    }
  }

  const raw: Record<string, unknown> = {
    SOULSTREAM_NODE_ID: bootstrapEnv.SOULSTREAM_NODE_ID,
    SOULSTREAM_UPSTREAM_URL: bootstrapEnv.SOULSTREAM_UPSTREAM_URL,
    AUTH_BEARER_TOKEN: bootstrapEnv.AUTH_BEARER_TOKEN,
    HOST: bootstrapEnv.HOST,
    PORT: String(bootstrapEnv.PORT),
    ENVIRONMENT: bootstrapEnv.ENVIRONMENT,
    MCP_INTERNAL_PORT: String(bootstrapEnv.MCP_INTERNAL_PORT),
    EVENT_OUTBOX_DIR: bootstrapEnv.EVENT_OUTBOX_DIR,
    AGENT_PROFILE_CACHE_PATH: bootstrapEnv.AGENT_PROFILE_CACHE_PATH,
    LOG_LEVEL: workerDefaults.logLevel,
    DASH_USER_NAME: workerDefaults.dashUserName,
    DASH_USER_PORTRAIT: node.dashUserPortrait,
    JWT_SECRET: authBoundary.jwtSecret,
    LLM_OPENAI_API_KEY: integrations.llmOpenaiApiKey,
    LLM_ANTHROPIC_API_KEY: integrations.llmAnthropicApiKey,
    CODEX_API_KEY: integrations.codexApiKey,
    CODEX_CLI_PATH: node.codexCliPath ?? undefined,
    AGY_CLI_PATH: node.agyCliPath ?? undefined,
    CODEX_APP_SERVER_REQUEST_TIMEOUT_MS:
      workerDefaults.codexAppServerRequestTimeoutMs ?? undefined,
    CODEX_APP_SERVER_STARTUP_TIMEOUT_MS:
      workerDefaults.codexAppServerStartupTimeoutMs ?? undefined,
    CODEX_DETACHED_RESULT_RETENTION_MS: String(workerDefaults.codexDetachedResultRetentionMs),
    SOUL_RUNNER_PROCESS_ENABLED: String(node.soulRunnerProcessEnabled),
    SOUL_RUNNER_STATE_DIR: node.soulRunnerStateDir ?? undefined,
    SOUL_RUNNER_ARTIFACT_DIR: node.soulRunnerArtifactDir ?? undefined,
    SOUL_RUNNER_RELEASES_DIR: node.soulRunnerReleasesDir ?? undefined,
    SOUL_RUNNER_LEASE_TIMEOUT_MS: String(workerDefaults.soulRunnerLeaseTimeoutMs),
    SOUL_RUNNER_REAPER_INTERVAL_MS: String(workerDefaults.soulRunnerReaperIntervalMs),
    SOUL_RUNNER_TERMINAL_RETENTION_MS: String(workerDefaults.soulRunnerTerminalRetentionMs),
    AGENTS_CONFIG_PATH: node.agentsConfigPath ?? undefined,
    MODEL_CATALOG_GROUPS: node.modelCatalogGroups.join(","),
    SOULSTREAM_BACKENDS:
      node.soulstreamBackends === null ? "" : node.soulstreamBackends.join(","),
    INCOMING_FILE_DIR: node.incomingFileDir ?? undefined,
    CLAUDE_AUTH_TOKEN_PATH: node.claudeAuthTokenPath ?? undefined,
    CLAUDE_ACCOUNT_POOL_ENABLED: String(workerDefaults.claudeAccountPoolEnabled),
    CLAUDE_ACCOUNTS_DIR: node.claudeAccountsDir ?? undefined,
    CLAUDE_SHARED_HOME_DIR: node.claudeSharedHomeDir ?? undefined,
    CLAUDE_SESSION_RUNTIME_V2_ENABLED: String(workerDefaults.claudeSessionRuntimeV2Enabled),
    CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: String(workerDefaults.claudeSessionRuntimeIdleTtlMs),
    CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: String(workerDefaults.claudeSessionRuntimeMaxEntries),
    CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS:
      String(workerDefaults.claudeSessionRuntimeTurnTimeoutMs),
    CLAUDE_BACKGROUND_FOLLOWUP_DEADLINE_MS:
      String(workerDefaults.claudeBackgroundFollowupDeadlineMs),
    CLAUDE_BACKGROUND_RETENTION_CAP_MS:
      String(workerDefaults.claudeBackgroundRetentionCapMs),
    ATOM_ENABLED: String(atom.enabled),
    ATOM_SERVER_URL: atom.serverUrl,
    ATOM_RULE_ROOT_IDS: atom.ruleRootIds.join(","),
    MCP_ENABLED: String(workerDefaults.mcpEnabled),
    MCP_PATH: workerDefaults.mcpPath,
    MCP_REQUIRE_AUTH: String(workerDefaults.mcpRequireAuth),
    MCP_ALLOWED_HOSTS: workerDefaults.mcpAllowedHosts.join(","),
    WORKTREE_MCP_ENABLED: String(node.worktreeMcpEnabled),
    WORKTREE_CREATE_TIMEOUT_MS: String(node.worktreeCreateTimeoutMs),
    WORKTREE_PROJECTS_ROOT: node.worktreeProjectsRoot ?? undefined,
    SESSION_ISOLATION_MODE: node.sessionIsolationMode,
    SESSION_ISOLATION_PASTA_PATH: node.sessionIsolationPastaPath ?? undefined,
    SESSION_ISOLATION_LOCAL_MCP: workerDefaults.sessionIsolationLocalMcp ?? undefined,
    SESSION_ISOLATION_TEST_DATABASE: node.sessionIsolationTestDatabase ?? undefined,
    SESSION_ISOLATION_TEST_DATABASE_URL: workerDefaults.sessionIsolationTestDatabaseUrl,
    HANIEL_DASHBOARD_URL: dashboardUrl,
    HANIEL_DASHBOARD_TOKEN_FILE: dashboardTokenFile,
    HANIEL_ORCH_URL: orchUrl,
    HANIEL_ORCH_TOKEN_FILE: orchTokenFile,
    HANIEL_ORCH_VAULT_ENV_FILE: orchVaultEnvFile,
    HANIEL_ORCH_VAULT_SECRET_PATH: orchVaultSecretPath,
    HANIEL_ORCH_VAULT_SECRET_KEY: orchVaultSecretKey,
  };
  if (options.portable === true) {
    for (const key of PORTABLE_OVERRIDE_KEYS) {
      const value = rawEnv[key];
      if (value !== undefined) raw[key] = value;
    }
  }
  const parsed = DeferredEnvSchema.parse(raw) as Env;
  const agentCommonFilesDir = node.agentCommonFilesDir ?? rawAgentCommonFilesDir;
  return {
    ...parsed,
    opencodeGoApiKey: integrations.opencodeGoApiKey,
    ...(dashboardDirectToken !== undefined ? { hanielDashboardToken: dashboardDirectToken } : {}),
    ...(orchDirectToken !== undefined ? { hanielOrchToken: orchDirectToken } : {}),
    ...(agentCommonFilesDir !== undefined ? { agentCommonFilesDir } : {}),
  };
}
