import pino from "pino";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../src/db/session_db.js";
import type { ProviderLimits } from "../../src/auth/provider_limits.js";
import type { ProviderUsageCommandHandler } from "../../src/auth/provider_usage.js";
import {
  rememberProviderUsageObservation,
  resetProviderUsageObservationMemo,
} from "../../src/auth/provider_usage_observation.js";
import type { EnginePort, SSEEventPayload } from "../../src/engine/protocol.js";
import { AntigravityEventMapper } from "../../src/engine/antigravity/events.js";
import type { ModelCatalog } from "../../src/model_catalog.js";
import { ScheduleDispatcher } from "../../src/schedule/schedule_dispatcher.js";
import { SoulstreamScheduleService } from "../../src/schedule/schedule_service.js";
import type { ScheduleCreateInput, SoulstreamSchedule } from "@soulstream/wire-schema/schedule";
import { PersistentSessionControl } from "../../src/task/persistent_session_control.js";
import { buildInterventionSentEvent } from "../../src/task/task_intervention_events.js";
import { buildUserMessageEvent } from "../../src/task/task_user_message_events.js";
import type { EngineFactory } from "../../src/task/task_executor.js";
import type { InterventionMessage, Task } from "../../src/task/task_models.js";
import { prepareTaskForAutoResume } from "../../src/task/task_auto_resume_transition.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";
import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";
import { makeTaskExecutor } from "../helpers/task_executor_fixture.js";
import { makeClaudeEngine, makeCodexEngine, makeDeliveryRecorder, makeTaskFixture } from "../helpers/task_fixture.js";

const logger = pino({ level: "silent" });
const agent: AgentProfile = {
  id: "claude-default",
  name: "Claude Default",
  backend: "claude",
  workspace_dir: "/tmp/claude-default",
};

function makeTask(): Task {
  return makeTaskFixture({
    agentSessionId: "persistent-1",
    prompt: "hello",
    profileId: agent.id,
    persistent: true,
    modelPreset: "claude-sigma",
    model: "claude-model",
    modelPresetBackend: "claude",
    modelPresetEnv: {},
    reasoningEffort: "high",
    codexThreadId: "native-old",
    persistentGeneration: {
      number: 1,
      backendSessionId: "native-old",
      firstCall: {
        generation: 1,
        inputTokens: 33_000,
        cachedInputTokens: 0,
        modelPreset: "claude-sigma",
        model: "claude-model",
        measuredAt: new Date().toISOString(),
      },
    },
    metadata: [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: "codex-6.1-quebec", reasoning_effort: "high" },
        fallback_models: [{ model_preset: "claude-sigma", reasoning_effort: "high" }],
      },
    }],
    claudeContextUsage: { usedTokens: 1_000, maxTokens: 200_000 },
    lastEventId: 2,
  });
}

function makeModelCatalog(): Pick<ModelCatalog, "resolve" | "snapshot"> {
  return {
    resolve: vi.fn((id: string) => ({
      id,
      label: id,
      backend: id === "gemini-4-argon"
        ? "antigravity" as const
        : id.startsWith("claude") ? "claude" as const : "codex" as const,
      model: `${id}-model`,
      env: {},
      supported_efforts: ["low" as const, "medium" as const, "high" as const],
    })),
    snapshot: () => ({
      presets: [],
      models: [],
      persistent_defaults: { fallback_models: [] },
    }),
  } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">;
}

function makeUsage(weeklyWindow = "7d"): ProviderLimits {
  const weeklyResetAt = Date.now() / 1_000 + 7 * 24 * 60 * 60;
  return {
    status: "auto",
    source: "test",
    observedAt: new Date().toISOString(),
    weeklyTokens: null,
    monthlyTokens: null,
    sessionTokens: null,
    weeklyUsedPercent: 20,
    weeklyResetAt,
    shortUsedPercent: 10,
    shortWindowMinutes: 300,
    shortResetAt: Date.now() / 1_000 + 5 * 60 * 60,
    planType: null,
    quotas: [{
      id: "weekly",
      label: "7일",
      window: weeklyWindow,
      unit: null,
      used: null,
      remaining: null,
      limit: null,
      usedPercent: 20,
      remainingPercent: 80,
      resetAt: weeklyResetAt,
      model: null,
      source: "test",
    }],
  };
}

function makeEngine(events: SSEEventPayload[]): EnginePort {
  return makeCodexEngine(async function* () {
    for (const event of events) yield event;
  });
}

async function runTurn(executor: ReturnType<typeof taskExecutor>, task: Task): Promise<void> {
  await executor.startNewExecution(task, agent);
  await task.executionPromise;
}

function decisionEvents(runtime: ReturnType<typeof makeRuntime>) {
  return runtime.persistenceDouble.enqueueEvent.mock.calls
    .map((call) => call[1] as Record<string, unknown>)
    .filter((event) => event.kind === "persistent_decision");
}

function firstCallComplete(inputTokens: number, cachedInputTokens: number): SSEEventPayload {
  return {
    type: "complete",
    usage: {},
    timestamp: Date.now() / 1_000,
    first_call: { input_tokens: inputTokens, cached_input_tokens: cachedInputTokens },
  } as unknown as SSEEventPayload;
}

function keepaliveMessage(): InterventionMessage {
  return {
    text: "cache keepalive",
    user: "Soulstream Scheduler",
    callerInfo: { source: "system", display_name: "Soulstream Scheduler" },
    purpose: "cache_keepalive",
  };
}

function completedRow(task: Task, createdAt: number) {
  return {
    id: 1,
    session_id: task.agentSessionId,
    event_type: "complete",
    payload: {},
    searchable_text: "",
    created_at: new Date(createdAt),
  };
}

function makeContextBuilder() {
  return {
    buildGenerationContext: vi.fn(async () => ({
      effectiveSystemPrompt: "generation instructions",
      combinedContextItems: [{ key: "persistent_checkpoint", label: "Checkpoint", content: "state" }],
      assembledPrompt: "unused",
      checkpointStats: {
        estimatedTokens: 1,
        chars: 1,
        sections: { state: 1, story: 0, summaries: 0, recent: 0 },
        summarizedThroughTurn: 0,
        recentFromEventId: 1,
        recentToEventId: 2,
      },
    })),
  };
}

function makeRuntime(task: Task, events: Array<{
  id: number;
  session_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  searchable_text: string;
  created_at: Date;
}>) {
  const persistenceDouble = makeEventPersistenceTestDouble();
  const modelCatalog = makeModelCatalog();
  const db = {
    readEvents: vi.fn(async () => events),
    getSession: vi.fn(async () => null),
    updateSession: vi.fn(async () => undefined),
    setClaudeSessionId: vi.fn(async () => undefined),
  } as unknown as SessionDB;
  const broadcaster = {
    emitEventEnvelope: vi.fn(async () => undefined),
    emitSessionUpdated: vi.fn(async () => undefined),
  } as unknown as SessionBroadcaster;
  const persistentSessions = new PersistentSessionControl({
    getTask: (sessionId) => sessionId === task.agentSessionId ? task : undefined,
    loadEvictedTask: async () => null,
    rememberTask: () => undefined,
    persistence: persistenceDouble.persistence,
    modelCatalog,
    resolveCurrentBackend: () => task.modelPresetBackend,
  });
  const providerUsage = {
    fetchUsage: vi.fn(async () => ({ success: false })),
  } as unknown as ProviderUsageCommandHandler;
  type PersistentScheduleService = Pick<
    SoulstreamScheduleService,
    "deleteCacheKeepaliveSchedules" | "scheduleCacheKeepalive" | "scheduleResumeAfterLimit"
  >;
  const scheduleService = {
    deleteCacheKeepaliveSchedules:
      vi.fn<PersistentScheduleService["deleteCacheKeepaliveSchedules"]>(async () => undefined),
    scheduleCacheKeepalive:
      vi.fn<PersistentScheduleService["scheduleCacheKeepalive"]>(),
    scheduleResumeAfterLimit:
      vi.fn<PersistentScheduleService["scheduleResumeAfterLimit"]>(async () => null),
  } satisfies PersistentScheduleService;
  return {
    persistenceDouble,
    db,
    broadcaster,
    modelCatalog,
    persistentSessions,
    providerUsage,
    scheduleService,
  };
}

function taskExecutor(
  task: Task,
  runtime: ReturnType<typeof makeRuntime>,
  engineFactory: EngineFactory,
  contextBuilder?: ReturnType<typeof makeContextBuilder>,
  sessionMutations?: { setModelSelection: ReturnType<typeof vi.fn> },
  queuedTerminalResume?: (task: Task) => Promise<void>,
  deliveryConsumptionRecorder?: ReturnType<typeof makeDeliveryRecorder>,
) {
  return makeTaskExecutor({
    engineFactory,
    db: runtime.db,
    persistence: runtime.persistenceDouble.persistence,
    broadcaster: runtime.broadcaster,
    logger,
    contextBuilder: contextBuilder as never,
    modelCatalog: runtime.modelCatalog,
    sessionMutations,
    queuedTerminalResume,
    deliveryConsumptionRecorder,
    persistentDecisionRuntime: {
      persistentSessions: runtime.persistentSessions,
      providerUsage: runtime.providerUsage,
      scheduleService: runtime.scheduleService,
    },
  });
}

describe("TaskExecutor persistent decision wiring", () => {
  beforeEach(() => resetProviderUsageObservationMemo());

  it("skips a persistent decision input error without failing the execution", async () => {
    const task = makeTask();
    task.interventionQueue.push({ text: "continue", user: "Alice" });
    const runtime = makeRuntime(task, []);
    vi.mocked(runtime.db.readEvents).mockRejectedValueOnce(new Error("decision events unavailable"));
    const warn = vi.spyOn(logger, "warn");
    const executor = taskExecutor(
      task,
      runtime,
      () => makeEngine([
        { type: "session", session_id: "native-current" } as SSEEventPayload,
        firstCallComplete(1_000, 0),
      ]),
      makeContextBuilder(),
      { setModelSelection: vi.fn(async () => undefined) },
    );

    const execution = executor.startNewExecution(task, agent);
    await expect(execution).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: task.agentSessionId, trigger: "arrival" }),
      "persistent decision skipped",
    );
    warn.mockRestore();
  });

  it("persists the keepalive purpose marker on both intervention and resumed input events", () => {
    const intervention = {
      text: "cache keepalive",
      user: "Soulstream Scheduler",
      callerInfo: { source: "system", display_name: "Soulstream Scheduler" },
      purpose: "cache_keepalive" as const,
    };

    expect(buildInterventionSentEvent(intervention)).toMatchObject({
      type: "intervention_sent",
      purpose: "cache_keepalive",
    });
    expect(buildUserMessageEvent({
      text: intervention.text,
      callerInfo: intervention.callerInfo,
      purpose: intervention.purpose,
    })).toMatchObject({
      type: "user_message",
      purpose: "cache_keepalive",
    });
  });

  it("requests a new generation at arrival and consumes it in the same execution start", async () => {
    const task = makeTask();
    task.claudeContextUsage = { usedTokens: 130_001, maxTokens: 200_000 };
    task.interventionQueue.push({ text: "continue", user: "Alice" });
    const now = Date.now();
    const events = [
      {
        id: 1,
        session_id: task.agentSessionId,
        event_type: "complete",
        payload: {},
        searchable_text: "",
        created_at: new Date(now - 60_000),
      },
      {
        id: 2,
        session_id: task.agentSessionId,
        event_type: "context_usage",
        payload: { used_tokens: 130_001, estimated: false },
        searchable_text: "",
        created_at: new Date(now - 60_000),
      },
    ];
    const runtime = makeRuntime(task, events);
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const persistentSessions = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const contextBuilder = makeContextBuilder();
    const sessionMutations = { setModelSelection: vi.fn(async () => undefined) };
    let backendAtEngineStart: string | undefined;
    const engine = makeEngine([
      { type: "session", session_id: "native-new" } as SSEEventPayload,
      firstCallComplete(40_000, 0),
    ]);
    const executor = taskExecutor(
      task,
      runtime,
      (_profile, backend) => {
        backendAtEngineStart = backend;
        return engine;
      },
      contextBuilder,
      sessionMutations,
    );

    await runTurn(executor, task);

    expect(persistentSessions).toHaveBeenCalledWith(task.agentSessionId, {
      modelPreset: "codex-6.1-quebec",
      reasoningEffort: "high",
      reason: "auto:arrival.warm.over_budget",
    });
    const started = runtime.persistenceDouble.enqueueEvent.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .find((event) => event.type === "generation_started");
    expect(started?.context_reset).toBe(false);
    expect(backendAtEngineStart).toBe("codex");
    expect(contextBuilder.buildGenerationContext).toHaveBeenCalledOnce();
    expect(sessionMutations.setModelSelection).toHaveBeenCalledOnce();
    const decisions = decisionEvents(runtime);
    expect(decisions[0]).toMatchObject({
      type: "debug",
      trigger: "arrival",
      action: "new_generation",
      target_preset: "codex-6.1-quebec",
      rule: "arrival.warm.over_budget",
      inputs_snapshot: expect.objectContaining({
        trigger: "arrival",
        context_tokens: 130_001,
        current_preset: "claude-sigma",
      }),
    });
    expect(runtime.scheduleService.deleteCacheKeepaliveSchedules).toHaveBeenCalledOnce();
    expect(runtime.scheduleService.scheduleCacheKeepalive).not.toHaveBeenCalled();
  });

  it.each([
    {
      scenario: "warm",
      contextTokens: 159_263,
      idleMs: 60_000,
      expectedRule: "arrival.current_exhausted",
    },
    {
      scenario: "cold",
      contextTokens: 55_175,
      idleMs: 3_600_000,
      expectedRule: "arrival.current_exhausted",
    },
    {
      scenario: "system review request with an empty Claude pool",
      contextTokens: 1_000,
      idleMs: 60_000,
      expectedRule: "arrival.current_exhausted",
      emptyPool: true,
    },
    {
      scenario: "first turn with an empty Claude pool",
      contextTokens: 1_000,
      idleMs: 60_000,
      expectedRule: "arrival.current_exhausted",
      emptyPool: true,
      noThread: true,
    },
  ])("runs the PAS $scenario arrival on Codex when Claude is unavailable", async ({
    contextTokens,
    idleMs,
    expectedRule,
    emptyPool,
    noThread,
  }) => {
    const task = makeTask();
    if (noThread) {
      task.codexThreadId = undefined;
      task.persistentGeneration = undefined;
    }
    task.claudeContextUsage = { usedTokens: contextTokens, maxTokens: 200_000 };
    task.metadata = [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: emptyPool ? "claude-sigma" : "codex-6.1-quebec", reasoning_effort: "high" },
        fallback_models: [{
          model_preset: emptyPool ? "codex-6.1-quebec" : "claude-tango",
          reasoning_effort: "high",
        }],
      },
    }];
    task.interventionQueue.push(emptyPool
      ? { text: "Create the review card for the pending review request", user: "Soulstream", callerInfo: { source: "system" } }
      : { text: "continue", user: "Alice" });
    const now = Date.now();
    const runtime = makeRuntime(task, [
      {
        id: 1,
        session_id: task.agentSessionId,
        event_type: "complete",
        payload: {},
        searchable_text: "",
        created_at: new Date(now - idleMs),
      },
      {
        id: 2,
        session_id: task.agentSessionId,
        event_type: "context_usage",
        payload: { used_tokens: contextTokens, estimated: false },
        searchable_text: "",
        created_at: new Date(now - 60_000),
      },
    ]);

    const claudeUsage = makeUsage();
    claudeUsage.weeklyUsedPercent = 100;
    claudeUsage.shortUsedPercent = 0;
    claudeUsage.weeklyResetAt = now / 1_000 + (37.9381 / 100) * 7 * 24 * 60 * 60;
    const codexUsage = makeUsage("168h");
    codexUsage.weeklyUsedPercent = 86;
    codexUsage.shortUsedPercent = null;
    codexUsage.shortWindowMinutes = null;
    codexUsage.shortResetAt = null;
    codexUsage.weeklyResetAt = now / 1_000 + ((14 + 65.7858) / 100) * 7 * 24 * 60 * 60;
    rememberProviderUsageObservation("claude", emptyPool ? {
      ...claudeUsage,
      weeklyUsedPercent: null,
      shortUsedPercent: null,
      mode: "pool",
      pool: {
        total_count: 0,
        available_count: 0,
        best_weekly_remaining_percent: null,
        best_weekly_resets_at: null,
        earliest_available_at: null,
      },
    } : claudeUsage);
    rememberProviderUsageObservation("codex", codexUsage);

    const codexEngine = {
      ...makeEngine([
        { type: "session", session_id: "native-codex" } as SSEEventPayload,
        firstCallComplete(40_000, 0),
      ]),
      backendId: "codex",
    } satisfies EnginePort;
    const claudeEngine = {
      ...makeEngine([firstCallComplete(40_000, 0)]),
      backendId: "claude",
    } satisfies EnginePort;
    const codexExecute = vi.spyOn(codexEngine, "execute");
    const claudeExecute = vi.spyOn(claudeEngine, "execute");
    const requestedBackends: Array<string | undefined> = [];
    const persistentSessions = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const contextBuilder = makeContextBuilder();
    const sessionMutations = { setModelSelection: vi.fn(async () => undefined) };
    const executor = taskExecutor(
      task,
      runtime,
      (_profile, backend) => {
        requestedBackends.push(backend);
        return backend === "claude" ? claudeEngine : codexEngine;
      },
      contextBuilder,
      sessionMutations,
    );

    await runTurn(executor, task);

    expect(persistentSessions).toHaveBeenCalledWith(task.agentSessionId, {
      modelPreset: "codex-6.1-quebec",
      reasoningEffort: "high",
      reason: `auto:${expectedRule}`,
    });
    expect(task.modelPreset).toBe("codex-6.1-quebec");
    expect(task.modelPresetBackend).toBe("codex");
    expect(task.model).toBe("codex-6.1-quebec-model");
    expect(requestedBackends).toContain("codex");
    expect(requestedBackends).not.toContain("claude");
    expect(codexExecute).toHaveBeenCalledWith(expect.objectContaining({ model: "codex-6.1-quebec-model" }));
    expect(codexExecute).toHaveBeenCalledOnce();
    if (emptyPool) {
      expect(codexExecute).toHaveBeenCalledWith(expect.objectContaining({
        agentSessionId: task.agentSessionId,
        prompt: expect.stringContaining("Create the review card for the pending review request"),
      }));
    }
    expect(claudeExecute).not.toHaveBeenCalled();
    expect(runtime.scheduleService.scheduleResumeAfterLimit).not.toHaveBeenCalled();
    expect(runtime.persistenceDouble.enqueueEvent.mock.calls
      .map((call) => call[1] as Record<string, unknown>)).toContainEqual(
        expect.objectContaining({
          kind: "persistent_decision",
          trigger: "arrival",
          action: "new_generation",
          rule: expectedRule,
          target_preset: "codex-6.1-quebec",
        }),
      );
    expect(contextBuilder.buildGenerationContext).toHaveBeenCalledOnce();
    expect(sessionMutations.setModelSelection).toHaveBeenCalledOnce();
  });

  it.each([
    { provider: "kimi" },
    { env: { ANTHROPIC_BASE_URL: "https://example.test", ANTHROPIC_API_KEY: "fixture" } },
  ])("keeps non-pool Claude presets on an empty pool (%j)", async (override) => {
    const task = makeTask();
    task.interventionQueue.push({ text: "continue", user: "Alice" });
    const runtime = makeRuntime(task, []);
    const claudePreset = { ...runtime.modelCatalog.resolve(task.modelPreset!), ...override };
    const codexPreset = runtime.modelCatalog.resolve("codex-6.1-quebec");
    vi.mocked(runtime.modelCatalog.resolve).mockImplementation((id) =>
      id === claudePreset.id ? claudePreset : codexPreset);
    rememberProviderUsageObservation("claude", {
      ...makeUsage(),
      mode: "pool",
      pool: {
        total_count: 0,
        available_count: 0,
        best_weekly_remaining_percent: null,
        best_weekly_resets_at: null,
        earliest_available_at: null,
      },
    });
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const rollOver = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const engineFactory = vi.fn(() => makeEngine([
      { type: "session", session_id: "native-old" } as SSEEventPayload,
      firstCallComplete(1_000, 0),
    ]));
    const executor = taskExecutor(task, runtime, engineFactory, makeContextBuilder(), {
      setModelSelection: vi.fn(async () => undefined),
    });

    await runTurn(executor, task);

    expect(rollOver).not.toHaveBeenCalled();
    expect(engineFactory).toHaveBeenCalledWith(expect.anything(), "claude", task.agentSessionId);
    expect(task.modelPreset).toBe(claudePreset.id);
    expect(decisionEvents(runtime)).toContainEqual(expect.objectContaining({
      trigger: "arrival",
      action: "continue",
      rule: "arrival.warm.within_budget",
    }));
  });

  it("records continue at arrival without creating a pending generation", async () => {
    const task = makeTask();
    task.claudeContextUsage = { usedTokens: 1_000, maxTokens: 200_000 };
    task.interventionQueue.push({ text: "continue", user: "Alice" });
    const now = Date.now();
    const runtime = makeRuntime(task, [completedRow(task, now - 60_000)]);
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const requestRollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const executor = taskExecutor(task, runtime, () => makeEngine([firstCallComplete(1_000, 900)]));

    await runTurn(executor, task);

    expect(requestRollover).not.toHaveBeenCalled();
    expect(task.persistentGeneration?.pending).toBeUndefined();
    const arrival = runtime.persistenceDouble.enqueueEvent.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .find((event) => event.kind === "persistent_decision" && event.trigger === "arrival");
    expect(arrival).toMatchObject({ action: "continue", rule: "arrival.warm.within_budget" });
  });

  it("skips the arrival decision when the first queued input is a cache keepalive", async () => {
    const task = makeTask();
    task.claudeContextUsage = { usedTokens: 130_001, maxTokens: 200_000 };
    task.interventionQueue.push(keepaliveMessage());
    const now = Date.now();
    const runtime = makeRuntime(task, [completedRow(task, now - 60_000)]);
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const requestRollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const executor = taskExecutor(task, runtime, () => makeEngine([firstCallComplete(1_000, 900)]));

    await runTurn(executor, task);

    expect(requestRollover).not.toHaveBeenCalled();
    const arrival = runtime.persistenceDouble.enqueueEvent.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .find((event) => event.kind === "persistent_decision" && event.trigger === "arrival");
    expect(arrival).toBeUndefined();
  });

  it("holds the execution slot while refreshing stale account observations", async () => {
    const task = makeTask();
    task.interventionQueue.push({ text: "continue", user: "Alice" });
    const now = Date.now();
    const runtime = makeRuntime(task, [completedRow(task, now - 60_000)]);
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    const fetchUsage = vi.fn(async () => {
      await refreshGate;
      const claudeUsage = makeUsage();
      const codexUsage = makeUsage("168h");
      rememberProviderUsageObservation("claude", claudeUsage);
      rememberProviderUsageObservation("codex", codexUsage);
      return { success: true } as never;
    });
    (runtime.providerUsage as unknown as { fetchUsage: typeof fetchUsage }).fetchUsage = fetchUsage;
    const executor = taskExecutor(task, runtime, () => makeEngine([firstCallComplete(1_000, 900)]));

    const firstExecution = executor.startNewExecution(task, agent);
    expect(() => executor.startNewExecution(task, agent)).toThrow(
      "already has an execution admission in flight",
    );
    releaseRefresh();
    await firstExecution;
    await task.executionPromise;

    expect(fetchUsage).toHaveBeenCalledTimes(2);
    expect(task.status).toBe("completed");
  });

  it("skips the arrival decision when a manual generation request is already pending", async () => {
    const task = makeTask();
    task.persistentGeneration!.pending = {
      number: 2,
      reason: "manual",
      requestedAt: "2026-10-06T00:00:00.000Z",
      targetModelPreset: "codex-6.1-quebec",
      targetReasoningEffort: "high",
    };
    task.claudeContextUsage = { usedTokens: 130_001, maxTokens: 200_000 };
    task.interventionQueue.push({ text: "continue", user: "Alice" });
    const now = Date.now();
    const runtime = makeRuntime(task, [{
      id: 1,
      session_id: task.agentSessionId,
      event_type: "context_usage",
      payload: { used_tokens: 130_001, estimated: false },
      searchable_text: "",
      created_at: new Date(now - 60_000),
    }]);
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const requestRollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const contextBuilder = makeContextBuilder();
    const sessionMutations = { setModelSelection: vi.fn(async () => undefined) };
    const executor = taskExecutor(
      task,
      runtime,
      () => makeEngine([
        { type: "session", session_id: "native-new" } as SSEEventPayload,
        firstCallComplete(40_000, 0),
      ]),
      contextBuilder,
      sessionMutations,
    );

    await runTurn(executor, task);

    expect(requestRollover).not.toHaveBeenCalled();
    expect(contextBuilder.buildGenerationContext).toHaveBeenCalledOnce();
    const triggers = decisionEvents(runtime)
      .map((event) => event.trigger);
    expect(triggers).toEqual(["turn_end"]);
  });

  it("records keepalive usage and schedules one wake after a successful marked turn", async () => {
    const task = makeTask();
    task.interventionQueue.push(keepaliveMessage());
    const completeTimestamp = Date.now() / 1_000;
    const events = [{
      id: 1,
      session_id: task.agentSessionId,
      event_type: "intervention_sent",
      payload: {
        caller_info: { source: "system" },
        purpose: "cache_keepalive",
      },
      searchable_text: "",
      created_at: new Date(),
    }];
    const runtime = makeRuntime(task, events);
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const engine = makeEngine([{
      type: "complete",
      usage: {},
      timestamp: completeTimestamp,
      first_call: { input_tokens: 1_000, cached_input_tokens: 900 },
    } as unknown as SSEEventPayload]);
    const executor = taskExecutor(task, runtime, () => engine);

    await runTurn(executor, task);

    expect(runtime.scheduleService.deleteCacheKeepaliveSchedules).toHaveBeenCalledOnce();
    expect(runtime.scheduleService.scheduleCacheKeepalive).toHaveBeenCalledOnce();
    const [deletedAt] = runtime.scheduleService.deleteCacheKeepaliveSchedules.mock.invocationCallOrder;
    const [scheduledAt] = runtime.scheduleService.scheduleCacheKeepalive.mock.invocationCallOrder;
    expect(deletedAt).toBeLessThan(scheduledAt!);
    expect(runtime.scheduleService.scheduleCacheKeepalive).toHaveBeenCalledWith(
      task.agentSessionId,
      new Date((completeTimestamp + 3_000) * 1_000).toISOString(),
      expect.any(Date),
    );
    const decisions = decisionEvents(runtime);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      trigger: "turn_end",
      action: "schedule_keepalive",
      keepalive_result: {
        input_tokens: 1_000,
        cached_input_tokens: 900,
        cache_hit: true,
      },
    });
  });

  it("keeps the existing keepalive reservation when the turn-end decision input read fails", async () => {
    const task = makeTask();
    task.interventionQueue.push(keepaliveMessage());
    const runtime = makeRuntime(task, []);
    vi.mocked(runtime.db.readEvents).mockRejectedValueOnce(new Error("decision events unavailable"));
    const warn = vi.spyOn(logger, "warn");
    const engine = makeEngine([firstCallComplete(1_000, 900)]);
    const executor = taskExecutor(task, runtime, () => engine);

    await runTurn(executor, task);

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: task.agentSessionId, trigger: "turn_end" }),
      "persistent decision skipped",
    );
    expect(runtime.scheduleService.deleteCacheKeepaliveSchedules).not.toHaveBeenCalled();
    expect(runtime.scheduleService.scheduleCacheKeepalive).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not clear or record a keepalive reservation when the engine turn errors", async () => {
    const task = makeTask();
    task.interventionQueue.push({
      text: "cache keepalive",
      user: "Soulstream Scheduler",
      purpose: "cache_keepalive",
    });
    const runtime = makeRuntime(task, []);
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const engine: EnginePort = {
      ...makeEngine([]),
      async *execute(): AsyncIterable<SSEEventPayload> {
        throw new Error("engine failure");
      },
    };
    const executor = taskExecutor(task, runtime, () => engine);

    await runTurn(executor, task);

    expect(task.status).toBe("error");
    expect(runtime.scheduleService.deleteCacheKeepaliveSchedules).not.toHaveBeenCalled();
    expect(runtime.scheduleService.scheduleCacheKeepalive).not.toHaveBeenCalled();
    expect(runtime.persistenceDouble.enqueueEvent.mock.calls.some(
      (call) => (call[1] as Record<string, unknown>).kind === "persistent_decision",
    )).toBe(false);
  });

  it("classifies Antigravity quota events as a limit_hit task termination", async () => {
    const task = makeTask();
    const runtime = makeRuntime(task, []);
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const executor = taskExecutor(task, runtime, () => antigravityQuotaEngine());

    await runTurn(executor, task);

    expect(task.terminationReason).toBe("limit_hit");
  });

  it.each([
    ["claude_accounts_need_relogin", "auth_required"],
    ["claude_account_unavailable", "error_aborted"],
  ])(
    "aborts for %s without a decision, fallback or resume", async (error_code, expectedReason) => {
    const task = makeTask();
    const runtime = makeRuntime(task, []);
    const rollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const engine = makeClaudeEngine(async function* () {
      yield { type: "error", error_code, message: "Account error", fatal: true,
        timestamp: Date.now() / 1000 } as SSEEventPayload;
      throw new Error("Account error");
    }, { workspaceDir: "/tmp/claude-default" });
    await runTurn(taskExecutor(task, runtime, () => engine), task);
    expect(task.terminationReason).toBe(expectedReason);
    expect(runtime.persistenceDouble.enqueueEvent.mock.calls.some(
      call => (call[1] as Record<string, unknown>).kind === "persistent_decision",
    )).toBe(false);
    expect(rollover).not.toHaveBeenCalled();
    expect(runtime.scheduleService.scheduleResumeAfterLimit).not.toHaveBeenCalled();
  });

  it("switches a Claude pool-only rate-limit error to Argon and schedules its resume", async () => {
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
    const runtime = makeRuntime(task, []);
    rememberProviderUsageObservation("claude", {
      ...makeUsage(),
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
        earliest_available_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    rememberProviderUsageObservation("antigravity", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const requestRollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const engine: EnginePort = makeClaudeEngine(async function* () {
      yield {
        type: "error",
        error_code: "claude_rate_limit_stop_failure",
        message: "Claude account pool exhausted",
        fatal: true,
        timestamp: Date.now() / 1_000,
      } as SSEEventPayload;
      throw new Error("Claude account pool exhausted");
    }, { workspaceDir: "/tmp/claude-default" });
    const executor = taskExecutor(task, runtime, () => engine);

    await runTurn(executor, task);

    expect(task.terminationReason).toBe("limit_hit");
    expect(requestRollover).toHaveBeenCalledWith(task.agentSessionId, {
      modelPreset: "gemini-4-argon",
      reasoningEffort: "high",
      reason: "auto:limit_hit.switch",
    });
    expect(runtime.scheduleService.scheduleResumeAfterLimit).toHaveBeenCalledOnce();
  });

  it("rechecks an interrupted auto-arrival rollover when the next intervention arrives", async () => {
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
    task.persistentGeneration = {
      number: 1,
      pending: {
        number: 2,
        reason: "auto:arrival.cold.over_ratio",
        requestedAt: new Date(Date.now() - 60_000).toISOString(),
        targetModelPreset: "claude-sigma",
        targetReasoningEffort: "high",
        applyingFrom: "native-old",
        previousModelPreset: "claude-sigma",
        previousBackend: "claude",
      },
    };
    task.interventionQueue.push({ text: "continue", user: "Alice" });
    const runtime = makeRuntime(task, []);
    rememberProviderUsageObservation("claude", {
      ...makeUsage(),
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
        earliest_available_at: new Date(Date.now() + 3_600_000).toISOString(),
      },
    });
    rememberProviderUsageObservation("antigravity", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const requestRollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const executor = taskExecutor(
      task,
      runtime,
      () => makeEngine([
        { type: "session", session_id: "native-old" } as SSEEventPayload,
        firstCallComplete(1_000, 0),
      ]),
      makeContextBuilder(),
      { setModelSelection: vi.fn(async () => undefined) },
    );

    await runTurn(executor, task);

    expect(requestRollover).toHaveBeenCalledWith(task.agentSessionId, {
      modelPreset: "gemini-4-argon",
      reasoningEffort: "high",
      reason: "auto:arrival.current_exhausted",
    });
  });

  it.each([
    { label: "successful replay", persistent: true, outcome: "success" },
    { label: "second writer lock", persistent: true, outcome: "retry_lock" },
    { label: "rollover request fails", persistent: true, outcome: "request_failure" },
    { label: "runtime follow-up leaves rollover pending", persistent: true, outcome: "pending" },
    { label: "ordinary session", persistent: false, outcome: "ordinary" },
    { label: "missing conversation", persistent: true, outcome: "success", agy: true },
    { label: "missing again", persistent: true, outcome: "retry_lock", agy: true },
    { label: "ordinary missing conversation", persistent: false, outcome: "success", agy: true },
    { label: "ordinary missing again", persistent: false, outcome: "retry_lock", agy: true },
  ])("settles a failed delivery: $label", async ({ persistent, outcome, agy }) => {
    const backendId = agy ? "antigravity" : "codex";
    const message = agy ? 'conversation "native-old" not found'
      : "Another Codex process or app currently has this thread open and holds its writer lock.";
    const task = makeTask();
    task.persistent = persistent;
    task.modelPreset = agy ? "gemini-4-argon" : "codex-6.1-quebec";
    task.modelPresetBackend = backendId;
    if (agy) task.metadata = [{ type: "antigravity_default_conversation", value: task.codexThreadId }];
    const input: InterventionMessage = {
      text: "original input",
      user: "Alice",
      callerInfo: { source: "browser", display_name: "Alice" },
      attachmentPaths: ["/tmp/replay.png"],
      deliveryId: "a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1",
      deliveryIntent: outcome === "pending" ? "runtime_followup" : "human_live_steer",
    };
    task.interventionQueue.push(input);
    const delivery = makeDeliveryRecorder();
    const runtime = makeRuntime(task, []);
    const rollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    if (outcome === "request_failure") rollover.mockRejectedValueOnce(new Error("metadata unavailable"));
    const fail = async function* () {
      yield {
        type: "error", fatal: true, message,
        error_code: agy ? "antigravity_conversation_missing" : "codex_active_writer",
      } as SSEEventPayload;
      throw new Error(message);
    };
    const execute = vi.fn<EnginePort["execute"]>(fail);
    if (outcome === "success") {
      execute.mockImplementationOnce(fail).mockImplementationOnce(async function* () {
        yield { type: "session", session_id: "native-new" } as SSEEventPayload;
        yield { type: "assistant_message", content: "replayed", timestamp: 1 } as SSEEventPayload;
        yield firstCallComplete(1_000, 0);
      });
    }
    const replayExecutor = taskExecutor(task, runtime, () => makeCodexEngine(execute, { backendId }),
      makeContextBuilder(), { setModelSelection: vi.fn(async () => undefined) }, undefined, delivery);
    const resume = vi.fn(async (resuming: Task) => {
      expect(resuming.interventionQueue).toEqual([input]);
      expect(delivery.recordAdmissionFailure).not.toHaveBeenCalled();
      await runTurn(replayExecutor, resuming);
    });
    const executor = taskExecutor(task, runtime, () => makeCodexEngine(execute, { backendId }),
      undefined, undefined, resume, delivery);
    await runTurn(executor, task);

    await resume.mock.results[0]?.value;
    expect(rollover).toHaveBeenCalledTimes(persistent ? 1 : 0);
    if (agy && persistent) expect(rollover).toHaveBeenCalledWith(task.agentSessionId,
      expect.objectContaining({ reason: "auto:antigravity_conversation_missing" }));
    expect(task.interventionQueue).toEqual([]);

    const replayed = outcome === "success" || outcome === "retry_lock" || outcome === "pending";
    expect(resume).toHaveBeenCalledTimes(replayed ? 1 : 0);
    expect(execute).toHaveBeenCalledTimes(replayed ? 2 : 1);

    if (outcome === "success" || outcome === "retry_lock") {
      const retry = execute.mock.calls[1]?.[0];
      expect(retry?.prompt).toContain(input.text);
      expect(retry?.prompt).toContain("<persistent_checkpoint>");
      expect(retry?.imageAttachmentPaths).toContain("/tmp/replay.png");
      expect(retry).not.toHaveProperty("resumeSessionId");
    }
    if (outcome === "pending") {
      expect(execute.mock.calls[1]?.[0]?.resumeSessionId).toBe("native-old");
      expect(task.activeGenerationRollover).toBeUndefined();
      expect(task.persistentGeneration?.pending?.reason).toBe("auto:codex_active_writer");
    }

    if (outcome === "success") {
      expect(task.persistentGeneration).toMatchObject({ number: 2, backendSessionId: "native-new" });
      expect(task.status).toBe("completed");
      expect(delivery.recordConsumed).toHaveBeenCalledExactlyOnceWith(input, task, expect.any(String));
      expect(delivery.recordAdmissionFailure).not.toHaveBeenCalled();
    } else {
      expect(task.status).toBe("error");
      expect(task.error).toContain(message);
      expect(delivery.recordConsumed).not.toHaveBeenCalled();
      expect(delivery.recordAdmissionFailure).toHaveBeenCalledExactlyOnceWith(input, expect.any(String));
    }
  });

  it("switches models while leaving a refused webhook with the delivery queue", async () => {
    const task = makeTask();
    const runtime = makeRuntime(task, []);
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const notice: InterventionMessage = {
      text: "webhook notice", user: "", source: "external",
      callerInfo: { source: "external", transport: "webhook" },
      deliveryId: "refused-webhook", deliveryIntent: "human_live_steer",
    };
    task.interventionQueue.push(notice);
    const delivery = makeDeliveryRecorder({ deferWebhookBeforeTurn: vi.fn().mockResolvedValue(true) });
    const executor = taskExecutor(task, runtime, () => makeClaudeEngine(async function* () {
      yield {
        type: "error", error_code: "claude_rate_limit_stop_failure",
        message: "Claude account refused the input", fatal: true, account_input_not_sent: true,
        timestamp: 1,
      } as SSEEventPayload;
      throw new Error("Claude account refused the input");
    }, { workspaceDir: "/tmp/claude-default" }), undefined, undefined, undefined, delivery);

    await runTurn(executor, task);

    expect(task.persistentGeneration?.pending?.targetModelPreset).toBe("codex-6.1-quebec");
    expect(delivery.deferWebhookBeforeTurn).toHaveBeenCalledExactlyOnceWith(
      notice, "Claude account refused the input", "before_model",
    );
    expect(delivery.recordConsumed).not.toHaveBeenCalled();
    expect(runtime.scheduleService.scheduleResumeAfterLimit).not.toHaveBeenCalled();
  });

  it.each(["switch", "wait", "unknown reset", "schedule failure", "rollover failure", "login"] as const)("preserves the mixed-turn outcome on %s", async (outcome) => {
    const task = makeTask();
    if (outcome === "wait" || outcome === "unknown reset") {
      task.metadata = [{ type: "persistent_settings", value: {
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" }, fallback_models: [],
      } }];
    }
    const runtime = makeRuntime(task, []);
    const schedule = makeResumeScheduleRuntime(runtime.persistenceDouble.persistence);
    if (outcome === "schedule failure") {
      runtime.scheduleService.scheduleResumeAfterLimit.mockRejectedValueOnce(new Error("schedule unavailable"));
    } else if (outcome === "rollover failure") {
      vi.spyOn(runtime.persistentSessions, "requestGenerationRollover").mockRejectedValueOnce(new Error("rollover unavailable"));
    } else {
      runtime.scheduleService.scheduleResumeAfterLimit.mockImplementation((...args) => schedule.service.scheduleResumeAfterLimit(...args));
    }
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const human: InterventionMessage = {
      text: "user request", user: "Alice", source: "user_message", callerInfo: { source: "browser" },
      deliveryId: "human-1", deliveryIntent: "human_live_steer",
    };
    const notice: InterventionMessage = {
      text: "webhook notice: " + "x".repeat(96 * 1024), user: "", source: "external",
      callerInfo: { source: "external", transport: "webhook", display_name: "GitHub" },
      deliveryId: "hook-1", deliveryIntent: "human_live_steer",
    };
    task.interventionQueue.push(human, notice);
    const delivery = makeDeliveryRecorder({ deferWebhookBeforeTurn: vi.fn().mockResolvedValue(true) });
    const resetAt = new Date(Date.now() + 3_600_000).toISOString();
    const prompts: string[] = [];
    const executor = taskExecutor(task, runtime, () => makeClaudeEngine(async function* ({ prompt }) {
      prompts.push(prompt);
      if (prompts.length > 1) {
        yield { type: "session", session_id: "native-old" } as SSEEventPayload;
        yield firstCallComplete(1_000, 0);
        return;
      }
      yield {
        type: "error", error_code: outcome === "login" ? "claude_accounts_need_relogin" : "claude_rate_limit_stop_failure",
        message: "refused", fatal: true, account_input_not_sent: true, timestamp: 1,
        ...(outcome === "wait" ? { resets_at: resetAt } : {}),
      } as SSEEventPayload;
      throw new Error("refused");
    }, { workspaceDir: "/tmp/claude-default" }), undefined, undefined, undefined, delivery);

    await runTurn(executor, task);

    if (outcome === "login") {
      expect(delivery.recordAdmissionFailure).toHaveBeenCalledExactlyOnceWith(human, expect.any(String));
      expect(delivery.deferWebhookBeforeTurn).toHaveBeenCalledExactlyOnceWith(notice, "refused", "before_model");
      expect(runtime.scheduleService.scheduleResumeAfterLimit).not.toHaveBeenCalled();
      expect(runtime.persistenceDouble.enqueueTerminalTransitionAndWaitForApplication)
        .toHaveBeenCalledWith(task.agentSessionId, expect.objectContaining({
          termination_reason: "auth_required",
        }), expect.anything(), expect.anything());
      const [, ended] = runtime.persistenceDouble.enqueueTerminalTransitionAndWaitForApplication.mock.calls.at(-1)!;
      expect(ended).not.toHaveProperty("waiting_for_webhook_retry");
    } else {
      expect(runtime.scheduleService.scheduleResumeAfterLimit)
        .toHaveBeenCalledTimes(outcome === "unknown reset" || outcome === "rollover failure" ? 0 : 1);
      if (outcome === "wait") {
        expect(runtime.scheduleService.scheduleResumeAfterLimit.mock.calls[0]?.[2]).toEqual(new Date(resetAt));
      }
      expect(delivery.recordConsumed.mock.calls.map(([message]) => message))
        .toEqual([human]);
      expect(delivery.deferWebhookBeforeTurn).toHaveBeenCalledExactlyOnceWith(notice, "refused", "before_model");
      if (outcome === "switch") {
        expect(task.persistentGeneration?.pending?.targetModelPreset).toBe("codex-6.1-quebec");
        const addIntervention = vi.fn(async (..._args: unknown[]) => ({ autoResumed: true }));
        const dispatcher = new ScheduleDispatcher(
          { nodeId: "owner-node", startedAt: new Date(0) }, schedule.service,
          { getTask: vi.fn(() => undefined), addIntervention } as never, vi.fn(), logger,
        );
        await dispatcher.runOnce(new Date(Date.now() + 1_000));
        expect(addIntervention).toHaveBeenCalledOnce();
        const switched = taskExecutor(task, runtime, () => makeCodexEngine(async function* ({ prompt }) {
          prompts.push(prompt);
          yield { type: "session", session_id: "native-next" } as SSEEventPayload;
          yield firstCallComplete(1_000, 0);
        }, { backendId: "codex" }), makeContextBuilder(),
        { setModelSelection: vi.fn(async () => undefined) }, undefined, delivery);
        prepareTaskForAutoResume(task, addIntervention.mock.calls[0]![0] as InterventionMessage, "initializing");
        await runTurn(switched, task);
        expect(prompts[1]).not.toContain(notice.text);
        expect(delivery.recordConsumed.mock.calls.map(([message]) => message.deliveryId).filter(Boolean))
          .toEqual([human.deliveryId]);
        const [retry] = delivery.deferWebhookBeforeTurn.mock.calls[0]!;
        prepareTaskForAutoResume(task, retry, "initializing");
        await runTurn(switched, task);
        expect(prompts.slice(1).filter(prompt => prompt.includes(notice.text))).toHaveLength(1);
        expect(delivery.recordConsumed.mock.calls.filter(([message]) => message.deliveryId === notice.deliveryId))
          .toHaveLength(1);
      }
      if (outcome === "wait") {
        const checkpointGeneration = task.persistentGeneration?.number;
        prepareTaskForAutoResume(task, { text: schedule.getSchedule()!.prompt, user: "Scheduler" }, "initializing");
        await runTurn(executor, task);
        expect(task.persistentGeneration?.number).toBe(checkpointGeneration);
        expect(prompts[1]).not.toContain(notice.text);
        expect(delivery.recordConsumed.mock.calls.map(([message]) => message.deliveryId).filter(Boolean))
          .toEqual([human.deliveryId]);

        // Exercise what the next ledger dispatch hands to the executor.
        const [retry] = delivery.deferWebhookBeforeTurn.mock.calls[0]!;
        prepareTaskForAutoResume(task, retry, "initializing");
        await runTurn(executor, task);
        expect(prompts.slice(1).filter(prompt => prompt.includes(notice.text))).toHaveLength(1);
        expect(delivery.recordConsumed.mock.calls.map(([message]) => message.deliveryId).filter(Boolean))
          .toEqual([human.deliveryId, notice.deliveryId]);
      }
    }
  });

  it("switches persistent limit_hit to the other provider and schedules the same terminal immediately", async () => {
    const task = makeTask();
    const resetAt = "2026-10-06T13:00:00.000Z";
    const runtime = makeRuntime(task, []);
    const resumeScheduleRuntime = makeResumeScheduleRuntime(runtime.persistenceDouble.persistence);
    runtime.scheduleService.scheduleResumeAfterLimit.mockImplementation((...args) =>
      resumeScheduleRuntime.service.scheduleResumeAfterLimit(...args),
    );
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const requestRollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const executor = taskExecutor(task, runtime, () => limitHitEngine(resetAt));
    const startedAt = Date.now();

    await runTurn(executor, task);

    const decision = runtime.persistenceDouble.enqueueEvent.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .find((event) => event.kind === "persistent_decision" && event.trigger === "limit_hit");
    expect(task.terminationReason).toBe("limit_hit");
    expect(requestRollover).toHaveBeenCalledWith(task.agentSessionId, {
      modelPreset: "codex-6.1-quebec",
      reasoningEffort: "high",
      reason: "auto:limit_hit.switch",
    });
    expect(task.persistentGeneration?.pending?.targetModelPreset).toBe("codex-6.1-quebec");
    expect(runtime.scheduleService.scheduleResumeAfterLimit).toHaveBeenCalledWith(
      task.agentSessionId,
      task.terminalEventId,
      new Date((decision?.inputs_snapshot as Record<string, unknown>).now as string),
      expect.any(Date),
      "사용 가능한 대체 모델로 이전 지시와 미완료 작업을 이어서 진행해주세요.",
    );
    expect((runtime.scheduleService.scheduleResumeAfterLimit.mock.calls[0]?.[2] as Date).getTime())
      .toBeGreaterThanOrEqual(startedAt);
    expect(decision).toMatchObject({
      type: "debug",
      trigger: "limit_hit",
      action: "new_generation",
      target_preset: "codex-6.1-quebec",
      rule: "limit_hit.switch",
      inputs_snapshot: expect.objectContaining({ limit_reset_at: resetAt }),
    });
    expect(runtime.providerUsage.fetchUsage).toHaveBeenCalledTimes(2);

    const decisionNow = new Date((decision?.inputs_snapshot as Record<string, unknown>).now as string);
    const schedule = resumeScheduleRuntime.getSchedule();
    expect(schedule).toMatchObject({
      scheduleId: `resume-after-limit:${task.agentSessionId}:${task.terminalEventId}:0`,
      sourceTool: "ResumeAfterLimit",
      toolUseId: `ResumeAfterLimit:${task.terminalEventId}`,
      runOnceAt: decisionNow.toISOString(),
      nextRunAt: decisionNow.toISOString(),
    });

    const addIntervention = vi.fn(async () => ({ autoResumed: true }));
    const scheduleDispatcher = new ScheduleDispatcher(
      { nodeId: "owner-node", startedAt: new Date(0) },
      resumeScheduleRuntime.service,
      {
        getTask: vi.fn(() => undefined),
        addIntervention,
      } as never,
      vi.fn(),
      logger,
    );
    const dispatchedAt = new Date(decisionNow.getTime() + 1_000);
    await scheduleDispatcher.runOnce(dispatchedAt);

    expect(resumeScheduleRuntime.db.decideResumeDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleId: `resume-after-limit:${task.agentSessionId}:${task.terminalEventId}:0`,
        toolUseId: `ResumeAfterLimit:${task.terminalEventId}`,
      }),
      false,
    );
    expect(addIntervention).toHaveBeenCalledWith(expect.objectContaining({
      agentSessionId: task.agentSessionId,
      text: "[Scheduled wakeup]\n\n사용 가능한 대체 모델로 이전 지시와 미완료 작업을 이어서 진행해주세요.",
    }), expect.any(Function));
    expect(resumeScheduleRuntime.db.finishScheduleDispatch).toHaveBeenCalledWith(expect.objectContaining({
      scheduleId: `resume-after-limit:${task.agentSessionId}:${task.terminalEventId}:0`,
      claimToken: "resume-claim",
      recurring: false,
      nextRunAt: null,
      firedAt: dispatchedAt,
    }));
    expect(resumeScheduleRuntime.getSchedule()).toMatchObject({
      status: "completed",
      nextRunAt: null,
      lastFiredAt: dispatchedAt.toISOString(),
    });
  });

  it("waits until the event reset and preserves nonpersistent limit behavior", async () => {
    const task = makeTask();
    const resetAt = new Date(Date.now() + 60_000).toISOString();
    const depleted = makeUsage("168h");
    depleted.shortUsedPercent = 95;
    const runtime = makeRuntime(task, []);
    const resumeScheduleRuntime = makeResumeScheduleRuntime(runtime.persistenceDouble.persistence);
    runtime.scheduleService.scheduleResumeAfterLimit.mockImplementation((...args) =>
      resumeScheduleRuntime.service.scheduleResumeAfterLimit(...args),
    );
    rememberProviderUsageObservation("claude", makeUsage());
    rememberProviderUsageObservation("codex", depleted);
    const requestRollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const executor = taskExecutor(task, runtime, () => limitHitEngine(resetAt));

    await runTurn(executor, task);

    expect(requestRollover).not.toHaveBeenCalled();
    expect(runtime.scheduleService.scheduleResumeAfterLimit).toHaveBeenCalledWith(
      task.agentSessionId,
      task.terminalEventId,
      new Date(resetAt),
      expect.any(Date),
    );
    expect(runtime.scheduleService.scheduleResumeAfterLimit.mock.calls[0]).toHaveLength(4);
    expect((runtime.scheduleService.scheduleResumeAfterLimit.mock.calls[0]?.[2] as Date).getTime())
      .toBeGreaterThan(Date.now());
    expect(resumeScheduleRuntime.getSchedule()).toMatchObject({
      prompt: "리밋 해제 시각이 지났습니다. 이전 지시와 미완료 작업을 이어서 진행해주세요.",
      runOnceAt: resetAt,
      nextRunAt: resetAt,
    });
    expect(runtime.persistenceDouble.enqueueEvent.mock.calls
      .map((call) => call[1] as Record<string, unknown>)).toContainEqual(
        expect.objectContaining({ trigger: "limit_hit", action: "wait_until", rule: "limit_hit.wait" }),
      );

    const nonpersistent = makeTask();
    nonpersistent.persistent = false;
    const nonpersistentRuntime = makeRuntime(nonpersistent, []);
    const nonpersistentExecutor = taskExecutor(
      nonpersistent,
      nonpersistentRuntime,
      () => limitHitEngine(resetAt),
    );
    const nonpersistentExecution = nonpersistentExecutor.startNewExecution(nonpersistent, agent);
    await nonpersistentExecution;
    await nonpersistent.executionPromise;

    expect(nonpersistentRuntime.providerUsage.fetchUsage).not.toHaveBeenCalled();
    expect(nonpersistentRuntime.scheduleService.scheduleResumeAfterLimit).not.toHaveBeenCalled();
    expect(nonpersistentRuntime.persistenceDouble.enqueueEvent.mock.calls
      .some((call) => (call[1] as Record<string, unknown>).kind === "persistent_decision"))
      .toBe(false);
  });
});

function antigravityQuotaEngine(): EnginePort {
  return makeCodexEngine(async function* () {
    const mapper = new AntigravityEventMapper("quota-turn");
    mapper.accept({ event: "result", result: {
      status: "ERROR",
      error: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 54h42m58s.",
    } });
    for (const event of mapper.terminal({ code: 1, signal: null }, false)) yield event;
    throw new Error("quota exhausted");
  }, { backendId: "antigravity", workspaceDir: "/tmp/antigravity" });
}

function limitHitEngine(resetAt: string): EnginePort {
  return makeCodexEngine(async function* () {
    yield { type: "credential_alert", status: "rejected", timestamp: Date.now() / 1_000 } as SSEEventPayload;
    yield {
      type: "error",
      message: "quota exhausted",
      error_code: "codex_usage_limit_exceeded",
      rate_limit_type: "five_hour",
      resets_at: resetAt,
      fatal: true,
      timestamp: Date.now() / 1_000,
    } as SSEEventPayload;
    throw new Error("quota exhausted");
  });
}

function makeResumeScheduleRuntime(persistence: ReturnType<typeof makeEventPersistenceTestDouble>["persistence"]) {
  let schedule: SoulstreamSchedule | null = null;
  const db = {
    createScheduleIfAbsent: vi.fn(async (input: ScheduleCreateInput) => {
      if (schedule) return null;
      schedule = {
        scheduleId: input.scheduleId,
        sessionId: input.sessionId,
        kind: input.kind,
        status: "active",
        prompt: input.prompt,
        sourceTool: input.sourceTool,
        toolUseId: input.toolUseId ?? null,
        cronExpression: input.cronExpression ?? null,
        runOnceAt: input.runOnceAt?.toISOString() ?? null,
        timezone: input.timezone ?? "UTC",
        recurring: input.recurring,
        nextRunAt: input.nextRunAt.toISOString(),
        lastFiredAt: null,
        firedCount: 0,
        dispatchFailureCount: 0,
        lastError: null,
        claimToken: null,
        claimedUntil: null,
        createdAt: input.createdAt?.toISOString() ?? new Date().toISOString(),
        updatedAt: input.createdAt?.toISOString() ?? new Date().toISOString(),
      };
      return schedule;
    }),
    touchNodeHeartbeat: vi.fn(async () => undefined),
    repairExpiredClaims: vi.fn(async () => []),
    restoreOrphanSchedulesForLiveNodes: vi.fn(async () => []),
    markOrphanDueSchedules: vi.fn(async () => []),
    claimDueSchedules: vi.fn(async ({ now }: { now: Date }) =>
      schedule && Date.parse(schedule.nextRunAt ?? "") <= now.getTime()
        ? [{ schedule, claimToken: "resume-claim" }]
        : []),
    consumeClaimedSchedule: vi.fn(async () => {
      if (!schedule) return null;
      schedule = { ...schedule, status: "firing" };
      return schedule;
    }),
    confirmScheduleStillFiring: vi.fn(async () => schedule),
    hasContinuousLimitWindow: vi.fn(async (
      candidate: SoulstreamSchedule,
      currentTerminalEventId: number,
    ) => candidate.toolUseId === `ResumeAfterLimit:${currentTerminalEventId}`),
    decideResumeDispatch: vi.fn(async (_candidate: SoulstreamSchedule, localTaskBusy: boolean) =>
      localTaskBusy
        ? { decision: "defer" as const, reason: "local_task_busy" }
        : { decision: "fire" as const, reason: null }),
    finishScheduleDispatch: vi.fn(async ({ firedAt }: { firedAt: Date }) => {
      if (!schedule) return null;
      schedule = { ...schedule, status: "completed", nextRunAt: null, lastFiredAt: firedAt.toISOString() };
      return schedule;
    }),
  };
  const service = new SoulstreamScheduleService(
    db as never,
    { emitEventEnvelope: vi.fn(async () => undefined) } as never,
    persistence,
    logger,
  );
  return { db, service, getSchedule: () => schedule };
}

describe("TaskExecutor ranked persistent fallback target", () => {
  beforeEach(() => resetProviderUsageObservationMemo());

  it("uses the selected second fallback's reasoning effort", async () => {
    const task = makeTask();
    task.claudeContextUsage = { usedTokens: 1_000, maxTokens: 200_000 };
    task.metadata = [{
      type: "persistent_settings",
      value: {
        default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
        fallback_models: [
          { model_preset: "gemini-4-argon", reasoning_effort: "high" },
          { model_preset: "codex-6.1-quebec", reasoning_effort: "medium" },
        ],
      },
    }];
    task.interventionQueue.push({ text: "continue", user: "Alice" });
    const now = Date.now();
    const runtime = makeRuntime(task, [completedRow(task, now - 60_000)]);
    const claudeUsage = makeUsage();
    claudeUsage.shortUsedPercent = 95;
    const antigravityUsage = makeUsage();
    antigravityUsage.shortUsedPercent = 95;
    rememberProviderUsageObservation("claude", claudeUsage);
    rememberProviderUsageObservation("antigravity", antigravityUsage);
    rememberProviderUsageObservation("codex", makeUsage("168h"));
    const requestRollover = vi.spyOn(runtime.persistentSessions, "requestGenerationRollover");
    const executor = taskExecutor(
      task,
      runtime,
      () => makeEngine([
        { type: "session", session_id: "native-codex" } as SSEEventPayload,
        firstCallComplete(1_000, 0),
      ]),
      makeContextBuilder(),
      { setModelSelection: vi.fn(async () => undefined) },
    );

    await runTurn(executor, task);

    expect(requestRollover).toHaveBeenCalledWith(task.agentSessionId, {
      modelPreset: "codex-6.1-quebec",
      reasoningEffort: "medium",
      reason: "auto:arrival.current_exhausted",
    });
  });
});
