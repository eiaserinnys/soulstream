import { describe, expect, it } from "vitest";

import { ModelCatalogSchema } from "@soulstream/model-catalog";

import {
  antigravityTurnCostUsd,
  claudeTurnCostUsd,
  codexTurnCostUsd,
} from "../../src/engine/list_price.js";

const rates = { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 };

function catalog(cacheWriteBilling?: "input") {
  return ModelCatalogSchema.parse({
    schema_version: 1,
    groups: [],
    presets: [{ id: "preset-a", label: "Preset A", backend: "claude", model: "model-a" }],
    models: [{ provider: "provider-a", model: "model-a", rates,
      ...(cacheWriteBilling ? { cache_write_billing: cacheWriteBilling } : {}) }],
    price_snapshot: { price_version: "price-a", as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD",
      unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
    persistent_defaults: { model_preset: "preset-a" },
    task_defaults: { turn_summary: { model_preset: "preset-a" }, turn_story: { model_preset: "preset-a" },
      instruction_extraction: { model_preset: "preset-a" } },
    provider_model_prefixes: [],
  });
}

const claudeUsage = {
  input_tokens: 100_000,
  cache_read_input_tokens: 200_000,
  cache_creation_input_tokens: 70_000,
  cache_creation: { ephemeral_5m_input_tokens: 30_000, ephemeral_1h_input_tokens: 40_000 },
  output_tokens: 10_000,
};

describe("turn cost for an added provider", () => {
  it("prices every engine shape from the model row", () => {
    expect(claudeTurnCostUsd(catalog(), claudeUsage, "model-a")).toBe(0.70);
    const wholeInput = { input_tokens: 300_000, cached_input_tokens: 200_000, output_tokens: 10_000 };
    expect(codexTurnCostUsd(catalog(), wholeInput, "model-a")).toBe(0.45);
    expect(antigravityTurnCostUsd(catalog(), { ...wholeInput, reasoning_output_tokens: 10_000 }, "model-a")).toBe(0.5);
  });

  it("bills cache writes at the input rate only for rows that say so", () => {
    const unsplit = { ...claudeUsage, cache_creation: undefined };
    expect(claudeTurnCostUsd(catalog("input"), claudeUsage, "model-a")).toBe(0.59);
    expect(claudeTurnCostUsd(catalog("input"), unsplit, "model-a")).toBe(0.59);
    expect(claudeTurnCostUsd(catalog(), unsplit, "model-a")).toBeUndefined();
  });
});
