import { inferProvider } from "../../orch-server-ts/src/usage/session_statistics_normalization_helpers.js";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  ModelCatalogSchema,
  findModelProvider,
  findModelRow,
  modelCatalogReferenceIssues,
  modelDisplayName,
  parseModelCatalogGroups,
  parseModelCatalogYaml,
  resolvePresetProvider,
  selectModelPresets,
} from "@soulstream/model-catalog";
import {
  priceInferenceUsage,
  priceInferenceUsageComponents,
} from "@soulstream/model-catalog/inference-pricing";
import {
  openModelCatalogFile,
  repositoryRootFromEntryUrl,
} from "@soulstream/model-catalog/file-loader";
import { readStoredPersistentSettings } from "@soulstream/wire-schema/persistent-session-settings";

import { sampleModelCatalog } from "./helpers/model_catalog.js";

import { makeTempDirSync } from "./helpers/temp_dir.js";

const catalog = sampleModelCatalog();
function referenceMessages(yaml: string): string[] {
  const document = parseModelCatalogYaml(yaml);
  return modelCatalogReferenceIssues(document, document.presets).map((issue) => issue.message);
}

const BASE_CATALOG_YAML = `schema_version: 1
groups: [china]
presets:
  - id: p1
    label: P1
    backend: claude
    model: m1
  - id: p2
    label: P2
    backend: claude
    model: m2
    supported_efforts: [high]
    group: china
models:
  - provider: claude
    model: m1
    rates: {input: 1, cache_read: 0.1, cache_write_5m: 1, cache_write_1h: 2, output: 5}
    source: https://example.test/pricing
  - provider: claude
    model: m2
    rates: null
price_snapshot:
  price_version: test-v1
  as_of: "2026-10-19"
  checked_at: "2026-10-19"
  currency: USD
  unit: per_1m_tokens
  model_mapping_version: exact-provider-model-v1
  refreshed_model_rows: {}
  sources: {}
  assumptions: []
task_defaults:
  turn_summary: {model_preset: p1}
  turn_story: {model_preset: p1}
  instruction_extraction: {model_preset: p1}
provider_model_prefixes: []
persistent_defaults:
  model_preset: p1
  fallback_models:
    - model_preset: p2
      reasoning_effort: high
`;

const EDITED_CATALOG_YAML = BASE_CATALOG_YAML.replace(
  "  - id: p2\n    label: P2\n    backend: claude\n    model: m2\n    supported_efforts: [high]\n    group: china\n",
  "  - id: p2\n    label: P2\n    backend: claude\n    model: m2\n    supported_efforts: [high]\n    group: china\n"
  + "  - id: p3\n    label: P3\n    backend: codex\n    model: gpt-x\n",
);

function writeCatalog(directory: string, content: string): string {
  const catalogPath = path.join(directory, "catalog.fixture");
  fs.writeFileSync(catalogPath, content, "utf-8");
  return catalogPath;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("model catalogue data", () => {
  it("filters enabled groups and keeps ungrouped presets", () => {
    expect(selectModelPresets(catalog, []).map((p) => p.id)).toEqual(["preset-a", "preset-b", "preset-c", "preset-d"]);
    expect(selectModelPresets(catalog, ["group-a"]).map((p) => p.id)).toEqual(catalog.presets.map((p) => p.id));
  });
  it("resolves provider from model, alias, prefix and backend", () => {
    expect(resolvePresetProvider(catalog.presets.find((p) => p.id === "preset-e")!, catalog)).toBe("deepseek");
    expect(resolvePresetProvider({ backend: "claude", provider: "kimi", model: "claude-model-a" }, catalog)).toBe("kimi");
    expect(resolvePresetProvider({ backend: "codex", model: "unlisted-model" }, catalog)).toBe("codex");
    expect(resolvePresetProvider({ backend: "retired-backend" } as never, catalog)).toBe("unknown");
    expect(findModelProvider(catalog, "deepseek-alias-e")).toBe("deepseek");
    expect(inferProvider(catalog, "deepseek-unlisted", null)).toBe("deepseek");
    expect(findModelProvider(catalog, "not-a-model")).toBeUndefined();
  });
  it("parses group selection and rejects undeclared groups", () => {
    expect(parseModelCatalogGroups(undefined, catalog)).toEqual([]);
    expect(parseModelCatalogGroups(" group-a,group-a ", catalog)).toEqual(["group-a"]);
    expect(() => parseModelCatalogGroups("group-a,nope", catalog)).toThrow(/Unknown model catalog group/);
  });
  it("finds rows and display names using canonical models and aliases", () => {
    expect(modelDisplayName(catalog, "claude-model-a")).toBe("Model A");
    expect(modelDisplayName(catalog, "claude-alias-a")).toBe("Model A");
    expect(modelDisplayName(catalog, "not-a-model")).toBeNull();
    expect(findModelRow(catalog, "deepseek-alias-e")?.provider).toBe("deepseek");
  });
  it("prices components and leaves missing prices and wrong providers unpriced", () => {
    const usage = { input_total: 2_000_000, cache_read: 1_000_000, cache_write_5m: 0, cache_write_1h: 0, cache_write_unknown: 0, output_total: 0 };
    const components = priceInferenceUsageComponents(catalog, { provider: "claude", model: "claude-model-a", ...usage });
    expect(components.price_version).toBe("price-a");
    expect(components.cache_read.known_cost_usd_decimal).toBe("1");
    expect(components.non_cache.known_cost_usd_decimal).toBe("2");
    expect(priceInferenceUsage(catalog, { provider: "deepseek", model: "deepseek-unpriced", ...usage }).known_cost_usd).toBeNull();
    expect(priceInferenceUsage(catalog, { provider: "codex", model: "claude-model-a", ...usage }).known_cost_usd).toBeNull();
  });
});

describe("model catalogue schema validation", () => {
  it("validates installer defaults against preset ids and backends", () => {
    const backends = { claude: "preset-a", codex: "preset-c", antigravity: "preset-d" };
    const missingProfile = ModelCatalogSchema.safeParse({ ...catalog, install_defaults: { backends, profiles: {} } });
    expect(missingProfile.success).toBe(false);
    if (missingProfile.success) throw new Error("Expected a required installer profile");
    const profileKey = String(missingProfile.error.issues[0]!.path.at(-1));
    const defaults = { backends, profiles: { [profileKey]: "preset-a" } };
    expect(() => ModelCatalogSchema.parse({ ...catalog, install_defaults: defaults })).not.toThrow();
    for (const invalid of [
      { ...defaults, backends: { ...defaults.backends, codex: "missing" } },
      { ...defaults, backends: { ...defaults.backends, codex: "preset-a" } },
      { ...defaults, profiles: { [profileKey]: "preset-c" } },
      { ...defaults, profiles: {} },
    ]) expect(() => ModelCatalogSchema.parse({ ...catalog, install_defaults: invalid })).toThrow();
  });
  it("stores decision data and rejects unknown task defaults", () => {
    const input = { ...catalog, presets: catalog.presets.map((p) => p.id === "preset-a" ? {
      ...p, persistent_decision: { first_call_cache_bins: [[60, 40, 100, 2], [Infinity, 0, 0, 0]], generation_cost_seed: { baselineTokens: 200, growthTokensPerCall: 5, input: 100, cached: 40, output: 10, reasoning: 5, source: "sample", sampleCount: 2 } },
    } : p) };
    const parsed = ModelCatalogSchema.parse(input);
    const roundTrip = parseModelCatalogYaml(JSON.stringify(parsed));
    expect(roundTrip.presets[0]?.persistent_decision?.first_call_cache_bins?.at(-1)).toEqual([Infinity, 0, 0, 0]);
    expect(roundTrip.presets[0]?.persistent_decision?.generation_cost_seed?.source).toBe("sample");
    for (const task of ["turn_summary", "turn_story", "instruction_extraction"]) {
      const invalid = ModelCatalogSchema.parse({ ...catalog, task_defaults: { ...catalog.task_defaults, [task]: { model_preset: "missing" } } });
      expect(modelCatalogReferenceIssues(invalid, invalid.presets)).toEqual([expect.objectContaining({ message: expect.stringMatching(new RegExp(`${task}.*missing`)) })]);
    }
  });
  it("rejects duplicate preset ids", () => {
    expect(() => parseModelCatalogYaml(BASE_CATALOG_YAML.replace("  - id: p2", "  - id: p1")))
      .toThrow(/Duplicate model preset id/);
  });

  it("reserves the default id for the conversation model", () => {
    const reserved = BASE_CATALOG_YAML.replace("  - id: p2", "  - id: default")
      .replace("    - model_preset: p2", "    - model_preset: default");
    expect(() => parseModelCatalogYaml(reserved)).toThrow(/default is a reserved model preset id/);
  });

  it("rejects a model or alias repeated across rows", () => {
    const duplicated = BASE_CATALOG_YAML.replace(
      "    model: m2\n    rates: null",
      "    model: m2\n    aliases: [m1]\n    rates: null",
    );
    expect(() => parseModelCatalogYaml(duplicated)).toThrow(/Duplicate model or alias/);
  });

  it("rejects a group that the catalogue does not declare", () => {
    const undeclared = BASE_CATALOG_YAML.replace("    group: china", "    group: europa");
    expect(() => parseModelCatalogYaml(undeclared))
      .toThrow(/is not declared in catalog groups/);
  });

  it("rejects persistent defaults that name a missing preset", () => {
    const missing = BASE_CATALOG_YAML.replace("  model_preset: p1", "  model_preset: nope");
    expect(referenceMessages(missing))
      .toEqual([expect.stringMatching(/persistent_defaults\.model_preset .*nope.* is not a known model preset/)]);
    const missingFallback = BASE_CATALOG_YAML.replace(
      "    - model_preset: p2",
      "    - model_preset: nope",
    );
    expect(referenceMessages(missingFallback))
      .toEqual([expect.stringMatching(/persistent_defaults\.fallback_models\[0\] .*nope.* is not a known model preset/)]);
  });

  it("rejects a blank persistent default agent id", () => {
    const blank = BASE_CATALOG_YAML.replace("persistent_defaults:\n", "persistent_defaults:\n  agent_id: '  '\n");
    expect(() => parseModelCatalogYaml(blank)).toThrow();
  });

  it("rejects negative rates and an unsupported schema version", () => {
    expect(() => parseModelCatalogYaml(BASE_CATALOG_YAML.replace("input: 1,", "input: -1,")))
      .toThrow();
    expect(() => parseModelCatalogYaml(BASE_CATALOG_YAML.replace("schema_version: 1", "schema_version: 2")))
      .toThrow();
  });
});

describe("model catalogue file loader", () => {
  it("throws when the first load fails", () => {
    const directory = makeTempDirSync("model-catalog-loader-");
    expect(() => openModelCatalogFile({ path: path.join(directory, "missing.yaml") }))
      .toThrow();
    const invalidPath = writeCatalog(directory, "schema_version: 2\n");
    expect(() => openModelCatalogFile({ path: invalidPath })).toThrow();
    const validPath = writeCatalog(directory, BASE_CATALOG_YAML);
    expect(() => openModelCatalogFile({
      path: validPath,
      validate: () => {
        throw new Error("not deliverable");
      },
    })).toThrow(/not deliverable/);
  });

  it("reloads on a valid replacement and notifies subscribers once", () => {
    const directory = makeTempDirSync("model-catalog-loader-");
    const catalogPath = writeCatalog(directory, BASE_CATALOG_YAML);
    const store = openModelCatalogFile({ path: catalogPath, pollIntervalMs: 10 });
    try {
      expect(store.snapshot().presets.map((preset) => preset.id)).toEqual(["p1", "p2"]);
      const seen: number[] = [];
      const unsubscribe = store.subscribe((next) => seen.push(next.presets.length));

      fs.writeFileSync(catalogPath, EDITED_CATALOG_YAML, "utf-8");
      expect(store.snapshot().presets.map((preset) => preset.id)).toEqual(["p1", "p2", "p3"]);
      expect(seen).toEqual([3]);

      unsubscribe();
      fs.writeFileSync(catalogPath, BASE_CATALOG_YAML, "utf-8");
      expect(store.snapshot().presets).toHaveLength(2);
      expect(seen).toEqual([3]);
    } finally {
      store.close();
    }
  });

  it("keeps the last good catalogue on an invalid edit and logs once", () => {
    const directory = makeTempDirSync("model-catalog-loader-");
    const catalogPath = writeCatalog(directory, BASE_CATALOG_YAML);
    const errors: string[] = [];
    const store = openModelCatalogFile({
      path: catalogPath,
      pollIntervalMs: 10,
      logger: { error: (_bindings, message) => errors.push(message) },
    });
    const notified: number[] = [];
    store.subscribe((next) => notified.push(next.presets.length));
    try {
      fs.writeFileSync(catalogPath, "schema_version: 2\n", "utf-8");
      expect(store.snapshot().presets).toHaveLength(2);
      expect(store.snapshot().presets).toHaveLength(2);
      expect(errors).toHaveLength(1);
      expect(notified).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("keeps the last good catalogue when the file disappears and logs once", () => {
    const directory = makeTempDirSync("model-catalog-loader-");
    const catalogPath = writeCatalog(directory, BASE_CATALOG_YAML);
    const errors: string[] = [];
    const store = openModelCatalogFile({
      path: catalogPath,
      pollIntervalMs: 10,
      logger: { error: (_bindings, message) => errors.push(message) },
    });
    const notified: number[] = [];
    store.subscribe((next) => notified.push(next.presets.length));
    try {
      fs.rmSync(catalogPath);
      expect(store.snapshot().presets).toHaveLength(2);
      expect(store.snapshot().presets).toHaveLength(2);
      expect(errors).toHaveLength(1);
      expect(notified).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("loads a CRLF catalogue", () => {
    const directory = makeTempDirSync("model-catalog-loader-");
    const catalogPath = writeCatalog(directory, BASE_CATALOG_YAML.replace(/\n/g, "\r\n"));
    const store = openModelCatalogFile({ path: catalogPath });
    try {
      expect(store.snapshot().presets).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  it("polls after start() and stops after close()", async () => {
    const directory = makeTempDirSync("model-catalog-loader-");
    const catalogPath = writeCatalog(directory, BASE_CATALOG_YAML);
    const store = openModelCatalogFile({ path: catalogPath, pollIntervalMs: 10 });
    const seen: number[] = [];
    store.subscribe((next) => seen.push(next.presets.length));
    store.start();
    try {
      fs.writeFileSync(catalogPath, EDITED_CATALOG_YAML, "utf-8");
      await waitFor(() => seen.length > 0);
      expect(seen).toEqual([3]);
    } finally {
      store.close();
    }
    fs.writeFileSync(catalogPath, BASE_CATALOG_YAML, "utf-8");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(seen).toEqual([3]);
  });


});

it("derives the repository root from an entry URL", () => {
  expect(repositoryRootFromEntryUrl("file:///repo/soul-server-ts/dist/main.js")).toBe("/repo");
});

describe("persistent settings fallback defaults", () => {
  const defaults = [{ model_preset: "codex-6.1-quebec", reasoning_effort: "high" }];

  it("fills missing fallback models from the supplied catalogue defaults", () => {
    const stored = readStoredPersistentSettings([{
      type: "persistent_settings",
      value: { default_model: { model_preset: "claude-sigma", reasoning_effort: "xhigh" } },
    }], defaults);
    expect(stored?.fallback_models).toEqual(defaults);
  });

  it("keeps an explicit empty list and the legacy fallback_model", () => {
    const empty = readStoredPersistentSettings([{
      type: "persistent_settings",
      value: { fallback_models: [] },
    }], defaults);
    expect(empty?.fallback_models).toEqual([]);

    const legacy = readStoredPersistentSettings([{
      type: "persistent_settings",
      value: { fallback_model: { model_preset: "claude-nova", reasoning_effort: null } },
    }], defaults);
    expect(legacy?.fallback_models).toEqual([
      { model_preset: "claude-nova", reasoning_effort: null },
    ]);
  });

  it("returns undefined when no persistent settings entry exists", () => {
    expect(readStoredPersistentSettings([], defaults)).toBeUndefined();
    expect(readStoredPersistentSettings(undefined, defaults)).toBeUndefined();
  });
});


describe("persistent handoff defaults", () => {
  it("rejects unknown preset ids", () => {
    const document = ModelCatalogSchema.parse({ ...catalog, task_defaults: { ...catalog.task_defaults,
      persistent_handoff_summary: { claude: "missing-preset" } } });
    expect(modelCatalogReferenceIssues(document, document.presets))
      .toEqual([{ path: ["task_defaults", "persistent_handoff_summary", "claude"], message: "Unknown handoff preset: missing-preset" }]);
  });
});
