import { EMPTY_MODEL_CATALOG, ModelCatalogSchema, modelCatalogReferenceIssues, type ModelCatalogConfig, type ModelPreset } from "@soulstream/model-catalog";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { mergeKnownPresets, type AdvertisedModelPresetLists } from "../model/known_model_presets.js";
import type { ModelCatalogSource } from "../model/model_catalog_source.js";
import { determineCatalogPrice } from "./model_catalog_pricing.js";

type Row = { value: unknown; version: number | string };
type Issue = { path: (string | number)[]; message: string };
export type ModelCatalogResult = { value: ModelCatalogConfig | null; version: number; source: "file" | "settings" };
export class ModelCatalogSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly issues: Issue[] = []) { super(message); }
}

export class ModelCatalogSettings implements ModelCatalogSource {
  private cached: { value: ModelCatalogConfig; version: number } | null = null;
  private revision = 0;
  private loaded = false;
  private timer?: ReturnType<typeof setInterval>;
  private known?: { document: readonly ModelPreset[]; advertised: AdvertisedModelPresetLists; result: readonly ModelPreset[] };

  constructor(private readonly sql: () => Promise<SqlClient>, private readonly file: ModelCatalogSource | undefined,
    private readonly warn: (message: string) => void,
    private readonly advertised: () => AdvertisedModelPresetLists = () => []) {}

  async start(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, 30_000);
    this.timer.unref();
  }
  close(): void { if (this.timer) clearInterval(this.timer); }
  async refresh(): Promise<void> {
    const revision = this.revision;
    try {
      const sql = await this.sql();
      const rows = await sql<Row[]>`SELECT value, version FROM system_settings WHERE setting_key='model_catalog'`;
      const row = rows[0];
      const value = row ? ModelCatalogSchema.parse(row.value) : null;
      if (revision === this.revision && (!row || this.cached?.version !== Number(row.version))) {
        this.cached = row && value ? { value, version: Number(row.version) } : null;
      }
      this.loaded = true;
    } catch (error) { this.warn(`Failed to refresh model catalog: ${String(error)}`); }
  }
  async get(): Promise<ModelCatalogResult> {
    return this.cached ? { ...this.cached, source: "settings" }
      : { value: this.file?.snapshot() ?? null, version: 0, source: "file" };
  }
  runtime(): { value: ModelCatalogConfig | null; version: number } {
    if (!this.loaded) throw new Error("Model catalog settings have not been loaded");
    return this.cached ?? { value: null, version: 0 };
  }
  snapshot(): ModelCatalogConfig {
    return this.cached?.value ?? this.file?.snapshot() ?? EMPTY_MODEL_CATALOG;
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
    const sql = await this.sql();
    const json = sql.json(value);
    const actor = input.updatedBy.trim().toLowerCase();
    const rows = input.expectedVersion === 0
      ? await sql<Row[]>`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
          VALUES ('model_catalog', ${json}, 1, NOW(), ${actor}) ON CONFLICT (setting_key) DO NOTHING RETURNING value, version`
      : await sql<Row[]>`UPDATE system_settings SET value=${json}, version=version+1, updated_at=NOW(), updated_by=${actor}
          WHERE setting_key='model_catalog' AND version=${input.expectedVersion} RETURNING value, version`;
    if (!rows[0]) {
      await this.refresh();
      throw new ModelCatalogSettingsError(409, "MODEL_CATALOG_CONFLICT", "Model catalog changed; reload before saving");
    }
    this.revision++;
    this.loaded = true;
    this.cached = { value, version: Number(rows[0].version) };
    return { ...this.cached, source: "settings" };
  }
}
