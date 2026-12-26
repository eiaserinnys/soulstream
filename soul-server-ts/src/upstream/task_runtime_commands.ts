import { hasLiveExecutionEvidence } from "../task/task_execution_evidence.js";
import type { McpConfigService } from "../mcp_config_service.js";
import type { Logger } from "pino";
import type { ContextItem } from "@soulstream/wire-schema";

import type { AgentRegistry } from "../agent_registry.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { ModelCatalog } from "../model_catalog.js";
import type {
  ClaudePermissionMode,
  EngineInterventionFailureReason,
  ReasoningEffort,
} from "../engine/protocol.js";
import { appendAttachmentPathNotes } from "@soulstream/wire-schema/attachment-path-notes";
import type { AttachmentPathBinding } from "@soulstream/wire-schema/attachments";
import type {
  AddInterventionResult,
  TaskManager,
} from "../task/task_manager.js";
import type { TaskExecutor } from "../task/task_executor.js";
import { isActiveTaskStatus, type CallerInfo, type SessionCreationWarning, type Task } from "../task/task_models.js";
import type { DeliveryIntent } from "@soulstream/wire-schema/session-delivery";
import { resolveModelPresetSelection } from "../task/task_model_preset.js";
import { nodeConcurrencyGateFor } from "../task/node_concurrency_gate.js";
import { AgentProfileUnavailableError, ORCH_NEW_SESSION_PROFILE_WAIT_MS, type NewSessionAgentProfileSource } from "../agent_profile_source.js";
import { CommandDispatchError } from "./command_family.js";

interface TaskRuntimeCommandsDeps {
  agentRegistry: Pick<AgentRegistry, "get">;
  taskManager: Pick<TaskManager, "createTask" | "addIntervention"> & Partial<Pick<TaskManager, "ensureRunning" | "getTask">>;
  taskExecutor: Pick<TaskExecutor, "startNewExecution">;
  logger: Logger;
  modelCatalog?: Pick<ModelCatalog, "resolve">;
  agentProfileSource?: NewSessionAgentProfileSource;
  mcpConfigService?: Pick<McpConfigService, "waitForInitialCentralSync" | "assertCentralReady">;
  centralSyncTimeoutMs?: number;
}

export interface CreateSessionRuntimeParams {
  agentSessionId: string;
  prompt: string;
  profileId: string;
  requiredExecutionTier?: Task["requiredExecutionTier"];
  callerSessionId?: string | null;
  predecessorSessionId?: string | null;
  callerInfo?: CallerInfo;
  notifyCompletion?: boolean;
  attachmentPaths?: string[];
  attachmentIds?: string[];
  attachmentBindings?: AttachmentPathBinding[];
  extraContextItems?: ContextItem[];
  model?: string | null;
  modelPreset?: string | null;
  initialModelPreset?: string;
  modelPresetFallbacks?: string[];
  oauthToken?: string | null;
  allowedTools?: string[];
  disallowedTools?: string[];
  useMcp?: boolean;
  claudePermissionMode?: ClaudePermissionMode;
  reasoningEffort?: ReasoningEffort;
  folderId?: string | null;
  cardId?: string | null;
  worktreeId?: string;
  worktreeActorSessionId?: string;
  systemPrompt?: string;
  pageAnchor?: { pageId: string; blockId: string; expectedVersion: number };
  bypassConcurrencyLimit?: boolean;
}

export interface InterveneRuntimeParams {
  requiredExecutionTier?: Task["requiredExecutionTier"];
  steeringNextTurn?: boolean;
  agentSessionId: string;
  text: string;
  user?: string;
  callerInfo?: CallerInfo;
  attachmentPaths?: string[];
  attachmentIds?: string[];
  attachmentBindings?: AttachmentPathBinding[];
  extraContextItems?: ContextItem[];
  conversationText?: string;
  deliveryId?: string;
  deliveryIntent?: DeliveryIntent;
  source?: string;
  completionId?: string;
  relationKey?: string;
  producerTerminalRevision?: string;
  parentDeliveryId?: string;
  callerTurnId?: string;
  deliveryCreatedAt?: string;
  deliveryAttemptToken?: string;
  deliveryPreDispatched?: boolean;
  deliveryPayloadHash?: string;
  deliveryAttemptCount?: number;
  rateLimitType?: string;
  resetsAt?: string;
}

export interface SessionCreatedAck {
  type: "session_created";
  requestId: string;
  agentSessionId: string;
  warnings?: SessionCreationWarning[];
}

export type InterveneAck = InterveneOutcomeAck & { deliveryLedgerDeferred?: true };

type InterveneOutcomeAck =
  | {
      type: "intervene_ack";
      requestId: string;
      status: "ok";
      outcome: "unknown";
      agentSessionId: string;
      delivered: null;
      consumeWhen: null;
      reason: "verdict_unknown";
    }
  | {
      type: "intervene_ack";
      requestId: string;
      status: "ok";
      outcome: "delivered";
      agentSessionId: string;
      delivered: true;
      reason?: string;
    }
  | {
      type: "intervene_ack";
      requestId: string;
      status: "ok";
      outcome: "queued";
      agentSessionId: string;
      delivered: false;
      queuePosition: number;
      consumeWhen: "next_turn";
      reason:
        | EngineInterventionFailureReason
        | "queue_only_policy"
        | "verdict_unknown"
        | "execution_admission_in_flight";
    }
  | {
      type: "intervene_ack";
      requestId: string;
      status: "ok";
      outcome: "auto_resumed";
      agentSessionId: string;
      delivered: true;
    }
  | {
      type: "intervene_ack";
      requestId: string;
      status: "ok";
      outcome: "deferred";
      agentSessionId: string;
      delivered: false;
      retryWhen: "engine_available" | "terminal_state";
      reason: EngineInterventionFailureReason | "terminal_only_policy" | "verdict_unknown";
    }
  | {
      type: "intervene_ack";
      requestId: string;
      status: "ok";
      outcome: "suppressed";
      agentSessionId: string;
      deliveryId: string;
      delivered: false;
      reason: string;
    };

export class UnknownAgentProfileError extends Error {
  constructor(profileId: string) {
    super(`Unknown agent profile: ${profileId}`);
    this.name = "UnknownAgentProfileError";
  }
}

/**
 * Owns the upstream command -> task runtime boundary.
 *
 * TaskCreation owns new task persistence and session_created broadcast ordering.
 * TaskInterventionRoute owns intervention route selection. This boundary owns
 * the upstream-specific adaptation between those public task APIs and execution:
 * agent profile resolution, attachment context assembly, per-backend OAuth
 * forwarding, and startNewExecution callback wiring.
 */
export class TaskRuntimeCommands {
  constructor(private readonly deps: TaskRuntimeCommandsDeps) {}

  async createSession(params: CreateSessionRuntimeParams): Promise<Task> {
    await this.waitForMcpSync();
    const resolvedAgent = await this.resolveNewSessionAgent(params.profileId, { awaitCentral: true });
    const agent = resolvedAgent.profile;
    const preset = resolveModelPresetSelection(
      params,
      agent,
      this.deps.modelCatalog,
    );
    const prompt = params.attachmentIds && params.attachmentIds.length > 0
      ? params.prompt
      : appendAttachmentPathNotes(params.prompt, params.attachmentPaths);
    const lease = nodeConcurrencyGateFor(this.deps.taskManager)?.tryAcquire({
      bypass: params.bypassConcurrencyLimit === true,
    });
    if (lease && !lease.allowed) {
      if (lease.reason === "resource_overload") {
        throw new CommandDispatchError(
          `Node resource overloaded: ${lease.resourceSummary} (${lease.active}/${lease.maxConcurrent})`,
          "NODE_CONCURRENCY_LIMIT",
          {
            active: lease.active,
            max_concurrent: lease.maxConcurrent,
            reason: "resource_overload",
            resource_summary: lease.resourceSummary,
          },
        );
      }
      throw new CommandDispatchError(
        `Node concurrency limit reached (${lease.active}/${lease.maxConcurrent})`,
        "NODE_CONCURRENCY_LIMIT",
        { active: lease.active, max_concurrent: lease.maxConcurrent },
      );
    }
    try {
      const task = await this.deps.taskManager.createTask({
        agentSessionId: params.agentSessionId,
        prompt,
        profileId: agent.id,
        ...(resolvedAgent.fromSource
          ? {
              agentProfileSnapshot: agent,
              agentProfileHasDbPortrait: resolvedAgent.hasDbPortrait,
            }
          : {}),
        callerSessionId: params.callerSessionId ?? null,
        predecessorSessionId: params.predecessorSessionId ?? null,
        callerInfo: params.callerInfo,
        notifyCompletion: params.notifyCompletion,
        model: preset?.model ?? params.model,
        ...(preset
          ? {
              modelPreset: preset.id,
              modelPresetBackend: preset.backend,
              modelPresetEnv: preset.env,
            }
          : {}),
        initialModelPreset: params.initialModelPreset,
        modelPresetFallbacks: params.modelPresetFallbacks,
        oauthToken:
          (preset?.backend ?? agent.backend) === "claude"
            ? normalizeOptionalString(params.oauthToken)
            : undefined,
        reasoningEffort: params.reasoningEffort,
        allowedTools: params.allowedTools,
        disallowedTools: params.disallowedTools,
        useMcp: params.useMcp,
        claudePermissionMode: params.claudePermissionMode,
        folderId: params.folderId ?? null,
        cardId: params.cardId ?? null,
        worktreeId: params.worktreeId,
        worktreeActorSessionId: params.worktreeActorSessionId,
        systemPrompt: params.systemPrompt,
        contextItems: params.extraContextItems,
        attachmentPaths: params.attachmentPaths,
        attachmentIds: params.attachmentIds,
        attachmentBindings: params.attachmentBindings,
        pageAnchor: params.pageAnchor,
      });

      task.requiredExecutionTier = params.requiredExecutionTier;
      this.deps.taskExecutor.startNewExecution(task, agent);
      return task;
    } finally {
      if (lease?.allowed) lease.release();
    }
  }

  async intervene(params: InterveneRuntimeParams): Promise<AddInterventionResult> {
    return await this.deps.taskManager.addIntervention(
      {
        agentSessionId: params.agentSessionId,
        requiredExecutionTier: params.requiredExecutionTier,
        ...(params.steeringNextTurn ? { steeringNextTurn: true } : {}),
        text: params.deliveryPreDispatched || (params.attachmentIds && params.attachmentIds.length > 0)
          ? params.text
          : appendAttachmentPathNotes(params.text, params.attachmentPaths),
        user: params.user ?? "upstream",
        callerInfo: params.callerInfo,
        attachmentPaths: params.attachmentPaths,
        attachmentIds: params.attachmentIds,
        attachmentBindings: params.attachmentBindings,
        context: params.extraContextItems,
        conversationText: params.conversationText,
        deliveryId: params.deliveryId,
        deliveryIntent: params.deliveryIntent,
        source: params.source,
        completionId: params.completionId,
        relationKey: params.relationKey,
        producerTerminalRevision: params.producerTerminalRevision,
        parentDeliveryId: params.parentDeliveryId,
        callerTurnId: params.callerTurnId,
        deliveryCreatedAt: params.deliveryCreatedAt,
        deliveryAttemptToken: params.deliveryAttemptToken,
        deliveryPreDispatched: params.deliveryPreDispatched,
        deliveryPayloadHash: params.deliveryPayloadHash,
        deliveryAttemptCount: params.deliveryAttemptCount,
        rateLimitType: params.rateLimitType,
        resetsAt: params.resetsAt,
      },
      (task, activation) => this.startResumedTask(task, activation, params.requiredExecutionTier),
    );
  }

  async ensureSessionRunning(params: InterveneRuntimeParams) {
    if (!params.deliveryId) throw new Error("ensure_session_running requires deliveryId");
    if (!this.deps.taskManager.ensureRunning) throw new Error("ensure running is unavailable");
    const task = this.deps.taskManager.getTask?.(params.agentSessionId);
    if (!task || (!task.agentProfileSnapshot && !(isActiveTaskStatus(task.status) && hasLiveExecutionEvidence(task)))) await this.waitForMcpSync();
    return this.deps.taskManager.ensureRunning({
      agentSessionId: params.agentSessionId, text: params.text,
      user: params.user ?? "upstream", callerInfo:params.callerInfo,
      attachmentPaths:params.attachmentPaths,deliveryId:params.deliveryId,
      attachmentIds:params.attachmentIds,attachmentBindings:params.attachmentBindings,
      deliveryIntent:"durable_next_turn",source:"card_execution",
      completionId:params.deliveryId,relationKey:params.deliveryId,
    }, (task,activation)=>this.startResumedTask(task,activation,params.requiredExecutionTier));
  }

  private async waitForMcpSync(): Promise<void> {
    await this.deps.mcpConfigService?.waitForInitialCentralSync(this.deps.centralSyncTimeoutMs ?? 5_000);
    this.deps.mcpConfigService?.assertCentralReady();
  }

  private requireAgent(profileId: string): AgentProfile {
    const agent = this.deps.agentRegistry.get(profileId);
    if (!agent) {
      throw new UnknownAgentProfileError(profileId);
    }
    return agent;
  }

  async resolveNewSessionAgent(profileId: string, options: { awaitCentral?: boolean } = {}): Promise<{
    profile: AgentProfile;
    hasDbPortrait: boolean;
    fromSource: boolean;
  }> {
    if (!this.deps.agentProfileSource) {
      const profile = this.requireAgent(profileId);
      return { profile, hasDbPortrait: false, fromSource: false };
    }
    let resolved;
    try {
      resolved = options.awaitCentral
        ? await this.deps.agentProfileSource.resolveForNewSession(profileId, ORCH_NEW_SESSION_PROFILE_WAIT_MS)
        : await this.deps.agentProfileSource.resolve(profileId);
    } catch (error) {
      if (error instanceof AgentProfileUnavailableError) throw new CommandDispatchError(error.message, error.code, error.details);
      throw error;
    }
    if (!resolved) throw new UnknownAgentProfileError(profileId);
    return {
      profile: resolved.profile,
      hasDbPortrait: resolved.portraitSource === "db",
      fromSource: true,
    };
  }

  private startResumedTask(
    task: Task,
    activation?: Task["executionActivation"],
    requiredExecutionTier?: Task["requiredExecutionTier"],
  ): void {
    if (!task.profileId) {
      throw new Error(
        `Cannot auto-resume ${task.agentSessionId}: task is missing profileId`,
      );
    }
    const agent = task.agentProfileSnapshot ?? this.requireAgent(task.profileId);
    if (requiredExecutionTier !== undefined) task.requiredExecutionTier = requiredExecutionTier;
    if (activation) this.deps.taskExecutor.startNewExecution(task, agent, activation);
    else this.deps.taskExecutor.startNewExecution(task, agent);
  }
}

export function buildSessionCreatedAck(params: {
  requestId: string;
  agentSessionId: string;
  warnings?: SessionCreationWarning[];
}): SessionCreatedAck {
  return {
    type: "session_created",
    agentSessionId: params.agentSessionId,
    requestId: params.requestId,
    ...(params.warnings?.length ? { warnings: params.warnings } : {}),
  };
}

export function buildInterveneAck(params: {
  requestId: string;
  agentSessionId: string;
  result: AddInterventionResult;
}): InterveneAck {
  const ack = buildInterveneOutcomeAck(params);
  return params.result.deliveryLedgerDeferred ? { ...ack, deliveryLedgerDeferred: true } : ack;
}

function buildInterveneOutcomeAck(params: {
  requestId: string;
  agentSessionId: string;
  result: AddInterventionResult;
}): InterveneOutcomeAck {
  const { requestId, agentSessionId, result } = params;
  if ("queued" in result) {
    return {
      type: "intervene_ack",
      requestId,
      status: "ok",
      outcome: "queued",
      agentSessionId,
      delivered: false,
      queuePosition: result.queuePosition,
      consumeWhen: result.consumeWhen,
      reason: result.reason,
    };
  }
  if ("delivered" in result && result.delivered === null) {
    return {
      type: "intervene_ack",
      requestId,
      status: "ok",
      outcome: "unknown",
      agentSessionId,
      delivered: null,
      consumeWhen: null,
      reason: result.reason,
    };
  }
  if ("deferred" in result) {
    return {
      type: "intervene_ack",
      requestId,
      status: "ok",
      outcome: "deferred",
      agentSessionId,
      delivered: false,
      retryWhen: result.retryWhen,
      reason: result.reason,
    };
  }
  if ("delivered" in result && result.delivered === true) {
    return {
      type: "intervene_ack",
      requestId,
      status: "ok",
      outcome: "delivered",
      agentSessionId,
      delivered: true,
      ...("reason" in result ? { reason: result.reason } : {}),
    };
  }
  if ("suppressed" in result) {
    return {
      type: "intervene_ack",
      requestId,
      status: "ok",
      outcome: "suppressed",
      agentSessionId,
      deliveryId: result.deliveryId,
      delivered: false,
      reason: result.reason,
    };
  }
  if ("autoResumed" in result) {
    return {
      type: "intervene_ack",
      requestId,
      status: "ok",
      outcome: "auto_resumed",
      agentSessionId,
      delivered: true,
    };
  }
  const exhaustive: never = result;
  throw new Error(`Unknown intervention result: ${JSON.stringify(exhaustive)}`);
}

function normalizeOptionalString(value: string | null | undefined): string | undefined {
  return value?.trim() || undefined;
}
