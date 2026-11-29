import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parseModelCatalogYaml, statisticsModelKey, type ModelCatalogModel } from "@soulstream/model-catalog";

const catalogYaml = fs.readFileSync(
  new URL("../../packages/model-catalog/data/model-catalog.yaml", import.meta.url),
  "utf8",
);
const history = JSON.parse(fs.readFileSync(
  new URL("./fixtures/model_catalog_prior_price_rows.json", import.meta.url),
  "utf8",
)) as Record<string, { source_commit: string; rows: Array<Pick<ModelCatalogModel, "provider" | "model" | "aliases" | "rates">> }>;
const withoutList = catalogYaml.replace(/  rate_compatible_price_versions:\n(?:    - .*\n)+/, "");

describe("catalog price history", () => {
  it("uses catalog and provider boundaries for statistics model date suffixes", () => {
    const catalog = parseModelCatalogYaml(catalogYaml);
    const key = statisticsModelKey;
    expect(key(catalog, "claude", "claude-haiku-4-5-20251001")).toBe("claude-haiku-4-5");
    expect(key(catalog, "claude", "not-in-catalog-20251001")).toBe("not-in-catalog-20251001");
    expect(key(catalog, "unknown", "claude-haiku-4-5-20251001")).toBe("claude-haiku-4-5-20251001");
    expect(key(catalog, "codex", "claude-haiku-4-5-20251001")).toBe("claude-haiku-4-5-20251001");
    expect(key(catalog, "claude", "claude-opus-5-5[1m]")).toBe("claude-opus-5-5[1m]");
    expect(key(catalog, "claude", "sonnet")).toBe("sonnet");
    expect(key(catalog, "claude", null)).toBeNull();
    const withAlias = { ...catalog, models: [...catalog.models, {
      provider: "claude" as const, model: "sample", aliases: ["sample-alias"], rates: null,
    }] };
    expect(key(withAlias, "claude", "sample-alias-20251001")).toBe("sample-alias");
  });
  it("retains every compatible version's original model rows", () => {
    const catalog = parseModelCatalogYaml(catalogYaml);
    const versions = catalog.price_snapshot.rate_compatible_price_versions ?? [];
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      const prior = history[version];
      expect(prior, version).toBeDefined();
      for (const row of prior!.rows) {
        const current = catalog.models.find((model) => model.provider === row.provider && model.model === row.model);
        expect(current, `${version}: ${row.provider}/${row.model}`).toMatchObject(row);
      }
    }
  });

  it("rejects a compatibility list containing the current version", () => {
    const version = parseModelCatalogYaml(catalogYaml).price_snapshot.price_version;
    const changed = withoutList.replace(`  price_version: ${version}`, `  price_version: ${version}\n  rate_compatible_price_versions: [${version}]`);
    expect(() => parseModelCatalogYaml(changed)).toThrow();
  });

  it("rejects duplicate compatible versions", () => {
    const version = parseModelCatalogYaml(catalogYaml).price_snapshot.price_version;
    const changed = withoutList.replace(`  price_version: ${version}`, `  price_version: ${version}\n  rate_compatible_price_versions: [old, old]`);
    expect(() => parseModelCatalogYaml(changed)).toThrow();
  });

  it("accepts a catalog without the optional compatibility list", () => {
    expect(() => parseModelCatalogYaml(withoutList)).not.toThrow();
  });
});
