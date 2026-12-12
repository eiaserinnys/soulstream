import { describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type {
  ModelCatalog,
} from "../../src/model_catalog.js";
import { UnknownModelPresetError, type ModelPreset } from "@soulstream/model-catalog";
import { resolveGenerationState } from "../../src/task/persistent_generation_state.js";
import {
  beginGenerationRolloverIfPending,
  commitStart,
  complete,
  persistUnavailablePresetFailure,
  publishStarted,
} from "../../src/task/persistent_generation_rollover.js";
import {
  buildPersistentGenerationMetadataEntry,
  extractPersistentGeneration,
} from "../../src/task/task_metadata.js";
import type { EventPersistence } from "../../src/db/event_persistence.js";
import type { PersistentCheckpointStats } from "../../src/context/persistent_checkpoint.js";
import type { Task } from "../../src/task/task_models.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

const agent: AgentProfile = {
  id: "agent-1",
  name: "Agent",
  backend: "claude",
  workspace_dir: "/tmp/agent",
};

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    agentSessionId: "session-1",
    prompt: "unused initial prompt",
    persistent: true,
    codexThreadId: "native-old",
    modelPreset: "claude-old",
    model: "claude-model-old",
    modelPresetBackend: "claude",
    modelPresetEnv: { CLAUDE_PROFILE: "old" },
    persistentGeneration: {
      number: 1,
      backendSessionId: "native-old",
      pending: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        targetModelPreset: "codex-new",
        targetReasoningEffort: "high",
      },
    },
    createdAt: new Date("2026-10-05T00:00:00.000Z"),
    interventionQueue: [{ text: "continue", user: "system" }],
    ...overrides,
  });
}

function makeCatalog() {
  return {
    resolve: vi.fn<ModelCatalog["resolve"]>((id: string): ModelPreset => {
      if (id === "codex-new") {
        return {
          id,
          label: "Codex New",
          backend: "codex" as const,
          model: "codex-model-new",
          env: { CODEX_PROFILE: "new" },
          supported_efforts: ["high" as const],
        };
      }
      if (id === "claude-new") {
        return {
          id,
          label: "Claude New",
          backend: "claude" as const,
          model: "claude-model-new",
          env: { CLAUDE_PROFILE: "new" },
          supported_efforts: ["high" as const],
        };
      }
      throw new UnknownModelPresetError(id);
    }),
  };
}

describe("beginGenerationRolloverIfPending", () => {
  it("updates an existing active rollover to the latest pending generation", () => {
    const task = makeTask({
      persistentGeneration: {
        number: 1,
        pending: {
          number: 3,
          reason: "auto:limit_hit.switch",
          requestedAt: "2026-10-06T00:00:00.000Z",
          targetModelPreset: "claude-new",
          targetReasoningEffort: "high",
          applyingFrom: "native-old",
        },
      },
      activeGenerationRollover: {
        number: 2,
        reason: "auto:arrival.cold.over_ratio",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
      },
    });

    const active = beginGenerationRolloverIfPending(task, agent, makeCatalog());

    expect(active).toMatchObject({ number: 3, reason: "auto:limit_hit.switch" });
  });

  it("applies a requested generation to a persistent session with queued input", () => {
    const task = makeTask();
    const catalog = makeCatalog();

    const rollover = beginGenerationRolloverIfPending(task, agent, catalog);

    expect(rollover).toMatchObject({
      number: 2,
      reason: "context limit",
      fromBackendSessionId: "native-old",
      requestedAt: "2026-10-05T00:00:00.000Z",
      previousModelPreset: "claude-old",
      previousBackend: "claude",
    });
    expect(task.modelPreset).toBe("codex-new");
    expect(task.model).toBe("codex-model-new");
    expect(task.modelPresetBackend).toBe("codex");
    expect(task.modelPresetEnv).toEqual({ CODEX_PROFILE: "new" });
    expect(task.reasoningEffort).toBe("high");
    expect(task.claudeContextUsage).toBeUndefined();
  });

  it.each([
    ["persistent marker off", { persistent: false }],
    ["queue empty", { interventionQueue: [] }],
    ["retained runner", { runnerRetainedForDetachedWork: true }],
    ["runtime follow-up is first", {
      interventionQueue: [{ text: "background result", user: "system", source: "claude_runtime_task_followup" }],
    }],
  ])("leaves a requested generation pending when %s", (_label, overrides) => {
    const task = makeTask(overrides);
    const catalog = makeCatalog();

    const rollover = beginGenerationRolloverIfPending(task, agent, catalog);

    expect(rollover).toBeUndefined();
    expect(task.persistentGeneration?.pending?.applyingFrom).toBeUndefined();
    expect(task.modelPreset).toBe("claude-old");
    expect(catalog.resolve).not.toHaveBeenCalled();
  });

  it("starts an applying cross-node handoff without a native backend session", () => {
    const task = makeTask({ codexThreadId: undefined });
    const rollover = beginGenerationRolloverIfPending(task, agent, makeCatalog());

    expect(rollover).toMatchObject({ fromBackendSessionId: "cross_node_handoff" });
    expect(task.persistentGeneration?.pending?.applyingFrom).toBe("cross_node_handoff");
    expect(task.modelPreset).toBe("codex-new");
    expect(task.reasoningEffort).toBe("high");
  });

  it("continues an applying generation despite a disabled marker and empty queue", () => {
    const task = makeTask({
      persistent: false,
      interventionQueue: [],
      persistentGeneration: {
        number: 1,
        pending: {
          number: 2,
          reason: "context limit",
          requestedAt: "2026-10-05T00:00:00.000Z",
          targetModelPreset: "codex-new",
          targetReasoningEffort: "high",
          applyingFrom: "native-old",
          previousModelPreset: "claude-old",
          previousBackend: "codex",
        },
      },
    });

    const rollover = beginGenerationRolloverIfPending(task, agent, makeCatalog());

    expect(rollover?.fromBackendSessionId).toBe("native-old");
    expect(rollover?.previousModelPreset).toBe("claude-old");
    expect(rollover?.previousBackend).toBe("codex");
    expect(task.modelPresetBackend).toBe("codex");
  });

  it("uses persisted previous preset and backend when hydrating an applying generation", async () => {
    const metadataEntry = buildPersistentGenerationMetadataEntry({
      number: 1,
      pending: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        targetModelPreset: "codex-new",
        targetReasoningEffort: "high",
        applyingFrom: "native-old",
        previousModelPreset: "codex-source",
        previousBackend: "codex",
      },
    });
    const hydrated = extractPersistentGeneration([metadataEntry])!;
    const resolved = resolveGenerationState(hydrated, "native-old", { modelPreset: "codex-new", reasoningEffort: "high" });
    const task = makeTask({
      modelPreset: "codex-new",
      model: "codex-model-new",
      modelPresetBackend: "codex",
      modelPresetEnv: { CODEX_PROFILE: "new" },
      persistentGeneration: hydrated,
      activeGenerationRollover: resolved.activeGenerationRollover,
    });
    beginGenerationRolloverIfPending(task, agent, makeCatalog());
    const enqueueEventAndWaitForSessionAck = vi.fn<EventPersistence["enqueueEventAndWaitForSessionAck"]>(async () => ({
      record: {} as never,
      eventId: 26,
    }));

    await publishStarted(task, {
      estimatedTokens: 321,
      chars: 987,
      sections: { state: 111, story: 222, summaries: 333, recent: 321 },
      summarizedThroughTurn: 4,
      recentFromEventId: 10,
      recentToEventId: 12,
    }, { enqueueEventAndWaitForSessionAck, enqueueMetadataEffect: vi.fn(async () => 25) } as unknown as EventPersistence);

    const event = enqueueEventAndWaitForSessionAck.mock.calls[0]?.[1] as unknown as
      Record<string, unknown>;
    expect(event).toMatchObject({
      previous: { model_preset: "codex-source", backend: "codex" },
      _dedupe_key: "generation_started:session-1:2:2026-10-05T00:00:00.000Z",
    });
  });

  it("reuses the same separator dedupe key after hydrating an applying generation", async () => {
    const task = makeTask({
      modelPreset: "codex-new",
      model: "codex-model-new",
      modelPresetBackend: "codex",
      persistentGeneration: {
        number: 1,
        pending: {
          number: 2,
          reason: "context limit",
          requestedAt: "2026-10-05T00:00:00.000Z",
          targetModelPreset: "codex-new",
          targetReasoningEffort: "high",
          applyingFrom: "native-old",
          previousModelPreset: "claude-old",
          previousBackend: "claude",
        },
      },
    });
    beginGenerationRolloverIfPending(task, agent, makeCatalog());
    const checkpoint: PersistentCheckpointStats = {
      estimatedTokens: 321,
      chars: 987,
      sections: { state: 111, story: 222, summaries: 333, recent: 321 },
      summarizedThroughTurn: 4,
      recentFromEventId: 10,
      recentToEventId: 12,
    };
    const enqueueMetadataEffect = vi.fn(async (
      _sessionId: string,
      _entry: Record<string, unknown>,
      _options: { semanticDedupeKey?: string },
    ) => 25);
    const enqueueEventAndWaitForSessionAck = vi.fn<EventPersistence["enqueueEventAndWaitForSessionAck"]>(async () => ({
      record: {} as never,
      eventId: 26,
    }));
    const setModelSelection = vi.fn(async (
      _sessionId: string,
      _fields: { modelPreset: string | null; model: string | null; reasoningEffort: string | null },
      _key: string,
    ) => undefined);

    await commitStart(
      task,
      { enqueueMetadataEffect } as unknown as EventPersistence,
      { setModelSelection },
    );
    await publishStarted(
      task,
      checkpoint,
      { enqueueEventAndWaitForSessionAck, enqueueMetadataEffect: vi.fn(async () => 25) } as unknown as EventPersistence,
    );
    await commitStart(
      task,
      { enqueueMetadataEffect } as unknown as EventPersistence,
      { setModelSelection },
    );
    await publishStarted(
      task,
      checkpoint,
      { enqueueEventAndWaitForSessionAck, enqueueMetadataEffect: vi.fn(async () => 25) } as unknown as EventPersistence,
    );

    const keys = enqueueEventAndWaitForSessionAck.mock.calls.map((call) => {
      const event = call[1] as unknown as Record<string, unknown>;
      return event._dedupe_key;
    });
    const applyingKeys = enqueueMetadataEffect.mock.calls.filter((call) => call[1].type === "persistent_generation").map((call) =>
      call[2]?.semanticDedupeKey,
    );
    const selectionKeys = setModelSelection.mock.calls.map((call) => call[2]);
    expect(task.activeGenerationRollover?.fromBackendSessionId).toBe("native-old");
    expect(keys).toEqual([
      "generation_started:session-1:2:2026-10-05T00:00:00.000Z",
      "generation_started:session-1:2:2026-10-05T00:00:00.000Z",
    ]);
    expect(applyingKeys).toEqual([
      "generation_applying:session-1:2:2026-10-05T00:00:00.000Z",
      "generation_applying:session-1:2:2026-10-05T00:00:00.000Z",
    ]);
    expect(selectionKeys).toEqual([
      "persistent_generation_model_selection:session-1:2:2026-10-05T00:00:00.000Z",
      "persistent_generation_model_selection:session-1:2:2026-10-05T00:00:00.000Z",
    ]);
    expect(setModelSelection).toHaveBeenCalledTimes(2);
  });

  it("uses a new request identity for the replacement preset and its separator", async () => {
    const task = makeTask();
    const catalog = makeCatalog();
    beginGenerationRolloverIfPending(task, agent, catalog);
    const checkpoint: PersistentCheckpointStats = {
      estimatedTokens: 321,
      chars: 987,
      sections: { state: 111, story: 222, summaries: 333, recent: 321 },
      summarizedThroughTurn: 4,
      recentFromEventId: 10,
      recentToEventId: 12,
    };
    const enqueueMetadataEffect = vi.fn(async (
      _sessionId: string,
      _entry: Record<string, unknown>,
      _options: { semanticDedupeKey?: string },
    ) => 25);
    const enqueueEventAndWaitForSessionAck = vi.fn<EventPersistence["enqueueEventAndWaitForSessionAck"]>(async () => ({
      record: {} as never,
      eventId: 26,
    }));
    const setModelSelection = vi.fn(async (
      _sessionId: string,
      _fields: { modelPreset: string | null; model: string | null; reasoningEffort: string | null },
      _key: string,
    ) => undefined);
    const persistence = { enqueueMetadataEffect } as unknown as EventPersistence;
    const eventPersistence = { enqueueEventAndWaitForSessionAck, enqueueMetadataEffect: vi.fn(async () => 25) } as unknown as EventPersistence;

    await commitStart(task, persistence, { setModelSelection });
    await publishStarted(task, checkpoint, eventPersistence);

    task.persistentGeneration!.pending = {
      ...task.persistentGeneration!.pending!,
      requestedAt: "2026-10-05T00:00:01.000Z",
      targetModelPreset: "claude-new",
      targetReasoningEffort: "high",
    };
    beginGenerationRolloverIfPending(task, agent, catalog);
    await commitStart(task, persistence, { setModelSelection });
    await publishStarted(task, checkpoint, eventPersistence);

    const selectionCalls = setModelSelection.mock.calls;
    const eventKeys = enqueueEventAndWaitForSessionAck.mock.calls.map((call) =>
      (call[1] as unknown as Record<string, unknown>)._dedupe_key,
    );
    expect(selectionCalls.map((call) => call[2])).toEqual([
      "persistent_generation_model_selection:session-1:2:2026-10-05T00:00:00.000Z",
      "persistent_generation_model_selection:session-1:2:2026-10-05T00:00:01.000Z",
    ]);
    expect(eventKeys).toEqual([
      "generation_started:session-1:2:2026-10-05T00:00:00.000Z",
      "generation_started:session-1:2:2026-10-05T00:00:01.000Z",
    ]);
    expect(selectionCalls[1]?.[1]).toMatchObject({
      modelPreset: "claude-new",
      model: "claude-model-new",
      reasoningEffort: "high",
    });
  });

  it("clears and records a target preset that disappeared after the request", async () => {
    const task = makeTask({
      persistentGeneration: {
        number: 1,
        pending: {
          number: 2,
          reason: "context limit",
          requestedAt: "2026-10-05T00:00:00.000Z",
          targetModelPreset: "removed-preset",
        },
      },
    });
    const warn = vi.fn();

    const rollover = beginGenerationRolloverIfPending(task, agent, makeCatalog(), { warn });

    expect(rollover).toBeUndefined();
    expect(task.modelPreset).toBe("claude-old");
    expect(task.persistentGeneration?.pending).toBeUndefined();
    expect(task.activeGenerationRollover).toBeUndefined();
    expect(task.metadata?.at(-1)?.value).toMatchObject({
      last_failure: {
        generation: 2,
        requested_at: "2026-10-05T00:00:00.000Z",
        target_model_preset: "removed-preset",
        reason: "target_model_preset_unavailable",
      },
    });
    expect(warn).toHaveBeenCalledOnce();

    const enqueueMetadataEffect = vi.fn(async () => 28);
    await persistUnavailablePresetFailure(
      task,
      { enqueueMetadataEffect } as unknown as EventPersistence,
    );
    expect(enqueueMetadataEffect).toHaveBeenCalledWith(
      "session-1",
      task.metadata?.at(-1),
      expect.objectContaining({
        replaceExistingType: "persistent_generation",
        waitForAck: true,
        semanticDedupeKey: "generation_failure:session-1:2:2026-10-05T00:00:00.000Z",
      }),
    );
    expect(task.pendingPersistentGenerationRolloverFailure).toBeUndefined();
    expect(task.lastEventId).toBe(28);
  });

  it("keeps an applying request pending when its target preset disappeared", () => {
    const task = makeTask({
      persistentGeneration: {
        number: 1,
        pending: {
          number: 2,
          reason: "context limit",
          requestedAt: "2026-10-05T00:00:00.000Z",
          targetModelPreset: "removed-preset",
          applyingFrom: "native-old",
          previousModelPreset: "claude-old",
          previousBackend: "claude",
        },
      },
    });
    const pendingBefore = structuredClone(task.persistentGeneration?.pending);
    const rolloverMetadata = buildPersistentGenerationMetadataEntry(task.persistentGeneration!);
    task.metadata = [rolloverMetadata];

    expect(() => beginGenerationRolloverIfPending(task, agent, makeCatalog()))
      .toThrow(/removed-preset.*request.*preset|request.*preset.*removed-preset/i);

    expect(task.persistentGeneration?.pending).toEqual(pendingBefore);
    expect(task.pendingPersistentGenerationRolloverFailure).toBeUndefined();
    expect(task.metadata).toEqual([rolloverMetadata]);
  });

  it("records applying metadata before the idempotent model selection update", async () => {
    const task = makeTask();
    beginGenerationRolloverIfPending(task, agent, makeCatalog());
    const calls: string[] = [];
    const persistence = {
      enqueueMetadataEffect: vi.fn(async (_id, entry) => {
        calls.push(entry.type === "model_backend" ? "backend" : "metadata");
        return 25;
      }),
    } as unknown as EventPersistence;
    const sessionMutations = {
      setModelSelection: vi.fn(async (_sessionId, _fields, key) => {
        calls.push(`selection:${key}`);
      }),
    };

    await commitStart(task, persistence, sessionMutations);

    expect(calls).toEqual([
      "metadata",
      "selection:persistent_generation_model_selection:session-1:2:2026-10-05T00:00:00.000Z",
      "backend",
    ]);
    expect(persistence.enqueueMetadataEffect).toHaveBeenCalledWith(
      task.agentSessionId, { type: "model_backend", value: { backend: "codex" } },
      expect.objectContaining({ replaceExistingType: "model_backend", waitForAck: true }),
    );
    expect(task.recordedModelBackend).toBe("codex");
    expect(task.metadata).toContainEqual({ type: "model_backend", value: { backend: "codex" } });
    expect(task.persistentGeneration?.pending?.applyingFrom).toBe("native-old");
    expect(task.metadata?.find((item) => item.type === "persistent_generation")).toMatchObject({
      type: "persistent_generation",
      value: {
        pending: {
          applying_from: "native-old",
          previous_model_preset: "claude-old",
          previous_backend: "claude",
        },
      },
    });
    expect(task.lastEventId).toBe(25);
  });

  it("publishes the generation separator with checkpoint statistics and stable dedupe", async () => {
    const task = makeTask();
    beginGenerationRolloverIfPending(task, agent, makeCatalog());
    const checkpoint: PersistentCheckpointStats = {
      estimatedTokens: 321,
      chars: 987,
      sections: { state: 111, story: 222, summaries: 333, recent: 321 },
      summarizedThroughTurn: 4,
      recentFromEventId: 10,
      recentToEventId: 12,
    };
    const enqueueEventAndWaitForSessionAck = vi.fn<EventPersistence["enqueueEventAndWaitForSessionAck"]>(async () => ({
      record: {} as never,
      eventId: 26,
    }));
    const persistence = { enqueueEventAndWaitForSessionAck, enqueueMetadataEffect: vi.fn(async () => 25) } as unknown as EventPersistence;

    await publishStarted(task, checkpoint, persistence);

    const event = enqueueEventAndWaitForSessionAck.mock.calls[0]?.[1] as unknown as
      Record<string, unknown>;
    expect(event).toMatchObject({
      type: "generation_started",
      generation: 2,
      previous: { model_preset: "claude-old", backend: "claude" },
      current: { model_preset: "codex-new", backend: "codex", model: "codex-model-new" },
      checkpoint: {
        estimated_tokens: 321,
        chars: 987,
        summarized_through_turn: 4,
        recent_from_event_id: 10,
        recent_to_event_id: 12,
      },
      _dedupe_key: "generation_started:session-1:2:2026-10-05T00:00:00.000Z",
    });
    expect((event.checkpoint as Record<string, unknown>).material_unavailable).toBeUndefined();
    expect(event.timestamp).toBeGreaterThan(Date.now() / 1000 - 5);
    expect(event.timestamp).toBeLessThan(Date.now() / 1000 + 1);
    expect(task.lastEventId).toBe(26);

    await publishStarted(task, { ...checkpoint, materialUnavailable: true }, persistence);
    const unavailableEvent = enqueueEventAndWaitForSessionAck.mock.calls[1]?.[1] as unknown as
      Record<string, unknown>;
    expect(unavailableEvent.checkpoint).toMatchObject({ material_unavailable: true });
  });

  it("marks a reset generation on the start event and its completed first-call sample", async () => {
    const task = makeTask({
      persistentGeneration: {
        number: 1,
        pending: {
          number: 2,
          reason: "context reset",
          requestedAt: "2026-10-05T00:00:00.000Z",
          targetModelPreset: "codex-new",
          resetContext: true,
          keepInstructions: false,
        },
      },
    });
    beginGenerationRolloverIfPending(task, agent, makeCatalog());
    const enqueueEventAndWaitForSessionAck = vi.fn<EventPersistence["enqueueEventAndWaitForSessionAck"]>(async () => ({
      record: {} as never,
      eventId: 26,
    }));
    await publishStarted(task, {
      estimatedTokens: 321,
      chars: 987,
      sections: { state: 111, story: 0, summaries: 0, recent: 0 },
      summarizedThroughTurn: null,
      recentFromEventId: null,
      recentToEventId: null,
    }, { enqueueEventAndWaitForSessionAck, enqueueMetadataEffect: vi.fn(async () => 25) } as unknown as EventPersistence);

    const started = enqueueEventAndWaitForSessionAck.mock.calls[0]?.[1] as unknown as
      Record<string, unknown>;
    expect(started).toMatchObject({
      type: "generation_started",
      generation: 2,
      context_reset: true,
    });

    task.codexThreadId = "native-new";
    task.activeGenerationRollover!.firstCall = {
      inputTokens: 5_000,
      cachedInputTokens: 2_000,
    };
    const enqueueMetadataEffect =
      vi.fn<EventPersistence["enqueueMetadataEffect"]>(async () => 27);
    await complete(task, { enqueueMetadataEffect } as unknown as EventPersistence);

    expect(task.persistentGeneration?.firstCall).toMatchObject({
      generation: 2,
      inputTokens: 5_000,
      cachedInputTokens: 2_000,
      contextReset: true,
    });
    expect(enqueueMetadataEffect.mock.calls[0]?.[1]).toMatchObject({
      value: {
        first_call: {
          generation: 2,
          input_tokens: 5_000,
          cached_input_tokens: 2_000,
          context_reset: true,
        },
      },
    });
  });

  it("records the new generation and measured first_call, preserving the previous measurement when absent", async () => {
    const task = makeTask();
    beginGenerationRolloverIfPending(task, agent, makeCatalog());
    task.codexThreadId = "native-new";
    task.activeGenerationRollover!.firstCall = {
      inputTokens: 246708,
      cachedInputTokens: 245563,
    };
    const enqueueMetadataEffect = vi.fn(async () => 27);
    const persistence = { enqueueMetadataEffect } as unknown as EventPersistence;

    expect(await complete(task, persistence)).toBe(true);
    expect(task.persistentGeneration).toMatchObject({
      number: 2,
      backendSessionId: "native-new",
      firstCall: {
        generation: 2,
        inputTokens: 246708,
        cachedInputTokens: 245563,
        modelPreset: "codex-new",
        model: "codex-model-new",
      },
    });
    expect(task.persistentGeneration?.pending).toBeUndefined();
    expect(task.activeGenerationRollover).toBeUndefined();

    const preserved = makeTask({
      persistentGeneration: {
        number: 1,
        firstCall: {
          generation: 1,
          inputTokens: 5,
          cachedInputTokens: 3,
          modelPreset: "claude-old",
          model: "claude-model-old",
          measuredAt: "2026-10-04T00:00:00.000Z",
        },
        pending: {
          number: 2,
          reason: "context limit",
          requestedAt: "2026-10-05T00:00:00.000Z",
          targetModelPreset: "codex-new",
        },
      },
    });
    beginGenerationRolloverIfPending(preserved, agent, makeCatalog());
    preserved.codexThreadId = "native-new";
    expect(await complete(preserved, persistence)).toBe(true);
    expect(preserved.persistentGeneration?.firstCall).toEqual({
      generation: 1,
      inputTokens: 5,
      cachedInputTokens: 3,
      modelPreset: "claude-old",
      model: "claude-model-old",
      measuredAt: "2026-10-04T00:00:00.000Z",
    });
  });
});

describe("resolveGenerationState cross-node handoff", () => {
  it("keeps an applying handoff active until the new backend thread starts", () => {
    const state = {
      number: 2,
      pending: {
        number: 3,
        reason: "auto:fallback",
        requestedAt: "2026-10-05T00:00:00.000Z",
        targetModelPreset: "codex-new",
        targetReasoningEffort: "high" as const,
        applyingFrom: "cross_node_handoff",
        previousBackend: "claude",
      },
    };

    expect(resolveGenerationState(state, null, { modelPreset: "codex-new", reasoningEffort: "high" }))
      .toMatchObject({
        persistentGeneration: state,
        activeGenerationRollover: {
          number: 3,
          fromBackendSessionId: "cross_node_handoff",
          previousBackend: "claude",
        },
      });
  });
});
