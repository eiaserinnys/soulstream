import {
  PersistentDefaultsSchema,
  PersistentModelDefaultSchema,
  persistentDefaultsIssues,
  type CatalogDefaultChoice,
  type ModelPreset,
  type PersistentDefaults,
} from "@soulstream/model-catalog";
import { PERSISTENT_FALLBACK_MODELS_MAX } from "@soulstream/wire-schema/persistent-session-settings";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { knownModelPresets, type ModelCatalogSource } from "../model/model_catalog_source.js";

export type PersistentDefaultsResult = {
  value: PersistentDefaults;
  version: number;
  source: "catalog" | "settings";
};
export type PersistentDefaultsUpdate = { value: unknown; expectedVersion: number; updatedBy: string };

type Row = { value: unknown; version: number | string };
type Catalog = ReturnType<ModelCatalogSource["snapshot"]>;
const SettingsValueSchema = PersistentDefaultsSchema.extend({
  // Values stored before the first-choice effort existed omit it; they read as the preset default.
  reasoning_effort: PersistentModelDefaultSchema.shape.reasoning_effort.default(null),
  fallback_models: PersistentDefaultsSchema.shape.fallback_models.max(PERSISTENT_FALLBACK_MODELS_MAX),
});
function antigravityPresetIds(presets: readonly ModelPreset[]): Set<string> {
  return new Set(presets.filter(preset => preset.backend === "antigravity").map(preset => preset.id));
}
/**
 * Drops Antigravity presets from the defaults; the first remaining fallback replaces a dropped primary.
 * When nothing else is left, the catalogue defaults stand in, themselves stripped of Antigravity.
 */
function withoutAntigravity(
  defaults: CatalogDefaultChoice,
  antigravity: ReadonlySet<string>,
  catalogDefaults?: CatalogDefaultChoice,
): CatalogDefaultChoice {
  const fallback_models = defaults.fallback_models.filter(entry => !antigravity.has(entry.model_preset));
  if (defaults.model_preset === undefined || !antigravity.has(defaults.model_preset)) return { ...defaults, fallback_models };
  const [first, ...rest] = fallback_models;
  if (first) return { ...defaults, model_preset: first.model_preset, reasoning_effort: first.reasoning_effort, fallback_models: rest };
  if (!catalogDefaults) return defaults;
  const stripped = withoutAntigravity(catalogDefaults, antigravity);
  // Catalogue defaults may omit the effort; name it so a spread over the stored value cannot keep the hidden model's effort.
  return stripped.model_preset === undefined || antigravity.has(stripped.model_preset) ? defaults : { ...stripped, reasoning_effort: stripped.reasoning_effort ?? null };
}

export class PersistentDefaultsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

/** One process-local cache, shared by all orchestrator catalogue consumers. */
export class PersistentDefaultsSettings implements ModelCatalogSource {
  private cached: Row | null = null;
  private memo?: { catalog: Catalog; row: Row; known: readonly ModelPreset[]; result: Catalog };
  private offMemo?: { base: Catalog; known: readonly ModelPreset[]; result: Catalog };
  private revision = 0;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly sql: () => Promise<SqlClient>,
    private readonly catalog: ModelCatalogSource,
    private readonly warn: (message: string) => void,
    private readonly antigravityEnabled: () => boolean = () => true,
  ) {}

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
      const rows = await sql<Row[]>`SELECT value, version FROM system_settings WHERE setting_key='persistent_defaults'`;
      if (revision === this.revision) {
        const row = rows[0] ?? null;
        if (row && this.cached && Number(row.version) === Number(this.cached.version)) return;
        if (row !== this.cached) {
          this.cached = row;
          this.memo = undefined;
        }
      }
    } catch (error) {
      this.warn(`Failed to refresh persistent defaults: ${String(error)}`);
    }
  }

  knownPresets() { return knownModelPresets(this.catalog); }

  snapshot() {
    const base = this.baseSnapshot();
    if (this.antigravityEnabled()) return base;
    const known = this.knownPresets();
    if (this.offMemo?.base === base && this.offMemo.known === known) return this.offMemo.result;
    const result = {
      ...base,
      persistent_defaults: {
        ...base.persistent_defaults,
        ...withoutAntigravity(base.persistent_defaults, antigravityPresetIds(known), this.catalog.snapshot().persistent_defaults),
      },
    };
    this.offMemo = { base, known, result };
    return result;
  }

  private baseSnapshot() {
    const catalog = this.catalog.snapshot();
    const row = this.cached;
    if (!row) return catalog;
    const known = this.knownPresets();
    if (this.memo?.catalog === catalog && this.memo.row === row && this.memo.known === known) return this.memo.result;
    const parsed = SettingsValueSchema.safeParse(row.value);
    let result: Catalog;
    if (!parsed.success || persistentDefaultsIssues(parsed.data, known).length) {
      this.warn("Stored persistent defaults do not match the current model catalogue; using catalogue defaults");
      result = catalog;
    } else {
      result = { ...catalog, persistent_defaults: { ...catalog.persistent_defaults, ...parsed.data } };
    }
    this.memo = { catalog, row, known, result };
    return result;
  }

  async get(): Promise<PersistentDefaultsResult> {
    const visible = (value: CatalogDefaultChoice): PersistentDefaults => {
      const shown = this.antigravityEnabled()
        ? value
        : withoutAntigravity(value, antigravityPresetIds(this.knownPresets()), this.catalog.snapshot().persistent_defaults);
      return { ...shown, model_preset: shown.model_preset ?? "" };
    };
    if (!this.cached) {
      const { model_preset, reasoning_effort, fallback_models } = this.catalog.snapshot().persistent_defaults;
      return { value: visible({ model_preset, reasoning_effort: reasoning_effort ?? null, fallback_models }), version: 0, source: "catalog" };
    }
    const parsed = SettingsValueSchema.safeParse(this.cached.value);
    if (!parsed.success) throw new PersistentDefaultsError(503, "PERSISTENT_DEFAULTS_UNAVAILABLE", "Stored persistent defaults are invalid");
    return { value: visible(parsed.data), version: Number(this.cached.version), source: "settings" };
  }

  async put(input: PersistentDefaultsUpdate): Promise<PersistentDefaultsResult> {
    const parsed = SettingsValueSchema.safeParse(input.value);
    const issues = parsed.success
      ? persistentDefaultsIssues(parsed.data, this.knownPresets())
      : parsed.error.issues;
    const messages = issues.map(issue => `${issue.path.map(String).join(".") || "value"}: ${issue.message}`);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
      messages.push("expectedVersion: must be a non-negative safe integer");
    }
    if (typeof input.updatedBy !== "string" || !input.updatedBy.trim()) {
      messages.push("updatedBy: must be a non-empty string");
    }
    if (parsed.success && !this.antigravityEnabled()) {
      const antigravity = antigravityPresetIds(this.knownPresets());
      const used = [parsed.data.model_preset, ...parsed.data.fallback_models.map(entry => entry.model_preset)]
        .filter(id => antigravity.has(id));
      if (used.length) messages.push(`Antigravity is disabled; cannot use ${used.join(", ")}`);
    }
    if (!parsed.success || messages.length) {
      throw new PersistentDefaultsError(422, "PERSISTENT_DEFAULTS_INVALID", messages.join("; "));
    }
    const sql = await this.sql();
    const value = sql.json(parsed.data);
    const actor = input.updatedBy.trim().toLowerCase();
    const rows = input.expectedVersion === 0
      ? await sql<Row[]>`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
          VALUES ('persistent_defaults', ${value}, 1, NOW(), ${actor}) ON CONFLICT (setting_key) DO NOTHING RETURNING value, version`
      : await sql<Row[]>`UPDATE system_settings SET value=${value}, version=version+1, updated_at=NOW(), updated_by=${actor}
          WHERE setting_key='persistent_defaults' AND version=${input.expectedVersion} RETURNING value, version`;
    if (!rows[0]) {
      await this.refresh();
      throw new PersistentDefaultsError(409, "PERSISTENT_DEFAULTS_CONFLICT", "Persistent defaults changed; reload before saving");
    }
    this.revision++;
    this.cached = rows[0];
    this.memo = undefined;
    return { value: parsed.data, version: Number(rows[0].version), source: "settings" };
  }
}
