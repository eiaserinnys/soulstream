import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import { describe, expect, it } from "vitest";
import type { DiscoveredModel } from "@soulstream/model-catalog";
import { openModelCatalogFile } from "@soulstream/model-catalog/file-loader";

import { ModelCatalog } from "../../src/model_catalog.js";
import { ModelCatalogCentralSource } from "../../src/model_catalog_central_source.js";
import { ModelDiscovery, type ModelSource } from "../../src/model_discovery/discovery.js";
import { DiscoveredModelStore } from "../../src/model_discovery/store.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const logger = pino({ level: "silent" });
const presetA = { id: "preset-a", label: "Preset A", backend: "claude" as const, model: "model-a" };
const document = {
  schema_version: 1 as const,
  groups: ["group-a"],
  presets: [presetA],
  models: [],
  price_snapshot: { price_version: "price-a", rate_compatible_price_versions: [], as_of: "2025-01-01", checked_at: "2025-01-01",
    currency: "USD", unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
  persistent_defaults: { model_preset: "preset-a", fallback_models: [] },
  task_defaults: { turn_summary: { model_preset: "preset-a" }, turn_story: { model_preset: "preset-a" },
    instruction_extraction: { model_preset: "preset-a" } },
  provider_model_prefixes: [],
};
const found: DiscoveredModel[] = [
  { backend: "claude", model: "model-a" },
  { backend: "claude", model: "model-b" },
];

async function node(query: ModelSource, dir = makeTempDirSync("model-discovery-")) {
  const store = new DiscoveredModelStore(path.join(dir, "discovered.json"), logger);
  await store.load();
  const discovery = new ModelDiscovery({ store, sources: { claude: query }, logger });
  const effectivePath = path.join(dir, "model-catalog.json");
  const source = new ModelCatalogCentralSource({
    sourcePath: path.join(dir, "missing.yaml"), effectivePath, runtimeUrl: "http://localhost/runtime", logger,
    enabledGroups: "group-a", effortCapabilities: {}, fetchRuntime: async () => ({ value: document, version: 1 }),
    discovered: () => store.models(),
  });
  store.subscribe(() => source.applyDiscovered());
  await source.initialize();
  const view = () => new ModelCatalog(openModelCatalogFile({ path: effectivePath }), { enabledGroups: ["group-a"] });
  const fileIds = () => (JSON.parse(fs.readFileSync(effectivePath, "utf8")) as typeof document).presets.map((preset) => preset.id);
  return { dir, discovery, source, view, fileIds };
}

describe("node model discovery in the node catalog file", () => {
  it("adds uncovered discovered models to the node file and advertisement without changing document presets", async () => {
    const first = await node(async () => found);
    await first.discovery.refresh();
    first.source.close();
    const restarted = await node(async () => found, first.dir);
    try {
      expect(restarted.fileIds()).toEqual(["preset-a", "claude-model-b"]);
      expect(restarted.view().advertise({}).map((preset) => preset.id)).toEqual(["preset-a", "claude-model-b"]);
      expect(restarted.view().resolve("preset-a")).toEqual(presetA);
      expect(restarted.view().resolve("claude-model-b")).toMatchObject({ backend: "claude", model: "model-b" });
    } finally { restarted.source.close(); }
  });

  it("keeps the last successful list when the lookup fails or returns nothing", async () => {
    let answer: () => Promise<DiscoveredModel[]> = async () => found;
    const f = await node(async () => answer());
    try {
      await f.discovery.refresh();
      expect(f.fileIds()).toEqual(["preset-a", "claude-model-b"]);
      answer = async () => { throw new Error("offline"); };
      await f.discovery.refresh();
      expect(f.fileIds()).toEqual(["preset-a", "claude-model-b"]);
      answer = async () => [];
      await f.discovery.refresh();
      expect(f.fileIds()).toEqual(["preset-a", "claude-model-b"]);
    } finally { f.source.close(); }
  });

  it("holds only document presets when the first lookup fails", async () => {
    const f = await node(async () => { throw new Error("offline"); });
    try {
      await f.discovery.refresh();
      expect(f.fileIds()).toEqual(["preset-a"]);
    } finally { f.source.close(); }
  });
});
