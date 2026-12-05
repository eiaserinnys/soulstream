import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeFileAtomically } from "@soulstream/atomic-file-rename";
import { EMPTY_MODEL_CATALOG, ModelCatalogSchema, parseModelCatalogGroups, parseModelCatalogYaml, type ModelCatalogConfig } from "@soulstream/model-catalog";
import { z } from "zod";
import { assertCatalogDefaultsDeliverable, type EffortCapabilities } from "./model_catalog.js";

const RuntimeResponseSchema = z.object({ value: ModelCatalogSchema.nullable(), version: z.number().int().nonnegative() });

type Options = {
  sourcePath: string;
  effectivePath: string;
  runtimeUrl: string;
  headers?: Readonly<Record<string, string>>;
  logger: { warn(bindings: Record<string, unknown>, message: string): void };
  enabledGroups: string | null | undefined;
  effortCapabilities: EffortCapabilities;
  fetchRuntime?: () => Promise<unknown>;
};

export class ModelCatalogCentralSource {
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(private readonly options: Options) {}

  async initialize(): Promise<void> {
    await this.refresh();
    try {
      await this.readCatalog(this.options.effectivePath);
    } catch {
      await this.writeCatalog(await this.readSource());
    }
    this.timer = setInterval(() => { void this.refresh(); }, 30_000);
    this.timer.unref();
  }

  refresh(): Promise<void> {
    if (!this.inFlight) this.inFlight = this.fetchAndApply().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async fetchAndApply(): Promise<void> {
    try {
      const payload = this.options.fetchRuntime ? await this.options.fetchRuntime() : await this.fetchRuntime();
      const response = RuntimeResponseSchema.parse(payload);
      const catalog = response.value === null ? await this.readSource() : this.validate(response.value);
      await this.writeCatalog(catalog);
    } catch (error) {
      this.options.logger.warn({ err: error }, "Central model catalog unavailable or invalid; keeping the last successful catalog");
    }
  }

  private async fetchRuntime(): Promise<unknown> {
    const response = await fetch(this.options.runtimeUrl, { headers: this.options.headers, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Model catalog runtime returned HTTP ${response.status}`);
    return await response.json();
  }

  private validate(catalog: ModelCatalogConfig): ModelCatalogConfig {
    assertCatalogDefaultsDeliverable(catalog, this.options.effortCapabilities);
    parseModelCatalogGroups(this.options.enabledGroups, catalog);
    return catalog;
  }

  private async readCatalog(path: string): Promise<ModelCatalogConfig> {
    return this.validate(parseModelCatalogYaml(await readFile(path, "utf8")));
  }

  private async readSource(): Promise<ModelCatalogConfig> {
    try {
      return await this.readCatalog(this.options.sourcePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return EMPTY_MODEL_CATALOG;
    }
  }

  private async writeCatalog(catalog: ModelCatalogConfig): Promise<void> {
    try {
      if (isDeepStrictEqual(await this.readCatalog(this.options.effectivePath), catalog)) return;
    } catch {}
    await mkdir(dirname(this.options.effectivePath), { recursive: true });
    await writeFileAtomically(this.options.effectivePath, JSON.stringify(catalog));
  }
}
