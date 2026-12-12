import type { Logger } from "pino";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { AgentRegistry } from "../agent_registry.js";
import type { SessionDB, SessionRow } from "../db/session_db.js";
import {
  TaskHydrationFailedError,
  TaskOwnedByAnotherNodeError,
} from "./task_hydration_errors.js";
import type { ExecutionRegistration } from "./execution_registration.js";
import {
  isTaskStatus,
  isTerminationReason,
  terminalTaskStatusForReason,
  type Task,
  type TaskStatus,
  type TerminationReason,
} from "./task_models.js";
import { extractCallerInfo } from "@soulstream/wire-schema/caller-info";
import {
  extractAgentsRunStateFromMetadata,
  extractAgentsSessionItemsFromMetadata,
  extractClaudeBackendRolloverState,
  extractClaudeContextUsageFromMetadata,
  extractClaudePermissionModeFromMetadata,
  extractModelBackendFromMetadata,
  extractSessionCostFromMetadata,
  extractPersistentGeneration,
  extractPersistentSession,
} from "./task_metadata.js";
import { resolveGenerationState } from "./persistent_generation_state.js";
import { orchestrationPurposeFromMetadata } from "./task_orchestration_purpose.js";
import { readStoredReasoningEffort } from "./session_effort_storage.js";

function completedAtFromRow(row: SessionRow, status: TaskStatus): Date | undefined {
  if (status === "completed" || status === "error" || status === "interrupted") {
    return row.updated_at ?? undefined;
  }
  return undefined;
}

function terminationReasonFromRow(value: string | null | undefined): TerminationReason | undefined {
  return isTerminationReason(value) ? value : undefined;
}

function positiveEventId(value: number | null | undefined): number | undefined {
  return Number.isSafeInteger(value) && value! > 0 ? value! : undefined;
}

function executionRegistrationFromRow(
  row: SessionRow,
  logger: Logger,
): ExecutionRegistration | null | undefined {
  const registrationId = row.execution_registration_id;
  const executionCommandId = row.execution_command_id;
  if (registrationId == null && executionCommandId == null) return undefined;

  const complete = typeof registrationId === "string"
    && registrationId.length > 0
    && typeof executionCommandId === "string"
    && executionCommandId.length > 0;
  if (!complete) {
    logger.warn(
      {
        sessionId: row.session_id,
        hasRegistrationId: Boolean(registrationId),
        hasExecutionCommandId: Boolean(executionCommandId),
      },
      "loadEvictedTask: partial sessions-row execution registration",
    );
    return null;
  }

  return {
    registrationId,
    executionCommandId,
  };
}

/**
 * Reconstructs a runtime Task from the persisted sessions row used by lazy hydration.
 *
 * This mapper owns SessionRow shape, status validation, metadata restoration,
 * and Task field defaults.
 */
export function hydrateEvictedTaskFromSessionRow(
  row: SessionRow,
  logger: Logger,
  profile?: AgentProfile,
): Task | null {
  const status = row.status;
  if (!isTaskStatus(status)) {
    logger.warn(
      { sessionId: row.session_id, status, createdAt: row.created_at },
      "loadEvictedTask: incomplete or invalid SessionRow",
    );
    return null;
  }

  const metadata = Array.isArray(row.metadata)
    ? (row.metadata as Array<Record<string, unknown>>)
    : [];
  const orchestrationPurpose = orchestrationPurposeFromMetadata(metadata);
  if (orchestrationPurpose === null
    || (profile?.dedicated_purpose && orchestrationPurpose === undefined)
    || (orchestrationPurpose !== undefined && row.session_type !== "llm")) {
    logger.warn({ sessionId: row.session_id }, "loadEvictedTask: invalid card orchestration purpose");
    return null;
  }
  const agentsRunState = extractAgentsRunStateFromMetadata(metadata);
  const agentsSessionItems = extractAgentsSessionItemsFromMetadata(metadata);
  const claudePermissionMode = extractClaudePermissionModeFromMetadata(metadata);
  const claudeContextUsage = extractClaudeContextUsageFromMetadata(metadata);
  const storedReasoningEffort = readStoredReasoningEffort(row.reasoning_effort);
  const terminationReason = terminationReasonFromRow(row.termination_reason);
  const terminalEventId = positiveEventId(row.termination_event_id);
  if (row.termination_reason != null && terminationReason === undefined) {
    logger.warn(
      { sessionId: row.session_id, terminationReason: row.termination_reason },
      "loadEvictedTask: invalid durable termination reason",
    );
    return null;
  }
  if (row.termination_event_id != null && terminalEventId === undefined) {
    logger.warn(
      { sessionId: row.session_id, terminalEventId: row.termination_event_id },
      "loadEvictedTask: invalid durable terminal event id",
    );
    return null;
  }
  const hydratedStatus = terminationReason === undefined
    ? status
    : terminalTaskStatusForReason(terminationReason);
  const executionRegistration = executionRegistrationFromRow(row, logger);
  if (executionRegistration === null) return null;

  const claudeBackendRollover = extractClaudeBackendRolloverState(metadata);
  const generationState = resolveGenerationState(
    extractPersistentGeneration(metadata),
    row.claude_session_id,
    { modelPreset: row.model_preset, reasoningEffort: storedReasoningEffort.effort },
  );
  const rolloverCycleFrom = claudeBackendRollover.phase === "pending"
    ? claudeBackendRollover.previousSessionId
    : undefined;
  return {
    agentSessionId: row.session_id,
    prompt: row.prompt ?? "",
    status: hydratedStatus,
    reviewRequired: row.review_required === true,
    reviewState: row.review_state ?? "not_required",
    hydratedFromDb: true,
    worktreeId: row.worktree_id ?? undefined,
    profileId: row.agent_id ?? undefined,
    clientId: row.client_id,
    sessionType: row.session_type === "llm" ? "llm" : "claude",
    codexThreadId: row.claude_session_id ?? undefined,
    callerSessionId: row.caller_session_id ?? undefined,
    callerInfo: extractCallerInfo(row.metadata),
    notifyCompletion: row.notify_completion !== false,
    metadata,
    sessionCost: extractSessionCostFromMetadata(metadata),
    persistent: extractPersistentSession(metadata),
    persistentGeneration: generationState.persistentGeneration,
    ...(generationState.activeGenerationRollover === undefined
      ? {}
      : { activeGenerationRollover: generationState.activeGenerationRollover }),
    orchestrationPurpose,
    agentsRunState: agentsRunState?.serialized,
    agentsRunStateSchemaVersion: agentsRunState?.schemaVersion,
    agentsPendingApprovalId: agentsRunState?.pendingApprovalId,
    agentsPreviousResponseId: agentsRunState?.previousResponseId,
    agentsConversationId: agentsRunState?.conversationId,
    agentsSessionItems,
    claudePermissionMode,
    ...(claudeContextUsage === undefined ? {} : { claudeContextUsage }),
    claudeBackendRolloverAttempts: claudeBackendRollover.attempts,
    ...(claudeBackendRollover.phase === "pending"
      ? { claudeBackendRolloverReason: claudeBackendRollover.reason }
      : {}),
    ...(rolloverCycleFrom === undefined
      ? {}
      : { claudeBackendRolloverCycleFrom: rolloverCycleFrom }),
    ...(rolloverCycleFrom !== undefined && row.claude_session_id === rolloverCycleFrom
      ? { pendingClaudeBackendRolloverFrom: rolloverCycleFrom }
      : {}),
    modelPreset: row.model_preset,
    recordedModelBackend: extractModelBackendFromMetadata(metadata),
    model: row.model,
    // The column alone cannot decide the turn's effort: a pre-089 NULL needs the
    // effective backend, which a SessionRow does not carry. Keep the recorded /
    // unrecorded distinction here and let the turn boundary apply it.
    ...(storedReasoningEffort.effort !== undefined
      ? { reasoningEffort: storedReasoningEffort.effort }
      : {}),
    reasoningEffortRecorded: storedReasoningEffort.recorded,
    createdAt: row.created_at,
    completedAt: completedAtFromRow(row, hydratedStatus),
    lastAssistantText: row.last_assistant_text ?? undefined,
    terminationReason,
    terminationDetail: terminationReason ? row.termination_detail : undefined,
    terminationEventRecorded: terminalEventId !== undefined,
    terminalEventId,
    lastEventId: row.last_event_id ?? 0,
    lastReadEventId: row.last_read_event_id ?? 0,
    interventionQueue: [],
    ...(executionRegistration === undefined ? {} : { executionRegistration }),
  };
}

export function createEvictedTaskLoader(input: {
  db: SessionDB;
  logger: Logger;
  nodeId: string;
  agentRegistry?: AgentRegistry;
}): (sessionId: string) => Promise<Task | null> {
  return async (sessionId) => {
    let row: SessionRow | null;
    try {
      // A failure here refuses the session start (task_manager wraps it into
      // IsolationPolicyUnavailableError), so this read must outlast an
      // orchestrator restart. Other getSession calls stay turn-critical.
      row = await input.db.getSession(sessionId, { restartWindow: true });
    } catch (err) {
      input.logger.warn({ err, sessionId }, "loadEvictedTask: getSession failed");
      throw new TaskHydrationFailedError(sessionId, err);
    }
    if (!row) return null;
    if (row.node_id && row.node_id !== input.nodeId) {
      input.logger.info(
        {
          sessionId,
          ownerNodeId: row.node_id,
          currentNodeId: input.nodeId,
        },
        "loadEvictedTask: session belongs to another node",
      );
      throw new TaskOwnedByAnotherNodeError(sessionId, row.node_id, input.nodeId);
    }
    return hydrateEvictedTaskFromSessionRow(row, input.logger, row.agent_id ? input.agentRegistry?.get(row.agent_id) : undefined);
  };
}
