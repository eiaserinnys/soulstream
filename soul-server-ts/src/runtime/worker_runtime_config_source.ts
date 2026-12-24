import { readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { Logger } from "pino";
import { z } from "zod";

import { writeFileAtomically } from "@soulstream/atomic-file-rename";
import type { Env } from "../config.js";
import {
  resolvedWorkerRuntimeConfigSchema,
  workerRuntimeConfigResponseSchema,
  type ResolvedWorkerRuntimeConfig,
  type WorkerSeedPayload,
} from "./worker_runtime_config_types.js";

const WorkerRuntimeConfigCacheSchema = z.object({
  schema_version: z.literal(1),
  fetched_at: z.string(),
  nodeId: z.string(),
  config: resolvedWorkerRuntimeConfigSchema,
});

export interface WorkerRuntimeConfigSourceOptions {
  readonly nodeId: string;
  readonly runtimeUrl: string;
  readonly seedUrl: string;
  readonly cachePath: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly logger: Pick<Logger, "info" | "warn">;
  readonly fetchImpl?: typeof fetch;
  readonly seedPayload?: WorkerSeedPayload;
  readonly refreshIntervalMs?: number;
  readonly retryIntervalMs?: number;
  readonly fetchTimeoutMs?: number;
  readonly now?: () => Date;
}

/**
 * 중앙 DB(`orch` worker-config API)에서 이 노드의 런타임 설정을 읽어 메모리에 두고
 * 노드 데이터 폴더의 last-known-good 캐시에 원자적으로 보존한다.
 * 중앙에 닿지 못하면 직전에 받은 설정(또는 캐시)을 그대로 유지한다.
 */
type FetchOutcome = "ok" | "retryable" | "fatal";

export class WorkerRuntimeConfigSource {
  private current: ResolvedWorkerRuntimeConfig | null = null;
  private timer: NodeJS.Timeout | null = null;
  private refreshInFlight: Promise<FetchOutcome> | null = null;
  private seeded = false;
  private stopped = false;
  private waitTimer: NodeJS.Timeout | null = null;
  private waitResolve: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: WorkerRuntimeConfigSourceOptions) {}

  async start(): Promise<void> {
    await this.loadCache();
    const hasCache = this.current !== null;
    await this.seedWithOutcome();
    if (hasCache) {
      await this.refreshOutcome();
    } else {
      await this.waitForInitialConfig();
    }
    if (!this.timer && !this.stopped) {
      this.timer = setInterval(() => {
        if (!this.refreshInFlight) void this.refresh();
      }, this.options.refreshIntervalMs ?? 60_000);
      this.timer.unref();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    const resolve = this.waitResolve;
    this.waitResolve = null;
    resolve?.();
  }

  get(): ResolvedWorkerRuntimeConfig | null {
    return this.current;
  }

  onUpdate(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async refresh(): Promise<boolean> {
    return (await this.refreshOutcome()) === "ok";
  }

  private async refreshOutcome(): Promise<FetchOutcome> {
    if (this.refreshInFlight) return await this.refreshInFlight;
    this.refreshInFlight = this.fetchRuntime();
    try {
      return await this.refreshInFlight;
    } finally {
      this.refreshInFlight = null;
    }
  }

  private async waitForInitialConfig(): Promise<void> {
    const retryIntervalMs = this.options.retryIntervalMs ?? 5_000;
    while (!this.stopped) {
      if (!this.seeded) await this.seedWithOutcome();
      const outcome = await this.refreshOutcome();
      if (outcome === "ok" || outcome === "fatal") return;
      this.options.logger.warn(
        { retryIntervalMs },
        "Worker runtime config is unavailable; waiting before retrying",
      );
      await this.wait(retryIntervalMs);
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopped) {
        resolve();
        return;
      }
      this.waitResolve = resolve;
      this.waitTimer = setTimeout(() => {
        this.waitTimer = null;
        this.waitResolve = null;
        resolve();
      }, ms);
    });
  }

  private async fetchRuntime(): Promise<FetchOutcome> {
    const { nodeId, runtimeUrl, fetchImpl = fetch, fetchTimeoutMs = 10_000 } = this.options;
    const url = new URL(runtimeUrl);
    url.searchParams.set("node_id", nodeId);
    try {
      const response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: this.options.headers,
        signal: AbortSignal.timeout(fetchTimeoutMs),
      });
      if (!response.ok) {
        const outcome: FetchOutcome = response.status >= 500 ? "retryable" : "fatal";
        this.options.logger.warn(
          { error: `HTTP ${response.status}` },
          "Worker runtime config refresh failed; keeping last-known config",
        );
        return outcome;
      }
      let parsed: ReturnType<typeof workerRuntimeConfigResponseSchema.parse>;
      try {
        parsed = workerRuntimeConfigResponseSchema.parse(await response.json());
      } catch (error) {
        this.options.logger.warn(
          { error: errorMessage(error) },
          "Worker runtime config refresh failed; keeping last-known config",
        );
        return isAbortError(error) ? "retryable" : "fatal";
      }
      const previous = this.current;
      this.current = parsed.config;
      try {
        await writeCache(this.options.cachePath, this.options.now?.() ?? new Date(), nodeId, parsed.config);
      } catch (error) {
        this.options.logger.warn(
          { error: errorMessage(error), cachePath: this.options.cachePath },
          "Worker runtime config fetched but cache could not be persisted",
        );
      }
      if (!isDeepStrictEqual(previous, parsed.config)) {
        for (const listener of this.listeners) {
          try {
            listener();
          } catch (error) {
            this.options.logger.warn(
              { error: errorMessage(error) },
              "Worker runtime config update listener failed",
            );
          }
        }
      }
      return "ok";
    } catch (error) {
      this.options.logger.warn(
        { error: errorMessage(error) },
        "Worker runtime config refresh failed; keeping last-known config",
      );
      return "retryable";
    }
  }

  private async loadCache(): Promise<void> {
    try {
      const raw = await readFile(this.options.cachePath, "utf8");
      const cache = WorkerRuntimeConfigCacheSchema.parse(JSON.parse(raw));
      if (cache.nodeId !== this.options.nodeId) {
        this.options.logger.warn(
          { cacheNodeId: cache.nodeId, nodeId: this.options.nodeId },
          "Ignoring worker runtime config cache for a different node",
        );
        return;
      }
      if (this.current === null) this.current = cache.config;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      this.options.logger.warn(
        { error: errorMessage(error), cachePath: this.options.cachePath },
        "Ignoring unreadable worker runtime config cache",
      );
    }
  }

  private async seedWithOutcome(): Promise<FetchOutcome> {
    if (this.seeded || !this.options.seedPayload) return "ok";
    const { seedUrl, fetchImpl = fetch, fetchTimeoutMs = 10_000 } = this.options;
    try {
      const response = await fetchImpl(seedUrl, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.options.headers },
        body: JSON.stringify(this.options.seedPayload),
        signal: AbortSignal.timeout(fetchTimeoutMs),
      });
      if (!response.ok) {
        this.options.logger.warn(
          { status: response.status },
          "Worker runtime config seed was not accepted; keeping the last known config or environment",
        );
        if (response.status >= 500) return "retryable";
        this.seeded = true;
        return "fatal";
      }
      this.seeded = true;
      return "ok";
    } catch (error) {
      this.options.logger.warn(
        { error: errorMessage(error) },
        "Worker runtime config seed failed; keeping the last known config or environment",
      );
      return "retryable";
    }
  }
}

async function writeCache(
  path: string,
  now: Date,
  nodeId: string,
  config: ResolvedWorkerRuntimeConfig,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomically(
    path,
    JSON.stringify({
      schema_version: 1,
      fetched_at: now.toISOString(),
      nodeId,
      config,
    }),
    0o600,
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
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
    worktreeMcpEnabled: env.WORKTREE_MCP_ENABLED,
    worktreeCreateTimeoutMs: env.WORKTREE_CREATE_TIMEOUT_MS,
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
  if (options.portable === true) {
    delete nodeConfig.soulRunnerArtifactDir;
    delete nodeConfig.codexCliPath;
    delete nodeConfig.agentsConfigPath;
  }

  return {
    nodeId: env.SOULSTREAM_NODE_ID,
    workerDefaults: {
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
    },
    atom: {
      enabled: env.ATOM_ENABLED === true,
      serverUrl: atomServerUrl ?? "",
      ruleRootIds: [...atomRuleRootIds],
    },
    integrations: {
      llmOpenaiApiKey: env.LLM_OPENAI_API_KEY ?? "",
      llmAnthropicApiKey: env.LLM_ANTHROPIC_API_KEY ?? "",
      codexApiKey: env.CODEX_API_KEY ?? "",
      hanielOrchUrl: hanielOrchUrl ?? null,
      hanielOrchToken: orchToken ?? "",
    },
    nodeConfig,
  };
}
