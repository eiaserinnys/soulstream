import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  modelCatalogPathForRepository,
  openModelCatalogFile,
  repositoryRootFromEntryUrl,
  type ModelCatalogFileStore,
} from "@soulstream/model-catalog/file-loader";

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

/**
 * A writable copy of the canonical catalogue for reload tests. The store reads
 * the copy on every signature change, exactly like the production store.
 */
export function createTempModelCatalog(
  mutate?: (text: string) => string,
): TempModelCatalog {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "orch-model-catalog-"));
  const filePath = path.join(directory, "model-catalog.yaml");
  const canonical = fs.readFileSync(REPOSITORY_MODEL_CATALOG_PATH, "utf-8");
  fs.writeFileSync(filePath, mutate === undefined ? canonical : mutate(canonical));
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
