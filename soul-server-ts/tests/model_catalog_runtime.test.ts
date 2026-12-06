import { inferProvider } from "../../orch-server-ts/src/usage/session_statistics_normalization_helpers.js";
import fs from "node:fs";
import path from "node:path";

import pino from "pino";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  findModelProvider,
  resolvePresetProvider,
  type ModelCatalogConfig,
} from "@soulstream/model-catalog";
import {
  MODEL_CATALOG_RELATIVE_PATH,
  openModelCatalogFile,
} from "@soulstream/model-catalog/file-loader";

import { ClaudeSdkEventMapper } from "../src/engine/claude_sdk_event_mapper.js";
import { ClaudeRuntimeState } from "../src/engine/claude_sdk_runtime_state.js";
import { ModelCatalog, subscribeModelCatalogReannounce } from "../src/model_catalog.js";
import {
  buildReleaseManifest,
  verifyReleaseManifest,
  type ReleaseManifestBuildInput,
} from "../src/release/release_manifest.js";
import {
  modelCatalogPathForStartup,
  parseReleaseManifest,
} from "../src/release/release_runtime.js";
import { runnerChildModelCatalogGetter } from
  "../src/runner/runner_child_engine_factory.js";
import { parseRunnerChildConfig } from "../src/runner/runner_child_config.js";

import { sampleModelCatalog } from "./helpers/model_catalog.js";

import { makeTempDirSync } from "./helpers/temp_dir.js";

const SAMPLE_CATALOG = sampleModelCatalog();
const silentLogger = pino({ level: "silent" });

async function withTempCatalog<T>(
  content: string,
  fn: (catalogPath: string) => Promise<T> | T,
): Promise<T> {
  const directory = makeTempDirSync("model-catalog-runtime-");
  const catalogPath = path.join(directory, "catalog.fixture");
  fs.writeFileSync(catalogPath, content, "utf-8");
  try {
    return await fn(catalogPath);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Writes a replacement catalogue and moves its signature past the previous read. */
function writeCatalog(catalogPath: string, catalog: ModelCatalogConfig): void {
  fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2), "utf-8");
  const changedMtime = fs.statSync(catalogPath).mtimeMs + 2_000;
  fs.utimesSync(catalogPath, changedMtime / 1_000, changedMtime / 1_000);
}

const PRICED_ASSISTANT = {
  type: "assistant",
  message: {
    model: "claude-model-a",
    content: [{ type: "text", text: "done" }],
  },
  parent_tool_use_id: null,
  uuid: "assistant-price",
  session_id: "claude-price",
} as unknown as SDKMessage;

const PRICED_RESULT = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "done",
  uuid: "result-price",
  session_id: "claude-price",
  usage: {
    input_tokens: 48,
    output_tokens: 15_972,
    cache_creation: { ephemeral_1h_input_tokens: 104_313, ephemeral_5m_input_tokens: 0 },
    cache_read_input_tokens: 1_971_030,
    cache_creation_input_tokens: 104_313,
  },
} as unknown as SDKMessage;

function priceNextTurn(getModelCatalog: () => ModelCatalogConfig): number | undefined {
  const mapper = new ClaudeSdkEventMapper(new ClaudeRuntimeState(), getModelCatalog);
  mapper.mapSdkMessage(PRICED_ASSISTANT);
  const complete = mapper.mapSdkMessage(PRICED_RESULT)
    .find((event) => event.type === "complete");
  return complete?.turnCostUsd;
}

const RUNNER_CONFIG = {
  schemaVersion: 1,
  sessionId: "session-catalog",
  backend: "claude",
  agent: {
    id: "agent-catalog",
    name: "Catalog Agent",
    backend: "claude",
    workspace_dir: "/workspace/catalog",
  },
  paths: {
    sessionDirectory: "/runner/session-catalog",
    databasePath: "/runner/session-catalog/runner.sqlite",
    socketPath: "/runner/session-catalog/runner.sock",
    pidPath: "/runner/session-catalog/runner.pid",
    lockPath: "/runner/session-catalog/runner.lock",
    configPath: "/runner/session-catalog/runner-config.json",
    logPath: "/runner/session-catalog/runner.log",
  },
  codeSha: "sha-catalog",
  snapshotPath: "/release/sha-catalog/soul-server-ts",
  codexAdapterMode: "sdk",
  claudeRuntimeV2Enabled: false,
  claudeRuntimeIdleTtlMs: 300_000,
  claudeRuntimeMaxEntries: 16,
  claudeRuntimeTurnTimeoutMs: 1_800_000,
  internalMcpUrl: "http://127.0.0.1:4308/mcp/internal",
  codexHome: null,
  rolloutRoot: null,
} as const;

const MANIFEST_INPUT: ReleaseManifestBuildInput = {
  sourceCommit: "46203dc8c05222cbac476d2973f6f9d554926ac2",
  hostBundleHash: "sha256-host",
  runnerReleaseId: "sha256-runner",
  runnerArtifactHash: "sha256-runner",
  schemaGeneration: "069:sha256-schema",
  wireGeneration: "sha256-wire",
  nodeVersion: "22.18.0",
  platform: "linux",
  arch: "x64",
  deploymentEnvIdentity: "sha256-env",
  claudeExecutable: { kind: "claude", path: "/usr/bin/claude", identity: "sha256-claude" },
  codexExecutable: { kind: "codex", path: "/usr/bin/codex", identity: "sha256-codex" },
};

describe("model catalog node view", () => {
  it("filters a group before resolving its environment", async () => {
    await withTempCatalog(JSON.stringify(SAMPLE_CATALOG), (catalogPath) => {
      const store = openModelCatalogFile({ path: catalogPath });
      const commonOnly = new ModelCatalog(store, { enabledGroups: [] });
      expect(commonOnly.advertise({}).map((entry) => entry.id)).toEqual(["preset-a", "preset-b", "preset-c", "preset-d"]);
      expect(commonOnly.snapshot().presets.map((entry) => entry.id)).toContain("preset-e");
      const grouped = new ModelCatalog(store, { enabledGroups: ["group-a"] });
      expect(grouped.advertise({}).find((entry) => entry.id === "preset-e")).toMatchObject({
        available: false, reason: "env_unresolved",
      });
    });
  });

  it("reannounces once a valid replacement loads, and warns without throwing when the adapter is not ready", async () => {
    await withTempCatalog(JSON.stringify(SAMPLE_CATALOG), async (catalogPath) => {
      const store = openModelCatalogFile({ path: catalogPath });
      const adapter = { reannounceAgentCatalog: vi.fn(async () => {}) };
      const logger = { error: vi.fn(), warn: vi.fn() };
      const unsubscribe = subscribeModelCatalogReannounce({
        store,
        currentAdapter: () => adapter,
        logger,
      });

      store.snapshot();
      expect(adapter.reannounceAgentCatalog).not.toHaveBeenCalled();

      const edited = structuredClone(SAMPLE_CATALOG);
      edited.presets[0]!.label = `${edited.presets[0]!.label} (edited)`;
      writeCatalog(catalogPath, edited);

      expect(store.snapshot().presets[0]?.label).toContain("(edited)");
      await vi.waitFor(() => expect(adapter.reannounceAgentCatalog).toHaveBeenCalledTimes(1));
      expect(logger.warn).not.toHaveBeenCalled();
      unsubscribe();
    });

    await withTempCatalog(JSON.stringify(SAMPLE_CATALOG), (catalogPath) => {
      const store = openModelCatalogFile({ path: catalogPath });
      const logger = { error: vi.fn(), warn: vi.fn() };
      subscribeModelCatalogReannounce({
        store,
        currentAdapter: () => null,
        logger,
      });

      const edited = structuredClone(SAMPLE_CATALOG);
      edited.price_snapshot.price_version = "test-v2";
      writeCatalog(catalogPath, edited);

      expect(() => store.snapshot()).not.toThrow();
      expect(logger.warn).toHaveBeenCalledWith(
        {},
        "Model catalog reannounce skipped — UpstreamAdapter not ready",
      );
    });
  });

  it("attributes presets and aliases and keeps the usage overlay", async () => {
    const preset = SAMPLE_CATALOG.presets.find((entry) => entry.id === "preset-e")!;
    expect(resolvePresetProvider(preset, SAMPLE_CATALOG)).toBe("deepseek");
    expect(findModelProvider(SAMPLE_CATALOG, "deepseek-model-e")).toBe("deepseek");
    expect(findModelProvider(SAMPLE_CATALOG, "deepseek-alias-e")).toBe("deepseek");
    expect(inferProvider(SAMPLE_CATALOG, "deepseek-unlisted", null)).toBe("deepseek");
    await withTempCatalog(JSON.stringify(SAMPLE_CATALOG), (catalogPath) => {
      const view = new ModelCatalog(openModelCatalogFile({ path: catalogPath }), { enabledGroups: ["group-a"] });
      expect(view.advertise({}).find((entry) => entry.id === "preset-f")?.usage_provider).toBeNull();
      expect(view.advertise({}).find((entry) => entry.id === "preset-e")).toMatchObject({
        usage_provider: "opencode_go", usage_model_id: "deepseek-model-e",
      });
    });
  });

  it("prices the next terminal turn with the latest file rates on the host and runner paths", async () => {
    await withTempCatalog(JSON.stringify(SAMPLE_CATALOG), (catalogPath) => {
      const store = openModelCatalogFile({ path: catalogPath });
      expect(priceNextTurn(() => store.snapshot())).toBe(2.468238);

      const doubled = structuredClone(SAMPLE_CATALOG);
      doubled.price_snapshot.price_version = "test-double-v2";
      const row = doubled.models.find((model) => model.model === "claude-model-a");
      expect(row?.rates).toBeDefined();
      for (const key of ["input", "cache_read", "cache_write_5m", "cache_write_1h", "output"] as const) {
        const rate = row!.rates![key];
        if (rate !== null) row!.rates![key] = rate * 2;
      }
      writeCatalog(catalogPath, doubled);

      expect(priceNextTurn(() => store.snapshot())).toBe(4.936476);
      expect(store.snapshot().price_snapshot.price_version).toBe("test-double-v2");

      const runnerConfig = parseRunnerChildConfig({
        ...RUNNER_CONFIG,
        modelCatalogPath: catalogPath,
      });
      const runnerGetter = runnerChildModelCatalogGetter(runnerConfig, silentLogger);
      expect(runnerGetter).toBeDefined();
      expect(priceNextTurn(runnerGetter!)).toBe(4.936476);

      const withoutPath = parseRunnerChildConfig(RUNNER_CONFIG);
      expect(runnerChildModelCatalogGetter(withoutPath, silentLogger)).toBeUndefined();
    });
  });
});

describe("portable release catalogue path", () => {
  const catalogPath = "/srv/sample/catalog.fixture";

  it("records the bound catalogue path and makes it the startup source", () => {
    const manifest = buildReleaseManifest({ ...MANIFEST_INPUT, modelCatalogPath: catalogPath });
    expect(manifest.model_catalog_path).toBe(catalogPath);

    const parsed = parseReleaseManifest(JSON.parse(JSON.stringify(manifest)));
    expect(parsed.model_catalog_path).toBe(catalogPath);
    expect(modelCatalogPathForStartup(parsed, "file:///release/dist/main.js")).toBe(catalogPath);

    const repositoryBound = buildReleaseManifest(MANIFEST_INPUT);
    expect(repositoryBound).not.toHaveProperty("model_catalog_path");
    expect(modelCatalogPathForStartup(repositoryBound, "file:///checkout/soul-server-ts/dist/main.js"))
      .toBe(path.join("/checkout", MODEL_CATALOG_RELATIVE_PATH));
  });

  it("rejects a startup bind whose catalogue path differs from the manifest", () => {
    const manifest = buildReleaseManifest({ ...MANIFEST_INPUT, modelCatalogPath: catalogPath });

    // The path is part of the hashed manifest body, so a differing path fails
    // the manifest identity axis before the dedicated path comparison.
    expect(() => verifyReleaseManifest(manifest, {
      ...MANIFEST_INPUT,
      modelCatalogPath: "/srv/other/catalog.fixture",
    })).toThrow(/release manifest mismatch/);
    expect(() => verifyReleaseManifest(manifest, MANIFEST_INPUT))
      .toThrow(/release manifest mismatch/);
    expect(() => verifyReleaseManifest(manifest, {
      ...MANIFEST_INPUT,
      modelCatalogPath: catalogPath,
    })).not.toThrow();
  });
});
