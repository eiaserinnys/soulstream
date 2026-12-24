import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { Logger } from "pino";
import { z } from "zod";

import { writeFileAtomically } from "@soulstream/atomic-file-rename";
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
  readonly seedPayload?: WorkerSeedPayload | (() => WorkerSeedPayload);
  readonly refreshIntervalMs?: number;
  readonly retryIntervalMs?: number;
  readonly fetchTimeoutMs?: number;
  readonly now?: () => Date;
  readonly portable?: boolean;
}

/**
 * 중앙 DB(`orch` worker-config API)에서 이 노드의 런타임 설정을 읽어 메모리에 두고
 * 노드 데이터 폴더의 last-known-good 캐시에 원자적으로 보존한다.
 * 중앙에 닿지 못하면 직전에 받은 설정(또는 캐시)을 그대로 유지한다.
 */
type FetchOutcome = "ok" | "retryable" | "fatal";

type RuntimeRequestResult =
  | { kind: "ok" }
  | { kind: "missing-row" }
  | { kind: "retryable" }
  | { kind: "failed" };

const MISSING_ROW_CODES = new Set(["RUNTIME_CONFIG_NODE_NOT_FOUND", "RUNTIME_CONFIG_NOT_FOUND"]);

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
    let outcome = await this.refreshOutcome(true);
    while (outcome === "retryable" && this.current === null && !this.stopped) {
      const retryIntervalMs = this.options.retryIntervalMs ?? 5_000;
      this.options.logger.warn(
        { retryIntervalMs },
        "Worker runtime config is unavailable; waiting before retrying",
      );
      await this.wait(retryIntervalMs);
      if (this.stopped) break;
      outcome = await this.refreshOutcome(true);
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
    return (await this.refreshOutcome(false)) === "ok";
  }

  private async refreshOutcome(allowSeed: boolean): Promise<FetchOutcome> {
    if (this.refreshInFlight) return await this.refreshInFlight;
    this.refreshInFlight = this.fetchRuntime(allowSeed);
    try {
      return await this.refreshInFlight;
    } finally {
      this.refreshInFlight = null;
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

  private async fetchRuntime(allowSeed: boolean): Promise<FetchOutcome> {
    const first = await this.requestRuntime();
    if (first.kind === "ok") return "ok";
    if (first.kind !== "missing-row") return this.failureOutcome(first.kind);
    if (!allowSeed) {
      this.options.logger.warn(
        { nodeId: this.options.nodeId },
        this.current === null
          ? "Worker runtime config row is missing during refresh"
          : "Worker runtime config row is missing during refresh; keeping current config",
      );
      return this.failureOutcome("failed");
    }
    if (!this.seeded) {
      if (!this.options.seedPayload) {
        this.options.logger.warn(
          { nodeId: this.options.nodeId },
          "Worker runtime config row is missing and no seed payload is available",
        );
        return this.failureOutcome("failed");
      }
      const seedOutcome = await this.seedWithOutcome();
      if (seedOutcome !== "ok") {
        return this.failureOutcome(seedOutcome === "retryable" ? "retryable" : "failed");
      }
    }
    const second = await this.requestRuntime();
    if (second.kind === "ok") return "ok";
    if (second.kind === "missing-row") {
      this.options.logger.warn(
        { nodeId: this.options.nodeId },
        "Worker runtime config is still missing after seeding",
      );
      return this.failureOutcome("failed");
    }
    return this.failureOutcome(second.kind);
  }

  private failureOutcome(kind: "retryable" | "failed"): FetchOutcome {
    if (kind === "retryable") return "retryable";
    return this.options.portable === true ? "fatal" : "retryable";
  }

  private async requestRuntime(): Promise<RuntimeRequestResult> {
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
        if (response.status === 404 && await isMissingRowResponse(response)) {
          return { kind: "missing-row" };
        }
        const result: RuntimeRequestResult = response.status >= 500
          ? { kind: "retryable" }
          : { kind: "failed" };
        this.options.logger.warn(
          { error: `HTTP ${response.status}` },
          this.current === null
            ? "Worker runtime config refresh failed"
            : "Worker runtime config refresh failed; keeping last-known config",
        );
        return result;
      }
      let parsed: ReturnType<typeof workerRuntimeConfigResponseSchema.parse>;
      try {
        parsed = workerRuntimeConfigResponseSchema.parse(await response.json());
      } catch (error) {
        this.options.logger.warn(
          { error: errorMessage(error) },
          this.current === null
            ? "Worker runtime config refresh failed"
            : "Worker runtime config refresh failed; keeping last-known config",
        );
        return { kind: isAbortError(error) ? "retryable" : "failed" };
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
      return { kind: "ok" };
    } catch (error) {
      this.options.logger.warn(
        { error: errorMessage(error) },
        this.current === null
          ? "Worker runtime config refresh failed"
          : "Worker runtime config refresh failed; keeping last-known config",
      );
      return { kind: "retryable" };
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
    if (this.seeded) return "ok";
    const seedSource = this.options.seedPayload;
    if (!seedSource) return "ok";
    const { seedUrl, fetchImpl = fetch, fetchTimeoutMs = 10_000 } = this.options;
    let payload: WorkerSeedPayload;
    try {
      payload = typeof seedSource === "function" ? seedSource() : seedSource;
    } catch (error) {
      this.options.logger.warn(
        { error: errorMessage(error) },
        "Worker runtime config seed payload could not be built",
      );
      return "fatal";
    }
    try {
      const response = await fetchImpl(seedUrl, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.options.headers },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(fetchTimeoutMs),
      });
      if (!response.ok) {
        this.options.logger.warn(
          { status: response.status },
          "Worker runtime config seed was not accepted; retrying on the next attempt",
        );
        return response.status >= 500 ? "retryable" : "fatal";
      }
      this.seeded = true;
      return "ok";
    } catch (error) {
      this.options.logger.warn(
        { error: errorMessage(error) },
        "Worker runtime config seed failed; retrying on the next attempt",
      );
      return "retryable";
    }
  }
}

async function isMissingRowResponse(response: Response): Promise<boolean> {
  try {
    const body = await response.json() as unknown;
    if (body === null || typeof body !== "object") return false;
    const detail = (body as { detail?: unknown }).detail;
    if (detail === null || typeof detail !== "object") return false;
    const error = (detail as { error?: unknown }).error;
    if (error === null || typeof error !== "object") return false;
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && MISSING_ROW_CODES.has(code);
  } catch {
    return false;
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
