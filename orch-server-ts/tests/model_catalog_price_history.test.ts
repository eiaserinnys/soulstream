import { describe, expect, it } from "vitest";
import { parseModelCatalogYaml, statisticsModelKey } from "@soulstream/model-catalog";
import { sampleModelCatalog } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalog();
const history = {
  "price-older": [{
    provider: "claude", model: "claude-model-a", aliases: ["claude-alias-a"],
    rates: { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 },
  }],
};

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

  it("retains the compatible version's model rows", () => {
    expect(catalog.price_snapshot.rate_compatible_price_versions).toEqual(["price-older"]);
    for (const row of history["price-older"]) {
      const current = catalog.models.find((model) => model.provider === row.provider && model.model === row.model);
      expect(current).toMatchObject(row);
    }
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
