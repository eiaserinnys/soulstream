import { fileURLToPath } from "node:url";

import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openModelCatalogFile } from "@soulstream/model-catalog/file-loader";
import type { SessionDB } from "../../src/db/session_db.js";
import { ModelCatalog } from "../../src/model_catalog.js";
import type { Task } from "../../src/task/task_models.js";
import {
  codexLimitsFromUsageResponse,
  type ProviderUsageCommandHandler,
} from "../../src/auth/provider_usage.js";
import {
  rememberProviderUsageObservation,
  resetProviderUsageObservationMemo,
} from "../../src/auth/provider_usage_observation.js";
import { decidePersistentGeneration } from "../../src/task/persistent_decision.js";
import { buildPersistentDecisionInput } from "../../src/task/persistent_decision_input.js";
import { DEFAULT_CONFIG } from "../../src/task/persistent_decision_config.js";
import { SessionDataHostClient } from "../../src/control_plane/session_data_host_client.js";
import { buildPersistentGenerationMetadataEntry } from "../../src/task/task_metadata.js";

const now = new Date("2026-10-06T00:00:00.000Z");

function makeTask(): Task {
  return {
    agentSessionId: "session-1",
    prompt: "hello",
    status: "running",
    persistent: true,
    modelPreset: "claude-opus",
    persistentGeneration: { number: 3 },
    metadata: [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: "claude-opus", reasoning_effort: "high" },
        fallback_models: [{ model_preset: "codex-6.1-sol", reasoning_effort: "high" }],
      },
    }],
    createdAt: new Date("2026-10-05T00:00:00.000Z"),
    lastEventId: 500,
    lastReadEventId: 0,
    interventionQueue: [],
  };
}

function makeUsage(weeklyUsedPercent: number, shortUsedPercent: number, weeklyWindow = "7d") {
  const weeklyResetAt = now.getTime() / 1_000 + 86_400;
  return {
    status: "auto" as const,
    source: "test",
    observedAt: now.toISOString(),
    weeklyTokens: null,
    monthlyTokens: null,
    sessionTokens: null,
    weeklyUsedPercent,
    weeklyResetAt,
    shortUsedPercent,
    shortWindowMinutes: 300,
    shortResetAt: now.getTime() / 1_000 + 3_600,
    planType: null,
    quotas: [{
      id: "weekly",
      label: "7일",
      window: weeklyWindow,
      unit: null,
      used: null,
      remaining: null,
      limit: null,
      usedPercent: weeklyUsedPercent,
      remainingPercent: 100 - weeklyUsedPercent,
      resetAt: weeklyResetAt,
      model: null,
      source: "test",
    }],
  };
}

describe("buildPersistentDecisionInput", () => {
  beforeEach(() => resetProviderUsageObservationMemo());
  afterEach(() => vi.unstubAllGlobals());

  it("collects context, generation checkpoints and keepalive count from the recent persisted window", async () => {
    const task = makeTask();
    const events = [
      {
        id: 401,
        session_id: task.agentSessionId,
        event_type: "complete",
        payload: {},
        searchable_text: "",
        created_at: new Date("2026-10-05T23:00:00.000Z"),
      },
      {
        id: 420,
        session_id: task.agentSessionId,
        event_type: "metadata",
        payload: {
          metadata_type: "persistent_generation",
          value: {
            first_call: {
              model_preset: "codex-6.1-sol",
              input_tokens: 28_000,
            },
          },
        },
        searchable_text: "",
        created_at: new Date("2026-10-05T23:10:00.000Z"),
      },
      {
        id: 430,
        session_id: task.agentSessionId,
        event_type: "context_usage",
        payload: { used_tokens: 42_000, estimated: true },
        searchable_text: "",
        created_at: new Date("2026-10-05T23:20:00.000Z"),
      },
      {
        id: 450,
        session_id: task.agentSessionId,
        event_type: "intervention_sent",
        payload: {
          purpose: "cache_keepalive",
          caller_info: { source: "system" },
        },
        searchable_text: "",
        created_at: new Date("2026-10-05T23:30:00.000Z"),
      },
      {
        id: 470,
        session_id: task.agentSessionId,
        event_type: "user_message",
        payload: { caller_info: { source: "browser" } },
        searchable_text: "",
        created_at: new Date("2026-10-05T23:40:00.000Z"),
      },
      {
        id: 480,
        session_id: task.agentSessionId,
        event_type: "intervention_sent",
        payload: {
          purpose: "cache_keepalive",
          caller_info: { source: "system" },
        },
        searchable_text: "",
        created_at: new Date("2026-10-05T23:50:00.000Z"),
      },
      {
        id: 490,
        session_id: task.agentSessionId,
        event_type: "complete",
        payload: {},
        searchable_text: "",
        created_at: new Date("2026-10-05T23:55:00.000Z"),
      },
    ];
    const readEvents = vi.fn().mockResolvedValue(events);
    const modelCatalog = {
      resolve: vi.fn((id: string) => ({
        id,
        backend: id.startsWith("claude") ? "claude" : "codex",
      })),
      snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
    } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">;
    const providerUsage = {
      fetchUsage: vi.fn(),
    } as unknown as ProviderUsageCommandHandler;
    rememberProviderUsageObservation("claude", makeUsage(35, 20), now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog,
        providerUsage,
        logger: { warn: vi.fn() },
      },
    );

    expect(readEvents).toHaveBeenCalledWith(task.agentSessionId, 300, 200);
    expect(input).toMatchObject({
      trigger: "arrival",
      context_tokens: 42_000,
      context_estimated: true,
      last_call_ended_at: "2026-10-05T23:55:00.000Z",
      keepalive_count: 1,
      current_preset: "claude-opus",
      default_model: "claude-opus",
      fallback_models: ["codex-6.1-sol"],
      preset_providers: { "claude-opus": "claude", "codex-6.1-sol": "codex" },
      checkpoint_tokens_by_preset: { "codex-6.1-sol": 28_000 },
      accounts: {
        claude: { short_remaining_percent: 80 },
        codex: { short_remaining_percent: 85 },
      },
    });
    expect(input.accounts.claude?.weekly_headroom).toBeCloseTo(50.7142857);
    expect(input.accounts.codex?.weekly_headroom).toBeCloseTo(40.7142857);
    expect(input.accounts.claude?.weekly_remaining_percent).toBe(65);
    expect(input.accounts.codex?.weekly_remaining_percent).toBe(55);
    expect(providerUsage.fetchUsage).not.toHaveBeenCalled();
  });

  it("keeps Antigravity fallbacks, skips unsupported backends, and collects their account usage", async () => {
    const task = makeTask();
    task.metadata = [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: "claude-opus", reasoning_effort: "high" },
        fallback_models: [
          { model_preset: "gemini-4-argon", reasoning_effort: "high" },
          { model_preset: "opencode-unsupported", reasoning_effort: "high" },
          { model_preset: "codex-6.1-sol", reasoning_effort: "high" },
        ],
      },
    }];
    rememberProviderUsageObservation("claude", makeUsage(35, 20), now.toISOString());
    rememberProviderUsageObservation("antigravity", makeUsage(40, 30), now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());
    const fetchUsage = vi.fn();
    const warn = vi.fn();

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({
            id,
            model: id,
            backend: id === "gemini-4-argon"
              ? "antigravity"
              : id === "opencode-unsupported"
                ? "opencode"
                : id.startsWith("claude") ? "claude" : "codex",
          }),
          snapshot: () => ({ presets: [], models: [], persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
        logger: { warn },
      },
    );

    expect(input.fallback_models).toEqual(["gemini-4-argon", "codex-6.1-sol"]);
    expect(input.preset_providers).toMatchObject({
      "claude-opus": "claude",
      "gemini-4-argon": "antigravity",
      "codex-6.1-sol": "codex",
    });
    expect(input.preset_providers).not.toHaveProperty("opencode-unsupported");
    expect(input.accounts.antigravity?.short_remaining_percent).toBe(70);
    expect(warn).toHaveBeenCalledWith(
      { sessionId: task.agentSessionId, preset: "opencode-unsupported", backend: "opencode" },
      "persistent decision skipped unsupported fallback preset",
    );
    expect(fetchUsage).not.toHaveBeenCalled();
  });

  it("asks for usage per candidate provider and never asks about Antigravity when no candidate uses it", async () => {
    const task = makeTask();
    const fetchUsage = vi.fn(async (..._args: unknown[]) => ({ success: true }));
    const build = (fallback: string) => {
      task.metadata = [{
        type: "persistent_settings",
        value: {
          default_model: { model_preset: "claude-opus", reasoning_effort: "high" },
          fallback_models: [{ model_preset: fallback, reasoning_effort: "high" }],
        },
      }];
      return buildPersistentDecisionInput(
        { task, trigger: "limit_hit", now },
        {
          db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
          modelCatalog: {
            resolve: (id: string) => ({ id, model: id, backend: id === "gemini-4-argon" ? "antigravity" : id.startsWith("claude") ? "claude" : "codex" }),
            snapshot: () => ({ presets: [], models: [], persistent_defaults: { fallback_models: [] } }),
          } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
          providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
          logger: { warn: vi.fn() },
        },
      );
    };
    await build("codex-6.1-sol");
    expect(fetchUsage.mock.calls.map((call) => call[2]).sort()).toEqual(["claude", "codex"]);
    fetchUsage.mockClear();
    await build("gemini-4-argon");
    expect(fetchUsage.mock.calls.map((call) => call[2]).sort()).toEqual(["antigravity", "claude"]);
  });

  it("treats an exhausted Claude account pool as zero availability and selects Argon", async () => {
    const task = makeTask();
    task.metadata = [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: "claude-opus", reasoning_effort: "high" },
        fallback_models: [
          { model_preset: "gemini-4-argon", reasoning_effort: "high" },
          { model_preset: "codex-6.1-sol", reasoning_effort: "high" },
        ],
      },
    }];
    rememberProviderUsageObservation("claude", {
      ...makeUsage(0, 0),
      weeklyUsedPercent: null,
      weeklyResetAt: null,
      shortUsedPercent: null,
      shortResetAt: null,
      mode: "pool",
      pool: {
        total_count: 2,
        available_count: 0,
        best_weekly_remaining_percent: null,
        best_weekly_resets_at: null,
        earliest_available_at: "2026-11-01T22:00:00.000Z",
      },
    }, now.toISOString());
    rememberProviderUsageObservation("antigravity", makeUsage(45, 15), now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({
            id,
            model: id,
            backend: id === "gemini-4-argon"
              ? "antigravity"
              : id.startsWith("claude") ? "claude" : "codex",
          }),
          snapshot: () => ({ presets: [], models: [], persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );
    const decision = decidePersistentGeneration(input);

    expect(input.accounts.claude).toMatchObject({
      short_remaining_percent: 0,
      weekly_remaining_percent: 0,
      short_reset_at: "2026-11-01T22:00:00.000Z",
    });
    expect(decision).toMatchObject({
      action: "new_generation",
      rule: "arrival.current_exhausted",
      target_preset: "gemini-4-argon",
    });
  });

  it("refreshes a Claude pool observation after its earliest block has expired", async () => {
    const task = makeTask();
    rememberProviderUsageObservation("claude", {
      ...makeUsage(0, 0),
      weeklyUsedPercent: null,
      weeklyResetAt: null,
      shortUsedPercent: null,
      shortResetAt: null,
      mode: "pool",
      pool: {
        total_count: 2,
        available_count: 0,
        best_weekly_remaining_percent: null,
        best_weekly_resets_at: null,
        earliest_available_at: "2026-10-05T22:00:00.000Z",
      },
    }, now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());
    const fetchUsage = vi.fn(async (..._args: unknown[]) => ({ success: false }));

    await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(fetchUsage.mock.calls.map((call) => call[2]).sort()).toEqual(["claude", "codex"]);
  });

  it("forces one usage refresh for limit_hit even when observations are fresh", async () => {
    const task = makeTask();
    const claudeUsage = makeUsage(35, 20);
    const codexUsage = makeUsage(35, 20, "168h");
    rememberProviderUsageObservation("claude", claudeUsage, now.toISOString());
    rememberProviderUsageObservation("codex", codexUsage, now.toISOString());
    const fetchUsage = vi.fn(async (..._args: unknown[]) => ({ success: true }));

    const input = await buildPersistentDecisionInput(
      { task, trigger: "limit_hit", now, limitResetAt: "2026-10-06T01:00:00.000Z" },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(fetchUsage.mock.calls.map((call) => call[2]).sort()).toEqual(["claude", "codex"]);
    expect(input.limit_reset_at).toBe("2026-10-06T01:00:00.000Z");
    expect(input.accounts.codex?.weekly_remaining_percent).toBe(65);
  });

  it("switches using weekly quota from normalized Codex usage through input collection", async () => {
    const task = makeTask();
    const codexUsage = codexLimitsFromUsageResponse({
      plan_type: "pro",
      rate_limit: {
        primary_window: {
          used_percent: 20,
          limit_window_seconds: 604_800,
          reset_at: Math.floor(Date.parse("2026-10-10T00:00:00.000Z") / 1_000),
        },
        secondary_window: {
          used_percent: 20,
          limit_window_seconds: 18_000,
          reset_at: Math.floor(Date.parse("2026-10-06T05:00:00.000Z") / 1_000),
        },
      },
    });
    expect(codexUsage.quotas.find((quota) => quota.id === "codex:7d")?.window).toBe("168h");
    rememberProviderUsageObservation("claude", makeUsage(35, 20), now.toISOString());
    const fetchUsage = vi.fn(async () => {
      rememberProviderUsageObservation("codex", codexUsage, now.toISOString());
      return { success: true };
    });

    const input = await buildPersistentDecisionInput(
      { task, trigger: "limit_hit", now, limitResetAt: "2026-10-06T01:00:00.000Z" },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );
    const decision = decidePersistentGeneration(input);

    expect(fetchUsage).toHaveBeenCalledTimes(2);
    expect(input.accounts.codex?.weekly_remaining_percent).toBe(80);
    expect(decision).toMatchObject({
      action: "new_generation",
      target_preset: "codex-6.1-sol",
      rule: "limit_hit.switch",
    });
  });

  it("keeps the last provider observations when forced limit_hit refresh fails", async () => {
    const task = makeTask();
    const oldObservation = {
      ...makeUsage(35, 20),
      observedAt: "2026-10-05T00:00:00.000Z",
    };
    const oldCodexObservation = {
      ...makeUsage(35, 20, "168h"),
      observedAt: oldObservation.observedAt,
    };
    rememberProviderUsageObservation("claude", oldObservation, "2026-10-05T00:00:00.000Z");
    rememberProviderUsageObservation("codex", oldCodexObservation, "2026-10-05T00:00:00.000Z");
    const fetchUsage = vi.fn(async () => ({ success: false }));

    const input = await buildPersistentDecisionInput(
      { task, trigger: "limit_hit", now },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(fetchUsage).toHaveBeenCalledTimes(2);
    expect(input.accounts.codex).toMatchObject({
      short_remaining_percent: 80,
      weekly_remaining_percent: 65,
      observed_at: oldObservation.observedAt,
    });
  });

  it("keeps a prior preset checkpoint from persistent-generation metadata beyond the recent event window", async () => {
    const task = makeTask();
    const oldGenerationMetadata = {
      id: 17,
      session_id: task.agentSessionId,
      event_type: "metadata",
      payload: {
        metadata_type: "persistent_generation",
        value: {
          number: 2,
          first_call: {
            generation: 2,
            model_preset: "codex-6.1-sol",
            input_tokens: 28_000,
          },
        },
      },
      searchable_text: "",
      created_at: new Date("2026-10-05T00:00:00.000Z"),
    };
    const readEvents = vi.fn(async (
      _sessionId: string,
      _afterId: number,
      _limit: number,
      eventTypes?: string[],
    ) => eventTypes ? [oldGenerationMetadata] : []);
    const claudeUsage = makeUsage(35, 20);
    const codexUsage = makeUsage(35, 20, "168h");
    rememberProviderUsageObservation("claude", claudeUsage);
    rememberProviderUsageObservation("codex", codexUsage);

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(input.checkpoint_tokens_by_preset).toEqual({ "codex-6.1-sol": 28_000 });
    expect(readEvents).toHaveBeenCalledWith(
      task.agentSessionId,
      0,
      50,
      ["metadata"],
      undefined,
      ["persistent_generation"],
      "desc",
    );
  });

  it("keeps the newest checkpoint when generation metadata arrives newest first", async () => {
    const task = makeTask();
    const generationMetadata = (id: number, generation: number, inputTokens: number, contextReset = false) => ({
      id,
      session_id: task.agentSessionId,
      event_type: "metadata",
      payload: {
        metadata_type: "persistent_generation",
        value: {
          number: generation,
          first_call: {
            generation,
            model_preset: "claude-opus",
            input_tokens: inputTokens,
            context_reset: contextReset,
          },
        },
      },
      searchable_text: "",
      created_at: new Date("2026-10-05T00:00:00.000Z"),
    });
    const readEvents = vi.fn(async (
      _sessionId: string,
      _afterId: number,
      _limit: number,
      eventTypes?: string[],
    ) => eventTypes
      ? [
          generationMetadata(20, 3, 4_000, true),
          generationMetadata(19, 2, 55_000),
          generationMetadata(18, 1, 72_000),
        ]
      : []);
    rememberProviderUsageObservation("claude", makeUsage(35, 20));
    rememberProviderUsageObservation("codex", makeUsage(35, 20, "168h"));

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(readEvents).toHaveBeenCalledWith(
      task.agentSessionId,
      0,
      50,
      ["metadata"],
      undefined,
      ["persistent_generation"],
      "desc",
    );
    expect(input.checkpoint_tokens_by_preset).toEqual({ "claude-opus": 55_000 });
  });

  it("uses the latest non-reset measurement when a newer reset measurement exists", async () => {
    const task = makeTask();
    task.persistentGeneration = {
      number: 3,
      firstCall: {
        generation: 3,
        inputTokens: 4_000,
        cachedInputTokens: 0,
        modelPreset: "claude-opus",
        model: "claude-opus-model",
        measuredAt: now.toISOString(),
        contextReset: true,
      } as never,
    };
    const readEvents = vi.fn(async () => [
      {
        id: 17,
        session_id: task.agentSessionId,
        event_type: "metadata",
        payload: {
          metadata_type: "persistent_generation",
          value: {
            first_call: {
              generation: 2,
              model_preset: "claude-opus",
              input_tokens: 72_000,
              context_reset: false,
            },
          },
        },
        searchable_text: "",
        created_at: new Date("2026-10-05T00:00:00.000Z"),
      },
      {
        id: 18,
        session_id: task.agentSessionId,
        event_type: "metadata",
        payload: {
          metadata_type: "persistent_generation",
          value: {
            first_call: {
              generation: 3,
              model_preset: "claude-opus",
              input_tokens: 4_000,
              context_reset: true,
            },
          },
        },
        searchable_text: "",
        created_at: new Date("2026-10-06T00:00:00.000Z"),
      },
    ]);
    rememberProviderUsageObservation("claude", makeUsage(35, 20), now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(input.checkpoint_tokens_by_preset).toEqual({ "claude-opus": 72_000 });
  });

  it("uses the preset default when reset measurements are the only samples", async () => {
    const task = makeTask();
    task.persistentGeneration = {
      number: 3,
      firstCall: {
        generation: 3,
        inputTokens: 4_000,
        cachedInputTokens: 0,
        modelPreset: "claude-opus",
        model: "claude-opus-model",
        measuredAt: now.toISOString(),
        contextReset: true,
      } as never,
    };
    const readEvents = vi.fn(async () => [{
      id: 18,
      session_id: task.agentSessionId,
      event_type: "metadata",
      payload: {
        metadata_type: "persistent_generation",
        value: {
          first_call: {
            generation: 3,
            model_preset: "claude-opus",
            input_tokens: 4_000,
            context_reset: true,
          },
        },
      },
      searchable_text: "",
      created_at: now,
    }]);
    rememberProviderUsageObservation("claude", makeUsage(35, 20), now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );
    const decision = decidePersistentGeneration(input, {
      ...DEFAULT_CONFIG,
      provider_defaults: {
        ...DEFAULT_CONFIG.provider_defaults,
        claude: {
          ...DEFAULT_CONFIG.provider_defaults.claude,
          checkpoint_default_tokens: 90_000,
        },
      },
    });

    expect(input.checkpoint_tokens_by_preset).toEqual({});
    expect(decision.inputs_snapshot).toMatchObject({
      checkpoint_tokens: 90_000,
      checkpoint_source: "default",
    });
  });

  it("defaults missing context and checkpoints, and refreshes stale provider observations once", async () => {
    const task = makeTask();
    const readEvents = vi.fn().mockResolvedValue([]);
    const refreshedClaude = makeUsage(30, 10);
    const refreshedCodex = makeUsage(30, 10, "168h");
    const providerUsage = {
      fetchUsage: vi.fn(async () => {
        rememberProviderUsageObservation("claude", refreshedClaude, now.toISOString());
        rememberProviderUsageObservation("codex", refreshedCodex, now.toISOString());
        return { success: true };
      }),
    } as unknown as ProviderUsageCommandHandler;
    rememberProviderUsageObservation("claude", {
      ...refreshedClaude,
      observedAt: "2026-10-05T23:00:00.000Z",
    }, new Date(now.getTime() - 301_000).toISOString());

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage,
        logger: { warn: vi.fn() },
      },
    );

    expect(input).toMatchObject({
      context_tokens: 0,
      context_estimated: false,
      keepalive_count: 0,
      checkpoint_tokens_by_preset: {},
    });
    expect(providerUsage.fetchUsage).toHaveBeenCalledTimes(2);
    expect(input.accounts.claude?.short_remaining_percent).toBe(90);
    expect(input.accounts.codex?.short_remaining_percent).toBe(90);
  });

  it("keeps the last memoized provider observations when the one refresh fails", async () => {
    const task = makeTask();
    const oldObservation = {
      ...makeUsage(35, 20),
      observedAt: "2026-10-05T00:00:00.000Z",
    };
    const oldCodexObservation = {
      ...makeUsage(35, 20, "168h"),
      observedAt: oldObservation.observedAt,
    };
    rememberProviderUsageObservation("claude", oldObservation, "2026-10-05T00:00:00.000Z");
    rememberProviderUsageObservation("codex", oldCodexObservation, "2026-10-05T00:00:00.000Z");
    const fetchUsage = vi.fn(async () => ({ success: false }));

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(fetchUsage).toHaveBeenCalledTimes(2);
    expect(input.accounts.claude).toMatchObject({
      short_remaining_percent: 80,
      observed_at: oldObservation.observedAt,
    });
    expect(input.accounts.codex).toMatchObject({
      short_remaining_percent: 80,
      observed_at: oldObservation.observedAt,
    });
  });

  it("preserves a missing provider source timestamp for the decision stale check", async () => {
    const task = makeTask();
    const claudeUsage = { ...makeUsage(35, 20), observedAt: null };
    const codexUsage = { ...makeUsage(35, 20, "168h"), observedAt: null };
    rememberProviderUsageObservation("claude", claudeUsage, now.toISOString());
    rememberProviderUsageObservation("codex", codexUsage, now.toISOString());
    const fetchUsage = vi.fn();

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(fetchUsage).not.toHaveBeenCalled();
    expect(input.accounts.claude).toMatchObject({
      short_remaining_percent: 80,
      observed_at: null,
    });
    expect(input.accounts.codex?.observed_at).toBeNull();
  });

  it("prefers the task's in-memory context usage to an older persisted context event", async () => {
    const task = makeTask();
    task.claudeContextUsage = { usedTokens: 91_000, maxTokens: 200_000 };
    const event = {
      id: 490,
      session_id: task.agentSessionId,
      event_type: "context_usage",
      payload: { used_tokens: 42_000, estimated: true },
      searchable_text: "",
      created_at: new Date("2026-10-05T23:55:00.000Z"),
    };
    const claudeUsage = makeUsage(35, 20);
    const codexUsage = makeUsage(35, 20, "168h");
    rememberProviderUsageObservation("claude", claudeUsage);
    rememberProviderUsageObservation("codex", codexUsage);

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents: vi.fn(async () => [event]) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: {
          resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
          snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
        } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
        providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(input.context_tokens).toBe(91_000);
    expect(input.context_estimated).toBe(true);
  });

  it("reads the catalogue fallback models when legacy metadata stores no settings", async () => {
    const task = makeTask();
    task.metadata = [{ type: "persistent_session", value: { enabled: true } }];
    const catalog = new ModelCatalog(
      openModelCatalogFile({
        path: fileURLToPath(
          new URL("../../../packages/model-catalog/data/model-catalog.yaml", import.meta.url),
        ),
      }),
    );

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      {
        db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
        modelCatalog: catalog,
        providerUsage: {
          fetchUsage: vi.fn(async () => ({ success: false })),
        } as unknown as ProviderUsageCommandHandler,
        logger: { warn: vi.fn() },
      },
    );

    expect(input.fallback_models).toEqual(["claude-opus", "codex-6.2-sol"]);
    expect(input.preset_providers).toMatchObject({ "codex-6.2-sol": "codex" });
  });

  it("uses the previous generation read through the host when the current bootstrap is unavailable", async () => {
    const task = makeTask();
    task.modelPreset = "gemini-4-neon";
    task.claudeContextUsage = { usedTokens: 305_704, maxTokens: 1_000_000 };
    task.metadata = [
      { type: "persistent_settings", value: { default_model: { model_preset: task.modelPreset }, fallback_models: [] } },
      { type: "persistent_generation_growth", value: { presets: {
        "gemini-4-neon": { model: "gemini-4-neon", tokens: 17_443_783, samples: 2_713 },
      } } },
    ];
    const previous: NonNullable<Task["persistentGeneration"]> = {
      number: 656,
      firstCall: {
        generation: 656, inputTokens: 52_211, cachedInputTokens: 0,
        modelPreset: task.modelPreset, model: task.modelPreset,
        measuredAt: "2026-10-05T12:01:00.000Z", contextReset: false,
      },
      bootstrap: {
        generation: 656, backendSessionId: "native-656", modelPreset: task.modelPreset,
        model: task.modelPreset, contextReset: false, status: "complete",
        firstCall: { inputTokens: 52_211, cachedInputTokens: 0 }, firstTurnContextTokens: 112_548,
        initInputTokens: 164_702, initCachedTokens: 51_333, initOutputTokens: 3_118,
        initReasoningTokens: 1_525, modelCallCount: 5, growthTokens: 59_197, growthSamples: 4,
        startedAt: "2026-10-05T12:00:00.000Z", completedAt: "2026-10-05T12:02:00.000Z",
        sourceCompleteEventId: 200, priceVersion: "previous",
      },
    };
    task.persistentGeneration = {
      number: 657,
      bootstrap: { ...previous.bootstrap!, generation: 657, status: "unavailable" },
    };
    const event = {
      id: 200, session_id: task.agentSessionId, event_type: "metadata",
      payload: { metadata_type: "persistent_generation", value: buildPersistentGenerationMetadataEntry(previous).value },
      searchable_text: "", created_at: "2026-10-05T12:03:00.000Z",
    };
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const { args } = JSON.parse(String(init?.body)) as { args: unknown[] };
      return new Response(JSON.stringify(args[3] ? [event] : []), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new SessionDataHostClient({
      orch: { baseUrl: "http://orchestrator.test", headers: {} }, logger: pino({ level: "silent" }),
    });
    const catalog = new ModelCatalog(openModelCatalogFile({
      path: fileURLToPath(new URL("../../../packages/model-catalog/data/model-catalog.yaml", import.meta.url)),
    }));
    rememberProviderUsageObservation("antigravity", makeUsage(35, 20), now.toISOString());

    const input = await buildPersistentDecisionInput({
      task, trigger: "arrival", now, lastCallEndedAt: new Date(now.getTime() - 631_000).toISOString(),
    }, {
      db: client, modelCatalog: catalog,
      providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
      logger: { warn: vi.fn() },
    });
    const decision = decidePersistentGeneration(input);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(input.generation_cost_by_preset?.[task.modelPreset]).toMatchObject({
      baselineTokens: 112_548, source: "session-bootstrap",
    });
    expect(decision.inputs_snapshot.arrival_threshold_tokens).not.toBe(920_000);
    expect(decision).toMatchObject({ action: "new_generation", rule: "arrival.cost.over_threshold" });
  });

  it("prices the latest valid bootstrap and uses its growth when aggregate metadata is absent", async () => {
    const task = makeTask();
    task.modelPreset = "gemini-4-hydrogen";
    task.metadata = [{ type: "persistent_session", value: { enabled: true } }];
    task.persistentGeneration = {
      number: 297, bootstrap: {
        generation: 297, backendSessionId: "native-297", modelPreset: "gemini-4-hydrogen",
        model: "gemini-4-hydrogen", contextReset: false, status: "complete",
        firstCall: { inputTokens: 35891, cachedInputTokens: 0 }, firstTurnContextTokens: 146765,
        initInputTokens: 846767, initCachedTokens: 700384, initOutputTokens: 11446,
        initReasoningTokens: 6790, modelCallCount: 34, growthTokens: 12000, growthSamples: 4,
        startedAt: now.toISOString(), completedAt: now.toISOString(), sourceCompleteEventId: 95715,
        priceVersion: "previous",
      },
    };
    const catalog = new ModelCatalog(openModelCatalogFile({
      path: fileURLToPath(new URL("../../../packages/model-catalog/data/model-catalog.yaml", import.meta.url)),
    }));
    const result = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, {
      db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
      modelCatalog: catalog, providerUsage: { fetchUsage: vi.fn(async () => ({ success: false })) } as unknown as ProviderUsageCommandHandler,
      logger: { warn: vi.fn() },
    });
    expect(result.generation_cost_by_preset?.["gemini-4-hydrogen"]).toMatchObject({
      baselineTokens: 146765,
      growthTokensPerCall: 3000, source: "session-bootstrap",
    });
    expect(result.generation_cost_by_preset?.["gemini-4-hydrogen"]?.initEquivalentInputTokens).toBeCloseTo(272582.2);
  });

  it("uses the current catalog snapshot for cache samples and generation cost seeds", async () => {
    const task = makeTask();
    task.modelPreset = "gemini-4-hydrogen";
    task.metadata = [{ type: "persistent_session", value: { enabled: true } }];
    const catalog = new ModelCatalog(openModelCatalogFile({
      path: fileURLToPath(new URL("../../../packages/model-catalog/data/model-catalog.yaml", import.meta.url)),
    }));
    const snapshot = catalog.snapshot();
    const presets = snapshot.presets.map((entry) => entry.id === task.modelPreset ? {
      ...entry,
      persistent_decision: {
        first_call_cache_bins: [[Infinity, 40, 100, 2] as [number, number, number, number]],
        generation_cost_seed: { baselineTokens: 200, growthTokensPerCall: 5, input: 100, cached: 40, output: 10, reasoning: 5, source: "custom", sampleCount: 2 },
      },
    } : entry);
    const input = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, {
      db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
      modelCatalog: { resolve: catalog.resolve.bind(catalog), snapshot: () => ({ ...snapshot, presets }) },
      providerUsage: { fetchUsage: vi.fn(async () => ({ success: false })) } as unknown as ProviderUsageCommandHandler,
      logger: { warn: vi.fn() },
    });
    expect(input.generation_cost_by_preset?.[task.modelPreset]).toMatchObject({ baselineTokens: 200, growthTokensPerCall: 5, source: "custom" });
    expect(decidePersistentGeneration(input).inputs_snapshot).toMatchObject({
      cache_sample: { fraction: 0.4, sampleCount: 2, cached: 40, input: 100 },
      cache_fraction: 0.4,
    });
  });

  it("reuses generation metadata across decisions and reads only the delta past the cached window", async () => {
    const task = makeTask();
    const generationMetadata = (
      id: number,
      generation: number,
      modelPreset: string,
      inputTokens: number,
    ) => ({
      id,
      session_id: task.agentSessionId,
      event_type: "metadata",
      payload: {
        metadata_type: "persistent_generation",
        value: {
          number: generation,
          first_call: {
            generation,
            model_preset: modelPreset,
            input_tokens: inputTokens,
          },
        },
      },
      searchable_text: "",
      created_at: new Date("2026-10-05T00:00:00.000Z"),
    });
    const cachedBeforeWindow = generationMetadata(17, 2, "codex-6.1-sol", 28_000);
    const arrivedInWindow = generationMetadata(512, 3, "claude-opus", 45_000);
    const arrivedAfterWindow = generationMetadata(701, 4, "codex-6.1-sol", 33_000);
    const readEvents = vi.fn(async (
      _sessionId: string,
      afterId: number,
      _limit: number,
      eventTypes?: string[],
    ) => {
      if (eventTypes !== undefined) {
        return afterId === 0 ? [cachedBeforeWindow] : [arrivedAfterWindow];
      }
      return afterId === 320 ? [arrivedInWindow] : [];
    });
    rememberProviderUsageObservation("claude", makeUsage(35, 20), now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());
    const deps = {
      db: { readEvents } as unknown as Pick<SessionDB, "readEvents">,
      modelCatalog: {
        resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
        snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
      } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
      providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
      logger: { warn: vi.fn() },
    };

    const first = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, deps);
    expect(first.checkpoint_tokens_by_preset).toEqual({ "codex-6.1-sol": 28_000 });
    expect(readEvents.mock.calls.map((call) => [call[1], call[3] !== undefined])).toEqual([
      [300, false],
      [0, true],
    ]);

    task.lastEventId = 520;
    const second = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, deps);
    expect(second.checkpoint_tokens_by_preset).toEqual({
      "codex-6.1-sol": 28_000,
      "claude-opus": 45_000,
    });
    expect(readEvents.mock.calls.map((call) => [call[1], call[3] !== undefined])).toEqual([
      [300, false],
      [0, true],
      [320, false],
    ]);

    task.lastEventId = 800;
    const third = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, deps);
    expect(third.checkpoint_tokens_by_preset).toEqual({
      "codex-6.1-sol": 33_000,
      "claude-opus": 45_000,
    });
    expect(readEvents.mock.calls.map((call) => [call[1], call[3] !== undefined])).toEqual([
      [300, false],
      [0, true],
      [320, false],
      [600, false],
      [520, true],
    ]);
    expect(readEvents).toHaveBeenNthCalledWith(
      5,
      task.agentSessionId,
      520,
      50,
      ["metadata"],
      undefined,
      ["persistent_generation"],
      "desc",
    );
  });
});
