import { describe, expect, it } from "vitest";
import { PersistentDefaultsSettings } from "../src/settings/persistent_defaults_settings.js";
import { ModelCatalogSettings } from "../src/settings/model_catalog_settings.js";
import { modelCatalogSqlHarness, syntheticModelCatalog } from "./helpers/model_catalog.js";

const actor = "tester@example.test";
function setup(file = syntheticModelCatalog()) {
  const sql = modelCatalogSqlHarness();
  return new ModelCatalogSettings(async () => sql as never, file ? { snapshot: () => file } : undefined, () => {});
}

describe("model catalog settings", () => {
  it("reads an absent document and saves a complete one", async () => {
    const service = setup(null as never);
    await service.start();
    expect(await service.get()).toMatchObject({ value: null, version: 0 });
    const saved = await service.put({ value: syntheticModelCatalog(), expectedVersion: 0, updatedBy: actor });
    expect(saved.version).toBe(1);
    expect(await service.get()).toEqual(saved);
    service.close();
  });

  it("starts empty without a row or source file and applies a saved document in the same process", async () => {
    const service = setup(null as never);
    await service.start();
    expect(service.snapshot()).toMatchObject({ presets: [], models: [] });
    await service.put({ value: syntheticModelCatalog(), expectedVersion: 0, updatedBy: actor });
    expect(service.snapshot().presets.map(p => p.id)).toEqual(["preset-a"]);
    service.close();
  });

  it("inherits the file pricing on first save and applies rate compatibility rules", async () => {
    const service = setup();
    await service.start();
    const file = await service.get();
    expect(file).toMatchObject({ source: "file", version: 0, value: syntheticModelCatalog() });
    const label = structuredClone(file.value!);
    label.presets[0]!.label = "Renamed";
    label.price_snapshot.price_version = "client-value";
    label.price_snapshot.rate_compatible_price_versions = [];
    const first = await service.put({ value: label, expectedVersion: 0, updatedBy: actor });
    expect(first.value!.price_snapshot).toMatchObject({ price_version: "price-a", rate_compatible_price_versions: ["price-older"] });
    const added = structuredClone(first.value!);
    added.models.push({ ...added.models[0]!, model: "model-b", display_name: "Model B" });
    const second = await service.put({ value: added, expectedVersion: 1, updatedBy: actor });
    expect(second.value!.price_snapshot.price_version).not.toBe("price-a");
    expect(second.value!.price_snapshot.rate_compatible_price_versions).toEqual(["price-a", "price-older"]);
    const changed = structuredClone(second.value!);
    changed.models[0]!.rates!.input = 9;
    const third = await service.put({ value: changed, expectedVersion: 2, updatedBy: actor });
    expect(third.value!.price_snapshot.price_version).not.toBe(second.value!.price_snapshot.price_version);
    expect(third.value!.price_snapshot.rate_compatible_price_versions).toEqual([]);
    service.close();
  });

  it("updates the central snapshot immediately and rejects a stale edit", async () => {
    const service = setup();
    await service.start();
    const value = syntheticModelCatalog();
    value.presets.push({ id: "preset-b", label: "Preset B", backend: "claude", model: "model-b" });
    const first = await service.put({ value, expectedVersion: 0, updatedBy: actor });
    const consumer = new PersistentDefaultsSettings(async () => modelCatalogSqlHarness() as never, service, () => {});
    expect(consumer.snapshot().presets.map(p => p.id)).toContain("preset-b");
    await expect(service.put({ value: syntheticModelCatalog(), expectedVersion: 0, updatedBy: actor })).rejects.toMatchObject({ statusCode: 409 });
    expect(await service.get()).toEqual(first);
    service.close();
  });
});
