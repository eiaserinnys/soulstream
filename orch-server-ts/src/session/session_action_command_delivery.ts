import { randomUUID } from "node:crypto";

import type { AttachmentPathBinding } from "@soulstream/wire-schema/attachments";
import {
  buildCanonicalDeliveryPayload,
} from "@soulstream/wire-schema/delivery";

import type {
  RegisterSessionDeliveryResult,
  SessionDeliveryRow,
} from "@soulstream/wire-schema/session-delivery";
import type { RegisterSessionDeliveryRequest } from "@soulstream/mcp-contract";

import {
  humanDeadLetterFailure,
  type SessionDeliveryFailure,
} from "../control_plane/persistence_host_routes.js";
import type { SessionDeliveryRepository } from
  "../control_plane/repositories/session_delivery_repository.js";
import type { NodeCommandResponse } from "../node/pending_commands.js";
import type { InterveneNodeCommandPayload } from "./session_action_command_payloads.js";
import type { SessionCommandRouter } from "./session_command_router.js";
import {
  executeInterveneCommand,
  type SessionActionCommandDispatchOptions,
  type SessionActionResponse,
} from "./session_action_command_errors.js";

export type SessionActionDeliveryRepository =
  Pick<SessionDeliveryRepository, "register">
  & Partial<Pick<SessionDeliveryRepository,
    "get" | "claimAttemptForTarget" | "beginDispatch" | "markQueued" | "markRunnerHandoff" | "markUncertain"
    | "getSessionWorktreeState">>;

export type PreClaimedIntervention = {
  repository: SessionActionDeliveryRepository;
  deliveryId: string;
  attemptToken: string;
};

export type InterventionVerdict =
  | { deferredAck: NodeCommandResponse }
  | { resumeRejected: string };

type WarnSink = (fields: Record<string, unknown>, message: string) => void;

/** 노드가 dispatch를 시작하며 잡던 임대와 같은 길이. 노드가 답하기 전에 만료되면 같은 글이 다시 전달된다. */
const PRE_CLAIM_LEASE_MS = 120_000;

export interface DurableHumanInterventionInput {
  agentSessionId: string;
  sourceSessionId?: string | undefined;
  text: string;
  user: string;
  conversationText?: string;
  attachmentPaths?: readonly string[] | null;
  attachmentIds?: readonly string[] | null;
  attachmentBindings?: ReadonlyArray<AttachmentPathBinding> | null;
  contextItems?: ReadonlyArray<Record<string, unknown>> | null;
  callerInfo?: Record<string, unknown> | null;
  deliveryId?: string;
  completionId?: string;
  relationKey?: string;
  source?: string;
  createdAt?: string;
}

export interface DurableHumanInterventionRegistration {
  deliveryId: string;
  completionId: string;
  relationKey: string;
  source: string;
  createdAt: Date;
  payloadHash: string;
  payload: Record<string, unknown>;
  conflict: boolean;
}

export async function registerDurableHumanIntervention(
  register: (params: RegisterSessionDeliveryRequest) =>
    Promise<RegisterSessionDeliveryResult>,
  input: DurableHumanInterventionInput,
): Promise<DurableHumanInterventionRegistration> {
  const deliveryId = input.deliveryId ?? randomUUID();
  const completionId = input.completionId ?? `message:${deliveryId}`;
  const relationKey = input.relationKey
    ?? `user_message:${input.agentSessionId}:${deliveryId}`;
  const source = input.source ?? "user_message";
  const createdAt = parseDurableCreatedAt(input.createdAt);
  const canonical = buildCanonicalDeliveryPayload({
    text: input.text,
    conversationText: input.conversationText,
    user: input.user,
    source,
    completionId,
    relationKey,
    attachmentPaths: input.attachmentPaths,
    attachmentIds: input.attachmentIds,
    attachmentBindings: input.attachmentBindings,
    context: input.contextItems,
    callerInfo: input.callerInfo,
  });
  const registered = await register({
    deliveryId,
    targetSessionId: input.agentSessionId,
    ...(input.sourceSessionId ? { sourceSessionId: input.sourceSessionId } : {}),
    relationKey,
    completionId,
    intent: "human_live_steer",
    source,
    payloadHash: canonical.payloadHash,
    payload: canonical.payload,
    createdAt,
  });
  return {
    deliveryId,
    completionId,
    relationKey,
    source,
    createdAt,
    payloadHash: canonical.payloadHash,
    payload: canonical.payload,
    conflict: registered.conflict,
  };
}

export async function admitDurableHumanIntervention(
  options: {
    router: Pick<SessionCommandRouter, "requireNodeForExistingSession">;
    deliveryRepositoryProvider?: () => Promise<SessionActionDeliveryRepository>;
  },
  payload: InterveneNodeCommandPayload,
  workerRelay = false,
  onInserted?: Parameters<SessionActionDeliveryRepository["register"]>[2],
  onMatched?: Parameters<SessionActionDeliveryRepository["register"]>[3],
  sourceSessionId?: string,
): Promise<{
  payload: InterveneNodeCommandPayload;
  deliveryId?: string;
  conflict: boolean;
  preClaim?: PreClaimedIntervention;
}> {
  if (
    options.deliveryRepositoryProvider === undefined
    || (
      payload.delivery_intent !== undefined
      && payload.delivery_intent !== "human_live_steer"
    )
  ) {
    return { payload, conflict: false };
  }
  const repository = await options.deliveryRepositoryProvider();
  let stored: RegisterSessionDeliveryResult | undefined;
  const registered = await registerDurableHumanIntervention(
    async (params) => (stored = await (onInserted || onMatched
      ? repository.register(params, workerRelay, onInserted, onMatched)
      : workerRelay ? repository.register(params, true) : repository.register(params))),
    {
      agentSessionId: payload.agentSessionId,
      sourceSessionId,
      text: payload.text,
      user: payload.user,
      conversationText: payload._conversation_text,
      attachmentPaths: payload.attachment_paths,
      attachmentIds: payload.attachment_ids,
      attachmentBindings: payload.attachment_bindings,
      contextItems: payload.extra_context_items,
      callerInfo: payload.caller_info,
      deliveryId: payload.delivery_id,
      completionId: payload.completion_id,
      relationKey: payload.relation_key,
      source: payload.source,
      createdAt: payload.created_at,
    },
  );
  const {
    delivery_pre_dispatched: _preDispatched,
    delivery_payload_hash: _payloadHash,
    delivery_attempt_count: _attemptCount,
    ...requested
  } = payload;
  const claimed = await claimForConnectedNode(options.router, repository, stored!, payload.agentSessionId);
  return {
    payload: {
      ...requested,
      delivery_id: registered.deliveryId,
      delivery_intent: "human_live_steer",
      source: registered.source,
      completion_id: registered.completionId,
      relation_key: registered.relationKey,
      created_at: registered.createdAt.toISOString(),
      ...(claimed ? {
        delivery_attempt_token: claimed.attemptToken,
        delivery_pre_dispatched: true,
        delivery_payload_hash: claimed.row.payload_hash,
        delivery_attempt_count: claimed.row.attempt_count,
      } : {}),
    },
    deliveryId: registered.deliveryId,
    conflict: registered.conflict,
    ...(claimed ? {
      preClaim: { repository, deliveryId: registered.deliveryId, attemptToken: claimed.attemptToken },
    } : {}),
  };
}

/**
 * 노드가 끊긴 동안에는 claim하지 않는다. 잡아 두면 임대 만료가 시도 횟수를 올려,
 * 노드가 돌아온 뒤 그 글이 재시도로 보류되고 이어 실행되지 않는다. 연결 확인이 실패해도
 * 요청은 막지 않는다. 실제 오류는 이어지는 전달이 알린다.
 */
async function claimForConnectedNode(
  router: Pick<SessionCommandRouter, "requireNodeForExistingSession">,
  repository: SessionActionDeliveryRepository,
  stored: RegisterSessionDeliveryResult,
  agentSessionId: string,
): Promise<{ row: SessionDeliveryRow; attemptToken: string } | null> {
  if (stored.conflict) return null;
  return await claimPendingRowForConnectedNode(router, repository, stored.row, agentSessionId);
}

async function claimPendingRowForConnectedNode(
  router: Pick<SessionCommandRouter, "requireNodeForExistingSession">,
  repository: SessionActionDeliveryRepository,
  row: SessionDeliveryRow,
  agentSessionId: string,
): Promise<{ row: SessionDeliveryRow; attemptToken: string } | null> {
  if (repository.claimAttemptForTarget === undefined || row.state !== "pending") {
    return null;
  }
  try {
    await router.requireNodeForExistingSession(agentSessionId);
  } catch {
    return null;
  }
  const attemptToken = `orch:${randomUUID()}`;
  const claimed = await repository.claimAttemptForTarget(
    row.delivery_id, agentSessionId, attemptToken, PRE_CLAIM_LEASE_MS,
  );
  return claimed ? { row: claimed, attemptToken } : null;
}

export type DurableRegisteredInterventionOptions = SessionActionCommandDispatchOptions & {
  deliveryRepositoryProvider?: () => Promise<SessionActionDeliveryRepository>;
  moveToPersistentRunNode?: (targetSessionId: string) => Promise<void>;
  warn?: WarnSink;
};

export async function sendDurableRegisteredIntervention(
  options: DurableRegisteredInterventionOptions,
  payload: InterveneNodeCommandPayload,
): Promise<SessionActionResponse> {
  const deliveryId = payload.delivery_id;
  if (!deliveryId || options.deliveryRepositoryProvider === undefined) {
    return await executeInterveneCommand(options, payload, deliveryId, undefined, true);
  }
  const repository = await options.deliveryRepositoryProvider();
  const row = await repository.get?.(deliveryId) ?? null;
  if (!row) {
    return await executeInterveneCommand(options, payload, deliveryId, undefined, true);
  }
  const existing = existingDeliveryResult(row, payload, deliveryId);
  if (existing) return existing;
  await options.moveToPersistentRunNode?.(payload.agentSessionId);
  const claimed = await claimPendingRowForConnectedNode(
    options.router, repository, row, payload.agentSessionId,
  );
  if (claimed) {
    const {
      delivery_pre_dispatched: _preDispatched,
      delivery_payload_hash: _payloadHash,
      delivery_attempt_count: _attemptCount,
      ...requested
    } = payload;
    const dispatchPayload: InterveneNodeCommandPayload = {
      ...requested,
      delivery_attempt_token: claimed.attemptToken,
      delivery_pre_dispatched: true,
      delivery_payload_hash: claimed.row.payload_hash,
      delivery_attempt_count: claimed.row.attempt_count,
    };
    const warn: WarnSink = options.warn ?? (() => {});
    return await executeInterveneCommand(
      options,
      dispatchPayload,
      deliveryId,
      async (verdict) => await settleInterventionDelivery({
        verdict,
        preClaim: { repository, deliveryId, attemptToken: claimed.attemptToken },
        agentSessionId: payload.agentSessionId,
        deliveryId,
        detached: false,
        warn,
      }),
      true,
    );
  }
  const current = await repository.get?.(deliveryId) ?? null;
  const raced = current ? existingDeliveryResult(current, payload, deliveryId) : null;
  if (raced) return raced;
  return await executeInterveneCommand(options, payload, deliveryId, undefined, true);
}

function existingDeliveryResult(
  row: SessionDeliveryRow,
  payload: InterveneNodeCommandPayload,
  deliveryId: string,
): SessionActionResponse | null {
  if (row.target_session_id !== null && row.target_session_id !== payload.agentSessionId) {
    return { status: 422, body: { error: {
      code: "DELIVERY_TARGET_MISMATCH",
      message: `Delivery ${deliveryId} targets another session`,
    } } };
  }
  if (
    row.state === "queued"
    || row.state === "delivered"
    || row.state === "consumed"
    || row.aggregate_state === "delivered"
    || row.aggregate_state === "consumed"
  ) {
    return queuedDeliveryResponse(payload.agentSessionId, deliveryId, "durable_existing");
  }
  if (row.state === "claimed" || row.state === "dispatching") {
    return queuedDeliveryResponse(payload.agentSessionId, deliveryId, "durable_in_flight");
  }
  if (
    row.state === "uncertain"
    || row.state === "superseded"
    || row.aggregate_state === "dead_letter"
  ) {
    return { status: 422, body: { error: {
      code: "DELIVERY_NOT_SENDABLE",
      message: `Delivery ${deliveryId} is ${row.state}`,
    } } };
  }
  return null;
}

function queuedDeliveryResponse(
  agentSessionId: string,
  deliveryId: string,
  reason: string,
): SessionActionResponse {
  return { status: 200, body: {
    type: "intervene_ack",
    status: "ok",
    outcome: "queued",
    agentSessionId,
    deliveryId,
    delivered: false,
    consumeWhen: "next_turn",
    reason,
  } };
}

/**
 * 노드가 장부 기록을 맡긴 결과를 적는다. 호출자가 이미 durable ACK를 받았으면(detached)
 * 영구 거절은 장부 상태와 무관하게 알린다.
 */
export async function settleInterventionDelivery(input: {
  verdict: InterventionVerdict;
  preClaim?: PreClaimedIntervention;
  agentSessionId: string;
  deliveryId: string;
  detached: boolean;
  onSessionDeliveryFailed?: (failure: SessionDeliveryFailure) => void;
  warn: WarnSink;
}): Promise<void> {
  const { verdict, preClaim, agentSessionId, deliveryId, warn } = input;
  const rejection = "resumeRejected" in verdict
    ? `RESUME_REJECTED: ${verdict.resumeRejected}`
    : undefined;
  let closed: SessionDeliveryRow | null = null;
  try {
    if (preClaim) {
      closed = "deferredAck" in verdict
        ? await recordDeferredAck(preClaim, verdict.deferredAck, warn)
        : await preClaim.repository.markUncertain?.(deliveryId, preClaim.attemptToken, rejection) ?? null;
    }
  } catch (err) {
    warn({ err, deliveryId }, "Intervention delivery ledger record failed");
  }
  const failure = input.detached && rejection !== undefined
    ? { agentSessionId, deliveryId, reason: rejection }
    : humanDeadLetterFailure(closed);
  if (failure) input.onSessionDeliveryFailed?.(failure);
}

async function recordDeferredAck(
  { repository, deliveryId, attemptToken }: PreClaimedIntervention,
  ack: NodeCommandResponse,
  warn: WarnSink,
): Promise<SessionDeliveryRow | null> {
  await repository.beginDispatch?.(deliveryId, attemptToken);
  if (ack.outcome === "queued" || ack.outcome === "auto_resumed" || ack.outcome === "delivered") {
    await repository.markQueued?.(deliveryId, attemptToken);
    if (ack.outcome === "delivered") {
      try {
        await repository.markRunnerHandoff?.([deliveryId]);
      } catch (err) {
        warn({ err, deliveryId }, "Delivery ledger runner-handoff mark failed");
      }
    }
    return null;
  }
  return await repository.markUncertain?.(
    deliveryId,
    attemptToken,
    ack.delivered === null ? "runner_receipt_unknown" : "delivery_result_not_accepted",
  ) ?? null;
}

function parseDurableCreatedAt(value: string | undefined): Date {
  if (value === undefined) return new Date();
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("created_at must be an ISO timestamp");
  }
  return parsed;
}

