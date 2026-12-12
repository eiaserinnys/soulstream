import { syntheticModelCatalog } from "../helpers/model_catalog.js";

export function providerIdCatalog() {
  const base = syntheticModelCatalog();
  const rates = { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 };
  return {
    ...base,
    presets: [
      { id: "preset-a", label: "Preset A", backend: "claude" as const, model: "model-main" },
      { id: "preset-p", label: "Preset P", backend: "claude" as const, provider: "provider-a", model: "model-a" },
    ],
    models: [
      { provider: "claude", model: "model-main", aliases: [], rates },
      { provider: "provider-a", model: "model-a", aliases: [], rates },
      { provider: "provider-b", model: "model-b", aliases: [], rates },
    ],
    providers: [{ id: "provider-a", label: "Provider A" }],
    task_defaults: { ...base.task_defaults, persistent_handoff_summary: { "provider-a": "preset-p" } },
    provider_model_prefixes: [{ prefix: "model-a-", provider: "provider-a" }],
  };
}
