import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { openModelCatalogFile } from "@soulstream/model-catalog/file-loader";
import { ModelCatalog, subscribeModelCatalogReannounce } from "../src/model_catalog.js";
import { ModelCatalogCentralSource } from "../src/model_catalog_central_source.js";
import { claudeTurnCostUsd } from "../src/engine/list_price.js";
import { runnerChildModelCatalogGetter } from "../src/runner/runner_child_engine_factory.js";
import { makeTempDirSync } from "./helpers/temp_dir.js";

const logger = pino({ level: "silent" });
function catalog() {
  return {
    schema_version: 1 as const,
    groups: ["group-a"],
    presets: [{ id: "preset-a", label: "Preset A", backend: "claude" as const, model: "model-a" }],
    models: [{ provider: "claude" as const, model: "model-a", aliases: [], display_name: "Model A",
      rates: { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 } }],
    price_snapshot: { price_version: "price-a", rate_compatible_price_versions: [], as_of: "2025-01-01", checked_at: "2025-01-01",
      currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
    persistent_defaults: { model_preset: "preset-a", fallback_models: [] },
    task_defaults: { turn_summary: { model_preset: "preset-a" }, turn_story: { model_preset: "preset-a" },
      instruction_extraction: { model_preset: "preset-a" } },
    provider_model_prefixes: [],
  };
}
function fixture(fetchRuntime: () => Promise<unknown>) {
  const dir = makeTempDirSync("model-catalog-central-");
  const sourcePath = path.join(dir, "source.json");
  const effectivePath = path.join(dir, "cache", "effective.json");
  fs.writeFileSync(sourcePath, JSON.stringify(catalog()));
  const source = new ModelCatalogCentralSource({ sourcePath, effectivePath, runtimeUrl: "http://localhost/runtime",
    logger, enabledGroups: "group-a", effortCapabilities: {}, fetchRuntime });
  return { dir, sourcePath, effectivePath, source, cleanup: () => { source.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

describe("central model catalog delivery", () => {
  it("reannounces an added preset and uses the changed rates for host and runner turns", async () => {
    const original = catalog();
    let payload: unknown = { value: original, version: 1 };
    const f = fixture(async () => payload);
    try {
      await f.source.initialize();
      const store = openModelCatalogFile({ path: f.effectivePath });
      const view = new ModelCatalog(store, { enabledGroups: ["group-a"] });
      const adapter = { reannounceAgentCatalog: vi.fn(async () => {}) };
      subscribeModelCatalogReannounce({ store, currentAdapter: () => adapter, logger });
      const changed = catalog();
      changed.presets.push({ id: "preset-b", label: "Preset B", backend: "claude", model: "model-a" });
      changed.models[0]!.rates.input = 4;
      payload = { value: changed, version: 2 };
      await f.source.refresh();
      expect(view.advertise({}).map(p => p.id)).toEqual(["preset-a", "preset-b"]);
      await vi.waitFor(() => expect(adapter.reannounceAgentCatalog).toHaveBeenCalledTimes(1));
      const runner = runnerChildModelCatalogGetter({ modelCatalogPath: f.effectivePath } as never, logger)!;
      const usage = { input_tokens: 1_000_000, output_tokens: 0 };
      expect(claudeTurnCostUsd(store.snapshot(), usage, "model-a")).toBe(4);
      expect(claudeTurnCostUsd(runner(), usage, "model-a")).toBe(4);
      await f.source.refresh();
      store.snapshot();
      expect(adapter.reannounceAgentCatalog).toHaveBeenCalledTimes(1);
    } finally { f.cleanup(); }
  });

  it("advertises and follows the node file when the central row is absent", async () => {
    const f = fixture(async () => ({ value: null, version: 0 }));
    try {
      await f.source.initialize();
      const store = openModelCatalogFile({ path: f.effectivePath });
      const view = new ModelCatalog(store, { enabledGroups: ["group-a"] });
      expect(view.advertise({}).map(p => p.id)).toEqual(["preset-a"]);
      const changed = catalog();
      changed.presets.push({ id: "preset-b", label: "Preset B", backend: "claude", model: "model-a" });
      fs.writeFileSync(f.sourcePath, JSON.stringify(changed));
      await f.source.refresh();
      expect(view.advertise({}).map(p => p.id)).toEqual(["preset-a", "preset-b"]);
    } finally { f.cleanup(); }
  });

  it("starts empty without a central row or source file and follows a later central document", async () => {
    let payload: unknown = { value: null, version: 0 };
    const f = fixture(async () => payload);
    fs.rmSync(f.sourcePath);
    try {
      await f.source.initialize();
      const store = openModelCatalogFile({ path: f.effectivePath });
      const view = new ModelCatalog(store, { enabledGroups: ["group-a"] });
      expect(view.advertise({})).toEqual([]);
      payload = { value: catalog(), version: 1 };
      await f.source.refresh();
      expect(view.advertise({}).map(p => p.id)).toEqual(["preset-a"]);
    } finally { f.cleanup(); }
  });

  it("uses a central document that references an id missing from its presets", async () => {
    const central = { ...catalog(), persistent_defaults: { model_preset: "preset-b", fallback_models: [] } };
    const f = fixture(async () => ({ value: central, version: 2 }));
    try {
      await f.source.initialize();
      expect(openModelCatalogFile({ path: f.effectivePath }).snapshot().persistent_defaults.model_preset).toBe("preset-b");
    } finally { f.cleanup(); }
  });

  it("keeps the last good document across restart and rejects a missing enabled group", async () => {
    let payload: unknown = { value: catalog(), version: 1 };
    const f = fixture(async () => { if (payload instanceof Error) throw payload; return payload; });
    try {
      const central = catalog();
      central.presets.push({ id: "preset-b", label: "Preset B", backend: "claude", model: "model-a" });
      payload = { value: central, version: 2 };
      await f.source.initialize();
      f.source.close();
      payload = new Error("offline");
      const restarted = new ModelCatalogCentralSource({ sourcePath: f.sourcePath, effectivePath: f.effectivePath,
        runtimeUrl: "http://localhost/runtime", logger, enabledGroups: "group-a", effortCapabilities: {}, fetchRuntime: async () => { throw payload; } });
      await restarted.initialize();
      expect(openModelCatalogFile({ path: f.effectivePath }).snapshot().presets.map(p => p.id)).toEqual(["preset-a", "preset-b"]);
      restarted.close();
      const invalid = catalog();
      invalid.groups = [];
      payload = { value: invalid, version: 3 };
      await f.source.refresh();
      expect(openModelCatalogFile({ path: f.effectivePath }).snapshot().presets.map(p => p.id)).toEqual(["preset-a", "preset-b"]);
    } finally { f.cleanup(); }
  });
});
