import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ModelCatalogSchema } from "@soulstream/model-catalog";
import type { ModelCatalogFileStore } from "@soulstream/model-catalog/file-loader";
import { readModelPresetFallbackPolicy } from "@soulstream/wire-schema/model-preset-fallbacks";

import { ModelCatalog } from "../src/model_catalog.js";
import { chooseSessionModelFallbackTarget } from "../src/task/session_model_fallback.js";
import { TaskManager } from "../src/task/task_manager.js";
import { makeEventPersistenceTestDouble } from "./task/event_persistence_test_double.js";

const base = {
  schema_version: 1,
  groups: ["group-a"],
  models: [],
  price_snapshot: { price_version: "price-a", as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD",
    unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
  persistent_defaults: { fallback_models: [] },
  task_defaults: { turn_summary: {}, turn_story: {}, instruction_extraction: {} },
  provider_model_prefixes: [],
  presets: [
    { id: "codex-6.1-quebec", label: "Quebec 6.1", backend: "codex", model: "model-q1", supported_efforts: ["low", "high"], default_effort: "high" },
    { id: "claude-6.2-sigma", label: "Sigma 6.2", backend: "claude", model: "model-s2" },
    { id: "claude-6.1-sigma", label: "Sigma 6.1", backend: "claude", model: "model-s1" },
    { id: "gated-6.1-oscar", label: "Oscar 6.1", backend: "claude", model: "model-o1", group: "group-a" },
  ],
  preset_aliases: [
    { id: "codex-quebec", target: "codex-6.1-quebec", label: "Quebec" },
    { id: "claude-sigma", target: "claude-6.2-sigma", label: "Sigma" },
    { id: "gated-oscar", target: "gated-6.1-oscar", label: "Oscar" },
  ],
};

function makeCatalog(): ModelCatalog {
  const catalog = ModelCatalogSchema.parse(base);
  const store: ModelCatalogFileStore = { snapshot: () => catalog, subscribe: () => () => {}, start: () => {}, close: () => {} };
  return new ModelCatalog(store);
}

describe("model catalog family names on the node", () => {
  it("advertises one entry per family name ahead of the presets, with the target's values", () => {
    const advertised = makeCatalog().advertise({});
    expect(advertised.slice(0, 2).map((entry) => entry.id)).toEqual(["codex-quebec", "claude-sigma"]);
    expect(advertised[0]).toMatchObject({
      id: "codex-quebec",
      alias_of: "codex-6.1-quebec",
      label: "Quebec",
      backend: "codex",
      model: "model-q1",
      available: true,
      supported_efforts: ["low", "high"],
      default_effort: "high",
    });
    expect(advertised.find((entry) => entry.id === "codex-6.1-quebec")).not.toHaveProperty("alias_of");
  });

  it("leaves out a family name whose target the node filtered out", () => {
    const ids = makeCatalog().advertise({}).map((entry) => entry.id);
    expect(ids).not.toContain("gated-oscar");
    expect(ids).not.toContain("gated-6.1-oscar");
  });

  it("resolves a family name to the target preset", () => {
    expect(makeCatalog().resolve("codex-quebec").id).toBe("codex-6.1-quebec");
  });
});

describe("a session created through a family name keeps the numbered preset", () => {
  const silent = pino({ level: "silent" });

  function makeManager() {
    const mutations = {
      registerSession: vi.fn(async () => undefined),
      registerSessionWithWorktree: vi.fn(async () => undefined),
      transitionSession: vi.fn(async () => undefined),
      renameSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
      acknowledgeReview: vi.fn(async () => "acknowledged" as const),
      setModelSelection: vi.fn(async () => undefined),
    };
    const db = { getFolderById: vi.fn(async () => null), getSession: vi.fn(async () => null) };
    const persistence = makeEventPersistenceTestDouble().persistence;
    const agent = { id: "agent-q", name: "Q", backend: "claude", workspace_dir: "/tmp/agent-q" };
    const manager = new TaskManager(
      "node-a", db as never,
      { emitCatalogUpdated: vi.fn(), emitEventEnvelope: vi.fn(), emitSessionCreated: vi.fn(), emitSessionUpdated: vi.fn() } as never,
      silent, persistence, undefined, { get: () => agent } as never, undefined, undefined, false, undefined,
      makeCatalog(), mutations as never,
    );
    return { manager, mutations };
  }

  it("stores the target id as model_preset and in the fallback policy", async () => {
    const { manager, mutations } = makeManager();
    const task = await manager.createTask({
      agentSessionId: "sess-alias-1",
      prompt: "hello",
      profileId: "agent-q",
      modelPreset: "codex-quebec",
      initialModelPreset: "codex-quebec",
      modelPresetFallbacks: ["claude-sigma", "claude-6.1-sigma"],
    });
    await task.creationEffects;

    expect(task.modelPreset).toBe("codex-6.1-quebec");
    expect(mutations.registerSession).toHaveBeenCalledWith(expect.objectContaining({ modelPreset: "codex-6.1-quebec" }), expect.anything());
    expect(readModelPresetFallbackPolicy(task.metadata)).toEqual({
      initialModelPreset: "codex-6.1-quebec",
      modelPresetFallbacks: ["claude-6.2-sigma", "claude-6.1-sigma"],
    });
  });

  describe("limit fallback", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("moves on to the next target id when the current preset hits its limit", async () => {
      const { manager } = makeManager();
      const task = await manager.createTask({
        agentSessionId: "sess-alias-2",
        prompt: "hello",
        profileId: "agent-q",
        modelPreset: "codex-quebec",
        initialModelPreset: "codex-quebec",
        modelPresetFallbacks: ["claude-sigma"],
      });
      await task.creationEffects;
      task.terminationReason = "limit_hit";
      vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
        model_presets: ["codex-6.1-quebec", "claude-6.2-sigma"].map((id) => ({
          id, available: id === "claude-6.2-sigma", reason: null, reason_label: null, resets_at: null, weekly_headroom: null,
        })),
      }), { status: 200, headers: { "content-type": "application/json" } })));

      await expect(chooseSessionModelFallbackTarget(task, {
        nodeId: "node-a",
        orch: { baseUrl: "https://orch.example.test", headers: {} },
        modelCatalog: makeCatalog(),
      })).resolves.toMatchObject({ modelPreset: "claude-6.2-sigma" });
    });
  });
});
