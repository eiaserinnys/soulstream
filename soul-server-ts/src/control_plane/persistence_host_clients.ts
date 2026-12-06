import type {
  RecordObservedChildCompletionBatchResult,
  RecordObservedChildCompletionParams,
  RecordObservedChildCompletionResult,
  RecordSessionDeliveryRelationConsumptionParams,
  RecordSessionDeliveryRelationConsumptionResult,
  RegisterSessionDeliveryResult,
  SessionDeliveryNotificationOutboxRow,
  SessionDeliveryRelationConsumptionRow,
  SessionDeliveryRow,
} from "@soulstream/wire-schema/session-delivery";
import type {
  RegisterSessionReviewResult,
  AcknowledgeReviewOutcome,
  RegisterSessionParams,
  RegisterSessionWithWorktreeParams,
  SessionUpdateFields,
} from "../db/session_db_types.js";
import type { ReasoningEffort } from "../engine/protocol.js";
import {
  PersistenceHostTransport,
  readOrchErrorEnvelope,
  type HostClientConfig,
} from "./persistence_host_transport.js";
import { ClaudeBackgroundGenerationHostClient } from
  "./claude_background_generation_host_client.js";
import type {
  OrchErrorEnvelope,
  ClaudeBackgroundTaskGenerationRow,
  ClaudeBackgroundTaskKey,
  ClaudeBackgroundTaskRow,
  EnqueueSessionPageBinding,
  ObserveClaudeBackgroundTaskGenerationParams,
  ObserveClaudeBackgroundTaskParams,
  RegisterSessionDeliveryRequest,
  ResolveClaudeBackgroundTaskGenerationResult,
  SessionPageBindingRow,
  TerminalizeClaudeBackgroundTaskGenerationParams,
  TerminalizeClaudeBackgroundTaskGenerationResult,
  TerminalizeClaudeBackgroundTaskParams,
  TerminalizeClaudeBackgroundTaskResult,
} from "@soulstream/mcp-contract";

/** POSTs one operation to an orchestrator host route; a failed response is logged and rethrown as the caller's error type. */
export async function postOrchHostOperation<T>(
  transport: PersistenceHostTransport,
  logger: HostClientConfig["logger"],
  route: { path: string; label: string; operation: string; body: unknown },
  toError: (detail: OrchErrorEnvelope, status: number, message: string) => Error,
): Promise<T> {
  const response = await transport.send("POST", route.path, route.body);
  if (!response.ok) {
    const detail = await readOrchErrorEnvelope(response);
    logger.warn(
      { operation: route.operation, status: response.status, message: detail.message, code: detail.code },
      `${route.label} host request failed`,
    );
    throw toError(detail, response.status, `${route.label} host ${route.operation} failed: ${detail.message}`);
  }
  return await response.json() as T;
}

export {
  PersistenceHostRequestError,
  PersistenceHostTransport,
  type HostClientConfig,
} from "./persistence_host_transport.js";
export type SessionTransitionFields = Pick<
  SessionUpdateFields,
  | "status"
  | "prompt"
  | "client_id"
  | "was_running_at_shutdown"
  | "last_read_event_id"
  | "termination_reason"
  | "termination_detail"
  | "review_state"
>;

export interface SessionMutationHost {
  registerSession(
    input: RegisterSessionParams,
    idempotencyKey: string,
  ): Promise<RegisterSessionReviewResult | undefined>;
  registerSessionWithWorktree(
    input: RegisterSessionWithWorktreeParams,
    idempotencyKey: string,
  ): Promise<RegisterSessionReviewResult | undefined>;
  transitionSession(
    sessionId: string,
    fields: SessionTransitionFields,
    idempotencyKey: string,
    updatedAt?: Date,
  ): Promise<void>;
  renameSession(sessionId: string, displayName: string | null, idempotencyKey: string): Promise<void>;
  deleteSession(sessionId: string, idempotencyKey: string): Promise<void>;
  acknowledgeReview(
    sessionId: string,
    idempotencyKey: string,
    updatedAt?: Date,
  ): Promise<AcknowledgeReviewOutcome>;
  setModelSelection(
    sessionId: string,
    fields: {
      modelPreset: string | null;
      model: string | null;
      reasoningEffort: ReasoningEffort | null;
    },
    idempotencyKey: string,
  ): Promise<void>;
}

export function createMissingSessionMutationHost(): SessionMutationHost {
  const missing = async (): Promise<never> => {
    throw new Error("session mutation host is required");
  };
  return {
    registerSession: missing,
    registerSessionWithWorktree: missing,
    transitionSession: missing,
    renameSession: missing,
    deleteSession: missing,
    acknowledgeReview: missing,
    setModelSelection: missing,
  };
}

type SessionMutationOperation =
  | "register_session" | "register_session_with_worktree" | "transition_session"
  | "rename_session" | "delete_session" | "acknowledge_review" | "set_model_selection";

export class SessionMutationHostClient implements SessionMutationHost {
  private readonly transport: PersistenceHostTransport;

  constructor(config: HostClientConfig) {
    this.transport = new PersistenceHostTransport(config);
  }

  async registerSession(input: RegisterSessionParams, idempotencyKey: string): Promise<RegisterSessionReviewResult | undefined> {
    return parseRegisterSessionReviewResult(await this.call("register_session", { ...input, idempotencyKey }));
  }

  async registerSessionWithWorktree(
    input: RegisterSessionWithWorktreeParams,
    idempotencyKey: string,
  ): Promise<RegisterSessionReviewResult | undefined> {
    return parseRegisterSessionReviewResult(await this.call("register_session_with_worktree", { ...input, idempotencyKey }));
  }

  async transitionSession(
    sessionId: string,
    fields: SessionTransitionFields,
    idempotencyKey: string,
    updatedAt = new Date(),
  ): Promise<void> {
    await this.call("transition_session", { sessionId, fields: snakeTransitionFields(fields), idempotencyKey, updatedAt });
  }

  async renameSession(sessionId: string, displayName: string | null, idempotencyKey: string): Promise<void> {
    await this.call("rename_session", { sessionId, displayName, idempotencyKey });
  }

  async deleteSession(sessionId: string, idempotencyKey: string): Promise<void> { await this.call("delete_session", { sessionId, idempotencyKey }); }

  acknowledgeReview(sessionId: string, idempotencyKey: string, updatedAt = new Date()): Promise<AcknowledgeReviewOutcome> {
    return this.call("acknowledge_review", { sessionId, idempotencyKey, updatedAt });
  }

  async setModelSelection(
    sessionId: string,
    fields: {
      modelPreset: string | null;
      model: string | null;
      reasoningEffort: ReasoningEffort | null;
    },
    idempotencyKey: string,
  ): Promise<void> {
    await this.call("set_model_selection", { sessionId, ...fields, idempotencyKey });
  }

  /** Every session-data mutation takes one object argument: the host route receives `[{ ..., idempotencyKey }]`. */
  private call<T = unknown>(operation: SessionMutationOperation, input: object): Promise<T> {
    return this.transport.request<T>("session-data", operation, [input]);
  }
}

function parseRegisterSessionReviewResult(
  value: unknown,
): RegisterSessionReviewResult | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result = value as Record<string, unknown>;
  if (
    typeof result.reviewRequired !== "boolean"
    || !["not_required", "needs_review", "acknowledged"].includes(
      String(result.reviewState),
    )
  ) {
    // Old orchestrators return { ok: true }. Keeping this undefined preserves
    // the worker's compatibility decision until the central host is upgraded.
    return undefined;
  }
  return {
    reviewRequired: result.reviewRequired,
    reviewState: result.reviewState as RegisterSessionReviewResult["reviewState"],
    ...(result.reviewDecision === "central_policy" || result.reviewDecision === "legacy_worker"
      ? { reviewDecision: result.reviewDecision }
      : {}),
    ...(typeof result.policyVersion === "number" || result.policyVersion === null
      ? { policyVersion: result.policyVersion }
      : {}),
  };
}

function snakeTransitionFields(fields: SessionTransitionFields): Record<string, unknown> {
  return Object.fromEntries(Object.entries({
    status: fields.status,
    prompt: fields.prompt,
    clientId: fields.client_id,
    wasRunningAtShutdown: fields.was_running_at_shutdown,
    lastReadEventId: fields.last_read_event_id,
    terminationReason: fields.termination_reason,
    terminationDetail: fields.termination_detail,
    reviewState: fields.review_state,
  }).filter(([, value]) => value !== undefined));
}

type SessionDeliveryOperation =
  | "register" | "get" | "get_by_relation" | "get_relation_consumption" | "record_relation_consumed"
  | "record_observed_child_completion" | "record_observed_child_completions" | "claim"
  | "claim_attempt_for_target" | "begin_dispatch" | "claim_recoverable_completion_deliveries"
  | "defer_pending" | "retry_delivery_attempt" | "mark_pending_superseded"
  | "expire_stale_delivery_attempts" | "mark_queued" | "mark_runner_handoff" | "mark_delivered"
  | "mark_consumed" | "mark_consumed_by_relation" | "mark_uncertain"
  | "get_notification" | "stage_notification_with_queued_delivery" | "claim_due_notifications"
  | "mark_notification_published" | "retry_notification" | "dead_letter_notification"
  | "list_dead_letter_notifications" | "requeue_dead_letter_notification"
  | "expire_stale_notification_attempts" | "claim_queued_after_node_restart"
  | "claim_recoverable_queued" | "mark_delivered_from_transcript" | "defer_queued_transcript_check";

/** The positional argument arrays below are the shapes the orchestrator host route whitelists. */
function callSessionDeliveries<T>(
  transport: PersistenceHostTransport,
  operation: SessionDeliveryOperation,
  args: unknown[],
): Promise<T> {
  return transport.request<T>("session-deliveries", operation, args);
}

type NotificationRow = SessionDeliveryNotificationOutboxRow;

export class SessionDeliveryNotificationHostClient {
  constructor(private readonly transport: PersistenceHostTransport) {}
  get(deliveryId: string): Promise<NotificationRow | null> { return callSessionDeliveries(this.transport, "get_notification", [deliveryId]); }

  stageWithQueuedDelivery(params: {
    deliveryId: string;
    attemptToken: string;
    targetSessionId: string;
    disposition: "queued" | "auto_resume";
    payload: Record<string, unknown>;
  }): Promise<SessionDeliveryRow | null> {
    return callSessionDeliveries(this.transport, "stage_notification_with_queued_delivery", [params]);
  }

  claimDue(targetNodeId: string, attemptToken: string, limit = 100, attemptTtlMs = 15_000): Promise<NotificationRow[]> {
    return callSessionDeliveries(this.transport, "claim_due_notifications", [targetNodeId, attemptToken, limit, attemptTtlMs]);
  }

  markPublished(deliveryId: string, attemptToken: string, targetReceiptId: string): Promise<NotificationRow | null> {
    return callSessionDeliveries(this.transport, "mark_notification_published", [deliveryId, attemptToken, targetReceiptId]);
  }

  retry(
    deliveryId: string,
    attemptToken: string,
    error: string,
    nextAttemptAt: Date,
    maxAttempts: number,
    oldestAllowedCreatedAt: Date,
  ): Promise<NotificationRow | null> {
    return callSessionDeliveries(this.transport, "retry_notification", [
      deliveryId, attemptToken, error, nextAttemptAt, maxAttempts, oldestAllowedCreatedAt,
    ]);
  }

  deadLetter(deliveryId: string, attemptToken: string, error: string): Promise<NotificationRow | null> {
    return callSessionDeliveries(this.transport, "dead_letter_notification", [deliveryId, attemptToken, error]);
  }

  listDeadLetters(limit = 100): Promise<NotificationRow[]> {
    return callSessionDeliveries(this.transport, "list_dead_letter_notifications", [limit]);
  }

  requeueDeadLetter(deliveryId: string): Promise<NotificationRow | null> {
    return callSessionDeliveries(this.transport, "requeue_dead_letter_notification", [deliveryId]);
  }

  expireStaleNotificationAttempts(maxAttempts: number, oldestAllowedCreatedAt: Date): Promise<number> {
    return callSessionDeliveries(this.transport, "expire_stale_notification_attempts", [maxAttempts, oldestAllowedCreatedAt]);
  }
}

export interface QueuedDeliveryRecoveryScan {
  recoveryNodeId: string;
  staleNodeAfterMs: number;
  queuedAfterMs: number;
}

type DeliveryRow = SessionDeliveryRow;

export class SessionDeliveryRecoveryHostClient {
  constructor(private readonly transport: PersistenceHostTransport) {}

  claimQueuedAfterNodeRestart(nodeId: string, attemptToken: string, limit = 100, attemptTtlMs = 15_000, includeDelivered = false): Promise<DeliveryRow[]> {
    return callSessionDeliveries(this.transport, "claim_queued_after_node_restart", [nodeId, attemptToken, limit, attemptTtlMs, includeDelivered]);
  }

  claimRecoverableQueued(scan: QueuedDeliveryRecoveryScan, attemptToken: string, limit = 100, attemptTtlMs = 15_000): Promise<DeliveryRow[]> {
    return callSessionDeliveries(this.transport, "claim_recoverable_queued", [scan, attemptToken, limit, attemptTtlMs]);
  }

  markDeliveredFromTranscript(deliveryId: string, attemptToken: string, assistantMessageUuid: string): Promise<DeliveryRow | null> {
    return callSessionDeliveries(this.transport, "mark_delivered_from_transcript", [deliveryId, attemptToken, assistantMessageUuid]);
  }

  deferQueuedTranscriptCheck(deliveryId: string, attemptToken: string, error: string, retryDelayMs: number): Promise<DeliveryRow | null> {
    return callSessionDeliveries(this.transport, "defer_queued_transcript_check", [deliveryId, attemptToken, error, retryDelayMs]);
  }
}

export class SessionDeliveryHostClient {
  readonly notifications: SessionDeliveryNotificationHostClient;
  readonly recovery: SessionDeliveryRecoveryHostClient;
  private readonly transport: PersistenceHostTransport;

  constructor(config: HostClientConfig) {
    this.transport = new PersistenceHostTransport(config);
    this.notifications = new SessionDeliveryNotificationHostClient(this.transport);
    this.recovery = new SessionDeliveryRecoveryHostClient(this.transport);
  }

  register(params: RegisterSessionDeliveryRequest): Promise<RegisterSessionDeliveryResult> { return this.call("register", [params]); }
  get(deliveryId: string): Promise<DeliveryRow | null> { return this.call("get", [deliveryId]); }
  getByRelation(relationKey: string): Promise<DeliveryRow | null> { return this.call("get_by_relation", [relationKey]); }
  getRelationConsumption(relationKey: string): Promise<SessionDeliveryRelationConsumptionRow | null> {
    return this.call("get_relation_consumption", [relationKey]);
  }
  recordRelationConsumed(params: RecordSessionDeliveryRelationConsumptionParams): Promise<RecordSessionDeliveryRelationConsumptionResult> {
    return this.call("record_relation_consumed", [params]);
  }
  recordObservedChildCompletion(params: RecordObservedChildCompletionParams): Promise<RecordObservedChildCompletionResult> {
    return this.call("record_observed_child_completion", [params]);
  }
  recordObservedChildCompletions(params: RecordObservedChildCompletionParams[]): Promise<RecordObservedChildCompletionBatchResult> {
    return this.call("record_observed_child_completions", [params]);
  }
  claim(deliveryId: string, attemptToken = "legacy", attemptTtlMs = 15_000): Promise<DeliveryRow | null> {
    return this.call("claim", [deliveryId, attemptToken, attemptTtlMs]);
  }
  claimAttemptForTarget(deliveryId: string, targetSessionId: string, attemptToken = "legacy", attemptTtlMs = 15_000): Promise<DeliveryRow | null> {
    return this.call("claim_attempt_for_target", [deliveryId, targetSessionId, attemptToken, attemptTtlMs]);
  }
  beginDispatch(deliveryId: string, attemptToken?: string): Promise<DeliveryRow | null> {
    return this.call("begin_dispatch", [deliveryId, attemptToken]);
  }
  claimRecoverableCompletionDeliveries(attemptToken: string, limit = 100, attemptTtlMs = 15_000): Promise<DeliveryRow[]> {
    return this.call("claim_recoverable_completion_deliveries", [attemptToken, limit, attemptTtlMs]);
  }
  deferPending(deliveryId: string, error: string, retryDelayMs: number): Promise<DeliveryRow | null> {
    return this.call("defer_pending", [deliveryId, error, retryDelayMs]);
  }
  retryDeliveryAttempt(deliveryId: string, attemptToken: string, error: string, retryDelayMs: number): Promise<DeliveryRow | null> {
    return this.call("retry_delivery_attempt", [deliveryId, attemptToken, error, retryDelayMs]);
  }
  markPendingSuperseded(deliveryId: string, supersededTerminalRevision: string): Promise<DeliveryRow | null> {
    return this.call("mark_pending_superseded", [deliveryId, supersededTerminalRevision]);
  }
  expireStaleDeliveryAttempts(): Promise<number> { return this.call("expire_stale_delivery_attempts", []); }
  markQueued(deliveryId: string, attemptToken?: string): Promise<DeliveryRow | null> { return this.call("mark_queued", [deliveryId, attemptToken]); }
  markRunnerHandoff(deliveryIds: string[]): Promise<number> { return this.call("mark_runner_handoff", [deliveryIds]); }
  markDelivered(deliveryId: string, callerTurnId: string): Promise<DeliveryRow | null> {
    return this.call("mark_delivered", [deliveryId, callerTurnId]);
  }
  markConsumed(deliveryId: string, consumedTurnId: string): Promise<DeliveryRow | null> {
    return this.call("mark_consumed", [deliveryId, consumedTurnId]);
  }
  markConsumedByRelation(relationKey: string, completionId: string, callerTurnId: string): Promise<DeliveryRow | null> {
    return this.call("mark_consumed_by_relation", [relationKey, completionId, callerTurnId]);
  }
  markUncertain(deliveryId: string, attemptToken?: string, error?: string): Promise<DeliveryRow | null> {
    return this.call("mark_uncertain", [deliveryId, attemptToken, error]);
  }

  private call<T>(operation: SessionDeliveryOperation, args: unknown[]): Promise<T> {
    return callSessionDeliveries(this.transport, operation, args);
  }
}

type ClaudeRuntimeOperation =
  | "observe_background_task" | "terminalize_background_task" | "get_background_task"
  | "active_background_tasks_for_node" | "active_background_tasks_for_session"
  | "terminal_background_tasks_for_node" | "mark_background_tasks_startup_reconciled";

type GenerationRow = ClaudeBackgroundTaskGenerationRow;

export class ClaudeRuntimeHostClient {
  private readonly transport: PersistenceHostTransport;
  private readonly generations: ClaudeBackgroundGenerationHostClient;
  constructor(config: HostClientConfig) {
    this.transport = new PersistenceHostTransport(config);
    this.generations = new ClaudeBackgroundGenerationHostClient(this.transport);
  }
  observe(params: ObserveClaudeBackgroundTaskParams): Promise<ClaudeBackgroundTaskRow> { return this.call("observe_background_task", [params]); }
  terminalize(params: TerminalizeClaudeBackgroundTaskParams): Promise<TerminalizeClaudeBackgroundTaskResult> {
    return this.call("terminalize_background_task", [params]);
  }
  get(sourceNode: string, sessionId: string, taskId: string): Promise<ClaudeBackgroundTaskRow | null> {
    return this.call("get_background_task", [sourceNode, sessionId, taskId]);
  }
  activeForNode(sourceNode: string, limit = 1_000): Promise<ClaudeBackgroundTaskRow[]> {
    return this.call("active_background_tasks_for_node", [sourceNode, limit]);
  }
  activeForSession(sourceNode: string, sessionId: string, limit = 1_000): Promise<ClaudeBackgroundTaskRow[]> {
    return this.call("active_background_tasks_for_session", [sourceNode, sessionId, limit]);
  }
  terminalForNode(sourceNode: string, limit = 1_000): Promise<ClaudeBackgroundTaskRow[]> {
    return this.call("terminal_background_tasks_for_node", [sourceNode, limit]);
  }
  markStartupReconciled(sourceNode: string, keys: readonly ClaudeBackgroundTaskKey[]): Promise<number> {
    return this.call("mark_background_tasks_startup_reconciled", [sourceNode, keys]);
  }
  observeGeneration(params: ObserveClaudeBackgroundTaskGenerationParams): Promise<GenerationRow> { return this.generations.observe(params); }
  terminalizeGeneration(params: TerminalizeClaudeBackgroundTaskGenerationParams): Promise<TerminalizeClaudeBackgroundTaskGenerationResult> {
    return this.generations.terminalize(params);
  }
  getGeneration(sourceNode: string, sessionId: string, sdkSessionId: string, taskId: string, initiatingToolUseId: string): Promise<GenerationRow | null> {
    return this.generations.get(sourceNode, sessionId, sdkSessionId, taskId, initiatingToolUseId);
  }
  activeGenerationsForNode(params: { sourceNode: string; updatedBefore: Date; limit: number }): Promise<GenerationRow[]> {
    return this.generations.activeForNode(params);
  }
  activeGenerationsForExecution(
    sourceNode: string,
    sessionId: string,
    runnerRegistrationId: string,
    executionCommandId: string,
    limit = 1_000,
  ): Promise<GenerationRow[]> {
    return this.generations.activeForExecution(sourceNode, sessionId, runnerRegistrationId, executionCommandId, limit);
  }
  resolveGeneration(sourceNode: string, sessionId: string, sdkSessionId: string, taskId: string): Promise<ResolveClaudeBackgroundTaskGenerationResult> {
    return this.generations.resolve(sourceNode, sessionId, sdkSessionId, taskId);
  }

  private call<T>(operation: ClaudeRuntimeOperation, args: unknown[]): Promise<T> {
    return this.transport.request<T>("claude-runtime", operation, args);
  }
}

type SessionPageBindingOperation =
  | "enqueue" | "get" | "list_for_sessions" | "list_due" | "mark_page_bound" | "mark_legacy_completed" | "mark_failure";

export class SessionPageBindingHostClient {
  private readonly transport: PersistenceHostTransport;
  constructor(config: HostClientConfig) { this.transport = new PersistenceHostTransport(config); }
  enqueue(input: EnqueueSessionPageBinding): Promise<SessionPageBindingRow> { return this.call("enqueue", [input]); }
  get(sessionId: string): Promise<SessionPageBindingRow | null> { return this.call("get", [sessionId]); }
  listForSessions(sessionIds: string[]): Promise<SessionPageBindingRow[]> { return this.call("list_for_sessions", [sessionIds]); }
  listDue(nodeId: string, limit = 50): Promise<SessionPageBindingRow[]> { return this.call("list_due", [nodeId, limit]); }
  async markPageBound(sessionId: string): Promise<void> { await this.call("mark_page_bound", [sessionId]); }
  async markLegacyCompleted(sessionId: string): Promise<void> { await this.call("mark_legacy_completed", [sessionId]); }
  async markFailure(sessionId: string, step: "page" | "legacy", error: string, manualRepair: boolean): Promise<void> {
    await this.call("mark_failure", [sessionId, step, error, manualRepair]);
  }

  private call<T>(operation: SessionPageBindingOperation, args: unknown[]): Promise<T> {
    return this.transport.request<T>("session-page-bindings", operation, args);
  }
}
