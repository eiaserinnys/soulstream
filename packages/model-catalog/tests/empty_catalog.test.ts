import assert from "node:assert/strict";
import { test } from "node:test";

import { ModelCatalogSchema, modelCatalogReferenceIssues } from "../src/index.js";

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

test("ignores legacy installation defaults in stored documents", () => {
  const parsed = ModelCatalogSchema.parse({ ...document(),
    presets: [
      { id: "preset-a", label: "A", backend: "claude", model: "model-a" },
      { id: "preset-b", label: "B", backend: "codex", model: "model-b" },
      { id: "preset-c", label: "C", backend: "antigravity", model: "model-c" },
    ],
    install_defaults: { backends: { claude: "preset-a", codex: "preset-b", antigravity: "preset-c" },
      profiles: { "card-orchestrator": "preset-a" } },
  });
  assert.equal("install_defaults" in parsed, false);
});

test("accepts no presets without default models and reports a default naming a missing preset", () => {
  assert.equal(ModelCatalogSchema.safeParse(document()).success, true);
  const persistent = { ...document(), persistent_defaults: { model_preset: "preset-a", fallback_models: [] } };
  const issuePaths = (value: unknown) => modelCatalogReferenceIssues(ModelCatalogSchema.parse(value), []).map((issue) => issue.path.join("."));
  assert.deepEqual(issuePaths(persistent), ["persistent_defaults.model_preset"]);
  for (const task of ["turn_summary", "turn_story", "instruction_extraction"]) {
    const base = document();
    const value = { ...base, task_defaults: { ...base.task_defaults, [task]: { model_preset: "preset-a" } } };
    assert.deepEqual(issuePaths(value), [`task_defaults.${task}.model_preset`], task);
  }
});
