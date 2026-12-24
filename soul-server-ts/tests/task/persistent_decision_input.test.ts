
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sampleModelCatalogStore } from "../helpers/model_catalog.js";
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
import { makeTaskFixture } from "../helpers/task_fixture.js";

const now = new Date("2026-10-06T00:00:00.000Z");

function makeTask(): Task {
  return makeTaskFixture({
    agentSessionId: "session-1",
    prompt: "hello",
    persistent: true,
    modelPreset: "claude-sigma",
    persistentGeneration: { number: 3 },
    metadata: [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
        fallback_models: [{ model_preset: "codex-6.1-quebec", reasoning_effort: "high" }],
      },
    }],
    createdAt: new Date("2026-10-05T00:00:00.000Z"),
    lastEventId: 500,
  });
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

function persistedEvent(
  task: Task,
  id: number,
  event_type: string,
  payload: Record<string, unknown>,
  createdAt: string | number | Date,
) {
  return {
    id,
    session_id: task.agentSessionId,
    event_type,
    payload,
    searchable_text: "",
    created_at: new Date(createdAt),
  };
}

function decisionDependencies(readEvents: unknown, fetchUsage: unknown = vi.fn()) {
  return {
    db: { readEvents } as unknown as Pick<SessionDB, "readEvents">,
    modelCatalog: {
      resolve: (id: string) => ({ id, backend: id.startsWith("claude") ? "claude" : "codex" }),
      snapshot: () => ({ persistent_defaults: { fallback_models: [] } }),
    } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
    providerUsage: { fetchUsage } as unknown as ProviderUsageCommandHandler,
    logger: { warn: vi.fn() },
  };
}

describe("buildPersistentDecisionInput", () => {
  beforeEach(() => resetProviderUsageObservationMemo());
  afterEach(() => vi.unstubAllGlobals());

  it("collects context, generation checkpoints and keepalive count from the recent persisted window", async () => {
    const task = makeTask();
    const events = [
      persistedEvent(task, 401, "complete", {}, "2026-10-05T23:00:00.000Z"),
      persistedEvent(task, 420, "metadata", {
          metadata_type: "persistent_generation",
          value: {
            first_call: {
              model_preset: "codex-6.1-quebec",
              input_tokens: 28_000,
            },
          },
        }, "2026-10-05T23:10:00.000Z"),
      persistedEvent(
        task,
        430,
        "context_usage",
        { used_tokens: 42_000, estimated: true },
        "2026-10-05T23:20:00.000Z",
      ),
      persistedEvent(task, 450, "intervention_sent", {
          purpose: "cache_keepalive",
          caller_info: { source: "system" },
        }, "2026-10-05T23:30:00.000Z"),
      persistedEvent(
        task,
        470,
        "user_message",
        { caller_info: { source: "browser" } },
        "2026-10-05T23:40:00.000Z",
      ),
      persistedEvent(task, 480, "intervention_sent", {
          purpose: "cache_keepalive",
          caller_info: { source: "system" },
        }, "2026-10-05T23:50:00.000Z"),
      persistedEvent(task, 490, "complete", {}, "2026-10-05T23:55:00.000Z"),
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
      current_preset: "claude-sigma",
      default_model: "claude-sigma",
      fallback_models: ["codex-6.1-quebec"],
      preset_providers: { "claude-sigma": "claude", "codex-6.1-quebec": "codex" },
      checkpoint_tokens_by_preset: { "codex-6.1-quebec": 28_000 },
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
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
        fallback_models: [
          { model_preset: "gemini-4-argon", reasoning_effort: "high" },
          { model_preset: "opencode-unsupported", reasoning_effort: "high" },
          { model_preset: "codex-6.1-quebec", reasoning_effort: "high" },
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

    expect(input.fallback_models).toEqual(["gemini-4-argon", "codex-6.1-quebec"]);
    expect(input.preset_providers).toMatchObject({
      "claude-sigma": "claude",
      "gemini-4-argon": "antigravity",
      "codex-6.1-quebec": "codex",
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
          default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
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
    await build("codex-6.1-quebec");
    expect(fetchUsage.mock.calls.map((call) => call[2]).sort()).toEqual(["claude", "codex"]);
    fetchUsage.mockClear();
    await build("gemini-4-argon");
    expect(fetchUsage.mock.calls.map((call) => call[2]).sort()).toEqual(["antigravity", "claude"]);
  });

  it.each([
    ["codex", "codex-6.1-quebec", "antigravity", "gemini-4-argon"],
    ["antigravity", "gemini-4-argon", "claude", "claude-sigma"],
    ["claude", "claude-sigma", "codex", "codex-6.1-quebec"],
  ] as const)("switches from unavailable %s to its configured fallback", async (
    primaryProvider, primary, fallbackProvider, fallback,
  ) => {
    const task = makeTask();
    task.modelPreset = primary;
    task.metadata = [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: primary },
        fallback_models: [{ model_preset: fallback }],
      },
    }];
    rememberProviderUsageObservation(primaryProvider, {
      ...makeUsage(0, 0),
      unavailable: true,
      observedAt: null,
    }, now.toISOString());
    rememberProviderUsageObservation(fallbackProvider, makeUsage(45, 15), now.toISOString());
    const input = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, {
      db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
      modelCatalog: {
        resolve: (id: string) => ({ id, model: id, backend: id === primary ? primaryProvider : fallbackProvider }),
        snapshot: () => ({ presets: [], models: [], persistent_defaults: { fallback_models: [] } }),
      } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">,
      providerUsage: { fetchUsage: vi.fn() } as unknown as ProviderUsageCommandHandler,
      logger: { warn: vi.fn() },
    });
    expect(decidePersistentGeneration(input)).toMatchObject({
      action: "new_generation",
      rule: "arrival.current_exhausted",
      target_preset: fallback,
    });
    expect(decidePersistentGeneration({ ...input, fallback_models: [] }).action).toBe("continue");
    expect(decidePersistentGeneration({
      ...input,
      accounts: { ...input.accounts, [fallbackProvider]: input.accounts[primaryProvider] },
    }).action).toBe("continue");
  });

  it.each([2, 0])("treats a Claude pool with %i enabled accounts and none available as exhausted", async (total_count) => {
    const task = makeTask();
    task.metadata = [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
        fallback_models: [
          { model_preset: "gemini-4-argon", reasoning_effort: "high" },
          { model_preset: "codex-6.1-quebec", reasoning_effort: "high" },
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
        total_count,
        available_count: 0,
        best_weekly_remaining_percent: null,
        best_weekly_resets_at: null,
        earliest_available_at: total_count === 0 ? null : "2026-11-01T22:00:00.000Z",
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
      short_reset_at: total_count === 0 ? null : "2026-11-01T22:00:00.000Z",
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
      decisionDependencies(vi.fn(async () => []), fetchUsage),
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
      decisionDependencies(vi.fn(async () => []), fetchUsage),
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
      decisionDependencies(vi.fn(async () => []), fetchUsage),
    );
    const decision = decidePersistentGeneration(input);

    expect(fetchUsage).toHaveBeenCalledTimes(2);
    expect(input.accounts.codex?.weekly_remaining_percent).toBe(80);
    expect(decision).toMatchObject({
      action: "new_generation",
      target_preset: "codex-6.1-quebec",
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
      decisionDependencies(vi.fn(async () => []), fetchUsage),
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
    const oldGenerationMetadata = persistedEvent(task, 17, "metadata", {
        metadata_type: "persistent_generation",
        value: {
          number: 2,
          first_call: {
            generation: 2,
            model_preset: "codex-6.1-quebec",
            input_tokens: 28_000,
          },
        },
      }, "2026-10-05T00:00:00.000Z");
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
      decisionDependencies(readEvents),
    );

    expect(input.checkpoint_tokens_by_preset).toEqual({ "codex-6.1-quebec": 28_000 });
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
    const generationMetadata = (id: number, generation: number, inputTokens: number, contextReset = false) =>
      persistedEvent(task, id, "metadata", {
        metadata_type: "persistent_generation",
        value: {
          number: generation,
          first_call: {
            generation,
            model_preset: "claude-sigma",
            input_tokens: inputTokens,
            context_reset: contextReset,
          },
        },
      }, "2026-10-05T00:00:00.000Z");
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
      decisionDependencies(readEvents),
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
    expect(input.checkpoint_tokens_by_preset).toEqual({ "claude-sigma": 55_000 });
  });

  it("uses the latest non-reset measurement when a newer reset measurement exists", async () => {
    const task = makeTask();
    task.persistentGeneration = {
      number: 3,
      firstCall: {
        generation: 3,
        inputTokens: 4_000,
        cachedInputTokens: 0,
        modelPreset: "claude-sigma",
        model: "claude-opus-model",
        measuredAt: now.toISOString(),
        contextReset: true,
      } as never,
    };
    const readEvents = vi.fn(async () => [
      persistedEvent(task, 17, "metadata", {
          metadata_type: "persistent_generation",
          value: {
            first_call: {
              generation: 2,
              model_preset: "claude-sigma",
              input_tokens: 72_000,
              context_reset: false,
            },
          },
        }, "2026-10-05T00:00:00.000Z"),
      persistedEvent(task, 18, "metadata", {
          metadata_type: "persistent_generation",
          value: {
            first_call: {
              generation: 3,
              model_preset: "claude-sigma",
              input_tokens: 4_000,
              context_reset: true,
            },
          },
        }, "2026-10-06T00:00:00.000Z"),
    ]);
    rememberProviderUsageObservation("claude", makeUsage(35, 20), now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      decisionDependencies(readEvents),
    );

    expect(input.checkpoint_tokens_by_preset).toEqual({ "claude-sigma": 72_000 });
  });

  it("uses the preset default when reset measurements are the only samples", async () => {
    const task = makeTask();
    task.persistentGeneration = {
      number: 3,
      firstCall: {
        generation: 3,
        inputTokens: 4_000,
        cachedInputTokens: 0,
        modelPreset: "claude-sigma",
        model: "claude-opus-model",
        measuredAt: now.toISOString(),
        contextReset: true,
      } as never,
    };
    const readEvents = vi.fn(async () => [persistedEvent(task, 18, "metadata", {
        metadata_type: "persistent_generation",
        value: {
          first_call: {
            generation: 3,
            model_preset: "claude-sigma",
            input_tokens: 4_000,
            context_reset: true,
          },
        },
      }, now)]);
    rememberProviderUsageObservation("claude", makeUsage(35, 20), now.toISOString());
    rememberProviderUsageObservation("codex", makeUsage(45, 15, "168h"), now.toISOString());

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      decisionDependencies(readEvents),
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
      decisionDependencies(vi.fn(async () => []), fetchUsage),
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
      decisionDependencies(vi.fn(async () => []), fetchUsage),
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
    const event = persistedEvent(
      task,
      490,
      "context_usage",
      { used_tokens: 42_000, estimated: true },
      "2026-10-05T23:55:00.000Z",
    );
    const claudeUsage = makeUsage(35, 20);
    const codexUsage = makeUsage(35, 20, "168h");
    rememberProviderUsageObservation("claude", claudeUsage);
    rememberProviderUsageObservation("codex", codexUsage);

    const input = await buildPersistentDecisionInput(
      { task, trigger: "arrival", now },
      decisionDependencies(vi.fn(async () => [event])),
    );

    expect(input.context_tokens).toBe(91_000);
    expect(input.context_estimated).toBe(true);
  });

  it("reads the catalogue fallback models when legacy metadata stores no settings", async () => {
    const task = makeTask();
    task.modelPreset = "preset-a";
    task.metadata = [{ type: "persistent_session", value: { enabled: true } }];
    const store = sampleModelCatalogStore();
    const snapshot = store.snapshot();
    const catalog = new ModelCatalog({
      ...store,
      snapshot: () => ({
        ...snapshot,
        persistent_defaults: {
          ...snapshot.persistent_defaults,
          fallback_models: [
            { model_preset: "preset-c", reasoning_effort: "high" },
            { model_preset: "preset-d", reasoning_effort: "high" },
          ],
        },
      }),
    });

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

    expect(input.fallback_models).toEqual(["preset-c", "preset-d"]);
    expect(input.preset_providers).toMatchObject({ "preset-c": "codex", "preset-d": "antigravity" });
  });

  it("uses the previous generation read through the host when the current bootstrap is unavailable", async () => {
    const task = makeTask();
    task.modelPreset = "preset-d";
    task.claudeContextUsage = { usedTokens: 305_704, maxTokens: 1_000_000 };
    task.metadata = [
      { type: "persistent_settings", value: { default_model: { model_preset: task.modelPreset }, fallback_models: [] } },
      { type: "persistent_generation_growth", value: { presets: {
        "preset-d": { model: "antigravity-model-d", tokens: 17_443_783, samples: 2_713 },
      } } },
    ];
    const previous: NonNullable<Task["persistentGeneration"]> = {
      number: 656,
      firstCall: {
        generation: 656, inputTokens: 52_211, cachedInputTokens: 0,
        modelPreset: task.modelPreset, model: "antigravity-model-d",
        measuredAt: "2026-10-05T12:01:00.000Z", contextReset: false,
      },
      bootstrap: {
        generation: 656, backendSessionId: "native-656", modelPreset: task.modelPreset,
        model: "antigravity-model-d", contextReset: false, status: "complete",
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
    const event = persistedEvent(
      task,
      200,
      "metadata",
      { metadata_type: "persistent_generation", value: buildPersistentGenerationMetadataEntry(previous).value },
      "2026-10-05T12:03:00.000Z",
    );
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const { args } = JSON.parse(String(init?.body)) as { args: unknown[] };
      return new Response(JSON.stringify(args[3] ? [event] : []), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new SessionDataHostClient({
      orch: { baseUrl: "http://orchestrator.test", headers: {} }, logger: pino({ level: "silent" }),
    });
    const catalog = new ModelCatalog(sampleModelCatalogStore());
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
    task.modelPreset = "preset-d";
    task.metadata = [{ type: "persistent_session", value: { enabled: true } }];
    task.persistentGeneration = {
      number: 297, bootstrap: {
        generation: 297, backendSessionId: "native-297", modelPreset: "preset-d",
        model: "antigravity-model-d", contextReset: false, status: "complete",
        firstCall: { inputTokens: 35891, cachedInputTokens: 0 }, firstTurnContextTokens: 146765,
        initInputTokens: 846767, initCachedTokens: 700384, initOutputTokens: 11446,
        initReasoningTokens: 6790, modelCallCount: 34, growthTokens: 12000, growthSamples: 4,
        startedAt: now.toISOString(), completedAt: now.toISOString(), sourceCompleteEventId: 95715,
        priceVersion: "previous",
      },
    };
    const catalog = new ModelCatalog(sampleModelCatalogStore());
    const result = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, {
      db: { readEvents: vi.fn(async () => []) } as unknown as Pick<SessionDB, "readEvents">,
      modelCatalog: catalog, providerUsage: { fetchUsage: vi.fn(async () => ({ success: false })) } as unknown as ProviderUsageCommandHandler,
      logger: { warn: vi.fn() },
    });
    expect(result.generation_cost_by_preset?.["preset-d"]).toMatchObject({
      baselineTokens: 146765,
      growthTokensPerCall: 3000, source: "session-bootstrap",
    });
    expect(result.generation_cost_by_preset?.["preset-d"]?.initEquivalentInputTokens).toBeCloseTo(272582.2);
  });

  it("uses the current catalog snapshot for cache samples and generation cost seeds", async () => {
    const task = makeTask();
    task.modelPreset = "preset-d";
    task.metadata = [{ type: "persistent_session", value: { enabled: true } }];
    const catalog = new ModelCatalog(sampleModelCatalogStore());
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
    ) => (persistedEvent(task, id, "metadata", {
        metadata_type: "persistent_generation",
        value: {
          number: generation,
          first_call: {
            generation,
            model_preset: modelPreset,
            input_tokens: inputTokens,
          },
        },
      }, "2026-10-05T00:00:00.000Z"));
    const cachedBeforeWindow = generationMetadata(17, 2, "codex-6.1-quebec", 28_000);
    const arrivedInWindow = generationMetadata(512, 3, "claude-sigma", 45_000);
    const arrivedAfterWindow = generationMetadata(701, 4, "codex-6.1-quebec", 33_000);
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
    const deps = decisionDependencies(readEvents);

    const first = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, deps);
    expect(first.checkpoint_tokens_by_preset).toEqual({ "codex-6.1-quebec": 28_000 });
    expect(readEvents.mock.calls.map((call) => [call[1], call[3] !== undefined])).toEqual([
      [300, false],
      [0, true],
    ]);

    task.lastEventId = 520;
    const second = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, deps);
    expect(second.checkpoint_tokens_by_preset).toEqual({
      "codex-6.1-quebec": 28_000,
      "claude-sigma": 45_000,
    });
    expect(readEvents.mock.calls.map((call) => [call[1], call[3] !== undefined])).toEqual([
      [300, false],
      [0, true],
      [320, false],
    ]);

    task.lastEventId = 800;
    const third = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, deps);
    expect(third.checkpoint_tokens_by_preset).toEqual({
      "codex-6.1-quebec": 33_000,
      "claude-sigma": 45_000,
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

it("recovers tried models after restart, clears at turn end and ignores unscoped usage", async () => {
  const task = makeTask();
  const event = persistedEvent(task, 490, "debug", {
    kind: "persistent_decision", trigger: "limit_hit",
    inputs_snapshot: { current_preset: "claude-tango", tried_presets: ["kimi-victor"], limit_reset_at: "2026-10-06T01:00:00Z" },
  }, now);
  const fetchUsage = vi.fn().mockResolvedValue(makeUsage(0, 0));
  const deps = { ...decisionDependencies(vi.fn().mockResolvedValue([event]), fetchUsage),
    lookup: { nodeId: "local", orch: { baseUrl: "http://orch", headers: {} } } };
  const request = vi.fn().mockResolvedValue(Response.json({ model_presets: [
    { id: "claude-sigma", available: false, reason: "quota_exhausted" },
  ] }));
  vi.stubGlobal("fetch", request);
  try {
    const input = await buildPersistentDecisionInput({ task: makeTask(), trigger: "limit_hit", now, limitResetAt: "2026-10-06T02:00:00Z" }, deps);
    expect(input.limit_reset_at).toBe("2026-10-06T01:00:00Z");
    expect(request.mock.calls[0]?.[0]).toContain("refresh=1&session_id=session-1");
    expect(input.tried_presets).toEqual(["kimi-victor", "claude-tango"]);
    expect(input.accounts.claude?.short_remaining_percent).toBe(0);
    expect(input.available_presets).toEqual([]);
    request.mockRejectedValue(new Error("offline"));
    const cleared = await buildPersistentDecisionInput({ task, trigger: "turn_end", now }, deps);
    expect(cleared.tried_presets).toEqual([]);
    expect(cleared.available_presets).toEqual([]);
    expect(fetchUsage).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it.each([
  ["not_authenticated", false],
  ["env_unresolved", false],
  ["no_account_permission", false],
  ["quota_exhausted", true],
  ["limit_rejected", true],
] as const)("classifies %s on arrival without offering the unavailable model", async (reason, limited) => {
  const task = makeTask();
  const deps = {
    ...decisionDependencies(vi.fn().mockResolvedValue([])),
    lookup: { nodeId: "local", orch: { baseUrl: "http://orch", headers: {} } },
  };
  const target = "codex-6.1-quebec";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ model_presets: [
    { id: task.modelPreset, available: false, reason },
    { id: target, available: true, weekly_headroom: {
      remaining_percent: 80, headroom: 40, observed_at: now.toISOString(),
    } },
  ] })));
  try {
    const input = await buildPersistentDecisionInput({ task, trigger: "arrival", now }, deps);
    expect(input.available_presets).toEqual([target]);
    const decision = decidePersistentGeneration(input);
    if (limited) {
      expect(decision).toMatchObject({ rule: "arrival.current_exhausted", target_preset: target });
    } else {
      expect(decision.action).toBe("continue");
    }
    for (const [rule, idleHours] of [
      ["arrival.warm.over_budget", 0],
      ["arrival.cold.over_ratio", 48],
    ] as const) {
      const rollover = decidePersistentGeneration({
        ...input,
        context_tokens: 150_000,
        checkpoint_tokens_by_preset: {},
        last_call_ended_at: new Date(now.getTime() - idleHours * 3_600_000).toISOString(),
      });
      expect(rollover).toMatchObject({
        action: "new_generation",
        rule: limited ? "arrival.current_exhausted" : rule,
        target_preset: limited ? target : task.modelPreset,
      });
    }
    expect(decidePersistentGeneration({ ...input, trigger: "limit_hit", current_preset: target }).action)
      .toBe("wait_until");
  } finally { vi.unstubAllGlobals(); }
});

it("returns to a previously tried model after its own reset without a successful turn", async () => {
  const a = "claude-sigma";
  const b = "codex-6.1-quebec";
  const aReset = "2026-10-06T01:00:00.000Z";
  const bReset = "2026-10-06T02:00:00.000Z";
  const events: ReturnType<typeof persistedEvent>[] = [];
  const deps = {
    ...decisionDependencies(vi.fn().mockImplementation(async () => events)),
    lookup: { nodeId: "local", orch: { baseUrl: "http://orch", headers: {} } },
  };
  const available = (id: string, at: Date) => ({
    id, available: true,
    weekly_headroom: { remaining_percent: 80, headroom: 40, observed_at: at.toISOString() },
  });
  const limited = (id: string, resets_at: string) => ({
    id, available: false, reason: "quota_exhausted", resets_at,
  });
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  try {
    const first = makeTask();
    request.mockImplementation(async () => Response.json({ model_presets: [limited(a, aReset), available(b, now)] }));
    const firstDecision = decidePersistentGeneration(await buildPersistentDecisionInput({
      task: first, trigger: "limit_hit", now,
    }, deps));
    expect(firstDecision).toMatchObject({ action: "new_generation", target_preset: b });
    events.push(persistedEvent(first, 490, "debug", {
      kind: "persistent_decision", trigger: "limit_hit", ...firstDecision,
    }, now));

    const second = { ...makeTask(), modelPreset: b };
    const beforeReset = new Date("2026-10-06T00:30:00.000Z");
    request.mockImplementation(async () => Response.json({ model_presets: [limited(a, aReset), limited(b, bReset)] }));
    const secondDecision = decidePersistentGeneration(await buildPersistentDecisionInput({
      task: second, trigger: "limit_hit", now: beforeReset, limitResetAt: bReset,
    }, deps));
    expect(secondDecision).toMatchObject({ action: "wait_until", wake_at: aReset });
    events.push(persistedEvent(second, 491, "debug", {
      kind: "persistent_decision", trigger: "limit_hit", ...secondDecision,
    }, beforeReset));

    const afterReset = new Date(aReset);
    request.mockImplementation(async () => Response.json({ model_presets: [available(a, afterReset), limited(b, bReset)] }));
    const input = await buildPersistentDecisionInput({ task: second, trigger: "arrival", now: afterReset }, deps);
    expect(input.tried_presets).toEqual([b]);
    expect(decidePersistentGeneration(input)).toMatchObject({
      action: "new_generation", rule: "arrival.current_exhausted", target_preset: a,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
