import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { writeFileAtomically } from "@soulstream/atomic-file-rename";
import type { AtomFetchConfig } from "./context/atom_context.js";

const RuntimeSchema = z.object({ version: z.number().int().nonnegative(), defaultId: z.string().nullable(), instances: z.array(z.object({
  id: z.string().min(1), label: z.string(), serverUrl: z.string().url(), publicUrl: z.string().nullable(), rootNodeId: z.string().nullable(), apiKey: z.string(),
})) });
type Runtime = z.infer<typeof RuntimeSchema>;
type Options = { cachePath: string; runtimeUrl: string; headers?: Readonly<Record<string, string>>; logger: Pick<Logger, "warn">; fetchRuntime?: () => Promise<unknown> };

export class AtomInstanceSource {
  private value: Runtime = { version: 0, defaultId: null, instances: [] };
  private hasValue = false;
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly options: Options) {}
  snapshot = (): Runtime => this.value;
  async initialize(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, 30_000);
    this.timer.unref();
  }
  close(): void { if (this.timer) clearInterval(this.timer); }
  async refresh(): Promise<void> {
    try {
      const raw = this.options.fetchRuntime ? await this.options.fetchRuntime() : await this.fetchRuntime();
      this.value = RuntimeSchema.parse(raw);
      this.hasValue = true;
      await mkdir(dirname(this.options.cachePath), { recursive: true });
      await writeFileAtomically(this.options.cachePath, JSON.stringify(this.value));
    } catch {
      if (!this.hasValue) {
        try { this.value = RuntimeSchema.parse(JSON.parse(await readFile(this.options.cachePath, "utf8"))); this.hasValue = true; }
        catch { this.options.logger.warn("Atom instances unavailable; no cached registry"); }
      }
      if (this.hasValue) this.options.logger.warn("Atom instances unavailable; using the last registry");
    }
  }
  config(): AtomFetchConfig {
    const source = this;
    return {
      get defaultId() { return source.value.defaultId; },
      get instances() { return source.value.instances; },
      get enabled() { return source.value.instances.length > 0; },
      get serverUrl() { return source.value.instances.find(item => item.id === source.value.defaultId)?.serverUrl ?? ""; },
      get apiKey() { return source.value.instances.find(item => item.id === source.value.defaultId)?.apiKey ?? ""; },
    };
  }
  private async fetchRuntime(): Promise<unknown> {
    const response = await fetch(this.options.runtimeUrl, { headers: this.options.headers, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Atom runtime returned ${response.status}`);
    return response.json();
  }
}
