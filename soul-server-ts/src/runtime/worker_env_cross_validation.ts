import { statSync } from "node:fs";
import { isAbsolute } from "node:path";

import { assertRunnerStateDirectoryCompatible } from "../runner/runner_process_paths.js";
import {
  parseIsolationLocalMcpList,
  parseIsolationTestDatabasePair,
} from "../security/session_isolation_runtime.js";

export type WorkerEnvCrossValidationInput = {
  PORT: number;
  MCP_INTERNAL_PORT?: number | undefined;
  HOST: string;
  ENVIRONMENT: "development" | "production";
  AUTH_BEARER_TOKEN: string;
  MCP_ENABLED: boolean;
  MCP_REQUIRE_AUTH: boolean;
  MCP_ALLOWED_HOSTS: readonly string[];
  CLAUDE_ACCOUNT_POOL_ENABLED: boolean;
  CLAUDE_ACCOUNTS_DIR?: string | undefined;
  CLAUDE_SHARED_HOME_DIR?: string | undefined;
  SOUL_RUNNER_PROCESS_ENABLED: boolean;
  SOUL_RUNNER_STATE_DIR?: string | undefined;
  SOUL_RUNNER_ARTIFACT_DIR?: string | undefined;
  SOUL_RUNNER_RELEASES_DIR?: string | undefined;
  WORKTREE_MCP_ENABLED: boolean;
  WORKTREE_PROJECTS_ROOT?: string | undefined;
  SESSION_ISOLATION_MODE: "off" | "enforce";
  SESSION_ISOLATION_PASTA_PATH?: string | undefined;
  SESSION_ISOLATION_LOCAL_MCP?: string | undefined;
  SESSION_ISOLATION_TEST_DATABASE?: string | undefined;
  SESSION_ISOLATION_TEST_DATABASE_URL?: string | undefined;
  HANIEL_DASHBOARD_URL?: string | undefined;
  HANIEL_DASHBOARD_TOKEN_FILE?: string | undefined;
  HANIEL_ORCH_URL?: string | undefined;
  HANIEL_ORCH_TOKEN_FILE?: string | undefined;
  HANIEL_ORCH_VAULT_ENV_FILE?: string | undefined;
  HANIEL_ORCH_VAULT_SECRET_PATH?: string | undefined;
  HANIEL_ORCH_VAULT_SECRET_KEY?: string | undefined;
  hanielDashboardToken?: string | undefined;
  hanielOrchToken?: string | undefined;
};

export type WorkerEnvValidationIssue = {
  path: PropertyKey[];
  message: string;
};

const nonEmpty = (value: string | undefined): value is string =>
  value !== undefined && value !== "";

export function collectWorkerEnvCrossIssues(
  env: WorkerEnvCrossValidationInput,
  platform: NodeJS.Platform = process.platform,
): WorkerEnvValidationIssue[] {
  const issues: WorkerEnvValidationIssue[] = [];
  const add = (path: PropertyKey[], message: string) => {
    issues.push({ path, message });
  };

  const internalMcpPort = env.MCP_INTERNAL_PORT ?? env.PORT + 1;
  if (internalMcpPort > 65_535) {
    add(
      ["MCP_INTERNAL_PORT"],
      "MCP_INTERNAL_PORT or derived PORT+1 must be at most 65535",
    );
  }
  if (internalMcpPort === env.PORT) {
    add(["MCP_INTERNAL_PORT"], "MCP_INTERNAL_PORT must differ from PORT");
  }
  if (env.ENVIRONMENT === "production" && !env.AUTH_BEARER_TOKEN) {
    add(
      ["AUTH_BEARER_TOKEN"],
      "AUTH_BEARER_TOKEN is required when ENVIRONMENT=production",
    );
  }
  if (env.ENVIRONMENT === "production" && env.MCP_ENABLED && !env.MCP_REQUIRE_AUTH) {
    add(
      ["MCP_REQUIRE_AUTH"],
      "MCP_REQUIRE_AUTH must be true when ENVIRONMENT=production and MCP_ENABLED",
    );
  }
  if (env.SESSION_ISOLATION_MODE === "enforce" && !env.MCP_REQUIRE_AUTH) {
    add(
      ["SESSION_ISOLATION_MODE"],
      "SESSION_ISOLATION_MODE=enforce requires MCP_REQUIRE_AUTH=true",
    );
  }
  const isLoopback = env.HOST === "127.0.0.1" || env.HOST === "localhost";
  if (
    env.MCP_ENABLED
    && !isLoopback
    && !env.MCP_REQUIRE_AUTH
    && env.MCP_ALLOWED_HOSTS.length === 0
  ) {
    add(
      ["MCP_ALLOWED_HOSTS"],
      "MCP_ALLOWED_HOSTS or MCP_REQUIRE_AUTH required when HOST is non-loopback and MCP_ENABLED",
    );
  }
  if (env.CLAUDE_ACCOUNT_POOL_ENABLED) {
    if (env.CLAUDE_ACCOUNTS_DIR !== undefined && !isAbsolute(env.CLAUDE_ACCOUNTS_DIR)) {
      add(
        ["CLAUDE_ACCOUNTS_DIR"],
        "CLAUDE_ACCOUNTS_DIR must be an absolute path when account pool is enabled",
      );
    }
    if (env.CLAUDE_SHARED_HOME_DIR !== undefined && !isAbsolute(env.CLAUDE_SHARED_HOME_DIR)) {
      add(
        ["CLAUDE_SHARED_HOME_DIR"],
        "CLAUDE_SHARED_HOME_DIR must be an absolute path when account pool is enabled",
      );
    }
  }
  if (env.SOUL_RUNNER_PROCESS_ENABLED) {
    for (const key of [
      "SOUL_RUNNER_STATE_DIR",
      "SOUL_RUNNER_ARTIFACT_DIR",
      "SOUL_RUNNER_RELEASES_DIR",
    ] as const) {
      if (!env[key]) {
        add([key], `${key} is required when SOUL_RUNNER_PROCESS_ENABLED=true`);
      }
    }
    if (env.SOUL_RUNNER_STATE_DIR && platform !== "win32") {
      try {
        assertRunnerStateDirectoryCompatible(env.SOUL_RUNNER_STATE_DIR);
      } catch (error) {
        add(
          ["SOUL_RUNNER_STATE_DIR"],
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }
  if (env.WORKTREE_MCP_ENABLED) {
    if (!env.WORKTREE_PROJECTS_ROOT) {
      add(
        ["WORKTREE_PROJECTS_ROOT"],
        "WORKTREE_PROJECTS_ROOT is required when WORKTREE_MCP_ENABLED=true",
      );
    } else {
      let existingDirectory = false;
      try {
        existingDirectory = statSync(env.WORKTREE_PROJECTS_ROOT).isDirectory();
      } catch {
        existingDirectory = false;
      }
      if (!isAbsolute(env.WORKTREE_PROJECTS_ROOT) || !existingDirectory) {
        add(
          ["WORKTREE_PROJECTS_ROOT"],
          "WORKTREE_PROJECTS_ROOT must be an absolute existing directory",
        );
      }
    }
  }
  if (env.SESSION_ISOLATION_MODE === "enforce" && platform !== "win32") {
    if (!env.SESSION_ISOLATION_PASTA_PATH) {
      add(
        ["SESSION_ISOLATION_PASTA_PATH"],
        "SESSION_ISOLATION_PASTA_PATH is required when SESSION_ISOLATION_MODE=enforce",
      );
    } else if (!isAbsolute(env.SESSION_ISOLATION_PASTA_PATH)) {
      add(
        ["SESSION_ISOLATION_PASTA_PATH"],
        "SESSION_ISOLATION_PASTA_PATH must be an absolute path",
      );
    }
  }
  const hasTestDatabase = nonEmpty(env.SESSION_ISOLATION_TEST_DATABASE);
  const hasTestDatabaseUrl = nonEmpty(env.SESSION_ISOLATION_TEST_DATABASE_URL);
  if (hasTestDatabase !== hasTestDatabaseUrl) {
    add(
      [hasTestDatabase ? "SESSION_ISOLATION_TEST_DATABASE_URL" : "SESSION_ISOLATION_TEST_DATABASE"],
      "SESSION_ISOLATION_TEST_DATABASE and SESSION_ISOLATION_TEST_DATABASE_URL must be set together",
    );
  }
  const hasDashboardUrl = nonEmpty(env.HANIEL_DASHBOARD_URL);
  const hasDashboardFile = nonEmpty(env.HANIEL_DASHBOARD_TOKEN_FILE);
  const hasDashboardToken = hasDashboardFile || nonEmpty(env.hanielDashboardToken);
  if (hasDashboardUrl !== hasDashboardToken) {
    add(
      [hasDashboardUrl ? "HANIEL_DASHBOARD_TOKEN_FILE" : "HANIEL_DASHBOARD_URL"],
      "HANIEL_DASHBOARD_URL and HANIEL_DASHBOARD_TOKEN_FILE must be set together",
    );
  }
  const orchSources = [
    ["HANIEL_ORCH_TOKEN_FILE", nonEmpty(env.HANIEL_ORCH_TOKEN_FILE)],
    ["HANIEL_ORCH_VAULT_ENV_FILE", nonEmpty(env.HANIEL_ORCH_VAULT_ENV_FILE)],
    ["hanielOrchToken", nonEmpty(env.hanielOrchToken)],
  ] as const;
  const orchSourceKeys = orchSources
    .filter(([, present]) => present)
    .map(([key]) => key);
  const hasOrchUrl = nonEmpty(env.HANIEL_ORCH_URL);
  if (orchSourceKeys.length > 1) {
    add(
      ["HANIEL_ORCH_VAULT_ENV_FILE"],
      "HANIEL_ORCH_TOKEN_FILE and HANIEL_ORCH_VAULT_ENV_FILE are mutually exclusive; set exactly one of them with HANIEL_ORCH_URL",
    );
  } else if (hasOrchUrl !== (orchSourceKeys.length === 1)) {
    add(
      [hasOrchUrl ? (orchSourceKeys[0] ?? "HANIEL_ORCH_TOKEN_FILE") : "HANIEL_ORCH_URL"],
      hasOrchUrl
        ? "HANIEL_ORCH_URL must be set together with exactly one of HANIEL_ORCH_TOKEN_FILE or HANIEL_ORCH_VAULT_ENV_FILE"
        : "HANIEL_ORCH_URL must be set together with HANIEL_ORCH_TOKEN_FILE or HANIEL_ORCH_VAULT_ENV_FILE",
    );
  }
  try {
    parseIsolationLocalMcpList(env.SESSION_ISOLATION_LOCAL_MCP);
  } catch (error) {
    add(
      ["SESSION_ISOLATION_LOCAL_MCP"],
      error instanceof Error ? error.message : String(error),
    );
  }
  try {
    parseIsolationTestDatabasePair(env.SESSION_ISOLATION_TEST_DATABASE);
  } catch (error) {
    add(
      ["SESSION_ISOLATION_TEST_DATABASE"],
      error instanceof Error ? error.message : String(error),
    );
  }
  return issues;
}
