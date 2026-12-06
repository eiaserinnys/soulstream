import { ModelCatalogSchema } from "@soulstream/model-catalog";
import type { ModelCatalogFileStore } from "@soulstream/model-catalog/file-loader";

export function sampleModelCatalog() {
  return ModelCatalogSchema.parse({
    schema_version: 1,
    groups: ["group-a"],
    presets: [
      { id: "preset-a", label: "Label A", backend: "claude", model: "claude-model-a", supported_efforts: ["low", "high"], default_effort: "high" },
      { id: "preset-b", label: "Label B", backend: "claude", model: "claude-model-b", supported_efforts: ["low", "high"], default_effort: "high" },
      { id: "preset-c", label: "Label C", backend: "codex", model: "codex-model-c", supported_efforts: ["high"], default_effort: "high" },
      { id: "preset-d", label: "Label D", backend: "antigravity", model: "antigravity-model-d", supported_efforts: ["low", "medium", "high"], default_effort: "high", persistent_decision: { first_call_cache_bins: [[240, 90, 100, 2], [Infinity, 0, 0, 0]] } },
      { id: "preset-f", label: "Label F", backend: "opencode", model: "opencode/model-f", provider: "deepseek", group: "group-a", mcp_tool_allowlist: { "agent-q": { soulstream: ["get_session_name"], serendipity: [] } } },
      { id: "preset-e", label: "Label E", backend: "claude", model: "deepseek-model-e", group: "group-a", env: { SAMPLE_TOKEN: "${SAMPLE_TOKEN}" }, context_window: 262144, context_window_aliases: ["deepseek-alias-e", "deepseek-alias-f", "deepseek-alias-g", "deepseek-alias-h"], context_window_prefixes: ["deepseek-sample-"], usage_provider: "opencode_go", usage_model_id: "deepseek-model-e" },
    ],
    models: [
      { provider: "claude", model: "claude-model-a", aliases: ["claude-alias-a"], display_name: "Model A", rates: { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 } },
      { provider: "codex", model: "codex-model-c", aliases: [], display_name: "Model C", rates: { input: 1, cache_read: 0.5, cache_write_5m: null, cache_write_1h: null, output: 2 } },
      { provider: "antigravity", model: "antigravity-model-d", aliases: [], rates: { input: 2, cache_read: 0.1, cache_write_5m: null, cache_write_1h: null, output: 10 } },
      { provider: "deepseek", model: "deepseek-model-e", aliases: ["deepseek-alias-e"], rates: { input: 0.5, cache_read: 0.25, cache_write_5m: null, cache_write_1h: null, output: 2 } },
      { provider: "deepseek", model: "deepseek-unpriced", aliases: [], rates: null },
    ],
    price_snapshot: { price_version: "price-a", rate_compatible_price_versions: ["price-older"], as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
    persistent_defaults: { model_preset: "preset-a", fallback_models: [{ model_preset: "preset-c", reasoning_effort: "high" }] },
    summary_defaults: { turn: { model_presets: ["preset-a", "preset-c"] }, session: { model_presets: ["preset-b", "preset-d"] } },
    task_defaults: { turn_summary: { model_preset: "preset-c" }, turn_story: { model_preset: "preset-c" }, instruction_extraction: { model_preset: "preset-c" } },
    providers: [{ id: "claude", label: "Provider A" }, { id: "codex", label: "Provider B" }, { id: "antigravity", label: "Provider C" }, { id: "deepseek", label: "Provider D" }],
    provider_model_prefixes: [{ prefix: "claude-", provider: "claude" }, { prefix: "codex-", provider: "codex" }, { prefix: "antigravity-", provider: "antigravity" }, { prefix: "deepseek-", provider: "deepseek" }],
  });
}

export function sampleModelCatalogStore(): ModelCatalogFileStore {
  const catalog = sampleModelCatalog();
  return { snapshot: () => catalog, subscribe: () => () => {}, start: () => {}, close: () => {} };
}

