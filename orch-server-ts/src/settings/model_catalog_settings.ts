import { EMPTY_MODEL_CATALOG, ModelCatalogSchema, modelCatalogReferenceIssues, type ModelCatalogConfig, type ModelPreset } from "@soulstream/model-catalog";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { mergeKnownPresets, type AdvertisedModelPresetLists } from "../model/known_model_presets.js";
import type { ModelCatalogSource } from "../model/model_catalog_source.js";
import { determineCatalogPrice } from "./model_catalog_pricing.js";
import { VersionedSettingStore } from "./versioned_setting_store.js";

const SETTING_KEY = "model_catalog";
type Issue = { path: (string | number)[]; message: string };
export type ModelCatalogResult = { value: ModelCatalogConfig | null; version: number };
export class ModelCatalogSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly issues: Issue[] = []) { super(message); }
}

export class ModelCatalogSettings implements ModelCatalogSource {
  private cached: { value: ModelCatalogConfig; version: number } | null = null;
  private loaded = false;
  private readonly store: VersionedSettingStore;
  private known?: { document: readonly ModelPreset[]; advertised: AdvertisedModelPresetLists; result: readonly ModelPreset[] };

  constructor(sql: () => Promise<SqlClient>,
    warn: (message: string) => void,
    private readonly advertised: () => AdvertisedModelPresetLists = () => []) {
    this.store = new VersionedSettingStore(sql, warn);
  }

  async start(): Promise<void> {
    await this.refresh();
    this.store.schedule(() => this.refresh());
  }
  close(): void { this.store.close(); }
  refresh(): Promise<void> {
    return this.store.refresh("Failed to refresh model catalog", async read => {
      const row = await read(SETTING_KEY);
      return { row, value: row ? ModelCatalogSchema.parse(row.value) : null };
    }, ({ row, value }, current) => {
      if (current && (!row || this.cached?.version !== Number(row.version))) {
        this.cached = row && value ? { value, version: Number(row.version) } : null;
      }
      this.loaded = true;
    });
  }
  async get(): Promise<ModelCatalogResult> {
    return this.cached ?? { value: null, version: 0 };
  }
  runtime(): { value: ModelCatalogConfig | null; version: number } {
    if (!this.loaded) throw new Error("Model catalog settings have not been loaded");
    return this.cached ?? { value: null, version: 0 };
  }
  snapshot(): ModelCatalogConfig {
    return this.cached?.value ?? EMPTY_MODEL_CATALOG;
  }
  knownPresets(): readonly ModelPreset[] {
    const document = this.snapshot().presets;
    const advertised = this.advertised();
    const memo = this.known;
    if (memo?.document === document && memo.advertised.length === advertised.length
      && memo.advertised.every((list, index) => list === advertised[index])) return memo.result;
    const result = mergeKnownPresets(document, advertised);
    this.known = { document, advertised, result };
    return result;
  }
  async put(input: { value: unknown; expectedVersion: number; updatedBy: string }): Promise<ModelCatalogResult> {
    const prior = (await this.get()).value;
    const raw = input.value;
    const document = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    const price = document?.price_snapshot;
    const priceObject = typeof price === "object" && price !== null && !Array.isArray(price) ? price as Record<string, unknown> : null;
    const candidate = document && priceObject ? { ...document, price_snapshot: { ...priceObject,
      price_version: prior?.price_snapshot.price_version ?? "pending",
      rate_compatible_price_versions: prior?.price_snapshot.rate_compatible_price_versions ?? [],
    } } : raw;
    const parsed = ModelCatalogSchema.safeParse(candidate);
    const found = parsed.success
      ? modelCatalogReferenceIssues(parsed.data, mergeKnownPresets(parsed.data.presets, this.advertised()))
      : parsed.error.issues;
    const issues: Issue[] = found.map(issue => ({ path: issue.path.map(String), message: issue.message }));
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) issues.push({ path: ["expectedVersion"], message: "Expected a non-negative safe integer" });
    if (typeof input.updatedBy !== "string" || !input.updatedBy.trim()) issues.push({ path: ["updatedBy"], message: "Expected a non-empty actor" });
    if (!parsed.success || issues.length) throw new ModelCatalogSettingsError(422, "MODEL_CATALOG_INVALID", "Invalid model catalog", issues);
    const value = { ...parsed.data, price_snapshot: determineCatalogPrice(prior, parsed.data) };
    const row = await this.store.write(SETTING_KEY, value, input.expectedVersion, input.updatedBy);
    if (!row) {
      await this.refresh();
      throw new ModelCatalogSettingsError(409, "MODEL_CATALOG_CONFLICT", "Model catalog changed; reload before saving");
    }
    this.loaded = true;
    this.cached = { value, version: Number(row.version) };
    return this.cached;
  }
}
