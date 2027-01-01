import { randomUUID } from "node:crypto";

import type { Logger } from "pino";

import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import {
  isDeliveryIntent,
  type DeliveryIntent,
  type SessionDeliveryRow,
} from "@soulstream/wire-schema/session-delivery";
import type { SessionDeliveryHostClient, ClaudeRuntimeHostClient } from "../control_plane/persistence_host_clients.js";

import type {
  AddInterventionParams,
  AddInterventionResult,
} from "./task_intervention_route.js";
import type { InterventionMessage, Task } from "./task_models.js";
import { loadOrRegisterDelivery } from "./task_delivery_registration.js";
import {
  DELIVERY_NOTIFICATION_MAX_ATTEMPTS,
  deliveryRetryDelayMs,
  notificationOldestAllowedCreatedAt,
  notificationRetryAt,
} from "./session_delivery_notification_policy.js";
import { buildNotificationOutboxPayload, isNotificationDeliveryIntent } from
  "./session_delivery_notification_payload.js";
import { projectNotificationReceipt } from "./notification_receipt_projection.js";
import { RESUME_REJECTED_CODE, ResumeRejectedError } from "./resume_rejected_error.js";
import { NodeResponseRejectedError } from "./state/node_response_handling.js";
import { INSTRUCTION_UNCERTAIN_REASON } from "./state/node_instruction_decision.js";
import {
  discardConsumedRunnerIntervention,
  matchesConsumedDelivery,
} from "./consumed_runner_intervention.js";
import type { ClaudeBackgroundConsumptionProof } from
  "./claude_background_result_consumption.js";
import { recordClaudeBackgroundRelationConsumption } from
  "./claude_background_relation_consumption.js";

export type DeliveryLedgerAdmission =
  | { kind: "legacy" }
  | { kind: "suppressed"; deliveryId: string; reason: string }
  | { kind: "already_accepted"; deliveryId: string; reason: string }
  | { kind: "admitted"; deliveryId: string; row: SessionDeliveryRow; preDispatched?: boolean };

const RESERVATION_CONFLICT_RETRY_MAX_DELAY_MS = 10_000;

type LedgerRepository = Pick<
  SessionDeliveryHostClient,
  "register" | "claimAttemptForTarget" | "beginDispatch" | "get"
  | "markQueued" | "markRunnerHandoff" | "markDelivered"
  | "markUncertain" | "markConsumed" | "markConsumedByRelation"
  | "recordRelationConsumed"
  | "retryDeliveryAttempt" | "markPendingSuperseded"
> & Partial<Pick<SessionDeliveryHostClient, "deferUnstartedWebhook">> & {
  notifications: Pick<
    SessionDeliveryHostClient["notifications"],
    "stageWithQueuedDelivery" | "get" | "markPublished" | "retry"
  >;
};

export class TaskDeliveryLedgerGate {
  constructor(
    private readonly enabled: boolean,
    private readonly repository?: LedgerRepository,
    private readonly backgroundRepository?: Pick<
      ClaudeRuntimeHostClient,
      "resolveGeneration"
    >,
    private readonly sourceNode?: string,
    private readonly logger?: Pick<Logger, "warn">,
  ) {}

  async admit(params: AddInterventionParams): Promise<DeliveryLedgerAdmission> {
    if (!this.enabled || !isLedgerControlled(params)) {
      return { kind: "legacy" };
    }
    const preDispatched = preDispatchedAdmission(params);
    if (preDispatched) return preDispatched;
    const repository = this.requireRepository();
    if (!params.deliveryId || !params.relationKey || !params.completionId) {
      throw new Error(
        `Delivery identity required for ${params.deliveryIntent}: delivery_id, relation_key, completion_id`,
      );
    }
    const registrationParams = {
      ...params,
      deliveryId: params.deliveryId,
      relationKey: params.relationKey,
      completionId: params.completionId,
    };
    const registered = await loadOrRegisterDelivery(repository, registrationParams);
    if (registered.kind === "identity_mismatch") {
      return {
        kind: "suppressed",
        deliveryId: params.deliveryId,
        reason: "delivery_identity_mismatch",
      };
    }
    if (registered.conflict) {
      return {
        kind: "suppressed",
        deliveryId: registered.row.delivery_id,
        reason: "identity_conflict_uncertain",
      };
    }
    if (
      registered.row.state === "claimed"
      && registered.row.target_session_id !== params.agentSessionId
    ) {
      return {
        kind: "suppressed",
        deliveryId: registered.row.delivery_id,
        reason: "delivery_target_changed",
      };
    }
    const accepted = alreadyAccepted(registered.row, params);
    if (accepted) return accepted;
    if (registered.row.aggregate_state === "consumed") {
      return {
        kind: "suppressed",
        deliveryId: registered.row.delivery_id,
        reason: "delivery_consumed",
      };
    }
    if (registered.row.aggregate_state === "dead_letter") {
      return {
        kind: "suppressed",
        deliveryId: registered.row.delivery_id,
        reason: "delivery_dead_letter",
      };
    }
    if (registered.row.state === "claimed") {
      if (!params.deliveryAttemptToken || registered.row.attempt_token !== params.deliveryAttemptToken) {
        return {
          kind: "suppressed",
          deliveryId: registered.row.delivery_id,
          reason: "delivery_claimed",
        };
      }
      return {
        kind: "admitted",
        deliveryId: registered.row.delivery_id,
        row: registered.row,
      };
    }
    const explicitQueuedIntent =
      registered.row.state === "queued" && !params.deliveryAttemptToken;
    if (registered.row.state !== "pending" && !explicitQueuedIntent) {
      return {
        kind: "suppressed",
        deliveryId: registered.row.delivery_id,
        reason: `delivery_${registered.row.state}`,
      };
    }

    const claimed = await repository.claimAttemptForTarget(
      registered.row.delivery_id,
      params.agentSessionId,
      params.deliveryAttemptToken ?? `route:${randomUUID()}`,
    );
    if (!claimed) {
      const current = await repository.get(registered.row.delivery_id);
      if (current) {
        if (current.state === "claimed" && current.target_session_id !== params.agentSessionId) {
          return {
            kind: "suppressed",
            deliveryId: current.delivery_id,
            reason: "delivery_target_changed",
          };
        }
        const accepted = alreadyAccepted(current, params);
        if (accepted) return accepted;
      }
      return {
        kind: "suppressed",
        deliveryId: registered.row.delivery_id,
        reason: current?.state === "pending" ? "target_unavailable" : "concurrent_claim",
      };
    }
    return { kind: "admitted", deliveryId: claimed.delivery_id, row: claimed };
  }

  async beginDispatch(
    admission: DeliveryLedgerAdmission,
  ): Promise<DeliveryLedgerAdmission> {
    if (admission.kind !== "admitted" || admission.preDispatched) return admission;
    const dispatching = await this.requireRepository().beginDispatch(
      admission.deliveryId,
      admission.row.attempt_token ?? undefined,
    );
    if (!dispatching) {
      const current = await this.requireRepository().get(admission.deliveryId);
      return {
        kind: "suppressed",
        deliveryId: admission.deliveryId,
        reason: current
          ? `delivery_${current.state}_before_dispatch`
          : "delivery_missing_before_dispatch",
      };
    }
    return { ...admission, row: dispatching };
  }

  async discardIfConsumed(
    message: InterventionMessage,
    task: Task,
  ): Promise<boolean> {
    if (!this.enabled || !isControlledMessage(message) || !message.deliveryId) return false;
    const row = await this.requireRepository().get(message.deliveryId);
    if (!matchesConsumedDelivery(row, message)) return false;
    await discardConsumedRunnerIntervention(task, message.deliveryId);
    return true;
  }

  async recordResult(
    admission: DeliveryLedgerAdmission,
    result: AddInterventionResult,
  ): Promise<void> {
    if (admission.kind !== "admitted" || admission.preDispatched) return;
    const repository = this.requireRepository();
    if ("queued" in result || "autoResumed" in result) {
      const disposition = "queued" in result ? "queued" : "auto_resume";
      const attemptToken = admission.row.attempt_token;
      const targetSessionId = admission.row.target_session_id;
      if (!attemptToken || !targetSessionId) {
        throw new Error(`Delivery ${admission.deliveryId} lost its attempt token`);
      }
      if (isNotificationDeliveryIntent(admission.row.intent)) {
        const staged = await repository.notifications.stageWithQueuedDelivery({
          deliveryId: admission.deliveryId,
          attemptToken,
          targetSessionId,
          disposition,
          payload: buildNotificationOutboxPayload(admission.row, disposition),
        });
        if (!staged) {
          throw new Error(`Delivery ${admission.deliveryId} could not stage notification`);
        }
      } else {
        const queued = await repository.markQueued(admission.deliveryId, attemptToken);
        if (!queued) {
          const current = await repository.get(admission.deliveryId);
          const sameQueuedDelivery = current?.state === "queued"
            && current.delivery_id === admission.row.delivery_id
            && current.target_session_id === admission.row.target_session_id
            && current.intent === admission.row.intent
            && current.relation_key === admission.row.relation_key
            && current.completion_id === admission.row.completion_id
            && current.payload_hash === admission.row.payload_hash;
          if (!sameQueuedDelivery) {
            throw new Error(`Delivery ${admission.deliveryId} lost queued-state CAS`);
          }
        }
      }
      return;
    }
    if ("delivered" in result && result.delivered === true) {
      const attemptToken = admission.row.attempt_token;
      if (!attemptToken) {
        throw new Error(`Delivery ${admission.deliveryId} lost its attempt token`);
      }
      await repository.markQueued(
        admission.deliveryId,
        attemptToken,
      );
      try {
        await repository.markRunnerHandoff([admission.deliveryId]);
      } catch (err) {
        this.logger?.warn(
          { err, deliveryId: admission.deliveryId },
          "delivery ledger runner-handoff mark failed",
        );
      }
      return;
    }
    const attemptToken = admission.row.attempt_token;
    if (!attemptToken) {
      throw new Error(`Delivery ${admission.deliveryId} lost its attempt token`);
    }
    // An instruction whose handoff result is unknown is never resent
    // automatically. The row stays `uncertain` so a person sees it after a
    // restart too.
    const uncertain = await repository.markUncertain(
      admission.deliveryId,
      attemptToken,
      "delivered" in result && result.delivered === null
        ? INSTRUCTION_UNCERTAIN_REASON
        : "delivery_result_not_accepted",
    );
    if (!uncertain) {
      throw new Error(`Delivery ${admission.deliveryId} lost uncertain-state CAS`);
    }
  }

  async deferFailureToCoordinator(
    admission: DeliveryLedgerAdmission,
    error?: unknown,
    closeOnWorktreeBusy?: true,
  ): Promise<void> {
    if (admission.kind !== "admitted" || admission.preDispatched) return;
    if (error instanceof ResumeRejectedError) {
      // 다시 보내도 같은 거절이 나므로 coordinator 재시도에 맡기지 않고 이 attempt를 닫는다.
      const attemptToken = admission.row.attempt_token;
      if (!attemptToken) {
        throw new Error(`Delivery ${admission.deliveryId} lost its attempt token`);
      }
      await this.requireRepository().markUncertain(
        admission.deliveryId,
        attemptToken,
        `${RESUME_REJECTED_CODE}: ${error.message}`,
      );
      return;
    }
    if (
      closeOnWorktreeBusy
      && error instanceof NodeResponseRejectedError
      && error.verdict.facts.reason === "worktree_busy"
    ) {
      const attemptToken = admission.row.attempt_token;
      if (!attemptToken) {
        throw new Error(`Delivery ${admission.deliveryId} lost its attempt token`);
      }
      await this.requireRepository().markUncertain(
        admission.deliveryId,
        attemptToken,
        `worktree_busy: ${error.message}`,
      );
      return;
    }
    // The end-to-end coordinator owns retry scheduling. Keeping the attempt token
    // intact lets a cross-node fallback reuse the same fenced attempt token.
  }

  async recordReservationRetry(
    admission: DeliveryLedgerAdmission,
    retryAt: string,
  ): Promise<"scheduled" | "parked" | "lost"> {
    if (admission.kind !== "admitted") return "lost";
    const attemptToken = admission.row.attempt_token;
    if (!attemptToken) return "lost";
    const requestedDueAt = new Date(retryAt);
    if (!Number.isFinite(requestedDueAt.getTime())) {
      throw new Error(`Delivery ${admission.deliveryId} has an invalid reservation retry time`);
    }
    const exhausted =
      admission.row.attempt_count + 1 >= DELIVERY_NOTIFICATION_MAX_ATTEMPTS
      || admission.row.created_at <= notificationOldestAllowedCreatedAt();
    const repository = this.requireRepository();
    if (exhausted) {
      const parked = await repository.retryDeliveryAttempt(
        admission.deliveryId,
        attemptToken,
        "automatic attempt retry budget exhausted; explicit intent required",
        0,
      );
      return parked ? "parked" : "lost";
    }
    // All three candidates become durations before the minimum is taken: the
    // requested instant is the only one that came from another clock, and
    // mixing it with locally derived instants let skew pick the wrong bound.
    const retryDelayMs = Math.max(0, Math.min(
      requestedDueAt.getTime() - Date.now(),
      deliveryRetryDelayMs(admission.row.attempt_count),
      RESERVATION_CONFLICT_RETRY_MAX_DELAY_MS,
    ));
    const retried = await repository.retryDeliveryAttempt(
      admission.deliveryId,
      attemptToken,
      "reservation_in_flight",
      retryDelayMs,
    );
    return retried ? "scheduled" : "lost";
  }

  async recordNotificationPublished(
    admission: DeliveryLedgerAdmission,
    targetReceiptId: string,
  ): Promise<void> {
    if (admission.kind !== "admitted") return;
    if (!isNotificationDeliveryIntent(admission.row.intent)) return;
    const attemptToken = admission.row.attempt_token;
    if (!attemptToken) return;
    await projectNotificationReceipt(
      this.requireRepository().notifications,
      admission.deliveryId,
      attemptToken,
      targetReceiptId,
    );
  }

  async recordNotificationFailure(
    admission: DeliveryLedgerAdmission,
    error: string,
  ): Promise<void> {
    if (admission.kind !== "admitted") return;
    if (!isNotificationDeliveryIntent(admission.row.intent)) return;
    const attemptToken = admission.row.attempt_token;
    if (!attemptToken) return;
    await this.requireRepository().notifications.retry(
      admission.deliveryId,
      attemptToken,
      error,
      notificationRetryAt(admission.row.attempt_count),
      DELIVERY_NOTIFICATION_MAX_ATTEMPTS,
      notificationOldestAllowedCreatedAt(),
    );
  }

  async recordConsumed(
    message: InterventionMessage,
    task: Task,
    consumedTurnId?: string,
  ): Promise<void> {
    if (!this.enabled || !isControlledMessage(message)) return;
    const resolvedConsumedTurnId = consumedTurnId
      ?? `event:${task.lastEventId ?? "unknown"}`;
    const repository = this.requireRepository();
    if (isInlineChildCompletion(message)) {
      await repository.recordRelationConsumed({
        relationKey: message.relationKey,
        completionId: message.completionId,
        callerSessionId: task.agentSessionId,
        consumedTurnId: resolvedConsumedTurnId,
      });
    }
    if (message.deliveryId) {
      const consumed = await repository.markConsumed(
        message.deliveryId,
        resolvedConsumedTurnId,
      );
      if (!consumed && requiresExactDeliveryConsumption(message)) {
        const existing = await repository.get(message.deliveryId);
        if (!existing || !isTerminalDeliveryDisposition(existing)) {
          throw new Error(
            `Exact delivery consumption did not reach consumed state: ${message.deliveryId}`,
          );
        }
      }
    }
  }

  async recordRuntimeFollowupRelationConsumed(
    task: Task,
    proof: ClaudeBackgroundConsumptionProof,
    consumedTurnId: string,
  ): Promise<boolean> {
    if (
      !this.enabled
      || !this.backgroundRepository
      || !this.sourceNode
    ) {
      return false;
    }
    return await recordClaudeBackgroundRelationConsumption(
      this.requireRepository(),
      this.backgroundRepository,
      this.sourceNode,
      task,
      proof,
      consumedTurnId,
    );
  }

  async recordConsumptionFailure(
    message: InterventionMessage,
    error: unknown,
  ): Promise<void> {
    if (!this.enabled || !isControlledMessage(message) || !message.deliveryId) return;
    const detail = error instanceof Error ? error.message : String(error);
    await this.requireRepository().markUncertain(
      message.deliveryId,
      undefined,
      `delivery consumption bookkeeping failed: ${detail}`,
    );
  }

  async deferWebhookBeforeTurn(
    message: InterventionMessage,
    reason: string,
    phase: "before_runner" | "before_model",
  ): Promise<boolean> {
    if (!this.enabled || message.source !== "external"
      || message.callerInfo?.transport !== "webhook"
      || !message.deliveryId || !message.deliveryAttemptToken) return false;
    const { deliveryId, deliveryAttemptToken } = message;
    const repository = this.requireRepository();
    try {
      if (repository.deferUnstartedWebhook) {
        const deferred = await repository.deferUnstartedWebhook(deliveryId, deliveryAttemptToken, reason, phase);
        if (deferred?.state === "pending" || deferred?.aggregate_state === "dead_letter") return true;
      }
    } catch (error) {
      this.logger?.warn({ err: error, deliveryId }, "Webhook refusal could not be acknowledged");
    }
    // A missing response can mean the write committed. The same-token
    // transitions park an outstanding claim on older hosts without spending
    // its retry budget, and cannot touch a committed or later attempt.
    const current = await repository.get(deliveryId);
    if (current?.state === "pending" || current?.aggregate_state === "dead_letter") return true;
    if (current?.attempt_token === deliveryAttemptToken &&
      (current.state === "claimed" || current.state === "dispatching")) {
      await repository.beginDispatch(deliveryId, deliveryAttemptToken);
      await repository.markQueued(deliveryId, deliveryAttemptToken);
    }
    return false;
  }

  /**
   * Closes a delivery whose execution admission failed before any turn started.
   *
   * The delivery was never consumed, so it must not become `consumed`. The
   * existing uncertain/dead_letter disposition is the terminal state for this
   * input; a later duplicate is suppressed by admission instead of resumed.
   */
  async recordAdmissionFailure(
    message: InterventionMessage,
    reason: string,
  ): Promise<void> {
    if (!this.enabled || !isControlledMessage(message) || !message.deliveryId) return;
    await this.requireRepository().markUncertain(
      message.deliveryId,
      undefined,
      reason,
    );
  }

  async recordPendingSuperseded(
    message: InterventionMessage,
    reason: string,
  ): Promise<boolean> {
    if (!this.enabled || !isControlledMessage(message) || !message.deliveryId) {
      return false;
    }
    const superseded = await this.requireRepository().markPendingSuperseded(
      message.deliveryId,
      reason,
    );
    return superseded?.state === "superseded";
  }

  async recordRunnerHandoff(
    messages: readonly InterventionMessage[],
  ): Promise<void> {
    if (!this.enabled) return;
    const deliveryIds = [...new Set(messages.flatMap((message) =>
      isControlledMessage(message) && message.deliveryId ? [message.deliveryId] : []))];
    if (deliveryIds.length === 0) return;
    await this.requireRepository().markRunnerHandoff(deliveryIds);
  }

  async recordTurnStarted(
    message: InterventionMessage,
    _task: Task,
  ): Promise<void> {
    if (!this.enabled || !isControlledMessage(message) || !message.deliveryId) return;
    // This hook only confirms that an active receipt exists. The receipt owner
    // immediately follows it with recordConsumed using the observed event id.
  }

  private requireRepository(): LedgerRepository {
    if (!this.repository) {
      throw new Error("Delivery ledger repository is required when runtime v2 is enabled");
    }
    return this.repository;
  }
}

function preDispatchedAdmission(
  params: AddInterventionParams,
): Extract<DeliveryLedgerAdmission, { kind: "admitted" }> | undefined {
  const { deliveryId, relationKey, completionId, deliveryIntent, deliveryAttemptToken } = params;
  if (
    params.deliveryPreDispatched !== true || !deliveryId || !relationKey || !completionId
    || !deliveryIntent || !deliveryAttemptToken || isNotificationDeliveryIntent(deliveryIntent)
  ) {
    return undefined;
  }
  const source = params.source ?? "user_message";
  const createdAt = params.deliveryCreatedAt ? new Date(params.deliveryCreatedAt) : new Date();
  const { payload } = buildCanonicalDeliveryPayload({
    text: params.text,
    conversationText: params.conversationText,
    user: params.user,
    source,
    completionId,
    relationKey,
    attachmentPaths: params.attachmentPaths,
    attachmentIds: params.attachmentIds,
    attachmentBindings: params.attachmentBindings,
    context: params.context,
    callerInfo: params.callerInfo,
  });
  return {
    kind: "admitted",
    deliveryId,
    preDispatched: true,
    row: {
      delivery_id: deliveryId,
      target_session_id: params.agentSessionId,
      source_session_id: null,
      relation_key: relationKey,
      completion_id: completionId,
      intent: deliveryIntent,
      source,
      producer_kind: null,
      producer_id: null,
      producer_terminal_revision: params.producerTerminalRevision ?? null,
      parent_delivery_id: params.parentDeliveryId ?? null,
      caller_turn_id: params.callerTurnId ?? null,
      payload_hash: params.deliveryPayloadHash ?? "",
      payload,
      state: "claimed",
      aggregate_state: "pending",
      created_at: createdAt,
      updated_at: createdAt,
      claimed_at: createdAt,
      dispatching_at: null,
      attempt_token: deliveryAttemptToken,
      attempt_expires_at: null,
      attempt_count: params.deliveryAttemptCount ?? 1,
      next_attempt_at: createdAt,
      last_error: null,
      queued_at: null,
      delivered_at: null,
      consumed_at: null,
      superseded_at: null,
      superseded_terminal_revision: null,
      target_receipt_id: null,
      target_receipt_at: null,
      consumed_reason: null,
      dead_letter_reason: null,
      dead_lettered_at: null,
    },
  };
}

function alreadyAccepted(
  row: SessionDeliveryRow,
  params: AddInterventionParams,
): Extract<DeliveryLedgerAdmission, { kind: "already_accepted" }> | undefined {
  // send_message_to_session creates human-live-steer requests with user=agent.
  // Other producers and explicit user retries retain their existing admission policy.
  if (params.deliveryIntent !== "human_live_steer" || params.user !== "agent") {
    return undefined;
  }
  if (row.target_session_id !== params.agentSessionId || row.aggregate_state === "dead_letter") {
    return undefined;
  }
  if (row.aggregate_state === "consumed") {
    return { kind: "already_accepted", deliveryId: row.delivery_id, reason: "delivery_consumed" };
  }
  // Recovery explicitly supplies the stored payload and is allowed to reclaim
  // a queued row; an ordinary duplicate request must not do so.
  if (row.state === "claimed") {
    if (params.deliveryAttemptToken && row.attempt_token === params.deliveryAttemptToken) {
      return undefined;
    }
  } else if (
    row.state !== "dispatching" && row.state !== "delivered" && row.state !== "consumed"
    && (row.state !== "queued" || params.storedDeliveryPayloadHash !== undefined)
  ) {
    return undefined;
  }
  return {
    kind: "already_accepted",
    deliveryId: row.delivery_id,
    reason: `delivery_${row.state}`,
  };
}

function requiresExactDeliveryConsumption(message: InterventionMessage): boolean {
  return isControlledMessage(message)
    || message.source === "claude_runtime_task_followup";
}

function isTerminalDeliveryDisposition(row: SessionDeliveryRow): boolean {
  return row.state === "consumed"
    || row.state === "superseded"
    || row.aggregate_state === "dead_letter";
}

export function isLedgerControlled(
  params: Pick<AddInterventionParams, "deliveryIntent">,
): params is Pick<AddInterventionParams, "deliveryIntent"> & {
  deliveryIntent: DeliveryIntent;
} {
  return isDeliveryIntent(params.deliveryIntent);
}

function isControlledMessage(
  message: Pick<InterventionMessage, "deliveryIntent">,
): boolean {
  return isDeliveryIntent(message.deliveryIntent);
}

export function isInlineChildCompletion(
  message: InterventionMessage,
): message is InterventionMessage & {
  completionId: string;
  relationKey: string;
} {
  return (
    message.deliveryIntent === "completion_notification" &&
    typeof message.completionId === "string" &&
    message.completionId.length > 0 &&
    typeof message.relationKey === "string" &&
    message.relationKey.startsWith("child_session:")
  );
}
