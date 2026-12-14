import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { openModelCatalogFile } from "@soulstream/model-catalog/file-loader";

import {
  ModelCatalog,
  assertCatalogDefaultsDeliverable,
  nodeEffortCapabilities,
  type ModelCatalogOptions,
} from "../../src/model_catalog.js";
import { UnknownModelPresetError } from "@soulstream/model-catalog";
import {
  UnsupportedReasoningEffortError,
  resolveEffortPreset,
  resolveReasoningEffortForCreate,
  type ReasoningEffortPreset,
} from "../../src/task/task_reasoning_effort.js";
import {
  toClaudeSdkEffort,
} from "../../src/engine/effort_boundary.js";
import { isReasoningEffort } from "../../src/engine/protocol.js";

const opus: ReasoningEffortPreset = {
  id: "claude-sigma",
  supported_efforts: ["low", "medium", "high", "xhigh", "max"],
  default_effort: "xhigh",
};

const astra: ReasoningEffortPreset = {
  id: "codex-6-kilo",
  supported_efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  default_effort: "medium",
};

const persistentAstra: ReasoningEffortPreset = {
  id: "codex-6-lima",
  supported_efforts: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"],
  default_effort: "medium",
};

/** Kimi: vendor ignores output_config.effort, so the preset advertises nothing. */
const noEffortPreset: ReasoningEffortPreset = { id: "kimi-whiskey" };

describe("resolveReasoningEffortForCreate", () => {
  it("falls back to the preset default when the request omits effort", () => {
    expect(resolveReasoningEffortForCreate(opus, undefined)).toBe("xhigh");
    expect(resolveReasoningEffortForCreate(astra, undefined)).toBe("medium");
  });

  it("uses a supported profile default unless the launch specifies effort", () => {
    expect(resolveReasoningEffortForCreate(astra, undefined, "low")).toBe("low");
    expect(resolveReasoningEffortForCreate(astra, "high", "low")).toBe("high");
    expect(resolveReasoningEffortForCreate(astra, undefined, "persistent")).toBe("medium");
  });

  it("lets an explicit supported value win over the preset default", () => {
    expect(resolveReasoningEffortForCreate(opus, "low")).toBe("low");
    expect(resolveReasoningEffortForCreate(astra, "max")).toBe("max");
    expect(resolveReasoningEffortForCreate(astra, "ultra")).toBe("ultra");
  });

  it("keeps persistent when the preset advertises it", () => {
    expect(resolveReasoningEffortForCreate(persistentAstra, "persistent")).toBe("persistent");
  });

  it("rejects persistent for a codex preset that does not advertise it", () => {
    expect(() => resolveReasoningEffortForCreate(astra, "persistent")).toThrow(
      UnsupportedReasoningEffortError,
    );
  });

  it("yields undefined (backend default) when neither side specifies", () => {
    expect(resolveReasoningEffortForCreate(noEffortPreset, undefined)).toBeUndefined();
    expect(resolveReasoningEffortForCreate(undefined, undefined)).toBeUndefined();
  });

  it("rejects an effort the preset does not advertise instead of downgrading", () => {
    expect(() => resolveReasoningEffortForCreate(opus, "ultra")).toThrow(
      UnsupportedReasoningEffortError,
    );
    // The whole point: no silent substitution.
    try {
      resolveReasoningEffortForCreate(opus, "ultra");
    } catch (error) {
      expect(error).toBeInstanceOf(UnsupportedReasoningEffortError);
      expect((error as UnsupportedReasoningEffortError).code).toBe(
        "UNSUPPORTED_REASONING_EFFORT",
      );
      expect((error as UnsupportedReasoningEffortError).message).toContain("xhigh");
    }
  });

  it("rejects any explicit effort for a preset with no effort control", () => {
    expect(() => resolveReasoningEffortForCreate(noEffortPreset, "xhigh")).toThrow(
      UnsupportedReasoningEffortError,
    );
  });

  it("rejects legacy minimal for new sessions while keeping it readable", () => {
    expect(() => resolveReasoningEffortForCreate(opus, "minimal")).toThrow(
      UnsupportedReasoningEffortError,
    );
    expect(isReasoningEffort("minimal")).toBe(true);
  });
});

describe("resolveEffortPreset", () => {
  const catalog = {
    resolve(id: string) {
      if (id === "claude-sigma") return opus as never;
      throw new UnknownModelPresetError(id);
    },
  };

  it("returns the preset for a known id", () => {
    expect(resolveEffortPreset("claude-sigma", catalog)?.id).toBe("claude-sigma");
  });

  it("degrades to undefined for a removed preset rather than failing creation", () => {
    expect(resolveEffortPreset("gone", catalog)).toBeUndefined();
    expect(resolveEffortPreset(null, catalog)).toBeUndefined();
    expect(resolveEffortPreset("claude-sigma", undefined)).toBeUndefined();
  });

  it("still makes an explicit effort a hard error once the preset is unknown", () => {
    const preset = resolveEffortPreset("gone", catalog);
    expect(() => resolveReasoningEffortForCreate(preset, "high")).toThrow(
      UnsupportedReasoningEffortError,
    );
  });
});

describe("adapter boundary narrowing", () => {
  it("passes values allowed by the SDK adapter", () => {
    expect(toClaudeSdkEffort("xhigh")).toBe("xhigh");
    expect(toClaudeSdkEffort("max")).toBe("max");
  });

  it("drops values excluded by the SDK adapter instead of casting", () => {
    expect(toClaudeSdkEffort("minimal")).toBeUndefined();
    expect(toClaudeSdkEffort("ultra")).toBeUndefined();
  });

  it("passes undefined through as undefined", () => {
    expect(toClaudeSdkEffort(undefined)).toBeUndefined();
  });
});

describe("model catalog effort advertisement", () => {
  function catalogYaml(presets: string): string {
    const firstId = /- id: (\S+)/.exec(presets)?.[1] ?? "missing";
    return `schema_version: 1
groups: []
presets:
${presets}
models: []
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
  turn_summary: {model_preset: ${firstId}}
  turn_story: {model_preset: ${firstId}}
  instruction_extraction: {model_preset: ${firstId}}
provider_model_prefixes: []
persistent_defaults:
  model_preset: ${firstId}
  fallback_models: []
`;
  }

  function openCatalog(path: string, options: ModelCatalogOptions = {}): ModelCatalog {
    const store = openModelCatalogFile({
      path,
      ...(options.logger ? { logger: options.logger } : {}),
      validate: (catalog) => assertCatalogDefaultsDeliverable(catalog, options.effortCapabilities),
    });
    return new ModelCatalog(store, options);
  }

  function catalogFrom(presets: string, options: ModelCatalogOptions = {}): ModelCatalog {
    const path = join(
      mkdtempSync(join(tmpdir(), "effort-catalog-")),
      "catalog.fixture",
    );
    writeFileSync(path, catalogYaml(presets), "utf-8");
    return openCatalog(path, options);
  }

  it("advertises both effort fields", () => {
    const catalog = catalogFrom(`  - id: claude-sigma
    label: Claude - Opus
    backend: claude
    model: opus
    supported_efforts: [low, medium, high, xhigh, max]
    default_effort: xhigh
`);
    const [preset] = catalog.advertise({});
    expect(preset?.default_effort).toBe("xhigh");
    expect(preset?.supported_efforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("loads a preset with neither field (auto / backend default)", () => {
    const catalog = catalogFrom(`  - id: kimi-whiskey
    label: Kimi - 3
    backend: claude
    model: k3
`);
    const [preset] = catalog.advertise({});
    expect(preset?.supported_efforts).toBeUndefined();
    expect(preset?.default_effort).toBeUndefined();
  });

  it("narrows advertised efforts to what the active transport can carry", () => {
    const presets = `  - id: codex-5.6-quebec
    label: Codex - 5.6 Quebec
    backend: codex
    model: gpt-5.6-sol
    supported_efforts: [low, medium, high, xhigh, max, ultra]
    default_effort: xhigh
  - id: claude-sigma
    label: Claude - Opus
    backend: claude
    model: opus
    supported_efforts: [low, medium, high, xhigh, max, ultra]
    default_effort: xhigh
`;
    const catalog = catalogFrom(presets, {
      effortCapabilities: nodeEffortCapabilities(),
    });
    const [codex, claude] = catalog.advertise({});
    expect(codex?.supported_efforts).toEqual([
      "low", "medium", "high", "xhigh", "max", "ultra",
    ]);
    expect(claude?.supported_efforts).toEqual([
      "low", "medium", "high", "xhigh", "max",
    ]);
    expect(claude?.default_effort).toBe("xhigh");

    // Advertisement and create-time validation read the same narrowed list.
    expect(() => resolveReasoningEffortForCreate(
      catalog.resolve("claude-sigma"),
      "ultra",
    )).toThrow(UnsupportedReasoningEffortError);
    expect(resolveReasoningEffortForCreate(
      catalog.resolve("claude-sigma"),
      "max",
    )).toBe("max");
    expect(resolveReasoningEffortForCreate(
      catalog.resolve("codex-5.6-quebec"),
      "ultra",
    )).toBe("ultra");
  });

  it("advertises and accepts persistent only where the preset lists it", () => {
    const catalog = catalogFrom(`  - id: codex-6-lima
    label: Codex - Lima
    backend: codex
    model: gpt-5.6-sol
    supported_efforts: [low, medium, high, xhigh, max, ultra, persistent]
    default_effort: medium
  - id: codex-basic
    label: Codex Basic
    backend: codex
    model: gpt-5.6-sol
    supported_efforts: [low, medium, high, xhigh]
    default_effort: xhigh
  - id: claude-sigma
    label: Claude - Opus
    backend: claude
    model: opus
    supported_efforts: [low, medium, high, xhigh, max, persistent]
    default_effort: xhigh
`, { effortCapabilities: nodeEffortCapabilities() });

    const [codexPersistent, codexBasic, claude] = catalog.advertise({});
    expect(codexPersistent?.supported_efforts).toContain("persistent");
    expect(codexBasic?.supported_efforts).not.toContain("persistent");
    expect(claude?.supported_efforts).not.toContain("persistent");

    expect(resolveReasoningEffortForCreate(
      catalog.resolve("codex-6-lima"),
      "persistent",
    )).toBe("persistent");
    expect(() => resolveReasoningEffortForCreate(
      catalog.resolve("codex-basic"),
      "persistent",
    )).toThrow(UnsupportedReasoningEffortError);
    expect(() => resolveReasoningEffortForCreate(
      catalog.resolve("claude-sigma"),
      "persistent",
    )).toThrow(UnsupportedReasoningEffortError);
  });

  it("rejects max when the selected model preset does not advertise it", () => {
    const catalog = catalogFrom(`  - id: codex-basic
    label: Codex Basic
    backend: codex
    model: gpt-5.6-sol
    supported_efforts: [low, medium, high, xhigh]
    default_effort: xhigh
`, { effortCapabilities: nodeEffortCapabilities() });

    expect(() => resolveReasoningEffortForCreate(
      catalog.resolve("codex-basic"),
      "max",
    )).toThrow(UnsupportedReasoningEffortError);
  });

  it("treats a default the transport cannot deliver as a configuration error", () => {
    const path = join(mkdtempSync(join(tmpdir(), "effort-transport2-")), "c.yaml");
    const ultraDefault = catalogYaml(`  - id: p
    label: P
    backend: claude
    model: opus
    supported_efforts: [xhigh, ultra]
    default_effort: ultra
`);
    writeFileSync(path, ultraDefault, "utf-8");
    // Neither clamped to xhigh nor quietly dropped to "backend default": the
    // file asks for something this node cannot do, and the startup load fails.
    expect(() => openCatalog(path, {
      effortCapabilities: nodeEffortCapabilities(),
    })).toThrow(/default_effort/);

    // The same default is fine on a transport that can carry `ultra`.
    writeFileSync(path, ultraDefault.replace("backend: claude", "backend: codex"), "utf-8");
    const appServer = openCatalog(path, {
      effortCapabilities: nodeEffortCapabilities(),
    });
    expect(appServer.advertise({})[0]?.default_effort).toBe("ultra");
  });

  it("keeps serving the last good catalogue when a reload introduces one", () => {
    // It is a config error, but the catalogue is re-read on every call: a bad
    // edit must not take a running node dark (registration and every session
    // creation read this list), it must fall back like any malformed file.
    const path = join(mkdtempSync(join(tmpdir(), "effort-transport3-")), "c.yaml");
    const good = catalogYaml(`  - id: p
    label: P
    backend: claude
    model: opus
    supported_efforts: [xhigh]
    default_effort: xhigh
`);
    writeFileSync(path, good, "utf-8");
    const logger = { error: () => {}, warn: () => {} };
    const catalog = openCatalog(path, {
      logger,
      effortCapabilities: nodeEffortCapabilities(),
    });
    expect(catalog.list()[0]?.default_effort).toBe("xhigh");

    writeFileSync(path, good.replace("default_effort: xhigh", "default_effort: ultra")
      .replace("[xhigh]", "[xhigh, ultra]"), "utf-8");
    expect(catalog.list()[0]?.default_effort).toBe("xhigh");
  });

  it("fails fast when default_effort is not in supported_efforts", () => {
    expect(() => catalogFrom(`  - id: bad
    label: Bad
    backend: codex
    model: gpt-5.6-sol
    supported_efforts: [low, medium]
    default_effort: xhigh
`)).toThrow(/default_effort/);
  });

  it("fails fast when default_effort has no supported_efforts", () => {
    expect(() => catalogFrom(`  - id: bad
    label: Bad
    backend: codex
    model: gpt-5.6-sol
    default_effort: xhigh
`)).toThrow(/supported_efforts/);
  });
});
