import assert from "node:assert/strict";
import { test } from "node:test";

import { ModelCatalogSchema, modelCatalogReferenceIssues, resolveModelPreset } from "../src/index.js";

const document = (extra: Record<string, unknown> = {}) => ({
  schema_version: 1,
  groups: [],
  presets: [
    { id: "codex-6.1-quebec", label: "Quebec 6.1", backend: "codex", model: "model-q1", supported_efforts: ["low", "high"] },
    { id: "codex-6.0-quebec", label: "Quebec 6.0", backend: "codex", model: "model-q0" },
  ],
  models: [],
  price_snapshot: { price_version: "price-a", as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD",
    unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
  persistent_defaults: { fallback_models: [] },
  task_defaults: { turn_summary: {}, turn_story: {}, instruction_extraction: {} },
  provider_model_prefixes: [],
  ...extra,
});

const alias = (overrides: Record<string, unknown> = {}) => ({ id: "codex-quebec", target: "codex-6.1-quebec", label: "Quebec", ...overrides });

function issuePaths(value: unknown): string[] {
  const parsed = ModelCatalogSchema.safeParse(value);
  assert.equal(parsed.success, false);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join("."));
}

test("a document without preset_aliases stays valid", () => {
  assert.equal(ModelCatalogSchema.safeParse(document()).success, true);
});

test("an alias naming a missing target fails at preset_aliases.<n>.target", () => {
  assert.deepEqual(issuePaths(document({ preset_aliases: [alias(), alias({ id: "codex-other", target: "missing" })] })), ["preset_aliases.1.target"]);
});

test("an alias id colliding with a preset id, another alias, or default fails at preset_aliases.<n>.id", () => {
  assert.deepEqual(issuePaths(document({ preset_aliases: [alias({ id: "codex-6.0-quebec" })] })), ["preset_aliases.0.id"]);
  assert.deepEqual(issuePaths(document({ preset_aliases: [alias(), alias()] })), ["preset_aliases.1.id"]);
  assert.deepEqual(issuePaths(document({ preset_aliases: [alias({ id: "default" })] })), ["preset_aliases.0.id"]);
});

test("an alias pointing at another alias fails and a blank label fails", () => {
  assert.deepEqual(issuePaths(document({ preset_aliases: [alias(), alias({ id: "codex-second", target: "codex-quebec" })] })), ["preset_aliases.1.target"]);
  assert.deepEqual(issuePaths(document({ preset_aliases: [alias({ label: " " })] })), ["preset_aliases.0.label"]);
});

test("resolveModelPreset returns the target preset for an alias and the preset itself for a numbered id", () => {
  const catalog = ModelCatalogSchema.parse(document({ preset_aliases: [alias()] }));
  assert.equal(resolveModelPreset(catalog, "codex-quebec").id, "codex-6.1-quebec");
  assert.equal(resolveModelPreset(catalog, "codex-6.0-quebec").id, "codex-6.0-quebec");
  assert.throws(() => resolveModelPreset(catalog, "codex-missing"), /Unknown model preset/);
});

test("an alias with retired_model keeps it and still resolves to its target preset", () => {
  const catalog = ModelCatalogSchema.parse(document({
    preset_aliases: [alias({ id: "old-sol", label: "Old Sol", retired_model: "model-q0" })],
  }));
  assert.deepEqual(catalog.preset_aliases, [
    { id: "old-sol", target: "codex-6.1-quebec", label: "Old Sol", retired_model: "model-q0" },
  ]);
  assert.equal(resolveModelPreset(catalog, "old-sol").id, "codex-6.1-quebec");
});

test("defaults may name an alias without a reference error", () => {
  const catalog = ModelCatalogSchema.parse(document({
    preset_aliases: [alias()],
    persistent_defaults: { model_preset: "codex-quebec", reasoning_effort: "high", fallback_models: [] },
    task_defaults: { turn_summary: { model_preset: "codex-quebec" }, turn_story: {}, instruction_extraction: {} },
    summary_defaults: { turn: { model_presets: ["codex-quebec"] }, session: { model_presets: [] } },
  }));
  assert.deepEqual(modelCatalogReferenceIssues(catalog, catalog.presets), []);
});
