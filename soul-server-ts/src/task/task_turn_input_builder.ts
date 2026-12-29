import type { Logger } from "pino";
import { recordContextInjection, shouldInjectContextItem } from "./context_injection_fingerprints.js";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import {
  type BackendRolloverContext,
  composeFirstTurnPromptWithMaterial,
  type ExecutionContextBuilder,
  type FollowupContext,
  type PreparedContext,
} from "../context/context_builder.js";
import type { PersistentCheckpointStats } from "../context/persistent_checkpoint.js";
import { formatContextItemsWithMaterial } from "../context/prompt_assembler.js";
import {
  appendInputMaterialTextSegment,
  backendRolloverInputMaterialParts,
  createInputMaterialPart,
  selectAlignedInputMaterialItems,
  systemPromptMaterialParts,
} from "../context/input_material_parts.js";

import { splitAttachmentPaths } from "./attachment_context.js";
import { appendAttachmentPathNotes } from "@soulstream/wire-schema/attachment-path-notes";
import {
  truncateClaudeTextToEstimatedTokens,
  type ClaudeBackendRolloverReason,
} from "./claude_context_recovery.js";
import { buildDeliveryInputUuid } from "@soulstream/wire-schema/delivery";
import { dequeueNextTurnInterventions } from "./task_intervention_queue.js";
import type { InterventionMessage, Task } from "./task_models.js";
import { composeInterventionTurnPrompt } from "./task_turn_loop_transition.js";
import { effectiveTaskBackend } from "./task_model_preset.js";
import { isSessionDataHostError } from "../control_plane/session_data_host_client.js";
import type { TurnOrigin } from "../engine/protocol.js";
import { interventionTurnOrigin } from "./turn_origin.js";
import {
  buildBoundedBackendRolloverPrompt,
  composeBackendRolloverInterventions,
  copyAttachmentSource,
  createInterventionAttachmentSource,
  createTaskAttachmentSource,
  prepareGenerationTurnInput,
  truncateWithNotice,
  type BackendRolloverReplayBase,
} from "./generation_turn_input.js";
import { isCacheKeepaliveInput } from "./persistent_keepalive_marker.js";
import type { ExecutionInputV1 } from "@soulstream/wire-schema";
import {
  type AttachmentTurnSource,
  type PreparedAttachmentInput,
  type PrepareAttachmentInput,
} from "./prepare_attachment_input.js";
import { instructionNumberOf } from "./state/node_instruction_decision.js";

export function buildFollowupInputUuid(interventions: InterventionMessage[]): string | undefined {
  if (interventions.length === 1) {
    const deliveryId = interventions[0]?.deliveryId;
    return deliveryId ? buildDeliveryInputUuid(deliveryId) : undefined;
  }
  if (interventions.length > 1) {
    const deliveryIds = interventions.map((intervention) => intervention.deliveryId);
    if (deliveryIds.some((deliveryId) => !deliveryId)) return undefined;
    return buildDeliveryInputUuid(`batch:${deliveryIds.join(",")}`);
  }
  return undefined;
}

/**
 * A turn input assembly failure that still owns its intervention batch.
 *
 * The batch was already dequeued when context or attachment preparation threw,
 * so a caller that only sees the raw error cannot tell which deliveries never
 * reached the SDK. Carrying them lets the executor close exactly those
 * deliveries instead of leaving them queued for a later replay.
 */
export class TurnInputPreparationError extends Error {
  constructor(
    readonly interventions: readonly InterventionMessage[],
    cause: unknown,
  ) {
    super(inputPreparationFailureMessage(cause), { cause });
    this.name = "TurnInputPreparationError";
  }
}

function inputPreparationFailureMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (!isSessionDataHostError(cause)) return `INPUT_PREPARATION_FAILED: ${message}`;
  return `INPUT_PREPARATION_FAILED: ${message}`
    + ` (operation=${cause.operation}, retryable=${cause.retryable})`;
}

function wrapInputPreparationFailure(
  interventions: readonly InterventionMessage[],
  error: unknown,
): unknown {
  if (interventions.length === 0 || error instanceof TurnInputPreparationError) {
    return error;
  }
  return new TurnInputPreparationError(interventions, error);
}

export const CLAUDE_ROLLOVER_PROMPT_MAX_CHARS = 80_000;
export const CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_CHARS = 60_000;
export const CLAUDE_ROLLOVER_PROMPT_MAX_ESTIMATED_TOKENS = 100_000;
export const CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_ESTIMATED_TOKENS = 50_000;
export interface TaskTurnInput {
  prompt: string;
  inputMaterialParts?: ExecutionInputV1["parts"];
  /** Original initial user text, before dynamic context assembly; only for rollover replay. */
  originalPrompt?: string;
  imageAttachmentPaths: string[];
  systemPrompt?: string;
  /** Claude 전용 시스템 프롬프트 블록. 있으면 Claude 어댑터가 systemPrompt 대신 쓴다. */
  claudeSystemPromptBlocks?: string[];
  inputUuid?: string;
  runnerInterventionId?: string;
  runnerInterventionIds?: string[];
  turnOrigin?: TurnOrigin;
  interventions?: InterventionMessage[];
  /** Raw initial attachment source retained so a backend rollover can rebuild cache files. */
  attachmentSource?: AttachmentTurnSource;
  backendSessionRolloverFrom?: string;
  generationRollover?: boolean;
  generationCheckpointStats?: PersistentCheckpointStats;
}

export interface TaskTurnInputBuilderDeps {
  contextBuilder?: ExecutionContextBuilder;
  initialMessagePublisher: TaskInitialMessagePublisherPort;
  logger: Logger;
  prepareAttachmentInput?: PrepareAttachmentInput;
  waitForAttachmentRefs?: (sessionId: string) => Promise<unknown>;
}

export interface TaskInitialMessagePublisherPort {
  publishInitialMessages(task: Task, ctx?: PreparedContext, inputId?: string): Promise<void>;
  publishContextManifestBestEffort(task: Task, manifest: NonNullable<PreparedContext["contextManifest"]>): Promise<void>;
}

export class TaskTurnInputBuilder {
  constructor(private readonly deps: TaskTurnInputBuilderDeps) {}

  async prepareInitialTurnInput(task: Task, agent: AgentProfile): Promise<TaskTurnInput> {
    if (task.activeGenerationRollover) {
      const interventions = dequeueNextTurnInterventions(task);
      const contextBuilder = this.deps.contextBuilder;
      if (!contextBuilder) {
        throw new Error("Execution context builder is required for generation rollover");
      }
      try {
        updateReplyLanguage(task, interventions);
        const deliveryId = interventions[0]?.deliveryId;
        const inputUuid = deliveryId ? buildDeliveryInputUuid(deliveryId) : undefined;
        const deliveryIds = interventions.flatMap(message => message.deliveryId ? [message.deliveryId] : []);
        const context = deliveryIds.length
          ? await contextBuilder.buildGenerationContext(task, agent, inputUuid, deliveryIds)
          : await contextBuilder.buildGenerationContext(task, agent);
        this.observeInitialContextSources(task, context);
        if (context.contextManifest) {
          await this.deps.initialMessagePublisher.publishContextManifestBestEffort(task, context.contextManifest);
        }
        const preparedInterventions = await this.prepareInterventionCopies(task, interventions);
        return prepareGenerationTurnInput(task, agent, context, preparedInterventions, interventions);
      } catch (error) {
        throw wrapInputPreparationFailure(interventions, error);
      }
    }
    if (task.interventionQueue.length > 0) {
      return this.prepareFollowupTurnInput(
        task,
        agent,
        dequeueNextTurnInterventions(task),
      );
    }

    if (task.creationEffects) await task.creationEffects;

    const inputUuid = task.executionRegistration
      ? buildDeliveryInputUuid(task.executionRegistration.executionCommandId)
      : undefined;
    const buildStartedAt = performance.now();
    const ctx = await this.buildContext(task, agent, inputUuid);
    const publishStartedAt = performance.now();
    this.observeInitialContextSources(task, ctx);
    if (inputUuid) {
      await this.deps.initialMessagePublisher.publishInitialMessages(task, ctx, inputUuid);
    } else {
      await this.deps.initialMessagePublisher.publishInitialMessages(task, ctx);
    }
    this.deps.logger.info(
      {
        sessionId: task.agentSessionId,
        buildContextMs: Math.round(publishStartedAt - buildStartedAt),
        publishInitialMessagesMs: Math.round(performance.now() - publishStartedAt),
      },
      "initial turn input stage timing",
    );
    this.recordInitialContextInjection(task, ctx);

    const attachmentSource = createTaskAttachmentSource(task);
    const preparedAttachmentInput = attachmentSource
      ? await this.prepareAttachmentSources([attachmentSource]).then((prepared) => prepared[0])
      : undefined;
    return this.prepareNewTaskTurnInput(
      task,
      agent,
      ctx,
      inputUuid,
      preparedAttachmentInput,
      attachmentSource,
    );
  }

  async prepareFollowupTurnInput(
    task: Task,
    agent: AgentProfile,
    interventions: InterventionMessage[],
  ): Promise<TaskTurnInput> {
    const firstIntervention = interventions[0];
    if (!firstIntervention) throw new Error("follow-up turn requires an intervention");
    try {
      return await this.buildFollowupTurnInput(task, agent, interventions, firstIntervention);
    } catch (error) {
      throw wrapInputPreparationFailure(interventions, error);
    }
  }

  private async buildFollowupTurnInput(
    task: Task,
    agent: AgentProfile,
    interventions: InterventionMessage[],
    firstIntervention: InterventionMessage,
  ): Promise<TaskTurnInput> {
    updateReplyLanguage(task, interventions);
    const currentCallerInfo = interventions.at(-1)?.callerInfo ?? task.callerInfo;
    const inputUuid = buildFollowupInputUuid(interventions);
    const includeFullContext = task.needsFullContextReinjection === true;
    const includeClaudeSessionIdUpdate =
      Boolean(task.codexThreadId) &&
      task.lastInjectedClaudeSessionId !== task.codexThreadId;
    const ctx = await this.buildFollowupContext(task, agent, {
      includeFullContext,
      includeClaudeSessionIdUpdate,
      previousCallerInfo: task.lastInjectedCallerInfo,
      currentCallerInfo,
      inputId: inputUuid ?? null,
      ...(includeFullContext ? { deliveryIds: interventions.flatMap(message => message.deliveryId ? [message.deliveryId] : []) } : {}),
    });
    if (includeFullContext) task.needsFullContextReinjection = false;
    const preparedInterventions = await this.prepareInterventionCopies(task, interventions);
    const interventionItems = preparedInterventions.flatMap((message) => message.context ?? []);
    const composed = composeInterventionTurnPrompt(preparedInterventions.map((message) => ({
      ...message,
      context: message.context?.filter((item) => item.key !== "assigned_cards"
        && shouldInjectContextItem(task, item, includeFullContext)),
    })));
    const contextItems = ctx?.contextItems ?? [];
    const selectedContext = selectAlignedInputMaterialItems(
      contextItems,
      ctx?.inputMaterialBreakdown?.contextParts,
      (item) => (!isCacheKeepaliveInput(firstIntervention)
        || (item.key !== "assigned_cards" && item.key !== "node_resources"))
        && shouldInjectContextItem(task, item, includeFullContext),
    );
    const formattedContext = formatContextItemsWithMaterial(
      selectedContext.items,
      selectedContext.parts,
    );
    const promptAssembly = appendInputMaterialTextSegment(
      { text: composed.prompt, parts: composed.inputMaterialParts },
      { text: formattedContext.text, parts: formattedContext.parts },
      "followup",
    );
    const backend = effectiveTaskBackend(task, agent);
    const systemContext = backend === "claude" && !includeFullContext
      ? await this.deps.contextBuilder?.buildSystemPrompt(
          currentCallerInfo ? { ...task, callerInfo: currentCallerInfo } : task,
          agent,
          { visibleFolderIds: ctx?.visibleFolderIds },
        )
      : ctx;
    const includesSeparateSystemPrompt = backend === "claude"
      || (backend === "antigravity" && includeFullContext);
    const systemPrompt = includesSeparateSystemPrompt ? systemContext?.effectiveSystemPrompt : undefined;
    const claudeSystemPromptBlocks =
      backend === "claude" ? systemContext?.claudeSystemPromptBlocks : undefined;
    const systemParts = includeFullContext && systemPrompt
      ? systemPromptMaterialParts(ctx?.inputMaterialBreakdown?.systemParts, systemPrompt)
      : [];
    if (ctx) {
      this.recordFollowupContextInjection(task, currentCallerInfo, ctx);
      recordContextInjection(task, [...contextItems, ...interventionItems.filter((item) => item.key !== "assigned_cards")], {
        full: includeFullContext,
        ...(isCacheKeepaliveInput(firstIntervention) ? { preserve: ["assigned_cards", "node_resources"] as const } : {}),
      });
    } else {
      recordContextInjection(task, interventionItems.filter((item) => item.key !== "assigned_cards"), {
        preserve: ["assigned_cards", "node_resources", "card_assignee_replacement"],
      });
    }
    const runnerInterventionIds = interventions
      .map(instructionNumberOf)
      .filter((id): id is string => id !== undefined);
    return {
      prompt: promptAssembly.text,
      inputMaterialParts: [...systemParts, ...promptAssembly.parts],
      imageAttachmentPaths: composed.imageAttachmentPaths,
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(claudeSystemPromptBlocks ? { claudeSystemPromptBlocks } : {}),
      ...(inputUuid ? { inputUuid } : {}),
      ...(instructionNumberOf(firstIntervention)
        ? { runnerInterventionId: instructionNumberOf(firstIntervention) }
        : {}),
      ...(runnerInterventionIds.length > 0 ? { runnerInterventionIds } : {}),
      turnOrigin: interventionTurnOrigin(firstIntervention, inputUuid),
      interventions,
    };
  }

  async prepareBackendRolloverTurnInput(
    task: Task,
    agent: AgentProfile,
    failedInput: TaskTurnInput,
    backendSessionRolloverFrom: string,
    reason: ClaudeBackendRolloverReason,
  ): Promise<TaskTurnInput> {
    const currentCallerInfo = failedInput.interventions?.at(-1)?.callerInfo ?? task.callerInfo;
    const taskForContext = currentCallerInfo
      ? { ...task, callerInfo: currentCallerInfo }
      : task;
    const deliveryIds = failedInput.interventions?.flatMap(message => message.deliveryId ? [message.deliveryId] : []);
    const ctx = await this.buildBackendRolloverContext(taskForContext, agent, reason, deliveryIds);
    task.needsFullContextReinjection = false;
    this.recordFollowupContextInjection(task, currentCallerInfo, ctx);
    // 백엔드 교체 뒤에는 다음 후속 턴에 전체 목록을 다시 알린다.
    task.lastInjectedRunningSessions = undefined;

    let replayBase: BackendRolloverReplayBase;
    let attachmentSource = failedInput.attachmentSource;
    if (failedInput.interventions !== undefined) {
      const preparedInterventions = await this.prepareInterventionCopies(task, failedInput.interventions);
      replayBase = composeBackendRolloverInterventions(preparedInterventions);
    } else if (attachmentSource) {
      attachmentSource = copyAttachmentSource(attachmentSource);
      const prepared = (await this.prepareAttachmentSources([attachmentSource]))[0]!;
      replayBase = {
        prompt: prepared.text,
        imageAttachmentPaths: prepared.imageAttachmentPaths,
        attachmentNotePaths: prepared.attachmentPaths,
      };
    } else {
      replayBase = {
        // Legacy replay has no durable attachment source to rebuild.
        prompt: failedInput.originalPrompt ?? failedInput.prompt,
        imageAttachmentPaths: failedInput.imageAttachmentPaths,
      };
    }
    const prompt = buildBoundedBackendRolloverPrompt(replayBase.prompt, ctx, {
      maxChars: CLAUDE_ROLLOVER_PROMPT_MAX_CHARS,
      maxEstimatedTokens: CLAUDE_ROLLOVER_PROMPT_MAX_ESTIMATED_TOKENS,
    }, reason, replayBase.attachmentNotePaths);
    const systemPrompt = ctx.effectiveSystemPrompt !== undefined
      ? truncateClaudeTextToEstimatedTokens(
          truncateWithNotice(
            ctx.effectiveSystemPrompt,
            CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_CHARS,
            "system prompt",
          ),
          CLAUDE_ROLLOVER_SYSTEM_PROMPT_MAX_ESTIMATED_TOKENS,
          "system prompt",
        )
      : undefined;
    const rolloverItems = [
      ...ctx.contextItems,
      ...(failedInput.interventions ?? []).flatMap((message) => message.context ?? []).filter((item) => item.key !== "assigned_cards"),
    ];
    recordContextInjection(task, rolloverItems.filter((item) => {
      const block = formatContextItemsWithMaterial([item]).text;
      return block.length > 0 && prompt.includes(block.slice("<context>\n".length, -"\n</context>".length));
    }), { full: true });
    const inputMaterialParts = backendRolloverInputMaterialParts(prompt, systemPrompt);
    return {
      prompt,
      inputMaterialParts,
      originalPrompt: replayBase.prompt,
      imageAttachmentPaths: replayBase.imageAttachmentPaths,
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(failedInput.inputUuid !== undefined ? { inputUuid: failedInput.inputUuid } : {}),
      ...(failedInput.runnerInterventionId !== undefined
        ? { runnerInterventionId: failedInput.runnerInterventionId }
        : {}),
      ...(failedInput.runnerInterventionIds !== undefined
        ? { runnerInterventionIds: failedInput.runnerInterventionIds }
        : {}),
      ...(failedInput.turnOrigin !== undefined
        ? { turnOrigin: failedInput.turnOrigin }
        : {}),
      ...(failedInput.interventions !== undefined
        ? { interventions: failedInput.interventions }
        : {}),
      ...(attachmentSource !== undefined ? { attachmentSource } : {}),
      backendSessionRolloverFrom,
    };
  }

  private async prepareAttachmentSources(
    sources: readonly AttachmentTurnSource[],
  ): Promise<Array<PreparedAttachmentInput | undefined>> {
    if (!sources.some((source) => (source.attachmentIds?.length ?? 0) > 0)) {
      return sources.map(() => undefined);
    }
    const prepare = this.deps.prepareAttachmentInput;
    if (!prepare) throw new Error("ATTACHMENT_INPUT_UNAVAILABLE");
    await this.deps.waitForAttachmentRefs?.(sources[0]!.sessionId);

    const prepared: Array<PreparedAttachmentInput | undefined> = [];
    for (const source of sources) {
      prepared.push((source.attachmentIds?.length ?? 0) > 0 ? await prepare(source) : undefined);
    }
    return prepared;
  }

  private async prepareInterventionCopies(
    task: Task,
    interventions: InterventionMessage[],
  ): Promise<InterventionMessage[]> {
    const sourceEntries = interventions.flatMap((message, index) => {
      const source = createInterventionAttachmentSource(task.agentSessionId, message);
      return source ? [{ index, source }] : [];
    });
    if (sourceEntries.length === 0) return interventions;

    const prepared = await this.prepareAttachmentSources(sourceEntries.map(({ source }) => source));
    const preparedByIndex = new Map<number, PreparedAttachmentInput>();
    sourceEntries.forEach(({ index }, preparedIndex) => {
      const value = prepared[preparedIndex];
      if (value) preparedByIndex.set(index, value);
    });
    return interventions.map((message, index) => {
      const value = preparedByIndex.get(index);
      return value
        ? { ...message, text: value.text, attachmentPaths: value.attachmentPaths }
        : message;
    });
  }

  private async buildBackendRolloverContext(
    task: Task,
    agent: AgentProfile,
    reason: ClaudeBackendRolloverReason,
    deliveryIds?: readonly string[],
  ): Promise<BackendRolloverContext> {
    const builder = this.deps.contextBuilder;
    if (!builder) return { contextItems: [] };
    try {
      if (typeof builder.buildBackendRolloverContext === "function") {
        return deliveryIds?.length
          ? await builder.buildBackendRolloverContext(task, agent, reason, deliveryIds)
          : await builder.buildBackendRolloverContext(task, agent, reason);
      }
      return await builder.buildFollowupContext(task, agent, {
        includeFullContext: true,
        ...(deliveryIds?.length ? { deliveryIds } : {}),
        includeClaudeSessionIdUpdate: false,
        previousCallerInfo: task.lastInjectedCallerInfo,
        currentCallerInfo: task.callerInfo,
      });
    } catch (error) {
      this.deps.logger.warn(
        { err: error, sessionId: task.agentSessionId },
        "Backend rollover context failed; continuing with metadata-only recovery",
      );
      return { contextItems: [] };
    }
  }

  // A failed atom source keeps its `error` manifest status and is rendered as a
  // root drill-down anchor; the first user message must still persist so the
  // instruction survives the turn.
  private observeInitialContextSources(
    task: Task,
    context: PreparedContext | undefined,
  ): void {
    const manifest = context?.contextManifest;
    if (!manifest) return;

    const failedSources = manifest.sources.filter((source) => source.status === "error");
    if (failedSources.length === 0) return;

    this.deps.logger.warn(
      {
        sessionId: task.agentSessionId,
        nodeIds: failedSources.map((source) => source.node_id),
      },
      "Atom context compilation failed for initial context sources; continuing with root drill-down anchors",
    );
  }

  private async buildContext(
    task: Task,
    agent: AgentProfile,
    inputId?: string,
  ): Promise<PreparedContext | undefined> {
    if (!this.deps.contextBuilder) {
      return undefined;
    }

    return inputId
      ? this.deps.contextBuilder.build(task, agent, inputId)
      : this.deps.contextBuilder.build(task, agent);
  }

  private prepareNewTaskTurnInput(
    task: Task,
    agent: AgentProfile,
    ctx: PreparedContext | undefined,
    inputUuid?: string,
    preparedAttachmentInput?: PreparedAttachmentInput,
    attachmentSource?: AttachmentTurnSource,
  ): TaskTurnInput {
    const rawText = attachmentSource?.text ?? task.prompt;
    const currentPaths = preparedAttachmentInput?.attachmentPaths ?? task.attachmentPaths ?? [];
    const promptText = preparedAttachmentInput
      ? appendAttachmentPathNotes(preparedAttachmentInput.text, currentPaths)
      : task.prompt;
    const imageAttachmentPaths = preparedAttachmentInput?.imageAttachmentPaths
      ?? splitAttachmentPaths(task.attachmentPaths).imagePaths;
    const replayFields = attachmentSource ? { attachmentSource, originalPrompt: rawText } : { originalPrompt: task.prompt };
    const backend = effectiveTaskBackend(task, agent);
    if (!ctx) {
      return {
        prompt: promptText,
        inputMaterialParts: [createInputMaterialPart("user_prompt", "initial/user", promptText)],
        ...replayFields,
        imageAttachmentPaths,
        ...(backend === "antigravity" ? { systemPrompt: "" } : {}),
        ...(inputUuid ? { inputUuid } : {}),
        turnOrigin: { kind: "initial_prompt" },
      };
    }

    if (["claude", "antigravity"].includes(backend)) {
      const promptAssembly = composeFirstTurnPromptWithMaterial({
        ...ctx,
        effectiveSystemPrompt: undefined,
        assembledPrompt: promptText,
      }, [createInputMaterialPart("user_prompt", "initial/user", promptText)]);
      const systemPrompt = backend === "antigravity"
        ? ctx.effectiveSystemPrompt ?? ""
        : ctx.effectiveSystemPrompt;
      const claudeSystemPromptBlocks = backend === "claude" ? ctx.claudeSystemPromptBlocks : undefined;
      const systemParts = systemPrompt ? systemPromptMaterialParts(ctx.inputMaterialBreakdown?.systemParts, systemPrompt) : [];
      return {
        ...replayFields,
        prompt: promptAssembly.prompt,
        inputMaterialParts: [...systemParts, ...promptAssembly.parts],
        imageAttachmentPaths,
        ...(claudeSystemPromptBlocks ? { claudeSystemPromptBlocks } : {}),
        ...(inputUuid ? { inputUuid } : {}),
        ...(backend === "antigravity"
          ? { systemPrompt }
          : systemPrompt !== undefined
          ? { systemPrompt }
          : {}),
        turnOrigin: { kind: "initial_prompt" },
      };
    }

    const promptAssembly = composeFirstTurnPromptWithMaterial({
      ...ctx,
      assembledPrompt: promptText,
    }, [createInputMaterialPart("user_prompt", "initial/user", promptText)]);
    return {
      ...replayFields,
      prompt: promptAssembly.prompt,
      inputMaterialParts: promptAssembly.parts,
      imageAttachmentPaths,
      ...(inputUuid ? { inputUuid } : {}),
      turnOrigin: { kind: "initial_prompt" },
    };
  }

  private async buildFollowupContext(
    task: Task,
    agent: AgentProfile,
    options: Parameters<ExecutionContextBuilder["buildFollowupContext"]>[2],
  ): Promise<FollowupContext | undefined> {
    if (!this.deps.contextBuilder) {
      return undefined;
    }

    try {
      return await this.deps.contextBuilder.buildFollowupContext(
        task,
        agent,
        options,
      );
    } catch (err) {
      if (task.explicitTools !== undefined || isSessionDataHostError(err)) throw err;
      this.deps.logger.warn(
        { err, sessionId: task.agentSessionId },
        "follow-up context_builder failed — continuing without dynamic context",
      );
      return undefined;
    }
  }

  private recordInitialContextInjection(
    task: Task,
    ctx: PreparedContext | undefined,
  ): void {
    recordContextInjection(task, ctx?.combinedContextItems ?? [], { full: true });
    if (ctx?.combinedContextItems.some(item => item.key === "reply_language")) task.lastInjectedReplyLanguage = task.replyLanguage;
    task.lastInjectedClaudeSessionId = task.codexThreadId;
    if (task.callerInfo) {
      task.lastInjectedCallerInfo = task.callerInfo;
    }
    if (ctx?.runningSessionsMarkerUpdate) {
      task.lastInjectedRunningSessions = ctx.runningSessionsMarkerUpdate.marker;
    }
  }

  private recordFollowupContextInjection(
    task: Task,
    currentCallerInfo: Task["callerInfo"],
    ctx: FollowupContext,
  ): void {
    if (ctx.contextItems.some(item => item.key === "reply_language")) task.lastInjectedReplyLanguage = task.replyLanguage;
    task.lastInjectedClaudeSessionId = task.codexThreadId;
    if (currentCallerInfo) {
      task.lastInjectedCallerInfo = currentCallerInfo;
    }
    if (ctx.runningSessionsMarkerUpdate) {
      task.lastInjectedRunningSessions = ctx.runningSessionsMarkerUpdate.marker;
    }
  }
}
import { updateReplyLanguage } from "../context/reply_language.js";
