import assert from "node:assert/strict";
import { test } from "node:test";

import { ModelCatalogSchema } from "../src/index.js";

const document = () => ({
  schema_version: 1,
  groups: [],
  presets: [],
  models: [],
  price_snapshot: { price_version: "price-a", as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD",
    unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
  persistent_defaults: { fallback_models: [] },
  task_defaults: { turn_summary: {}, turn_story: {}, instruction_extraction: {} },
  provider_model_prefixes: [],
});

test("accepts no presets without default models and rejects a default naming a missing preset", () => {
  assert.equal(ModelCatalogSchema.safeParse(document()).success, true);
  const persistent = { ...document(), persistent_defaults: { model_preset: "preset-a", fallback_models: [] } };
  assert.equal(ModelCatalogSchema.safeParse(persistent).success, false);
  for (const task of ["turn_summary", "turn_story", "instruction_extraction"]) {
    const base = document();
    const value = { ...base, task_defaults: { ...base.task_defaults, [task]: { model_preset: "preset-a" } } };
    assert.equal(ModelCatalogSchema.safeParse(value).success, false, task);
  }
});
