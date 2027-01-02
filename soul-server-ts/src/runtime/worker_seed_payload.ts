import { readFileSync } from "node:fs";

import { ZodError } from "zod";

import { parseEnv, type Env } from "../config.js";
import type { WorkerSeedPayload } from "./worker_runtime_config_types.js";

export function parseWorkerSeedEnv(
  raw: NodeJS.ProcessEnv | Record<string, unknown>,
): Env {
  try {
    return parseEnv(raw, { deferNonBootstrapValidation: true });
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    const details = error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Environment validation failed: ${details}`);
  }
}

export type WorkerSeedEnv = Env & {
  hanielDashboardToken?: string | undefined;
  hanielOrchToken?: string | undefined;
};

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function readTokenFile(path: string | undefined): string | undefined {
  if (!path) return undefined;
  try {
    return nonEmpty(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function parseCsv(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

export type ExtractWorkerSeedPayloadOptions = {
  portable?: boolean;
  presentOnly?: boolean;
};

/**
 * 현재 env에 있는 노드별·워커 설정을 중앙 DB 시드 요청 본문으로 조립한다.
 * 중앙 대비 다른 값은 orch가 노드 overrides로 판정한다.
 */
export function extractWorkerSeedPayloadFromEnv(
  env: WorkerSeedEnv,
  rawEnv: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
  options: ExtractWorkerSeedPayloadOptions = {},
): WorkerSeedPayload {
  const presentOnly = options.presentOnly === true;
  const present = (key: string): boolean => nonEmpty(rawEnv[key]) !== undefined;
  const atomRuleRootIds = env.ATOM_RULE_ROOT_IDS;
  const atomServerUrl = nonEmpty(env.ATOM_SERVER_URL);
  const orchToken = nonEmpty(env.hanielOrchToken) ?? readTokenFile(env.HANIEL_ORCH_TOKEN_FILE);
  const dashboardToken =
    nonEmpty(env.hanielDashboardToken) ?? readTokenFile(env.HANIEL_DASHBOARD_TOKEN_FILE) ?? "";
  const hanielOrchUrl = nonEmpty(env.HANIEL_ORCH_URL);

  const rawBackends = rawEnv.SOULSTREAM_BACKENDS;
  const soulstreamBackends =
    rawBackends && rawBackends.trim() ? [...env.SOULSTREAM_BACKENDS] : null;

  const nodeConfig: NonNullable<WorkerSeedPayload["nodeConfig"]> = {
    soulstreamBackends,
    modelCatalogGroups: parseCsv(env.MODEL_CATALOG_GROUPS),
    unitFolderSweepEnabled: env.UNIT_FOLDER_SWEEP_ENABLED,
    worktreeMcpEnabled: env.WORKTREE_MCP_ENABLED,
    worktreeCreateTimeoutMs: env.WORKTREE_CREATE_TIMEOUT_MS,
    maxConcurrentSessions: env.MAX_CONCURRENT_SESSIONS ?? null,
    soulRunnerProcessEnabled: env.SOUL_RUNNER_PROCESS_ENABLED,
    sessionIsolationMode: env.SESSION_ISOLATION_MODE,
    agentsConfigPath: nonEmpty(env.AGENTS_CONFIG_PATH) ?? null,
    agentCommonFilesDir: nonEmpty(rawEnv.AGENT_COMMON_FILES_DIR) ?? null,
    agyCliPath: nonEmpty(env.AGY_CLI_PATH) ?? null,
    codexCliPath: nonEmpty(env.CODEX_CLI_PATH) ?? null,
    claudeAccountsDir: nonEmpty(env.CLAUDE_ACCOUNTS_DIR) ?? null,
    claudeAuthTokenPath: nonEmpty(env.CLAUDE_AUTH_TOKEN_PATH) ?? null,
    claudeSharedHomeDir: nonEmpty(env.CLAUDE_SHARED_HOME_DIR) ?? null,
    dashUserPortrait: env.DASH_USER_PORTRAIT,
    incomingFileDir: nonEmpty(env.INCOMING_FILE_DIR) ?? null,
    soulRunnerStateDir: nonEmpty(env.SOUL_RUNNER_STATE_DIR) ?? null,
    soulRunnerArtifactDir: nonEmpty(env.SOUL_RUNNER_ARTIFACT_DIR) ?? null,
    soulRunnerReleasesDir: nonEmpty(env.SOUL_RUNNER_RELEASES_DIR) ?? null,
    worktreeProjectsRoot: nonEmpty(env.WORKTREE_PROJECTS_ROOT) ?? null,
    sessionIsolationPastaPath: nonEmpty(env.SESSION_ISOLATION_PASTA_PATH) ?? null,
    sessionIsolationTestDatabase: nonEmpty(env.SESSION_ISOLATION_TEST_DATABASE) ?? null,
    hanielDashboardUrl: nonEmpty(env.HANIEL_DASHBOARD_URL) ?? null,
    hanielDashboardToken: dashboardToken,
  };
  if (presentOnly) {
    if (!present("SOULSTREAM_BACKENDS")) delete nodeConfig.soulstreamBackends;
    if (!present("MODEL_CATALOG_GROUPS")) delete nodeConfig.modelCatalogGroups;
    if (!present("UNIT_FOLDER_SWEEP_ENABLED")) delete nodeConfig.unitFolderSweepEnabled;
    if (!present("WORKTREE_MCP_ENABLED")) delete nodeConfig.worktreeMcpEnabled;
    if (!present("WORKTREE_CREATE_TIMEOUT_MS")) delete nodeConfig.worktreeCreateTimeoutMs;
    if (!present("MAX_CONCURRENT_SESSIONS")) delete nodeConfig.maxConcurrentSessions;
    if (!present("SOUL_RUNNER_PROCESS_ENABLED")) delete nodeConfig.soulRunnerProcessEnabled;
    if (!present("SESSION_ISOLATION_MODE")) delete nodeConfig.sessionIsolationMode;
    if (!present("AGENTS_CONFIG_PATH")) delete nodeConfig.agentsConfigPath;
    if (!present("AGENT_COMMON_FILES_DIR")) delete nodeConfig.agentCommonFilesDir;
    if (!present("AGY_CLI_PATH")) delete nodeConfig.agyCliPath;
    if (!present("CODEX_CLI_PATH")) delete nodeConfig.codexCliPath;
    if (!present("CLAUDE_ACCOUNTS_DIR")) delete nodeConfig.claudeAccountsDir;
    if (!present("CLAUDE_AUTH_TOKEN_PATH")) delete nodeConfig.claudeAuthTokenPath;
    if (!present("CLAUDE_SHARED_HOME_DIR")) delete nodeConfig.claudeSharedHomeDir;
    if (!present("DASH_USER_PORTRAIT")) delete nodeConfig.dashUserPortrait;
    if (!present("INCOMING_FILE_DIR")) delete nodeConfig.incomingFileDir;
    if (!present("SOUL_RUNNER_STATE_DIR")) delete nodeConfig.soulRunnerStateDir;
    if (!present("SOUL_RUNNER_ARTIFACT_DIR")) delete nodeConfig.soulRunnerArtifactDir;
    if (!present("SOUL_RUNNER_RELEASES_DIR")) delete nodeConfig.soulRunnerReleasesDir;
    if (!present("WORKTREE_PROJECTS_ROOT")) delete nodeConfig.worktreeProjectsRoot;
    if (!present("SESSION_ISOLATION_PASTA_PATH")) delete nodeConfig.sessionIsolationPastaPath;
    if (!present("SESSION_ISOLATION_TEST_DATABASE")) delete nodeConfig.sessionIsolationTestDatabase;
    if (!present("HANIEL_DASHBOARD_URL")) delete nodeConfig.hanielDashboardUrl;
    if (!present("HANIEL_DASHBOARD_TOKEN_FILE") && env.hanielDashboardToken === undefined) {
      delete nodeConfig.hanielDashboardToken;
    }
  }
  if (options.portable === true) {
    delete nodeConfig.soulRunnerArtifactDir;
    delete nodeConfig.codexCliPath;
    delete nodeConfig.agentsConfigPath;
  }

  const workerDefaults: NonNullable<WorkerSeedPayload["workerDefaults"]> = {
    logLevel: env.LOG_LEVEL,
    dashUserName: env.DASH_USER_NAME,
    mcpEnabled: env.MCP_ENABLED,
    mcpPath: env.MCP_PATH,
    mcpRequireAuth: env.MCP_REQUIRE_AUTH,
    mcpAllowedHosts: env.MCP_ALLOWED_HOSTS,
    claudeAccountPoolEnabled: env.CLAUDE_ACCOUNT_POOL_ENABLED,
    claudeSessionRuntimeV2Enabled: env.CLAUDE_SESSION_RUNTIME_V2_ENABLED,
    claudeSessionRuntimeIdleTtlMs: env.CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS,
    claudeSessionRuntimeMaxEntries: env.CLAUDE_SESSION_RUNTIME_MAX_ENTRIES,
    claudeSessionRuntimeTurnTimeoutMs: env.CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS,
    claudeBackgroundFollowupDeadlineMs: env.CLAUDE_BACKGROUND_FOLLOWUP_DEADLINE_MS,
    claudeBackgroundRetentionCapMs: env.CLAUDE_BACKGROUND_RETENTION_CAP_MS,
    codexAppServerRequestTimeoutMs: env.CODEX_APP_SERVER_REQUEST_TIMEOUT_MS,
    codexAppServerStartupTimeoutMs: env.CODEX_APP_SERVER_STARTUP_TIMEOUT_MS,
    codexDetachedResultRetentionMs: env.CODEX_DETACHED_RESULT_RETENTION_MS,
    soulRunnerLeaseTimeoutMs: env.SOUL_RUNNER_LEASE_TIMEOUT_MS,
    soulRunnerReaperIntervalMs: env.SOUL_RUNNER_REAPER_INTERVAL_MS,
    soulRunnerTerminalRetentionMs: env.SOUL_RUNNER_TERMINAL_RETENTION_MS,
    sessionIsolationLocalMcp: env.SESSION_ISOLATION_LOCAL_MCP ?? null,
    sessionIsolationTestDatabaseUrl: env.SESSION_ISOLATION_TEST_DATABASE_URL ?? "",
  };
  const atom: NonNullable<WorkerSeedPayload["atom"]> = {
    enabled: env.ATOM_ENABLED === true,
    serverUrl: atomServerUrl ?? "",
    ruleRootIds: [...atomRuleRootIds],
  };
  const integrations: NonNullable<WorkerSeedPayload["integrations"]> = {
    llmOpenaiApiKey: env.LLM_OPENAI_API_KEY ?? "",
    llmAnthropicApiKey: env.LLM_ANTHROPIC_API_KEY ?? "",
    codexApiKey: env.CODEX_API_KEY ?? "",
    hanielOrchUrl: hanielOrchUrl ?? null,
    hanielOrchToken: orchToken ?? "",
  };
  if (presentOnly) {
    if (!present("LOG_LEVEL")) delete workerDefaults.logLevel;
    if (!present("DASH_USER_NAME")) delete workerDefaults.dashUserName;
    if (!present("MCP_ENABLED")) delete workerDefaults.mcpEnabled;
    if (!present("MCP_PATH")) delete workerDefaults.mcpPath;
    if (!present("MCP_REQUIRE_AUTH")) delete workerDefaults.mcpRequireAuth;
    if (!present("MCP_ALLOWED_HOSTS")) delete workerDefaults.mcpAllowedHosts;
    if (!present("CLAUDE_ACCOUNT_POOL_ENABLED")) delete workerDefaults.claudeAccountPoolEnabled;
    if (!present("CLAUDE_SESSION_RUNTIME_V2_ENABLED")) {
      delete workerDefaults.claudeSessionRuntimeV2Enabled;
    }
    if (!present("CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS")) {
      delete workerDefaults.claudeSessionRuntimeIdleTtlMs;
    }
    if (!present("CLAUDE_SESSION_RUNTIME_MAX_ENTRIES")) {
      delete workerDefaults.claudeSessionRuntimeMaxEntries;
    }
    if (!present("CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS")) {
      delete workerDefaults.claudeSessionRuntimeTurnTimeoutMs;
    }
    if (!present("CLAUDE_BACKGROUND_FOLLOWUP_DEADLINE_MS")) {
      delete workerDefaults.claudeBackgroundFollowupDeadlineMs;
    }
    if (!present("CLAUDE_BACKGROUND_RETENTION_CAP_MS")) {
      delete workerDefaults.claudeBackgroundRetentionCapMs;
    }
    if (!present("CODEX_APP_SERVER_REQUEST_TIMEOUT_MS")) {
      delete workerDefaults.codexAppServerRequestTimeoutMs;
    }
    if (!present("CODEX_APP_SERVER_STARTUP_TIMEOUT_MS")) {
      delete workerDefaults.codexAppServerStartupTimeoutMs;
    }
    if (!present("CODEX_DETACHED_RESULT_RETENTION_MS")) {
      delete workerDefaults.codexDetachedResultRetentionMs;
    }
    if (!present("SOUL_RUNNER_LEASE_TIMEOUT_MS")) delete workerDefaults.soulRunnerLeaseTimeoutMs;
    if (!present("SOUL_RUNNER_REAPER_INTERVAL_MS")) delete workerDefaults.soulRunnerReaperIntervalMs;
    if (!present("SOUL_RUNNER_TERMINAL_RETENTION_MS")) {
      delete workerDefaults.soulRunnerTerminalRetentionMs;
    }
    if (!present("SESSION_ISOLATION_LOCAL_MCP")) delete workerDefaults.sessionIsolationLocalMcp;
    if (!present("SESSION_ISOLATION_TEST_DATABASE_URL")) {
      delete workerDefaults.sessionIsolationTestDatabaseUrl;
    }
    if (!present("ATOM_ENABLED")) delete atom.enabled;
    if (!present("ATOM_SERVER_URL")) delete atom.serverUrl;
    if (!present("ATOM_RULE_ROOT_IDS")) delete atom.ruleRootIds;
    if (!present("LLM_OPENAI_API_KEY")) delete integrations.llmOpenaiApiKey;
    if (!present("LLM_ANTHROPIC_API_KEY")) delete integrations.llmAnthropicApiKey;
    if (!present("CODEX_API_KEY")) delete integrations.codexApiKey;
    if (!present("HANIEL_ORCH_URL")) delete integrations.hanielOrchUrl;
    if (!present("HANIEL_ORCH_TOKEN_FILE") && env.hanielOrchToken === undefined) {
      delete integrations.hanielOrchToken;
    }
  }
  return { nodeId: env.SOULSTREAM_NODE_ID, workerDefaults, atom, integrations, nodeConfig };
}
