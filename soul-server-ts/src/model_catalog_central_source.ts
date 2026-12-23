import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeFileAtomically } from "@soulstream/atomic-file-rename";
import { EMPTY_MODEL_CATALOG, mergeDiscoveredModels, ModelCatalogSchema, parseModelCatalogGroups, parseModelCatalogYaml, type DiscoveredModel, type ModelCatalogConfig } from "@soulstream/model-catalog";
import { z } from "zod";
import { assertCatalogDefaultsDeliverable, type EffortCapabilities } from "./model_catalog.js";

const RuntimeResponseSchema = z.object({ value: ModelCatalogSchema.nullable(), version: z.number().int().nonnegative() });

type Options = {
  effectivePath: string;
  runtimeUrl: string;
  headers?: Readonly<Record<string, string>>;
  logger: { warn(bindings: Record<string, unknown>, message: string): void };
  enabledGroups: string | null | undefined;
  effortCapabilities: EffortCapabilities;
  fetchRuntime?: () => Promise<unknown>;
  discovered?: () => readonly DiscoveredModel[];
};

export class ModelCatalogCentralSource {
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private document: ModelCatalogConfig | undefined;
  private centralAbsent = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly options: Options) {}

  async initialize(): Promise<void> {
    await this.refresh();
    try {
      const cached = await this.readCatalog(this.options.effectivePath);
      this.document ??= cached;
    } catch {
      await this.writeCatalog(EMPTY_MODEL_CATALOG);
    }
    if (this.centralAbsent) await this.applyDiscovered();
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
      if (response.value !== null) {
        const document = this.validate(response.value);
        this.centralAbsent = false;
        await this.writeCatalog(document);
      } else if (!this.centralAbsent) {
        this.centralAbsent = true;
        await this.applyDiscovered();
      }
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

  applyDiscovered(): Promise<void> {
    const written = this.writing.then(() => this.writeEffective());
    this.writing = written.catch(() => {});
    return written;
  }

  private writeCatalog(document: ModelCatalogConfig): Promise<void> {
    this.document = document;
    return this.applyDiscovered();
  }

  private async writeEffective(): Promise<void> {
    if (!this.document) return;
    const catalog = mergeDiscoveredModels(this.document, this.deliverableDiscovered(), { refreshAutomatic: this.centralAbsent });
    try {
      if (isDeepStrictEqual(await this.readCatalog(this.options.effectivePath), catalog)) return;
    } catch {}
    await mkdir(dirname(this.options.effectivePath), { recursive: true });
    await writeFileAtomically(this.options.effectivePath, JSON.stringify(catalog));
  }

  private deliverableDiscovered(): DiscoveredModel[] {
    return (this.options.discovered?.() ?? []).map((found) => {
      const capability: readonly string[] | undefined = this.options.effortCapabilities[found.backend];
      if (!capability || !found.default_effort || capability.includes(found.default_effort)) return found;
      const { default_effort: _undeliverable, ...rest } = found;
      return rest;
    });
  }
}
