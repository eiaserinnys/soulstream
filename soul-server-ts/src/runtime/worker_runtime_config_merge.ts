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

/**
 * 부트스트랩 env에 중앙 DB 설정을 병합한다.
 * `central`이 있으면 부트스트랩 키만 env에서 유지하고 나머지 필드는 중앙 값을 정본으로 삼는다.
 */
export function applyCentralWorkerRuntimeConfig(
  bootstrapEnv: Env,
  central: ResolvedWorkerRuntimeConfig | null,
  rawEnv: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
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
    HANIEL_DASHBOARD_URL: node.hanielDashboardUrl ?? undefined,
    HANIEL_DASHBOARD_TOKEN_FILE: undefined,
    HANIEL_ORCH_URL: integrations.hanielOrchUrl ?? undefined,
    HANIEL_ORCH_TOKEN_FILE: undefined,
    HANIEL_ORCH_VAULT_ENV_FILE: undefined,
    HANIEL_ORCH_VAULT_SECRET_PATH: undefined,
    HANIEL_ORCH_VAULT_SECRET_KEY: undefined,
  };
  const parsed = DeferredEnvSchema.parse(raw) as Env;
  const agentCommonFilesDir = node.agentCommonFilesDir ?? rawAgentCommonFilesDir;
  return {
    ...parsed,
    opencodeGoApiKey: integrations.opencodeGoApiKey,
    hanielOrchToken: integrations.hanielOrchToken,
    hanielDashboardToken: node.hanielDashboardToken,
    ...(agentCommonFilesDir !== undefined ? { agentCommonFilesDir } : {}),
  };
}
