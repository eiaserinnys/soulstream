import assert from "node:assert/strict";
import { test } from "node:test";

import { ModelCatalogSchema, mergeDiscoveredModels } from "../src/index.js";

const document = (presets: unknown[]) => ModelCatalogSchema.parse({
  schema_version: 1,
  groups: [],
  presets,
  models: [],
  price_snapshot: { price_version: "price-a", as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD",
    unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
  persistent_defaults: { fallback_models: [] },
  task_defaults: { turn_summary: {}, turn_story: {}, instruction_extraction: {} },
  provider_model_prefixes: [],
});

test("adds no automatic preset for a model a document preset already runs", () => {
  const source = document([{ id: "preset-a", label: "Preset A", backend: "codex", model: "model-a" }]);
  assert.deepEqual(mergeDiscoveredModels(source, [{ backend: "codex", model: "model-a" }]).presets, source.presets);
});

test("adds an automatic preset without operator values for an uncovered model", () => {
  const merged = mergeDiscoveredModels(document([]), [{ backend: "codex", model: "gpt-b" }]);
  assert.deepEqual(merged.presets, [{ id: "codex-b", label: "gpt-b", backend: "codex", model: "gpt-b" }]);
});

test("does not let a preset with an external endpoint cover the same model name", () => {
  const source = document([{ id: "preset-x", label: "Preset X", backend: "claude", model: "model-a",
    env: { ANTHROPIC_BASE_URL: "https://endpoint.invalid" } }]);
  const merged = mergeDiscoveredModels(source, [{ backend: "claude", model: "model-a" }]);
  assert.deepEqual(merged.presets.map((preset) => preset.id), ["preset-x", "claude-model-a"]);
});

test("prefixes a Claude automatic preset id once", () => {
  const merged = mergeDiscoveredModels(document([]), [
    { backend: "claude", model: "claude-model-a[1m]" },
    { backend: "claude", model: "model-b" },
  ]);
  assert.deepEqual(merged.presets.map((preset) => preset.id), ["claude-model-a-1m", "claude-model-b"]);
});

test("refreshes cached automatic metadata while retaining unmatched presets", () => {
  const cached = { id: "claude-opus", label: "Opus 5.5", backend: "claude", model: "opus",
    supported_efforts: ["low", "high"], default_effort: "low" };
  const fallback = { id: "claude-sonnet", label: "Sonnet", backend: "claude", model: "sonnet" };
  const source = document([cached, fallback]);
  const found = [{ backend: "claude" as const, model: "opus", label: "Opus 5.6",
    supported_efforts: ["high", "max"], default_effort: "high" }];
  assert.deepEqual(mergeDiscoveredModels(source, found).presets, source.presets);
  assert.deepEqual(mergeDiscoveredModels(source, found, { refreshAutomatic: true }).presets, [
    { ...cached, label: "Opus 5.6", supported_efforts: ["high", "max"], default_effort: "high" },
    fallback,
  ]);
});
