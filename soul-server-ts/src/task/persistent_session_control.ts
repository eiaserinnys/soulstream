import type { Logger } from "pino";
import {
  PERSISTENT_SETTINGS_DEFAULTS,
  buildPersistentSettingsMetadataEntry,
  readStoredPersistentSettings,
  type PersistentModelSelection,
  type PersistentSettingsToStore,
  type PersistentSettingsPatch,
  type StoredPersistentSettings,
} from "@soulstream/wire-schema/persistent-session-settings";
import { resolveModelPreset, UnknownModelPresetError } from "@soulstream/model-catalog";
import { SESSION_MODEL_FALLBACK_REASON } from "@soulstream/wire-schema/model-preset-fallbacks";
import { isRecord } from "@soulstream/wire-schema/json-record";

import type { EventPersistence } from "../db/event_persistence.js";
import type { ModelCatalog } from "../model_catalog.js";
import { isReasoningEffort, type ReasoningEffort } from "../engine/protocol.js";
import type { Task } from "./task_models.js";
import { savePersistentMetadata } from "./persistent_metadata_write.js";
import { EventAcknowledgementTimeoutError } from "../upstream/event_outbox_pump_protocol.js";
import {
  buildPersistentGenerationMetadataEntry,
  buildPersistentSessionMetadataEntry,
} from "./task_metadata.js";
import {
  UnsupportedReasoningEffortError,
  resolveReasoningEffortForCreate,
} from "./task_reasoning_effort.js";
import {
  PersistentSessionInstructionControl,
  type ApplyPersistentInstructionsInput,
} from "./persistent_session_instruction_control.js";

export interface PersistentSessionControlDeps {
  nodeId?: string;
  getTask(sessionId: string): Task | undefined;
  loadEvictedTask(sessionId: string): Promise<Task | null>;
  readStoredTask?(sessionId: string): Promise<Task | null>;
  rememberTask(task: Task): void;
  persistence?: EventPersistence;
  logger?: Pick<Logger, "warn">;
  modelCatalog?: Pick<ModelCatalog, "resolve" | "snapshot">;
  resolveCurrentBackend?(task: Task): string | undefined;
}

export interface SetSessionPersistentResult {
  sessionId: string;
  persistent: boolean;
  generation: number;
}

export interface RequestGenerationRolloverResult {
  sessionId: string;
  generation: number;
  pendingGeneration: number;
  sessionStatus: Task["status"];
  applies: "next_execution_start";
}

export interface ApplyPersistentSettingsInput {
  enabled?: boolean;
  ownerUserId?: string;
  settings?: PersistentSettingsPatch;
}

export interface ApplyPersistentSettingsResult {
  sessionId: string;
  persistent: boolean;
  modelChange: "none" | "next_execution_start";
}

/** Input-class failure carrying the wire code orch maps to a 4xx. */
export class PersistentSessionControlError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "PersistentSessionControlError";
  }
}

export class PersistentSessionControl {
  private readonly instructionControl: PersistentSessionInstructionControl;
  private readonly unconfirmedMarkers = new WeakMap<Task, Record<string, unknown>>();

  constructor(private readonly deps: PersistentSessionControlDeps) {
    this.instructionControl = new PersistentSessionInstructionControl(
      (sessionId) => this.requirePersistentTask(sessionId),
      deps.persistence,
      deps.logger,
    );
  }

  listPersistentInstructions(sessionId: string) {
    return this.instructionControl.listPersistentInstructions(sessionId);
  }

  applyPersistentInstructions(sessionId: string, input: ApplyPersistentInstructionsInput) {
    return this.instructionControl.applyPersistentInstructions(sessionId, input);
  }

  private async reconcilePersistence(task: Task): Promise<void> {
    const pending = this.unconfirmedMarkers.get(task);
    if (!pending) return;
    const stored = await (this.deps.readStoredTask ?? this.deps.loadEvictedTask)(task.agentSessionId);
    if (this.unconfirmedMarkers.get(task) !== pending) return;
    if (!stored) throw new PersistentSessionControlError("SESSION_NOT_FOUND", `Session not found: ${task.agentSessionId}`);

    const marker = stored.metadata?.filter(entry => entry.type === "persistent_session").at(-1);
    task.persistent = stored.persistent;
    task.metadata = (task.metadata ?? []).filter(entry => entry.type !== "persistent_session");
    if (marker) task.metadata.push(marker);
    // A read may beat the queued write. Keep checking until its marker is visible
    // or a later persistence write has been acknowledged.
    if (isRecord(marker?.value) && isRecord(pending.value)
      && marker.value.updated_at === pending.value.updated_at
      && marker.value.enabled === pending.value.enabled) {
      this.unconfirmedMarkers.delete(task);
    }
  }

  private async requirePersistentTask(sessionId: string): Promise<Task> {
    let task = this.deps.getTask(sessionId);
    if (!task) {
      task = await this.deps.loadEvictedTask(sessionId) ?? undefined;
      if (!task) throw new PersistentSessionControlError("SESSION_NOT_FOUND", `Session not found: ${sessionId}`);
      this.deps.rememberTask(task);
    }
    if (task.sessionType === "llm") {
      throw new PersistentSessionControlError("INVALID_REQUEST", `LLM sessions cannot be persistent: ${sessionId}`);
    }
    await this.reconcilePersistence(task);
    if (!task.persistent) {
      throw new PersistentSessionControlError("NOT_PERSISTENT", `Session is not persistent: ${sessionId}`);
    }
    return task;
  }

  /**
   * One PUT-sized step of the PAS settings flow: `enabled=false` only clears the
   * persistent marker; otherwise the merged `persistent_settings` entry is saved
   * (acknowledged), the marker is set when registering, and a generation rollover
   * is requested when the default model differs from the running one and no
   * rollover to that target is pending. Saving the running model, or a model on
   * another node, withdraws a model change an earlier save queued. Later saves win;
   * nothing is serialized.
   */
  async applySettings(
    sessionId: string,
    input: ApplyPersistentSettingsInput,
  ): Promise<ApplyPersistentSettingsResult> {
    let task = this.deps.getTask(sessionId);
    if (!task) {
      task = await this.deps.loadEvictedTask(sessionId) ?? undefined;
      if (!task) throw new PersistentSessionControlError("SESSION_NOT_FOUND", `Session not found: ${sessionId}`);
      this.deps.rememberTask(task);
    }
    if (task.sessionType === "llm") {
      throw new PersistentSessionControlError("INVALID_REQUEST", `LLM sessions cannot be persistent: ${sessionId}`);
    }

    if (input.enabled === false) {
      await this.setSessionPersistent(sessionId, false);
      return { sessionId, persistent: false, modelChange: "none" };
    }
    if (input.enabled === undefined) {
      await this.reconcilePersistence(task);
      if (!task.persistent) {
        throw new PersistentSessionControlError("NOT_PERSISTENT", `Session is not persistent: ${sessionId}`);
      }
    }
    if (!this.deps.persistence) {
      throw new Error("Persistent session metadata persistence unavailable");
    }

    const merged = this.mergeSettings(task, input);
    const entry = buildPersistentSettingsMetadataEntry(merged);
    await savePersistentMetadata(this.deps.persistence, sessionId, entry, "persistent_settings", () => {
      task.metadata = [
        ...(task.metadata ?? []).filter((item) => item.type !== "persistent_settings"),
        entry,
      ];
    });
    if (input.enabled === true) await this.setSessionPersistent(sessionId, true, input.ownerUserId);

    const target = merged.default_model;
    const current = currentModelOf(task);
    const pending = task.persistentGeneration?.pending;
    const alreadyRunning = current !== null
      && current.model_preset === target.model_preset
      && current.reasoning_effort === target.reasoning_effort
      && (target.node_id === undefined || target.node_id === this.deps.nodeId);
    const alreadyPending = pending !== undefined
      && pending.targetModelPreset === target.model_preset
      && (pending.targetReasoningEffort ?? null) === target.reasoning_effort
      && (pending.targetNodeId ?? undefined) === target.node_id;
    if (alreadyPending) {
      return { sessionId, persistent: true, modelChange: "none" };
    }
    if (alreadyRunning) {
      await this.withdrawQueuedSettingsChange(sessionId, pending, current);
      return { sessionId, persistent: true, modelChange: "none" };
    }
    if (target.node_id !== undefined && target.node_id !== this.deps.nodeId) {
      await this.withdrawQueuedSettingsChange(sessionId, pending, current);
      return { sessionId, persistent: true, modelChange: "next_execution_start" };
    }
    await this.requestGenerationRollover(sessionId, {
      modelPreset: target.model_preset,
      ...(target.reasoning_effort === null
        ? {}
        : { reasoningEffort: target.reasoning_effort as ReasoningEffort }),
      reason: "settings",
      ...(target.node_id === undefined ? {} : { targetNodeId: target.node_id }),
    });
    return { sessionId, persistent: true, modelChange: "next_execution_start" };
  }

  /**
   * Withdraws a model change an earlier save queued but has not started. A queued reset stays and moves
   * to the running model; automatic and manual changes are left alone.
   */
  private async withdrawQueuedSettingsChange(
    sessionId: string,
    pending: NonNullable<Task["persistentGeneration"]>["pending"],
    running: PersistentModelSelection | null,
  ): Promise<void> {
    if (pending?.reason !== "settings" || pending.applyingFrom !== undefined) return;
    if (pending.resetContext !== true) {
      await this.cancelPendingGenerationRollover(sessionId);
    } else if (running) {
      await this.requestGenerationRollover(sessionId, {
        modelPreset: running.model_preset,
        ...(running.reasoning_effort === null ? {} : { reasoningEffort: running.reasoning_effort as ReasoningEffort }),
        reason: "settings",
      });
    }
  }

  /** Fallback defaults live in catalogue data; old metadata reads them too. */
  private catalogFallbackDefaults(): readonly PersistentModelSelection[] {
    return this.deps.modelCatalog?.snapshot().persistent_defaults.fallback_models ?? [];
  }

  private mergeSettings(task: Task, input: ApplyPersistentSettingsInput): PersistentSettingsToStore {
    const patch = input.settings ?? {};
    const fallbackDefaults = this.catalogFallbackDefaults();
    const stored = readStoredPersistentSettings(task.metadata, fallbackDefaults);
    const base: StoredPersistentSettings = stored ?? {
      default_model: currentModelOf(task),
      fallback_models: input.enabled === true
        ? fallbackDefaults.map((model) => ({ ...model }))
        : [],
      show_generation_separator: PERSISTENT_SETTINGS_DEFAULTS.show_generation_separator,
      show_character: PERSISTENT_SETTINGS_DEFAULTS.show_character,
      show_jev_candidates: PERSISTENT_SETTINGS_DEFAULTS.show_jev_candidates,
      turn_usage_mode: PERSISTENT_SETTINGS_DEFAULTS.turn_usage_mode,
      show_turn_usage: PERSISTENT_SETTINGS_DEFAULTS.show_turn_usage,
      animate_character: PERSISTENT_SETTINGS_DEFAULTS.animate_character,
      show_work_details: PERSISTENT_SETTINGS_DEFAULTS.show_work_details,
    };
    const defaultModel = patch.default_model !== undefined
      ? this.normalizeDefaultModel(patch.default_model)
      : base.default_model;
    if (defaultModel === null) {
      throw new PersistentSessionControlError("INVALID_REQUEST", "A default model is required to save persistent settings");
    }
    const turnUsageMode = patch.turn_usage_mode
      ?? (patch.show_turn_usage === undefined
        ? base.turn_usage_mode
        : patch.show_turn_usage ? "collapsed" : "hidden");
    const notifyNodeConnected = patch.notify_node_connected ?? base.notify_node_connected;
    return {
      default_model: defaultModel,
      fallback_models: patch.fallback_models !== undefined
        ? patch.fallback_models.map((selection) => this.normalizeDefaultModel(selection))
        : base.fallback_models,
      show_generation_separator: patch.show_generation_separator ?? base.show_generation_separator,
      show_character: patch.show_character ?? base.show_character,
      show_jev_candidates: patch.show_jev_candidates ?? base.show_jev_candidates,
      turn_usage_mode: turnUsageMode,
      show_turn_usage: turnUsageMode !== "hidden",
      animate_character: patch.animate_character ?? base.animate_character,
      show_work_details: patch.show_work_details ?? base.show_work_details,
      ...(notifyNodeConnected === undefined ? {} : { notify_node_connected: notifyNodeConnected }),
    };
  }

  private normalizeDefaultModel(selection: PersistentModelSelection): PersistentModelSelection {
    const remoteNode = selection.node_id !== undefined && selection.node_id !== this.deps.nodeId;
    if (!this.deps.modelCatalog && !remoteNode) {
      throw new Error(`Model catalog is not configured; cannot resolve preset: ${selection.model_preset}`);
    }
    let preset: ReturnType<ModelCatalog["resolve"]>;
    if (remoteNode) {
      let localPreset: ReturnType<ModelCatalog["resolve"]> | undefined;
      try {
        localPreset = this.deps.modelCatalog?.resolve(selection.model_preset);
      } catch (error) {
        if (!(error instanceof UnknownModelPresetError)) throw error;
      }
      if (localPreset) {
        preset = localPreset;
      } else {
        if (!this.deps.modelCatalog) {
          throw new Error(`Model catalog is not configured; cannot resolve preset: ${selection.model_preset}`);
        }
        try {
          // Remote targets may run a preset this node's group filter hides, so
          // validation reads the unfiltered snapshot rather than the node view.
          preset = resolveModelPreset(
            this.deps.modelCatalog.snapshot(),
            selection.model_preset,
          );
        } catch (error) {
          if (error instanceof UnknownModelPresetError) {
            throw new PersistentSessionControlError("INVALID_MODEL_PRESET", error.message);
          }
          throw error;
        }
      }
    } else {
      if (!this.deps.modelCatalog) {
        throw new Error(`Model catalog is not configured; cannot resolve preset: ${selection.model_preset}`);
      }
      try {
        preset = this.deps.modelCatalog.resolve(selection.model_preset);
      } catch (error) {
        if (error instanceof UnknownModelPresetError) {
          throw new PersistentSessionControlError("INVALID_MODEL_PRESET", error.message);
        }
        throw error;
      }
    }
    const requested = selection.reasoning_effort;
    if (requested !== null && !isReasoningEffort(requested)) {
      throw new UnsupportedReasoningEffortError(requested, preset.id, preset.supported_efforts);
    }
    return {
      model_preset: preset.id,
      reasoning_effort: resolveReasoningEffortForCreate(preset, requested ?? undefined) ?? null,
      ...(selection.node_id === undefined ? {} : { node_id: selection.node_id }),
    };
  }

  async setSessionPersistent(
    sessionId: string,
    enabled: boolean,
    ownerUserId?: string,
  ): Promise<SetSessionPersistentResult> {
    let task = this.deps.getTask(sessionId);
    if (!task) {
      task = await this.deps.loadEvictedTask(sessionId) ?? undefined;
      if (!task) throw new Error(`Session not found: ${sessionId}`);
      this.deps.rememberTask(task);
    }

    if (task.sessionType === "llm") {
      throw new Error(`LLM sessions cannot be persistent: ${sessionId}`);
    }
    if (!this.deps.persistence) {
      throw new Error("Persistent session metadata persistence unavailable");
    }

    const entry = buildPersistentSessionMetadataEntry(enabled);
    try {
      await savePersistentMetadata(this.deps.persistence, sessionId, entry, "persistent_session", () => {
        task.metadata = [
          ...(task.metadata ?? []).filter((item) => item.type !== "persistent_session"),
          entry,
        ];
        task.persistent = enabled;
        this.unconfirmedMarkers.delete(task);
      }, ownerUserId);
    } catch (error) {
      if (error instanceof EventAcknowledgementTimeoutError) this.unconfirmedMarkers.set(task, entry);
      throw error;
    }

    return { sessionId, persistent: enabled, generation: task.persistentGeneration?.number ?? 1 };
  }

  async requestGenerationRollover(
    sessionId: string,
    input: {
      modelPreset?: string;
      reasoningEffort?: ReasoningEffort;
      reason: string;
      resetContext?: boolean;
      keepInstructions?: boolean;
      targetNodeId?: string;
    },
  ): Promise<RequestGenerationRolloverResult> {
    if (input.keepInstructions === false && input.resetContext !== true) {
      throw new PersistentSessionControlError(
        "INVALID_REQUEST",
        "keep_instructions=false requires reset_context=true",
      );
    }
    let task = this.deps.getTask(sessionId);
    if (!task) {
      task = await this.deps.loadEvictedTask(sessionId) ?? undefined;
      if (!task) throw new Error(`Session not found: ${sessionId}`);
      this.deps.rememberTask(task);
    }

    await this.reconcilePersistence(task);
    if (!task.persistent) {
      throw new Error(`Session is not persistent: ${sessionId}`);
    }
    return await this.saveGenerationRolloverPending(task, sessionId, input);
  }

  /**
   * 일반 세션의 실행 중 한도 전환 pending을 저장한다. PAS의
   * `requestGenerationRollover`와 같은 metadata 모양을 쓰되 persistent
   * 검사 없이 현재 세대 위에 다음 모델 pending만 남긴다.
   */
  async requestSessionModelFallbackRollover(
    sessionId: string,
    input: { modelPreset: string; reasoningEffort?: ReasoningEffort },
  ): Promise<RequestGenerationRolloverResult> {
    let task = this.deps.getTask(sessionId);
    if (!task) {
      task = await this.deps.loadEvictedTask(sessionId) ?? undefined;
      if (!task) throw new Error(`Session not found: ${sessionId}`);
      this.deps.rememberTask(task);
    }
    if (!this.deps.persistence) {
      throw new Error("Persistent session metadata persistence unavailable");
    }
    return await this.saveGenerationRolloverPending(task, sessionId, {
      modelPreset: input.modelPreset,
      ...(input.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: input.reasoningEffort }),
      reason: SESSION_MODEL_FALLBACK_REASON,
    });
  }

  /** 재개 예약에 실패한 일반 세션 대체 pending을 지운다. 다른 pending은 건드리지 않는다. */
  async cancelPendingGenerationRollover(sessionId: string): Promise<void> {
    const task = this.deps.getTask(sessionId);
    const generation = task?.persistentGeneration;
    if (!task || !generation?.pending) return;
    if (!this.deps.persistence) {
      throw new Error("Persistent session metadata persistence unavailable");
    }
    const nextGeneration: typeof generation = { ...generation };
    delete nextGeneration.pending;
    const entry = buildPersistentGenerationMetadataEntry(nextGeneration);
    await savePersistentMetadata(this.deps.persistence, sessionId, entry, "persistent_generation", () => {
      task.metadata = [
        ...(task.metadata ?? []).filter((item) => item.type !== "persistent_generation"),
        entry,
      ];
      task.persistentGeneration = nextGeneration;
    });
  }

  private async saveGenerationRolloverPending(
    task: Task,
    sessionId: string,
    input: {
      modelPreset?: string;
      reasoningEffort?: ReasoningEffort;
      reason: string;
      resetContext?: boolean;
      keepInstructions?: boolean;
      targetNodeId?: string;
    },
  ): Promise<RequestGenerationRolloverResult> {
    if (!this.deps.persistence) {
      throw new Error("Persistent session metadata persistence unavailable");
    }
    const currentBackend = this.deps.resolveCurrentBackend?.(task) ?? task.modelPresetBackend;
    if (currentBackend !== "claude" && currentBackend !== "codex" && currentBackend !== "antigravity") {
      throw new Error(`Persistent generation rollover does not support current backend: ${currentBackend ?? "unknown"}`);
    }

    const modelPresetId = input.modelPreset?.trim() || task.modelPreset?.trim();
    if (!modelPresetId) {
      throw new Error("A model preset is required to request persistent generation rollover");
    }
    if (!this.deps.modelCatalog) {
      throw new Error(`Model catalog is not configured; cannot resolve preset: ${modelPresetId}`);
    }
    const targetPreset = this.deps.modelCatalog.resolve(modelPresetId);
    if (targetPreset.backend !== "claude" && targetPreset.backend !== "codex" && targetPreset.backend !== "antigravity") {
      throw new Error(`Persistent generation rollover does not support target backend: ${targetPreset.backend}`);
    }
    const reasoningEffort = resolveReasoningEffortForCreate(
      targetPreset,
      input.reasoningEffort,
    );

    const generation = task.persistentGeneration ?? { number: 1 };
    const pendingGeneration = generation.pending?.number ?? generation.number + 1;
    const existingReset = generation.pending?.resetContext === true;
    const incomingReset = input.resetContext === true;
    const resetContext = existingReset || incomingReset;
    const keepInstructions = resetContext
      ? !(
          (existingReset && generation.pending?.keepInstructions === false)
          || (incomingReset && input.keepInstructions === false)
        )
      : true;
    const nextGeneration = {
      ...generation,
      pending: {
        number: pendingGeneration,
        reason: input.reason,
        requestedAt: new Date().toISOString(),
        targetModelPreset: targetPreset.id,
        ...(input.targetNodeId === undefined ? {} : { targetNodeId: input.targetNodeId }),
        ...(reasoningEffort === undefined ? {} : { targetReasoningEffort: reasoningEffort }),
        resetContext,
        keepInstructions,
        ...(generation.pending?.applyingFrom === undefined
          ? {}
          : {
              applyingFrom: generation.pending.applyingFrom,
              ...(generation.pending.previousModelPreset === undefined
                ? {}
                : { previousModelPreset: generation.pending.previousModelPreset }),
              ...(generation.pending.previousBackend === undefined
                ? {}
                : { previousBackend: generation.pending.previousBackend }),
            }),
      },
    };
    const entry = buildPersistentGenerationMetadataEntry(nextGeneration);
    await savePersistentMetadata(this.deps.persistence, sessionId, entry, "persistent_generation", () => {
      task.metadata = [
        ...(task.metadata ?? []).filter((item) => item.type !== "persistent_generation"),
        entry,
      ];
      task.persistentGeneration = nextGeneration;
    });

    return {
      sessionId,
      generation: generation.number,
      pendingGeneration,
      sessionStatus: task.status,
      applies: "next_execution_start",
    };
  }
}

function currentModelOf(task: Task): PersistentModelSelection | null {
  const preset = task.modelPreset?.trim();
  return preset ? { model_preset: preset, reasoning_effort: task.reasoningEffort ?? null } : null;
}
