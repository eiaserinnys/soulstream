import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import {
  openModelCatalogFile,
} from "@soulstream/model-catalog/file-loader";

import {
  ModelCatalog,
  type ModelCatalogOptions,
} from "../src/model_catalog.js";
import { ModelCatalogSchema, parseModelCatalogYaml } from "@soulstream/model-catalog";

import { parseEnv } from "../src/config.js";

import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

import { makeTempDirSync } from "./helpers/temp_dir.js";

function openSampleCatalog(options: ModelCatalogOptions = {}): ModelCatalog {
  return new ModelCatalog(sampleModelCatalogStore(), options);
}

function openTempCatalog(catalogPath: string, options: ModelCatalogOptions = {}): ModelCatalog {
  return new ModelCatalog(
    openModelCatalogFile({
      path: catalogPath,
      ...(options.logger ? { logger: options.logger } : {}),
    }),
    options,
  );
}

function withTempCatalog<T>(content: string, fn: (catalogPath: string) => T): T {
  const directory = makeTempDirSync("model-catalog-");
  const catalogPath = path.join(directory, "catalog.fixture");
  fs.writeFileSync(catalogPath, content, "utf-8");
  try {
    return fn(catalogPath);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const MINIMAL_CATALOG_YAML = `schema_version: 1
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
    group: china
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
  turn_summary: {model_preset: p1}
  turn_story: {model_preset: p1}
  instruction_extraction: {model_preset: p1}
provider_model_prefixes: []
persistent_defaults:
  model_preset: p1
  fallback_models: []
`;

describe("ModelCatalog", () => {
  it.each(["claude", "codex", "antigravity"] as const)("exposes only the selected %s backend", (backend) => {
    const catalog = openSampleCatalog({ enabledBackends: [backend] });
    const presets = catalog.list();
    expect(presets.length).toBeGreaterThan(0);
    expect(presets.every((preset) => preset.backend === backend)).toBe(true);
    expect(catalog.advertise().map((preset) => preset.id)).toEqual(presets.map((preset) => preset.id));
    const excluded = openSampleCatalog().list().find((preset) => preset.backend !== backend)!;
    expect(() => catalog.resolve(excluded.id)).toThrow(`Unknown model preset: ${excluded.id}`);
  });

  it("keeps retired backend presets out of the default backend selection", () => {
    const { SOULSTREAM_BACKENDS } = parseEnv({
      SOULSTREAM_NODE_ID: "node-a",
      SOULSTREAM_UPSTREAM_URL: "ws://localhost:5200/ws/node",
      EVENT_OUTBOX_DIR: "/tmp/soulstream-event-outbox-test",
    });
    const catalog = openSampleCatalog({ enabledBackends: SOULSTREAM_BACKENDS, enabledGroups: ["group-a"] });
    expect(catalog.snapshot().presets.find((preset) => preset.id === "preset-f")?.backend).toBe("opencode");
    expect(catalog.list().map((preset) => preset.id)).not.toContain("preset-f");
    expect(catalog.advertise().map((preset) => preset.id)).not.toContain("preset-f");
    expect(() => catalog.resolve("preset-f")).toThrow("Unknown model preset: preset-f");
    expect(catalog.resolve("preset-e")).toMatchObject({ backend: "claude", usage_provider: "opencode_go" });
    expect(catalog.advertise().find((preset) => preset.id === "preset-e")).toMatchObject({ backend: "claude", usage_provider: "opencode_go" });
  });

  it("filters groups while preserving the complete snapshot", () => {
    const base = openSampleCatalog();
    const enabled = openSampleCatalog({ enabledGroups: ["group-a"] });
    expect(base.list().map((preset) => preset.id)).toEqual(["preset-a", "preset-b", "preset-c", "preset-d"]);
    expect(enabled.list().map((preset) => preset.id)).toEqual(["preset-a", "preset-b", "preset-c", "preset-d", "preset-f", "preset-e"]);
    expect(base.snapshot()).toEqual(enabled.snapshot());
    expect(() => base.resolve("preset-e")).toThrow("Unknown model preset: preset-e");
    expect(enabled.resolve("preset-e")).toMatchObject({ model: "deepseek-model-e", env: { SAMPLE_TOKEN: "${SAMPLE_TOKEN}" } });
    const advertised = enabled.advertise();
    expect(advertised.find((entry) => entry.id === "preset-e")).toMatchObject({ usage_provider: "opencode_go", usage_model_id: "deepseek-model-e" });
    const unoverlaid = advertised.find((entry) => entry.id === "preset-f");
    expect(unoverlaid?.usage_provider).toBeNull();
    expect(unoverlaid?.supported_efforts).toBeUndefined();
    expect(unoverlaid).not.toHaveProperty("mcp_tool_allowlist");
    expect(enabled.resolve("preset-f").mcp_tool_allowlist).toEqual({ "agent-q": { soulstream: ["get_session_name"], serendipity: [] } });
    expect(enabled.resolve("preset-a")).toMatchObject({ supported_efforts: ["low", "high"], default_effort: "high" });
  });

  it("loads preset definitions and resolves by stable id", () => {
    withTempCatalog(MINIMAL_CATALOG_YAML, (catalogPath) => {
      const catalog = openTempCatalog(catalogPath);

      expect(catalog.list()).toMatchObject([
        { id: "p1", label: "P1", backend: "claude", model: "m1" },
      ]);
      const chinaCatalog = openTempCatalog(catalogPath, { enabledGroups: ["china"] });
      expect(chinaCatalog.resolve("p2")).toMatchObject({
        id: "p2",
        label: "P2",
        backend: "claude",
        model: "m2",
        group: "china",
      });
    });
  });

  it("re-reads the catalog after its file signature changes", () => {
    withTempCatalog(MINIMAL_CATALOG_YAML, (catalogPath) => {
      const store = openModelCatalogFile({ path: catalogPath });
      const catalog = new ModelCatalog(store);
      const readFile = vi.spyOn(fs, "readFileSync");
      expect(catalog.resolve("p1").model).toBe("m1");
      expect(catalog.resolve("p1").model).toBe("m1");
      expect(readFile.mock.calls.filter(([path]) => path === catalogPath)).toHaveLength(0);

      fs.writeFileSync(
        catalogPath,
        MINIMAL_CATALOG_YAML.replace("model: m1", "model: m1-edited"),
        "utf-8",
      );
      const changedMtime = fs.statSync(catalogPath).mtimeMs + 2_000;
      fs.utimesSync(catalogPath, changedMtime / 1_000, changedMtime / 1_000);

      expect(catalog.resolve("p1").model).toBe("m1-edited");
      expect(readFile.mock.calls.filter(([path]) => path === catalogPath)).toHaveLength(1);
      readFile.mockRestore();
    });
  });

  it("keeps the last successful catalog when the file is temporarily missing", () => {
    withTempCatalog(MINIMAL_CATALOG_YAML, (catalogPath) => {
      const catalog = openTempCatalog(catalogPath);
      fs.unlinkSync(catalogPath);
      expect(catalog.list()).toMatchObject([{ id: "p1", model: "m1" }]);
    });
  });

  it("fails the initial load when the catalog file is missing", () => {
    const directory = makeTempDirSync("model-catalog-missing-");
    try {
      const catalogPath = path.join(directory, "catalog.fixture");
      expect(() => openModelCatalogFile({ path: catalogPath })).toThrow(/ENOENT/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps malformed catalog content as an explicit startup failure", () => {
    withTempCatalog("presets: not-a-list\n", (catalogPath) => {
      expect(() => openModelCatalogFile({ path: catalogPath })).toThrow(ZodError);
    });
  });

  it("keeps the last successful catalog and logs when a runtime reload is malformed", () => {
    withTempCatalog(MINIMAL_CATALOG_YAML, (catalogPath) => {
      const error = vi.fn();
      const catalog = openTempCatalog(catalogPath, { logger: { error } });
      expect(catalog.resolve("p1").model).toBe("m1");

      fs.writeFileSync(catalogPath, "presets: not-a-list\n", "utf-8");
      const changedMtime = fs.statSync(catalogPath).mtimeMs + 2_000;
      fs.utimesSync(catalogPath, changedMtime / 1_000, changedMtime / 1_000);

      expect(catalog.list()).toMatchObject([{ id: "p1", model: "m1" }]);
      expect(catalog.advertise({})).toMatchObject([{ id: "p1", available: true }]);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          catalogPath,
          err: expect.any(ZodError),
        }),
        "Model catalog reload failed; keeping the last successful catalog",
      );
      expect(error).toHaveBeenCalledTimes(1);
    });
  });

  it("advertises unresolved env without exposing values and excludes API-key presets from usage", () => {
    withTempCatalog(
      `${MINIMAL_CATALOG_YAML.replace(
        "  - id: p1\n    label: P1\n    backend: claude\n    model: m1\n",
        "  - id: claude-mike\n    label: Claude - Mike\n    backend: claude\n"
        + "    model: \"claude-mike-5[1m]\"\n    usage_model_id: mike\n"
        + "  - id: kimi-victor\n    label: Kimi - 2\n    backend: claude\n    model: kimi-for-coding\n"
        + "    env:\n      ANTHROPIC_BASE_URL: https://api.kimi.com/coding/\n"
        + "      ANTHROPIC_API_KEY: \${KIMI_API_KEY}\n",
      ).replaceAll("model_preset: p1", "model_preset: claude-mike")
        .replace("  - id: p2\n    label: P2\n    backend: claude\n    model: m2\n    group: china\n", "")}`,
      (catalogPath) => {
        const catalog = openTempCatalog(catalogPath);

        expect(catalog.advertise({})).toEqual([
          {
            id: "claude-mike",
            label: "Claude - Mike",
            backend: "claude",
            model: "claude-mike-5[1m]",
            available: true,
            usage_provider: "claude",
            usage_model_id: "mike",
          },
          {
            id: "kimi-victor",
            label: "Kimi - 2",
            backend: "claude",
            model: "kimi-for-coding",
            available: false,
            reason: "env_unresolved",
            usage_provider: null,
          },
        ]);
        expect(JSON.stringify(catalog.advertise({}))).not.toContain(
          "https://api.kimi.com",
        );
      },
    );
  });

  it("advertises an Anthropic bearer token preset only while its central secret is present and excludes it from Claude usage", () => {
    withTempCatalog(
      MINIMAL_CATALOG_YAML.replace(
        "  - id: p1\n    label: P1\n    backend: claude\n    model: m1\n",
        "  - id: sakana-fugu\n    label: Sakana Fugu\n    backend: claude\n"
        + "    model: fugu-max\n    env:\n"
        + "      ANTHROPIC_BASE_URL: https://api.sakana.ai\n"
        + "      ANTHROPIC_AUTH_TOKEN: \"{{secret:fugu-token}}\"\n",
      ).replaceAll("model_preset: p1", "model_preset: sakana-fugu")
        .replace("  - id: p2\n    label: P2\n    backend: claude\n    model: m2\n    group: china\n", ""),
      (catalogPath) => {
        const catalog = openTempCatalog(catalogPath);

        expect(catalog.advertise({})).toEqual([
          {
            id: "sakana-fugu",
            label: "Sakana Fugu",
            backend: "claude",
            model: "fugu-max",
            available: false,
            reason: "env_unresolved",
            usage_provider: null,
          },
        ]);

        catalog.presetSecrets.replace(new Map([["fugu-token", "fugu-secret"]]));

        expect(catalog.advertise({})).toEqual([
          {
            id: "sakana-fugu",
            label: "Sakana Fugu",
            backend: "claude",
            model: "fugu-max",
            available: true,
            usage_provider: null,
          },
        ]);
      },
    );
  });

  it("rejects duplicate preset ids", () => {
    expect(() =>
      ModelCatalogSchema.parse({
        schema_version: 1,
        groups: [],
        presets: [
          { id: "claude-sigma", label: "One", backend: "claude", model: "opus" },
          { id: "claude-sigma", label: "Two", backend: "claude", model: "opus-2" },
        ],
        models: [],
        price_snapshot: {
          price_version: "test-v1",
          as_of: "2026-10-19",
          checked_at: "2026-10-19",
          currency: "USD",
          unit: "per_1m_tokens",
          model_mapping_version: "exact-provider-model-v1",
          refreshed_model_rows: {},
          sources: {},
          assumptions: [],
        },
        persistent_defaults: { model_preset: "claude-sigma", fallback_models: [] },
        task_defaults: {
          turn_summary: { model_preset: "claude-sigma" },
          turn_story: { model_preset: "claude-sigma" },
          instruction_extraction: { model_preset: "claude-sigma" },
        },
        provider_model_prefixes: [],
      }),
    ).toThrow(ZodError);
  });

  it("fails explicitly for an unknown preset id", () => {
    withTempCatalog(MINIMAL_CATALOG_YAML, (catalogPath) => {
      const catalog = openTempCatalog(catalogPath);
      expect(() => catalog.resolve("missing")).toThrow(
        "Unknown model preset: missing",
      );
    });
  });
});

it("advertises the Antigravity usage provider", () => {
  expect(openSampleCatalog().advertise().find((preset) => preset.id === "preset-d")?.usage_provider).toBe("antigravity");
});

describe("restricted Codex authentication advertisement", () => {
  const CODEX_AUTH_CATALOG_YAML = `schema_version: 1
groups: []
presets:
  - id: codex-sol
    label: Codex - Sol
    backend: codex
    model: gpt-5-codex
  - id: codex-trusted
    label: Codex - Trusted
    backend: codex
    model: gpt-5-codex
    trusted_execution: true
  - id: codex-key-missing
    label: Codex - Missing Key
    backend: codex
    model: gpt-5-codex
    env:
      CODEX_MISSING_KEY: "\${CODEX_MISSING_KEY}"
  - id: claude-sigma
    label: Claude - Sigma
    backend: claude
    model: claude-sonnet
preset_aliases:
  - id: codex-family
    target: codex-sol
    label: Codex Family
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
  turn_summary: {model_preset: codex-sol}
  turn_story: {model_preset: codex-sol}
  instruction_extraction: {model_preset: codex-sol}
provider_model_prefixes: []
persistent_defaults:
  model_preset: codex-sol
  fallback_models: []
`;

  it("advertises untrusted codex presets and aliases as not_authenticated when restricted auth is unavailable", () => {
    withTempCatalog(CODEX_AUTH_CATALOG_YAML, (catalogPath) => {
      const catalog = openTempCatalog(catalogPath);
      const advertised = catalog.advertise({}, { restrictedCodexAuthAvailable: false });
      const entry = (id: string) => advertised.find((preset) => preset.id === id);

      expect(entry("codex-sol")).toMatchObject({
        backend: "codex",
        available: false,
        reason: "not_authenticated",
      });
      expect(entry("codex-family")).toMatchObject({
        alias_of: "codex-sol",
        backend: "codex",
        available: false,
        reason: "not_authenticated",
      });
      expect(entry("codex-trusted")).toMatchObject({ backend: "codex", available: true });
      expect(entry("codex-trusted")?.reason).toBeUndefined();
      expect(entry("claude-sigma")).toMatchObject({ backend: "claude", available: true });
      expect(entry("codex-key-missing")).toMatchObject({
        available: false,
        reason: "env_unresolved",
      });
      expect(catalog.advertise({}).find((preset) => preset.id === "codex-sol"))
        .toMatchObject({ available: true });
    });
  });
});

describe("model preset trusted execution", () => {
  it("rejects a string trusted_execution at the schema boundary", () => {
    expect(() => parseModelCatalogYaml(MINIMAL_CATALOG_YAML.replace(
      "  - id: p1\n    label: P1\n    backend: claude\n    model: m1\n",
      "  - id: p1\n    label: P1\n    backend: claude\n    model: m1\n    trusted_execution: \"true\"\n",
    ))).toThrow(ZodError);
  });

  it("accepts only boolean trusted_execution values", () => {
    const catalog = parseModelCatalogYaml(MINIMAL_CATALOG_YAML.replace(
      "  - id: p1\n    label: P1\n    backend: claude\n    model: m1\n",
      "  - id: trusted\n    label: Trusted\n    backend: claude\n    model: opus\n"
      + "    trusted_execution: true\n"
      + "  - id: isolated\n    label: Isolated\n    backend: claude\n    model: sonnet\n"
      + "    trusted_execution: false\n",
    ).replaceAll("model_preset: p1", "model_preset: trusted"));
    expect(catalog.presets).toMatchObject([
      { id: "trusted", trusted_execution: true },
      { id: "isolated", trusted_execution: false },
      { id: "p2", group: "china" },
    ]);
  });
});
