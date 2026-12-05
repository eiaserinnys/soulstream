import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  modelCatalogPathForRepository,
  openModelCatalogFile,
  repositoryRootFromEntryUrl,
  type ModelCatalogFileStore,
} from "@soulstream/model-catalog/file-loader";
import { ModelCatalogSchema } from "@soulstream/model-catalog";

/** The repository's canonical catalogue, resolved the same way production_main resolves it. */
export const REPOSITORY_MODEL_CATALOG_PATH = modelCatalogPathForRepository(
  repositoryRootFromEntryUrl(new URL("../../src/index.ts", import.meta.url).href),
);

/** A store over the repository's canonical catalogue; no polling timer is started. */
export function repositoryModelCatalog(): ModelCatalogFileStore {
  return openModelCatalogFile({ path: REPOSITORY_MODEL_CATALOG_PATH });
}

export type TempModelCatalog = {
  readonly path: string;
  readonly store: ModelCatalogFileStore;
  /** Rewrite the file and move its mtime so the store's signature changes. */
  edit(mutate: (text: string) => string): void;
  cleanup(): void;
};

export function createTempModelCatalog(
  mutate?: (text: string) => string,
): TempModelCatalog {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "orch-model-catalog-"));
  const filePath = path.join(directory, "catalog.fixture");
  const fixture = JSON.stringify(sampleModelCatalog(), null, 2);
  fs.writeFileSync(filePath, mutate === undefined ? fixture : mutate(fixture));
  const store = openModelCatalogFile({ path: filePath });
  const baseTime = Date.now();
  let revision = 0;
  return {
    path: filePath,
    store,
    edit(edit) {
      fs.writeFileSync(filePath, edit(fs.readFileSync(filePath, "utf-8")));
      revision += 1;
      const stamp = new Date(baseTime + revision * 1_000);
      fs.utimesSync(filePath, stamp, stamp);
    },
    cleanup() {
      store.close();
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}

export function syntheticModelCatalog() {
  return {
    schema_version: 1 as const,
    groups: [],
    presets: [{ id: "preset-a", label: "Preset A", backend: "claude" as const, model: "model-a" }],
    models: [{ provider: "claude" as const, model: "model-a", aliases: [], display_name: "Model A",
      rates: { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 } }],
    price_snapshot: { price_version: "price-a", rate_compatible_price_versions: ["price-older"], as_of: "2025-01-01", checked_at: "2025-01-01",
      currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
    persistent_defaults: { model_preset: "preset-a", fallback_models: [] },
    task_defaults: { turn_summary: { model_preset: "preset-a" }, turn_story: { model_preset: "preset-a" },
      instruction_extraction: { model_preset: "preset-a" } },
    provider_model_prefixes: [],
  };
}

export function sampleModelCatalog() {
  return ModelCatalogSchema.parse({
    schema_version: 1,
    groups: ["group-a"],
    presets: [
      { id: "preset-a", label: "Label A", backend: "claude", model: "claude-model-a", supported_efforts: ["low", "high"], default_effort: "high" },
      { id: "preset-b", label: "Label B", backend: "claude", model: "claude-model-b", supported_efforts: ["low", "high"], default_effort: "high" },
      { id: "preset-c", label: "Label C", backend: "codex", model: "codex-model-c" },
      { id: "preset-d", label: "Label D", backend: "antigravity", model: "antigravity-model-d" },
      { id: "preset-e", label: "Label E", backend: "claude", model: "deepseek-model-e", group: "group-a", env: { SAMPLE_TOKEN: "${SAMPLE_TOKEN}" }, usage_provider: "opencode_go", usage_model_id: "deepseek-model-e" },
    ],
    models: [
      { provider: "claude", model: "claude-model-a", aliases: ["claude-alias-a"], display_name: "Model A", rates: { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 } },
      { provider: "codex", model: "codex-model-c", aliases: [], display_name: "Model C", rates: { input: 1, cache_read: 0.5, cache_write_5m: null, cache_write_1h: null, output: 2 } },
      { provider: "deepseek", model: "deepseek-model-e", aliases: ["deepseek-alias-e"], rates: null },
    ],
    price_snapshot: { price_version: "price-a", rate_compatible_price_versions: ["price-older"], as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
    persistent_defaults: { model_preset: "preset-a", fallback_models: [{ model_preset: "preset-c", reasoning_effort: "high" }] },
    summary_defaults: { turn: { model_presets: ["preset-a", "preset-c"] }, session: { model_presets: ["preset-b", "preset-d"] } },
    task_defaults: { turn_summary: { model_preset: "preset-a" }, turn_story: { model_preset: "preset-b" }, instruction_extraction: { model_preset: "preset-c" } },
    providers: [{ id: "claude", label: "Provider A" }, { id: "codex", label: "Provider B" }, { id: "antigravity", label: "Provider C" }, { id: "deepseek", label: "Provider D" }],
    provider_model_prefixes: [{ prefix: "claude-", provider: "claude" }, { prefix: "codex-", provider: "codex" }, { prefix: "antigravity-", provider: "antigravity" }, { prefix: "deepseek-", provider: "deepseek" }],
  });
}

export function sampleModelCatalogStore(): ModelCatalogFileStore {
  const catalog = sampleModelCatalog();
  return { snapshot: () => catalog, subscribe: () => () => {}, start: () => {}, close: () => {} };
}

export function modelCatalogSqlHarness() {
  let row: { value: unknown; version: number } | undefined;
  const sql = Object.assign(async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const query = strings.join("?");
    if (query.includes("SELECT")) return row ? [structuredClone(row)] : [];
    if (query.includes("INSERT")) {
      if (row) return [];
      row = { value: structuredClone(args[0]), version: 1 };
      return [structuredClone(row)];
    }
    if (query.includes("UPDATE")) {
      if (!row || row.version !== args[2]) return [];
      row = { value: structuredClone(args[0]), version: row.version + 1 };
      return [structuredClone(row)];
    }
    throw new Error(query);
  }, { json: (value: unknown) => value });
  return sql;
}
