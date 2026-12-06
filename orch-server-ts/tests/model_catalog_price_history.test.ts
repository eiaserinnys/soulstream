import { describe, expect, it } from "vitest";
import { parseModelCatalogYaml, statisticsModelKey } from "@soulstream/model-catalog";
import { determineCatalogPrice } from "../src/settings/model_catalog_pricing.js";
import { sampleModelCatalog } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalog();

describe("catalog price history", () => {
  it("uses catalog and provider boundaries for statistics model date suffixes", () => {
    const key = statisticsModelKey;
    expect(key(catalog, "claude", "claude-model-a-20251001")).toBe("claude-model-a");
    expect(key(catalog, "claude", "not-in-catalog-20251001")).toBe("not-in-catalog-20251001");
    expect(key(catalog, "unknown", "claude-model-a-20251001")).toBe("claude-model-a-20251001");
    expect(key(catalog, "codex", "claude-model-a-20251001")).toBe("claude-model-a-20251001");
    expect(key(catalog, "claude", "claude-model-a[1m]")).toBe("claude-model-a[1m]");
    expect(key(catalog, "claude", "other")).toBe("other");
    expect(key(catalog, "claude", null)).toBeNull();
    expect(key(catalog, "claude", "claude-alias-a-20251001")).toBe("claude-alias-a");
  });

  it("retains compatible versions when rates stay equal and clears them when rates change", () => {
    const same = structuredClone(catalog);
    const unchanged = determineCatalogPrice(catalog, same);
    expect(unchanged.price_version).toBe("price-a");
    expect(unchanged.rate_compatible_price_versions).toEqual(["price-older"]);

    const added = structuredClone(catalog);
    added.models.push({ provider: "claude", model: "claude-model-new", aliases: [], rates: null });
    const extended = determineCatalogPrice(catalog, added);
    expect(extended.price_version).not.toBe("price-a");
    expect(extended.rate_compatible_price_versions).toEqual(["price-a", "price-older"]);

    const changed = structuredClone(catalog);
    changed.models[0]!.rates!.input = 7;
    const repriced = determineCatalogPrice(catalog, changed);
    expect(repriced.price_version).not.toBe("price-a");
    expect(repriced.rate_compatible_price_versions).toEqual([]);
  });

  it("rejects a compatibility list containing the current version", () => {
    const changed = structuredClone(catalog);
    changed.price_snapshot.rate_compatible_price_versions = [changed.price_snapshot.price_version];
    expect(() => parseModelCatalogYaml(JSON.stringify(changed))).toThrow();
  });

  it("rejects duplicate compatible versions", () => {
    const changed = structuredClone(catalog);
    changed.price_snapshot.rate_compatible_price_versions = ["price-older", "price-older"];
    expect(() => parseModelCatalogYaml(JSON.stringify(changed))).toThrow();
  });

  it("accepts a catalog without the optional compatibility list", () => {
    const changed = structuredClone(catalog);
    delete changed.price_snapshot.rate_compatible_price_versions;
    expect(() => parseModelCatalogYaml(JSON.stringify(changed))).not.toThrow();
  });
});
