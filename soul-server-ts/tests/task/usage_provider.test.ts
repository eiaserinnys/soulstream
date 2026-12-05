import { describe, expect, it } from "vitest";

import { ModelCatalogSchema } from "@soulstream/model-catalog";

import { isClaudeAccountPoolTarget, usageProviderForExecution } from "../../src/task/usage_provider.js";

const catalog = ModelCatalogSchema.parse({
  schema_version: 1,
  groups: [],
  presets: [{ id: "preset-a", label: "Preset A", backend: "claude", model: "model-a", provider: "provider-a" }],
  models: [],
  price_snapshot: { price_version: "price-a", as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD",
    unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
  persistent_defaults: { model_preset: "preset-a" },
  task_defaults: { turn_summary: { model_preset: "preset-a" }, turn_story: { model_preset: "preset-a" },
    instruction_extraction: { model_preset: "preset-a" } },
  provider_model_prefixes: [],
});

describe("claude account pool targeting", () => {
  it("keeps a claude preset attributed to an added provider in the pool", () => {
    const provider = usageProviderForExecution("claude", "model-a", "preset-a", catalog);

    expect(provider).toBe("provider-a");
    expect(isClaudeAccountPoolTarget("claude", provider, undefined)).toBe(true);
  });
});
