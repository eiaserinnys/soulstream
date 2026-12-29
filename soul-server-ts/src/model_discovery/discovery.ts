import { MODEL_BACKENDS, type AgentBackend, type DiscoveredModel } from "@soulstream/model-catalog";

import type { DiscoveredModelLogger, DiscoveredModelStore } from "./store.js";

const LOOKUP_TIMEOUT_MS = 60_000;
const REFRESH_INTERVAL_MS = 6 * 60 * 60_000;

/** `undefined` or an empty list keeps the last successful list. */
export type ModelSource = (signal: AbortSignal) => Promise<DiscoveredModel[] | undefined>;
export type ModelSources = Partial<Record<AgentBackend, ModelSource>>;

type Options = { store: DiscoveredModelStore; sources: ModelSources; logger: DiscoveredModelLogger; onClose?: () => void };

export class ModelDiscovery {
  private timer: NodeJS.Timeout | undefined;
  private readonly inFlight = new Map<AgentBackend, Promise<void>>();
  private readonly lookups = new Set<AbortController>();

  constructor(private readonly options: Options) {}

  start(): void {
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, REFRESH_INTERVAL_MS);
    this.timer.unref();
  }

  async refresh(): Promise<void> {
    await Promise.all(MODEL_BACKENDS.map((backend) => this.refreshBackend(backend)));
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.options.onClose?.();
    for (const lookup of this.lookups) lookup.abort(new Error("Model discovery closed"));
  }

  refreshBackend(backend: AgentBackend): Promise<void> | undefined {
    const source = this.options.sources[backend];
    if (!source) return undefined;
    let running = this.inFlight.get(backend);
    if (!running) {
      running = this.lookUp(backend, source).finally(() => { this.inFlight.delete(backend); });
      this.inFlight.set(backend, running);
    }
    return running;
  }

  private async lookUp(backend: AgentBackend, source: ModelSource): Promise<void> {
    const lookup = new AbortController();
    const timeout = setTimeout(() => lookup.abort(new Error("Model lookup timed out")), LOOKUP_TIMEOUT_MS);
    timeout.unref();
    this.lookups.add(lookup);
    try {
      const aborted = new Promise<never>((_, reject) => {
        lookup.signal.addEventListener("abort", () => reject(lookup.signal.reason), { once: true });
      });
      const models = await Promise.race([source(lookup.signal), aborted]);
      if (models?.length) await this.options.store.replace(backend, models);
    } catch (error) {
      this.options.logger.warn({ err: error, backend }, "Model lookup failed; keeping the last successful list");
    } finally {
      clearTimeout(timeout);
      this.lookups.delete(lookup);
    }
  }
}
