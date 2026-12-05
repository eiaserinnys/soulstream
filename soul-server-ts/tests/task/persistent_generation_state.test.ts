import { describe, expect, it } from "vitest";

import {
  buildPersistentGenerationMetadataEntry,
  extractPersistentGeneration,
} from "../../src/task/task_metadata.js";
import { resolveGenerationState } from "../../src/task/persistent_generation_state.js";
import type { PersistentGenerationPending } from "../../src/task/task_models.js";

const firstCall = {
  generation: 1,
  inputTokens: 246708,
  cachedInputTokens: 245563,
  modelPreset: "claude-sigma",
  model: "claude-opus-4-6",
  measuredAt: "2026-10-05T09:00:00.000Z",
};

const applyingPending: PersistentGenerationPending = {
  number: 2,
  reason: "manual",
  requestedAt: "2026-10-05T09:00:00.000Z",
  targetModelPreset: "codex-balanced",
  targetReasoningEffort: "high",
  resetContext: false,
  keepInstructions: true,
  applyingFrom: "native-old",
  previousModelPreset: "codex-source",
  previousBackend: "codex",
};

const applyingState = {
  number: 1,
  backendSessionId: "native-old",
  startedAt: "2026-10-01T09:00:00.000Z",
  firstCall,
  pending: applyingPending,
};

describe("extractPersistentGeneration", () => {
  it("retains a collecting bootstrap through serialization and rollover reconciliation", () => {
    const bootstrap = {
      generation: 2, backendSessionId: null, modelPreset: "gemini-4-november",
      model: "gemini-4-november", contextReset: false, status: "collecting" as const,
      firstCall: null, firstTurnContextTokens: null, initInputTokens: null,
      initCachedTokens: null, initOutputTokens: null, initReasoningTokens: null,
      modelCallCount: null, growthTokens: null, growthSamples: null,
      startedAt: "2026-11-14T05:18:18Z", completedAt: null,
      sourceCompleteEventId: null, priceVersion: null,
    };
    const state = { ...applyingState, bootstrap };
    const restored = extractPersistentGeneration([buildPersistentGenerationMetadataEntry(state)]);
    expect(restored?.bootstrap).toEqual(bootstrap);
    expect(resolveGenerationState(restored, "native-new", {}).persistentGeneration.bootstrap)
      .toEqual(bootstrap);
  });
  it("restores the metadata entry and first-call usage", () => {
    expect(extractPersistentGeneration([{
      type: "persistent_generation",
      value: {
        number: 2,
        backend_session_id: "native-old",
        started_at: "2026-10-01T09:00:00.000Z",
        first_call: {
          generation: 1,
          input_tokens: 246708,
          cached_input_tokens: 245563,
          model_preset: "claude-sigma",
          model: "claude-opus-4-6",
          measured_at: "2026-10-05T09:00:00.000Z",
        },
        pending: null,
      },
    }])).toEqual({
      number: 2,
      backendSessionId: "native-old",
      startedAt: "2026-10-01T09:00:00.000Z",
      firstCall,
    });
  });

  it("drops first-call usage when either token count is invalid", () => {
    expect(extractPersistentGeneration([{
      type: "persistent_generation",
      value: {
        number: 2,
        first_call: {
          generation: 1,
          input_tokens: -1,
          cached_input_tokens: 0,
          model_preset: "claude-sigma",
          model: "claude-opus-4-6",
          measured_at: "2026-10-05T09:00:00.000Z",
        },
      },
    }])?.firstCall).toBeUndefined();
  });

  it("round-trips the previous model selection stored with an applying request", () => {
    const entry = buildPersistentGenerationMetadataEntry(applyingState);

    expect(entry).toMatchObject({
      type: "persistent_generation",
      value: {
        pending: {
          applying_from: "native-old",
          previous_model_preset: "codex-source",
          previous_backend: "codex",
        },
      },
    });
    expect(extractPersistentGeneration([entry])).toEqual(applyingState);
  });
});

describe("resolveGenerationState", () => {
  it("defaults a missing entry to generation one", () => {
    expect(resolveGenerationState(undefined, "native-current", {}).persistentGeneration)
      .toEqual({ number: 1 });
  });

  it("leaves a request pending before applying starts", () => {
    const state = {
      number: 1,
      firstCall,
      pending: { ...applyingState.pending, applyingFrom: undefined },
    };

    expect(resolveGenerationState(state, "native-old", {})).toEqual({
      persistentGeneration: state,
      activeGenerationRollover: undefined,
    });
  });

  it("restores the active rollover while the native session ID is still the predecessor", () => {
    expect(resolveGenerationState(applyingState, "native-old", {})).toEqual({
      persistentGeneration: applyingState,
      activeGenerationRollover: {
        number: 2,
        reason: "manual",
        requestedAt: "2026-10-05T09:00:00.000Z",
        fromBackendSessionId: "native-old",
        resetContext: false,
        keepInstructions: true,
        previousModelPreset: "codex-source",
        previousBackend: "codex",
      },
    });
  });

  it("restores reset flags on an applying generation", () => {
    const resetState = {
      ...applyingState,
      pending: {
        ...applyingState.pending,
        resetContext: true,
        keepInstructions: false,
      },
    };
    const persisted = buildPersistentGenerationMetadataEntry(resetState);

    expect(extractPersistentGeneration([persisted])).toEqual(resetState);
    expect(resolveGenerationState(resetState, "native-old", {}).activeGenerationRollover)
      .toMatchObject({ resetContext: true, keepInstructions: false });
  });

  it.each([
    { modelPreset: "claude-tango", reasoningEffort: "medium" as const },
    { modelPreset: "codex-balanced", reasoningEffort: "medium" as const },
  ])("preserves a changed target after completing the applying generation (%j)", (model) => {
    const resolved = resolveGenerationState(applyingState, "native-new", model);
    expect(resolved.persistentGeneration).toEqual({ number: 2, backendSessionId: "native-new", firstCall,
      pending: { number: 3, reason: "manual", requestedAt: applyingState.pending.requestedAt,
        targetModelPreset: "codex-balanced", targetReasoningEffort: "high",
        resetContext: false, keepInstructions: true } });
    expect(resolved.activeGenerationRollover).toBeUndefined();
  });

  it("treats a changed native session ID as completed and preserves the prior first call", () => {
    expect(resolveGenerationState(applyingState, "native-new", { modelPreset: "codex-balanced", reasoningEffort: "high" })).toEqual({
      persistentGeneration: {
        number: 2,
        backendSessionId: "native-new",
        firstCall,
      },
      activeGenerationRollover: undefined,
    });
  });
});
