import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeFileAtomically } from "@soulstream/atomic-file-rename";
import { MODEL_BACKENDS, type AgentBackend, type DiscoveredModel } from "@soulstream/model-catalog";
import { z } from "zod";

const StoredSchema = z.record(z.string(), z.object({
  fetched_at: z.string(),
  models: z.array(z.object({
    backend: z.enum(MODEL_BACKENDS),
    model: z.string().min(1),
    aliases: z.array(z.string()).optional(),
    label: z.string().min(1).optional(),
    supported_efforts: z.array(z.string()).optional(),
    default_effort: z.string().optional(),
  })),
}));

type Stored = Record<string, { fetched_at: string; models: DiscoveredModel[] }>;

export type DiscoveredModelLogger = { warn(bindings: Record<string, unknown>, message: string): void };

export class DiscoveredModelStore {
  private stored: Stored = {};
  private writing: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => Promise<void> | void>();

  constructor(private readonly path: string, private readonly logger: DiscoveredModelLogger) {}

  async load(): Promise<void> {
    try {
      this.stored = StoredSchema.parse(JSON.parse(await readFile(this.path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      this.logger.warn({ err: error }, "Discovered model list unreadable; starting without it");
    }
  }

  models(): DiscoveredModel[] {
    return MODEL_BACKENDS.flatMap((backend) => this.stored[backend]?.models ?? []);
  }

  subscribe(listener: () => Promise<void> | void): void {
    this.listeners.add(listener);
  }

  async replace(backend: AgentBackend, models: DiscoveredModel[]): Promise<void> {
    const changed = !isDeepStrictEqual(this.stored[backend]?.models, models);
    this.stored = { ...this.stored, [backend]: { fetched_at: new Date().toISOString(), models } };
    const written = this.writing.then(async () => {
      await mkdir(dirname(this.path), { recursive: true });
      await writeFileAtomically(this.path, JSON.stringify(this.stored));
    });
    this.writing = written.catch(() => {});
    await written;
    if (changed) for (const listener of this.listeners) await listener();
  }
}
