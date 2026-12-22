
import { describe, expect, it, vi } from "vitest";

import { parsePersistentSettingsPatch, readStoredPersistentSettings } from "@soulstream/wire-schema/persistent-session-settings";
import { sampleModelCatalogStore } from "../helpers/model_catalog.js";
import type { EventPersistence } from "../../src/db/event_persistence.js";
import { ModelCatalog } from "../../src/model_catalog.js";
import { UnknownModelPresetError } from "@soulstream/model-catalog";
import type { Task } from "../../src/task/task_models.js";
import { PersistentSessionControl } from "../../src/task/persistent_session_control.js";
import { EventAcknowledgementTimeoutError } from "../../src/upstream/event_outbox_pump_protocol.js";

const firstCall = {
  generation: 1,
  inputTokens: 246708,
  cachedInputTokens: 245563,
  modelPreset: "claude-preset",
  model: "claude-opus-4-6",
  measuredAt: "2026-10-05T09:00:00.000Z",
};

function makeRolloverControl(
  task: Task,
  options: {
    persistent?: EventPersistence;
    presets?: Record<string, Record<string, unknown>>;
    nodeId?: string;
    modelCatalog?: Pick<ModelCatalog, "resolve" | "snapshot">;
    readStoredTask?: (sessionId: string) => Promise<Task | null>;
  } = {},
) {
  const persistedEntries: Array<Record<string, unknown>> = [];
  const enqueueMetadataEffect = vi.fn(async (_sessionId: string, entry: Record<string, unknown>) => {
    persistedEntries.push(entry);
    return 42;
  });
  const presets = options.presets ?? {
    "claude-preset": {
      id: "claude-preset",
      model: "claude-opus-4-6",
      backend: "claude",
      env: {},
      supported_efforts: ["low", "medium", "high"],
      default_effort: "medium",
    },
    "codex-preset": {
      id: "codex-preset",
      model: "gpt-5-codex",
      backend: "codex",
      env: {},
      supported_efforts: ["low", "medium", "high"],
      default_effort: "medium",
    },
    "antigravity-preset": {
      id: "antigravity-preset",
      model: "gemini-3-pro-preview",
      backend: "antigravity",
      env: {},
      supported_efforts: ["low", "medium", "high"],
      default_effort: "high",
    },
    "opencode-preset": {
      id: "opencode-preset",
      model: "gpt-5",
      backend: "opencode",
      env: {},
      supported_efforts: ["low", "medium", "high"],
      default_effort: "medium",
    },
  };
  const snapshotPresets = [
    ...Object.values(presets),
    {
      id: "gemini-4-argon",
      model: "gemini-4-argon",
      backend: "antigravity",
      env: {},
      supported_efforts: ["low", "medium", "high"],
      default_effort: "high",
    },
  ];
  const modelCatalog = options.modelCatalog ?? {
    resolve: vi.fn((presetId: string) => {
      const preset = presets[presetId];
      if (!preset) throw new UnknownModelPresetError(presetId);
      return preset;
    }),
    snapshot: vi.fn(() => ({
      presets: snapshotPresets,
      persistent_defaults: { fallback_models: [] },
    })),
  } as unknown as Pick<ModelCatalog, "resolve" | "snapshot">;
  const persistence = options.persistent ?? { enqueueMetadataEffect } as unknown as EventPersistence;
  const control = new PersistentSessionControl({
    nodeId: options.nodeId ?? "worker-current",
    getTask: vi.fn((sessionId) => sessionId === task.agentSessionId ? task : undefined),
    loadEvictedTask: vi.fn(),
    readStoredTask: options.readStoredTask,
    rememberTask: vi.fn(),
    persistence,
    modelCatalog,
    resolveCurrentBackend: (candidate) => candidate.modelPresetBackend
      ?? (candidate.modelPreset ? modelCatalog.resolve(candidate.modelPreset).backend : undefined),
  });
  return { control, enqueueMetadataEffect, persistedEntries, modelCatalog };
}

function makeRolloverTask(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "session-generation",
    sessionType: "claude",
    status: "running",
    persistent: true,
    metadata: [{ type: "persistent_session", value: { enabled: true } }],
    modelPreset: "claude-preset",
    modelPresetBackend: "claude",
    model: "claude-opus-4-6",
    reasoningEffort: "medium",
    codexThreadId: "native-current",
    persistentGeneration: { number: 1, firstCall },
    ...overrides,
  } as Task;
}

describe("PersistentSessionControl", () => {
  it("durably replaces the marker before updating the in-memory Task", async () => {
    const task = {
      agentSessionId: "session-persistent",
      prompt: "persistent session",
      status: "running",
      createdAt: new Date("2026-11-14T00:00:00.000Z"),
      lastEventId: 0,
      lastReadEventId: 0,
      sessionType: "claude",
      metadata: [
        { type: "other_metadata", value: { retained: true } },
        { type: "persistent_session", value: { enabled: false, updated_at: "old" } },
      ],
      interventionQueue: [],
    } as Task;
    const enqueueMetadataEffect = vi.fn().mockResolvedValue(42);
    const control = new PersistentSessionControl({
      getTask: vi.fn((sessionId) => sessionId === task.agentSessionId ? task : undefined),
      loadEvictedTask: vi.fn(),
      rememberTask: vi.fn(),
      persistence: { enqueueMetadataEffect } as unknown as EventPersistence,
    });

    await expect(control.setSessionPersistent(task.agentSessionId, true)).resolves.toEqual({
      sessionId: task.agentSessionId,
      persistent: true,
      generation: 1,
    });

    expect(enqueueMetadataEffect).toHaveBeenCalledWith(
      task.agentSessionId,
      expect.objectContaining({
        type: "persistent_session",
        value: expect.objectContaining({
          enabled: true,
          updated_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
        }),
      }),
      { replaceExistingType: "persistent_session", waitForAck: true },
    );
    expect(task.metadata).toHaveLength(2);
    expect(task.metadata?.filter((entry) => entry.type === "persistent_session")).toHaveLength(1);
    expect(task.persistent).toBe(true);

    await control.setSessionPersistent(task.agentSessionId, false);
    expect(task.persistent).toBe(false);
    expect(task.metadata?.filter((entry) => entry.type === "persistent_session")).toHaveLength(1);
  });

  it("records a pending generation and keeps the last first-call measurement", async () => {
    const task = makeRolloverTask();
    const { control, enqueueMetadataEffect, persistedEntries } = makeRolloverControl(task);

    await expect(control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "codex-preset",
      reasoningEffort: "high",
      reason: "manual",
    })).resolves.toMatchObject({
      sessionId: task.agentSessionId,
      generation: 1,
      pendingGeneration: 2,
      sessionStatus: "running",
      applies: "next_execution_start",
    });

    expect(enqueueMetadataEffect).toHaveBeenCalledWith(
      task.agentSessionId,
      expect.objectContaining({
        type: "persistent_generation",
        value: expect.objectContaining({
          number: 1,
          first_call: {
            generation: 1,
            input_tokens: 246708,
            cached_input_tokens: 245563,
            model_preset: "claude-preset",
            model: "claude-opus-4-6",
            measured_at: "2026-10-05T09:00:00.000Z",
          },
          pending: expect.objectContaining({
            number: 2,
            reason: "manual",
            target_model_preset: "codex-preset",
            target_reasoning_effort: "high",
          }),
        }),
      }),
      { replaceExistingType: "persistent_generation", waitForAck: true },
    );
    expect(persistedEntries).toHaveLength(1);
    expect(task.persistentGeneration).toMatchObject({
      number: 1,
      firstCall,
      pending: {
        number: 2,
        targetModelPreset: "codex-preset",
        targetReasoningEffort: "high",
      },
    });
    expect(task.metadata?.some((entry) => entry.type === "persistent_session")).toBe(true);
  });

  it("overwrites a queued target with the newest request", async () => {
    const task = makeRolloverTask({
      persistentGeneration: {
        number: 3,
        firstCall,
        pending: {
          number: 4,
          reason: "old request",
          requestedAt: "2026-10-04T09:00:00.000Z",
          targetModelPreset: "claude-preset",
          targetReasoningEffort: "low",
        },
      },
    } as Partial<Task>);
    const { control } = makeRolloverControl(task);

    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "codex-preset",
      reasoningEffort: "high",
      reason: "replacement request",
    });

    expect(task.persistentGeneration).toMatchObject({
      number: 3,
      firstCall,
      pending: {
        number: 4,
        reason: "replacement request",
        targetModelPreset: "codex-preset",
        targetReasoningEffort: "high",
      },
    });
  });

  it("keeps reset options when a later automatic request replaces the target", async () => {
    const task = makeRolloverTask();
    const { control } = makeRolloverControl(task);

    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "codex-preset",
      reason: "manual reset",
      resetContext: true,
    });
    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "claude-preset",
      reason: "arrival threshold",
    });

    expect(task.persistentGeneration?.pending).toMatchObject({
      reason: "arrival threshold",
      targetModelPreset: "claude-preset",
      resetContext: true,
      keepInstructions: true,
    });
  });

  it("keeps reset options when reset is requested after an automatic request", async () => {
    const task = makeRolloverTask();
    const { control } = makeRolloverControl(task);

    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "claude-preset",
      reason: "arrival threshold",
    });
    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "codex-preset",
      reason: "manual reset",
      resetContext: true,
    });

    expect(task.persistentGeneration?.pending).toMatchObject({
      reason: "manual reset",
      targetModelPreset: "codex-preset",
      resetContext: true,
      keepInstructions: true,
    });
  });

  it("keeps keep_instructions=false when a later automatic request replaces the target", async () => {
    const task = makeRolloverTask();
    const { control } = makeRolloverControl(task);

    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "codex-preset",
      reason: "manual reset",
      resetContext: true,
      keepInstructions: false,
    });
    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "claude-preset",
      reason: "arrival threshold",
    });

    expect(task.persistentGeneration?.pending).toMatchObject({
      reason: "arrival threshold",
      targetModelPreset: "claude-preset",
      resetContext: true,
      keepInstructions: false,
    });
  });

  it("rejects keep_instructions=false without reset_context before persisting", async () => {
    const task = makeRolloverTask();
    const { control, enqueueMetadataEffect } = makeRolloverControl(task);

    await expect(control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "codex-preset",
      reason: "manual",
      keepInstructions: false,
    })).rejects.toThrow(/keep.*instructions.*reset/i);

    expect(enqueueMetadataEffect).not.toHaveBeenCalled();
  });

  it("preserves applying_from while replacing an in-flight target", async () => {
    const task = makeRolloverTask({
      persistentGeneration: {
        number: 3,
        firstCall,
        pending: {
          number: 4,
          reason: "old request",
          requestedAt: "2026-10-04T09:00:00.000Z",
          targetModelPreset: "claude-preset",
          targetReasoningEffort: "low",
          applyingFrom: "native-current",
          previousModelPreset: "codex-source",
          previousBackend: "codex",
        },
      },
    } as Partial<Task>);
    const { control, persistedEntries } = makeRolloverControl(task);

    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "codex-preset",
      reasoningEffort: "high",
      reason: "replacement request",
    });

    expect(task.persistentGeneration?.pending).toMatchObject({
      number: 4,
      targetModelPreset: "codex-preset",
      targetReasoningEffort: "high",
      applyingFrom: "native-current",
      previousModelPreset: "codex-source",
      previousBackend: "codex",
    });
    expect(task.persistentGeneration?.pending?.requestedAt)
      .not.toBe("2026-10-04T09:00:00.000Z");
    expect(persistedEntries[0]?.value).toMatchObject({
      pending: {
        applying_from: "native-current",
        previous_model_preset: "codex-source",
        previous_backend: "codex",
      },
    });
  });

  it.each([
    ["current", "claude-preset", "opencode"],
    ["target", "opencode-preset", "claude"],
  ] as const)("rejects an unsupported %s backend before writing metadata", async (_where, targetPreset, currentBackend) => {
    const task = makeRolloverTask({ modelPresetBackend: currentBackend as never });
    const { control, enqueueMetadataEffect } = makeRolloverControl(task);

    await expect(control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: targetPreset,
      reason: "manual",
    })).rejects.toThrow();
    expect(enqueueMetadataEffect).not.toHaveBeenCalled();
  });

  it.each([
    ["current", "codex-preset", "antigravity"],
    ["target", "antigravity-preset", "claude"],
  ] as const)("accepts Antigravity as the %s generation backend", async (_where, targetPreset, currentBackend) => {
    const task = makeRolloverTask({ modelPresetBackend: currentBackend as never });
    const { control, enqueueMetadataEffect } = makeRolloverControl(task);

    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: targetPreset,
      reason: "automatic fallback",
    });

    expect(enqueueMetadataEffect).toHaveBeenCalledOnce();
    expect(task.persistentGeneration?.pending).toMatchObject({
      targetModelPreset: targetPreset,
    });
  });
});

describe("PersistentSessionControl.applySettings", () => {
  it.each([true, false])("reconciles the stored marker after timeout (applied: %s)", async (applied) => {
    const task = makeRolloverTask({ persistent: false, metadata: [] });
    const appended: Record<string, unknown>[] = [];
    let stored = makeRolloverTask({ persistent: false, metadata: [] });
    const timeout = new EventAcknowledgementTimeoutError(42, 30_000);
    const enqueueMetadataEffect = vi.fn(async (_id: string, entry: Record<string, unknown>) => {
      appended.push(entry);
      if (entry.type === "persistent_session") throw timeout;
      return 42;
    });
    const { control } = makeRolloverControl(task, {
      persistent: { enqueueMetadataEffect } as unknown as EventPersistence,
      readStoredTask: async () => stored,
    });

    await expect(control.applySettings(task.agentSessionId, { enabled: true })).rejects.toBe(timeout);
    expect(appended.map((entry) => entry.type)).toEqual(["persistent_settings", "persistent_session"]);
    expect(task.persistent).toBe(false);
    expect(task.metadata).not.toContainEqual(appended[1]);
    const retry = () => control.applySettings(task.agentSessionId, { settings: { show_character: false } });
    await expect(retry()).rejects.toMatchObject({ code: "NOT_PERSISTENT" });
    if (applied) {
      stored = makeRolloverTask({ persistent: true, metadata: [appended[1]!] });
      await expect(retry()).resolves.toMatchObject({ persistent: true });
      expect(task.metadata).toContainEqual(appended[1]);
      expect(appended.at(-1)?.type).toBe("persistent_settings");
    } else {
      await expect(retry()).rejects.toMatchObject({ code: "NOT_PERSISTENT" });
      expect(appended).toHaveLength(2);
      expect(task.metadata).not.toContainEqual(appended[1]);
    }
    expect(task.persistent).toBe(applied);
  });

  it("leaves the marker unchanged when appending fails", async () => {
    const task = makeRolloverTask({ persistent: false, metadata: [] });
    const failure = new Error("append failed");
    const enqueueMetadataEffect = vi.fn(async (_id: string, entry: Record<string, unknown>) => {
      if (entry.type === "persistent_session") throw failure;
      return 42;
    });
    const { control } = makeRolloverControl(task, { persistent: { enqueueMetadataEffect } as unknown as EventPersistence });

    await expect(control.applySettings(task.agentSessionId, { enabled: true })).rejects.toBe(failure);
    expect(task.persistent).toBe(false);
    expect(task.metadata?.some((entry) => entry.type === "persistent_session")).toBe(false);
  });

  it("retains durable settings metadata after an acknowledgement timeout", async () => {
    const task = makeRolloverTask();
    const timeout = new EventAcknowledgementTimeoutError(42, 30_000);
    const enqueueMetadataEffect = vi.fn().mockRejectedValue(timeout);
    const { control } = makeRolloverControl(task, { persistent: { enqueueMetadataEffect } as unknown as EventPersistence });

    await expect(control.applySettings(task.agentSessionId, { settings: { show_character: false } })).rejects.toBe(timeout);
    expect(readStoredPersistentSettings(task.metadata, [])?.show_character).toBe(false);
  });

  it("retains durable generation metadata after an acknowledgement timeout", async () => {
    const task = makeRolloverTask();
    const timeout = new EventAcknowledgementTimeoutError(42, 30_000);
    const enqueueMetadataEffect = vi.fn().mockRejectedValue(timeout);
    const { control } = makeRolloverControl(task, { persistent: { enqueueMetadataEffect } as unknown as EventPersistence });

    await expect(control.requestGenerationRollover(task.agentSessionId, { modelPreset: "codex-preset", reason: "manual" }))
      .rejects.toBe(timeout);
    expect(task.persistentGeneration?.pending?.targetModelPreset).toBe("codex-preset");
    expect(task.metadata?.some((entry) => entry.type === "persistent_generation")).toBe(true);
  });

  it("lists an instruction saved before its acknowledgement timed out", async () => {
    const task = makeRolloverTask();
    const appended: Record<string, unknown>[] = [];
    const timeout = new EventAcknowledgementTimeoutError(42, 30_000);
    const enqueueMetadataEffect = vi.fn(async (_id: string, entry: Record<string, unknown>) => {
      appended.push(entry);
      throw timeout;
    });
    const { control } = makeRolloverControl(task, { persistent: { enqueueMetadataEffect } as unknown as EventPersistence });

    await expect(control.applyPersistentInstructions(task.agentSessionId, {
      origin: "agent", ops: [{ op: "add", text: "Keep replies concise." }],
    })).rejects.toBe(timeout);
    expect(appended[0]?.type).toBe("persistent_instructions");
    expect(await control.listPersistentInstructions(task.agentSessionId))
      .toEqual([expect.objectContaining({ text: "Keep replies concise." })]);
  });

  it("statically validates and stores a remote default when the worker catalog lacks it", async () => {
    const task = makeRolloverTask();
    const { control, enqueueMetadataEffect, modelCatalog } = makeRolloverControl(task);
    const remoteSelection = {
      model_preset: "gemini-4-argon",
      reasoning_effort: "high",
      node_id: "worker-remote",
    };

    await expect(control.applySettings(task.agentSessionId, {
      settings: { default_model: remoteSelection },
    })).resolves.toMatchObject({ modelChange: "next_execution_start" });

    expect(task.modelPreset).toBe("claude-preset");
    expect(task.persistentGeneration?.pending).toBeUndefined();
    expect(enqueueMetadataEffect.mock.calls.map(([, entry]) => entry.type)).toEqual(["persistent_settings"]);
    expect(readStoredPersistentSettings(task.metadata, [])?.default_model).toEqual(remoteSelection);
    expect(modelCatalog.resolve).toHaveBeenCalledWith("gemini-4-argon");
  });

  it("validates a remote default from the unfiltered catalogue when a group filter hides it", async () => {
    const task = makeRolloverTask();
    const catalog = new ModelCatalog(
      sampleModelCatalogStore(),
      { enabledGroups: [] },
    );
    expect(() => catalog.resolve("preset-e")).toThrow("Unknown model preset: preset-e");

    const { control, enqueueMetadataEffect } = makeRolloverControl(task, { modelCatalog: catalog });
    const remoteSelection = {
      model_preset: "preset-e",
      reasoning_effort: null,
      node_id: "worker-remote",
    };

    await expect(control.applySettings(task.agentSessionId, {
      settings: { default_model: remoteSelection },
    })).resolves.toMatchObject({ modelChange: "next_execution_start" });

    expect(task.modelPreset).toBe("claude-preset");
    expect(enqueueMetadataEffect.mock.calls.map(([, entry]) => entry.type)).toEqual(["persistent_settings"]);
    expect(readStoredPersistentSettings(task.metadata, [])?.default_model).toEqual(remoteSelection);
  });

  const sonnet = { model_preset: "codex-preset", reasoning_effort: "high" };

  it("reads canonical usage modes before legacy booleans without mutating metadata", () => {
    const cases = [
      [{ show_turn_usage: true }, "collapsed", true],
      [{ show_turn_usage: false }, "hidden", false],
      [{}, "collapsed", true],
      [{ turn_usage_mode: "expanded", show_turn_usage: false }, "expanded", true],
    ] as const;

    for (const [value, turnUsageMode, showTurnUsage] of cases) {
      const metadata = [{ type: "persistent_settings", value }];
      const before = structuredClone(metadata);

      expect(readStoredPersistentSettings(metadata, [])).toMatchObject({
        turn_usage_mode: turnUsageMode,
        show_turn_usage: showTurnUsage,
      });
      expect(metadata).toEqual(before);
    }
  });

  it("parses the canonical usage mode enum while retaining legacy boolean patches", () => {
    expect(parsePersistentSettingsPatch({ turn_usage_mode: "expanded", show_turn_usage: false })).toEqual({
      ok: true,
      value: { turn_usage_mode: "expanded", show_turn_usage: false },
    });
    expect(parsePersistentSettingsPatch({ turn_usage_mode: "full" })).toMatchObject({ ok: false });
  });

  it("returns the real generation number when the marker is switched", async () => {
    const task = makeRolloverTask({ persistentGeneration: { number: 4, firstCall } } as Partial<Task>);
    const { control } = makeRolloverControl(task);

    await expect(control.setSessionPersistent(task.agentSessionId, false)).resolves.toEqual({
      sessionId: task.agentSessionId,
      persistent: false,
      generation: 4,
    });
  });

  it("does not report success before the settings ACK, then requests the model change", async () => {
    const task = makeRolloverTask();
    let release!: (eventId: number) => void;
    const settingsAck = new Promise<number>((resolve) => { release = resolve; });
    const enqueueMetadataEffect = vi.fn()
      .mockReturnValueOnce(settingsAck)
      .mockResolvedValue(43);
    const { control } = makeRolloverControl(task, {
      persistent: { enqueueMetadataEffect } as unknown as EventPersistence,
    });

    let settled = false;
    const saving = control.applySettings(task.agentSessionId, {
      settings: {
        default_model: sonnet,
        show_character: false,
        show_turn_usage: false,
        animate_character: false,
      },
    }).then((result) => { settled = true; return result; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    expect(enqueueMetadataEffect).toHaveBeenCalledTimes(1);
    expect(enqueueMetadataEffect).toHaveBeenCalledWith(
      task.agentSessionId,
      {
        type: "persistent_settings",
        value: {
          default_model: sonnet,
          fallback_models: [],
          show_generation_separator: true,
          show_character: false,
          show_jev_candidates: false,
          turn_usage_mode: "hidden",
          show_turn_usage: false,
          animate_character: false,
          show_work_details: false,
        },
      },
      { replaceExistingType: "persistent_settings", waitForAck: true },
    );

    release(42);
    await expect(saving).resolves.toEqual({
      sessionId: task.agentSessionId,
      persistent: true,
      modelChange: "next_execution_start",
    });
    expect(enqueueMetadataEffect).toHaveBeenLastCalledWith(
      task.agentSessionId,
      expect.objectContaining({ type: "persistent_generation" }),
      { replaceExistingType: "persistent_generation", waitForAck: true },
    );
    expect(task.persistentGeneration?.pending).toMatchObject({
      reason: "settings",
      targetModelPreset: "codex-preset",
      targetReasoningEffort: "high",
    });
  });

  it("does not request a second change for the same pending target or the running model", async () => {
    const task = makeRolloverTask();
    const { control, enqueueMetadataEffect } = makeRolloverControl(task);
    const input = { settings: { default_model: sonnet } };

    await control.applySettings(task.agentSessionId, input);
    enqueueMetadataEffect.mockClear();

    await expect(control.applySettings(task.agentSessionId, input)).resolves.toMatchObject({ modelChange: "none" });
    await expect(control.applySettings(task.agentSessionId, {
      settings: { default_model: { model_preset: "claude-preset", reasoning_effort: "medium" } },
    })).resolves.toMatchObject({ modelChange: "none" });
    // The running model needs no change; the save only withdraws the queued one.
    expect(enqueueMetadataEffect.mock.calls.map(([, entry]) => entry.type))
      .toEqual(["persistent_settings", "persistent_settings", "persistent_generation"]);
    expect(task.persistentGeneration?.pending).toBeUndefined();

    await expect(control.applySettings(task.agentSessionId, {
      settings: { default_model: { model_preset: "codex-preset", reasoning_effort: "low" } },
    })).resolves.toMatchObject({ modelChange: "next_execution_start" });
    expect(task.persistentGeneration?.pending).toMatchObject({ targetReasoningEffort: "low" });
  });

  it("runs the running effort again when a save returns to it before the queued effort starts", async () => {
    const task = makeRolloverTask();
    const { control, persistedEntries } = makeRolloverControl(task);
    const save = (reasoning_effort: string) => control.applySettings(task.agentSessionId, {
      settings: { default_model: { model_preset: "claude-preset", reasoning_effort } },
    });

    await expect(save("high")).resolves.toMatchObject({ modelChange: "next_execution_start" });
    expect(task.persistentGeneration?.pending).toMatchObject({ reason: "settings", targetReasoningEffort: "high" });
    await expect(save("medium")).resolves.toMatchObject({ modelChange: "none" });

    expect(task.persistentGeneration).toEqual({ number: 1, firstCall });
    expect(persistedEntries.at(-1)).toMatchObject({ type: "persistent_generation" });
    expect((persistedEntries.at(-1)!.value as Record<string, unknown>).pending).toBeNull();
  });

  it("keeps a queued reset on the running model and leaves automatic changes alone", async () => {
    const reset = makeRolloverTask();
    const resetControl = makeRolloverControl(reset).control;
    await resetControl.requestGenerationRollover(reset.agentSessionId, {
      modelPreset: "claude-preset", reason: "manual reset", resetContext: true, keepInstructions: false,
    });
    await resetControl.applySettings(reset.agentSessionId, { settings: { default_model: sonnet } });
    await resetControl.applySettings(reset.agentSessionId, {
      settings: { default_model: { model_preset: "claude-preset", reasoning_effort: "medium" } },
    });
    expect(reset.persistentGeneration?.pending).toMatchObject({
      targetModelPreset: "claude-preset", targetReasoningEffort: "medium", resetContext: true, keepInstructions: false,
    });

    const automatic = makeRolloverTask();
    const automaticControl = makeRolloverControl(automatic).control;
    await automaticControl.requestGenerationRollover(automatic.agentSessionId, {
      modelPreset: "codex-preset", reason: "auto:limit_hit",
    });
    await automaticControl.applySettings(automatic.agentSessionId, {
      settings: { default_model: { model_preset: "claude-preset", reasoning_effort: "medium" } },
    });
    expect(automatic.persistentGeneration?.pending).toMatchObject({ reason: "auto:limit_hit", targetModelPreset: "codex-preset" });
  });

  const remoteModel = { model_preset: "antigravity-preset", reasoning_effort: "high", node_id: "worker-remote" };

  it("drops a queued settings change when a later save targets another node", async () => {
    const task = makeRolloverTask();
    const { control, persistedEntries } = makeRolloverControl(task);
    await control.applySettings(task.agentSessionId, { settings: { default_model: sonnet } });
    expect(task.persistentGeneration?.pending).toMatchObject({ reason: "settings", targetModelPreset: "codex-preset" });

    await expect(control.applySettings(task.agentSessionId, { settings: { default_model: remoteModel } }))
      .resolves.toMatchObject({ modelChange: "next_execution_start" });

    expect(task.persistentGeneration).toEqual({ number: 1, firstCall });
    expect((persistedEntries.at(-1)!.value as Record<string, unknown>).pending).toBeNull();
  });

  it("keeps only the queued reset, on the running model, when a later save targets another node", async () => {
    const task = makeRolloverTask();
    const { control } = makeRolloverControl(task);
    await control.requestGenerationRollover(task.agentSessionId, {
      modelPreset: "claude-preset", reason: "manual reset", resetContext: true, keepInstructions: false,
    });
    await control.applySettings(task.agentSessionId, { settings: { default_model: sonnet } });
    expect(task.persistentGeneration?.pending).toMatchObject({
      reason: "settings", targetModelPreset: "codex-preset", resetContext: true,
    });

    await expect(control.applySettings(task.agentSessionId, { settings: { default_model: remoteModel } }))
      .resolves.toMatchObject({ modelChange: "next_execution_start" });

    expect(task.persistentGeneration?.pending).toMatchObject({
      targetModelPreset: "claude-preset", targetReasoningEffort: "medium", resetContext: true, keepInstructions: false,
    });
    expect(task.persistentGeneration?.pending).not.toHaveProperty("targetNodeId");
  });

  it("keeps saved false toggles when a later partial save touches other keys", async () => {
    const task = makeRolloverTask();
    const { control, persistedEntries } = makeRolloverControl(task);

    await control.applySettings(task.agentSessionId, { settings: { show_jev_candidates: true } });
    await control.applySettings(task.agentSessionId, { settings: { show_work_details: true } });
    await control.applySettings(task.agentSessionId, { settings: { show_turn_usage: false, animate_character: false } });
    await control.applySettings(task.agentSessionId, { settings: { show_character: false } });

    const saved = persistedEntries.filter((entry) => entry.type === "persistent_settings").at(-1)?.value;
    expect(saved).toMatchObject({
      show_jev_candidates: true,
      show_work_details: true,
      show_character: false,
      show_turn_usage: false,
      animate_character: false,
      show_generation_separator: true,
      default_model: { model_preset: "claude-preset", reasoning_effort: "medium" },
    });
  });

  it("keeps notify_node_connected=false when a later save touches another setting", async () => {
    const task = makeRolloverTask();
    const { control, persistedEntries } = makeRolloverControl(task);

    await control.applySettings(task.agentSessionId, { settings: { notify_node_connected: false } });
    await control.applySettings(task.agentSessionId, { settings: { show_character: false } });

    const saved = persistedEntries.filter((entry) => entry.type === "persistent_settings").at(-1)?.value;
    expect(saved).toMatchObject({ notify_node_connected: false, show_character: false });
  });

  it("does not store notify_node_connected unless a patch carries it", async () => {
    const task = makeRolloverTask();
    const { control, persistedEntries } = makeRolloverControl(task);
    const savedSettings = () =>
      persistedEntries.filter((entry) => entry.type === "persistent_settings").at(-1)?.value as Record<string, unknown>;

    await control.applySettings(task.agentSessionId, {
      settings: { default_model: { model_preset: "claude-preset", reasoning_effort: "medium" } },
    });
    expect(savedSettings()).not.toHaveProperty("notify_node_connected");

    await control.applySettings(task.agentSessionId, { settings: { show_character: false } });
    expect(savedSettings()).not.toHaveProperty("notify_node_connected");

    await control.applySettings(task.agentSessionId, { settings: { notify_node_connected: false } });
    expect(savedSettings()).toMatchObject({ notify_node_connected: false });
  });

  it("stores the three usage modes, prioritizes mode over the legacy boolean, and preserves instructions", async () => {
    const persistentInstructions = {
      type: "persistent_instructions",
      value: [{
        id: "instruction-1",
        text: "keep this instruction",
        source_turns: ["turn-1"],
        source_event_ids: [4],
        created_at: "2026-10-08T00:00:00.000Z",
        updated_at: "2026-10-08T00:00:00.000Z",
        status: "active",
        origin: "user",
      }],
    };
    const task = makeRolloverTask({
      metadata: [
        { type: "persistent_session", value: { enabled: true } },
        persistentInstructions,
      ],
    });
    const { control, persistedEntries } = makeRolloverControl(task);

    for (const turnUsageMode of ["collapsed", "expanded", "hidden"] as const) {
      await control.applySettings(task.agentSessionId, {
        settings: { turn_usage_mode: turnUsageMode, show_turn_usage: false },
      });
      const saved = persistedEntries.filter((entry) => entry.type === "persistent_settings").at(-1)?.value;
      expect(saved).toMatchObject({
        turn_usage_mode: turnUsageMode,
        show_turn_usage: turnUsageMode !== "hidden",
      });
    }

    await control.applySettings(task.agentSessionId, { settings: { show_turn_usage: true } });
    const legacyTrue = persistedEntries.filter((entry) => entry.type === "persistent_settings").at(-1)?.value;
    expect(legacyTrue).toMatchObject({ turn_usage_mode: "collapsed", show_turn_usage: true });

    await control.applySettings(task.agentSessionId, { settings: { show_character: false } });
    const partial = persistedEntries.filter((entry) => entry.type === "persistent_settings").at(-1)?.value;
    expect(partial).toMatchObject({ turn_usage_mode: "collapsed", show_turn_usage: true, show_character: false });
    expect(task.metadata).toEqual(expect.arrayContaining([persistentInstructions]));
  });

  it("only clears the marker when disabling and keeps settings", async () => {
    const task = makeRolloverTask();
    const { control, enqueueMetadataEffect } = makeRolloverControl(task);
    await control.applySettings(task.agentSessionId, { settings: { default_model: sonnet } });
    enqueueMetadataEffect.mockClear();

    await expect(control.applySettings(task.agentSessionId, { enabled: false })).resolves.toEqual({
      sessionId: task.agentSessionId,
      persistent: false,
      modelChange: "none",
    });
    expect(enqueueMetadataEffect).toHaveBeenCalledTimes(1);
    expect(enqueueMetadataEffect).toHaveBeenCalledWith(
      task.agentSessionId,
      expect.objectContaining({ type: "persistent_session", value: expect.objectContaining({ enabled: false }) }),
      { replaceExistingType: "persistent_session", waitForAck: true },
    );
    expect(task.metadata?.some((entry) => entry.type === "persistent_settings")).toBe(true);
  });
});
