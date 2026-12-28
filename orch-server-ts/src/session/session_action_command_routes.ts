import { isDirectHumanSessionInput } from "../cards/card_human_session_input.js";
export { isDirectHumanSessionInput } from "../cards/card_human_session_input.js";
import { SERVICE_CALLER, isServiceCaller, type ServiceCaller } from "../auth/service_caller.js";
import { randomUUID } from "node:crypto";

import type { AttachmentPathBinding } from "@soulstream/wire-schema/attachments";
import { isCardQuestionReplyContext } from "@soulstream/wire-schema/persistent-report";
import { ProfileUseDenied } from "./profile_use_access.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MESSAGE_BODY_LIMIT } from "../conversation/conversation_messages.js";

import type { SessionDeliveryFailure } from "../control_plane/persistence_host_routes.js";
import {
  admitDurableHumanIntervention,
  settleInterventionDelivery,
  type SessionActionDeliveryRepository,
} from "./session_action_command_delivery.js";
import { inlineUploadId } from "../attachments/upload_identity.js";

import {
  invalidRequest,
  sendActionCommand,
  executeInterveneCommand,
  type SessionActionResponse,
  sendInterruptAckError,
  sendReviewAcknowledgeCommand,
  sendRealtimeAckError,
  sendToolApprovalAckError,
  type SessionActionCommandDispatchOptions,
  WORKTREE_REMOVED_CODE,
  WORKTREE_REMOVED_MESSAGE,
} from "./session_action_command_errors.js";
import { isSessionActive } from "./state/session_state_classifiers.js";
import { isRemovedTargetWorktree } from "../control_plane/repositories/session_delivery_recovery_repository.js";
import { parseObjectBody, type JsonObject } from "../http/route_validation.js";
import { recordSteeringDeliveryInvoker, requireMatchingSteeringDeliveryInvoker } from "./steering_delivery_invoker.js";
import type { WorkerSteeringSender } from "./worker_agent_steering.js";
import {
  intervenePayload,
  realtimeCreateCallPayload,
  realtimeEventPayload,
  realtimeResolveToolApprovalPayload,
  toolApprovalPayload,
  type ApprovalParams,
  type InlineAttachmentUpload,
  type InterveneNodeCommandPayload,
  type InterruptNodeCommandPayload,
  type AcknowledgeSessionReviewNodeCommandPayload,
  type SessionParams,
} from "./session_action_command_payloads.js";
import type { SessionReviewAcknowledgeFallback } from "./session_review_acknowledge_fallback.js";
import {
  requireRequestSessionAccess,
  SessionResourceAccessError,
  type SessionRequestAccessGuard,
} from "./session_resource_access.js";

export type SessionActionCallerInfoResolver = (
  request: FastifyRequest | ServiceCaller,
  bodyCallerInfo: JsonObject | undefined,
  targetSessionId: string,
) => Promise<JsonObject> | JsonObject;

export type SessionActionAttachmentAdmission = (
  caller: FastifyRequest | ServiceCaller,
  input: {
    sessionId: string;
    attachmentIds?: string[];
    attachmentPaths?: string[];
  },
) => Promise<{
  attachment_ids: string[];
  attachment_paths: string[];
  attachment_bindings: AttachmentPathBinding[];
}>;

export type SessionActionInlineAttachmentUpload = (
  caller: FastifyRequest | ServiceCaller,
  sessionId: string,
  file: InlineAttachmentUpload,
  uploadId: string,
) => Promise<{ path: string; name: string; mime: string; assetId?: string }>;

export type SessionActionCommandRouteOptions =
  SessionActionCommandDispatchOptions & {
    completionProfile?: import("./profile_use_access.js").ProfileUseAccess;
    requireResumeProfile?: (request: FastifyRequest | ServiceCaller, sessionId: string, callerSessionId?: string | null, verifiedOwner?: string | null) => Promise<void>;
    resolveWorkerCompletionCaller?: (request: FastifyRequest, targetSessionId: string, childSessionId: string | undefined, deliveryId: string | undefined) => Promise<string | null>;
    resolveWorkerSteeringSender?: (request: FastifyRequest, targetSessionId: string, callerInfo: JsonObject) => Promise<WorkerSteeringSender>;
    resolveCallerInfo?: SessionActionCallerInfoResolver;
    isWorkerRelay?: (request: FastifyRequest) => boolean;
    allowUnattributedSteering?: (request: FastifyRequest) => boolean | Promise<boolean>;
    admitAttachmentInput?: SessionActionAttachmentAdmission;
    uploadInlineAttachment?: SessionActionInlineAttachmentUpload;
    reviewAcknowledgeFallback?: SessionReviewAcknowledgeFallback;
    deliveryRepositoryProvider?: () => Promise<SessionActionDeliveryRepository>;
    commandAudit?: ReturnType<typeof import("../audit/session_command_audit.js").createSessionCommandAudit>;
    /** 중앙이 장부를 닫은 실패와, durable ACK 뒤에 거절된 글을 알린다. */
    onSessionDeliveryFailed?: (failure: SessionDeliveryFailure) => void;
    /**
     * 판 답을 처리한 뒤 결과를 알린다. handled면 intervene를 더 진행하지 않고 카드 질문 답 ACK를 돌려주고,
     * failure면 그 오류를 그대로 응답한다. undefined/void면 지금까지처럼 본문 전달로 이어진다.
     */
    acceptPersistentReportReply?: (sessionId: string, context: unknown, callerInfo: JsonObject | undefined, request: FastifyRequest | ServiceCaller) =>
      Promise<{ handled: boolean; failure?: { status: number; body: unknown } } | undefined>;
    onHumanSessionInput?: (targetSessionId: string, text: string, callerInfo: JsonObject | undefined) => Promise<void>;
    /** Moves a resting PAS to the node its saved default model names, so the message resumes it there. */
    moveToPersistentRunNode?: (targetSessionId: string) => Promise<void>;
    /** Session folder ACL for the HTTP handlers only (not the shared MCP body). */
    accessProvider?: SessionRequestAccessGuard;
  };

export const sessionActionCommandRouteAuthRequirements = {
  "POST /api/sessions/:session_id/intervene": true,
  "POST /api/sessions/:session_id/message": true,
  "POST /api/sessions/:session_id/interrupt": true,
  "POST /api/sessions/:session_id/review/acknowledge": true,
  "POST /api/sessions/:session_id/tool-approvals/:approval_id/approve": true,
  "POST /api/sessions/:session_id/tool-approvals/:approval_id/reject": true,
  "POST /api/sessions/:session_id/realtime/call": true,
  "POST /api/sessions/:session_id/realtime/events": true,
  "POST /api/sessions/:session_id/realtime/tool-approvals/:approval_id/resolve": true,
} as const;

export function registerSessionActionCommandRoutes(
  app: FastifyInstance,
  options: SessionActionCommandRouteOptions,
): void {
  app.post<{ Params: SessionParams }>(
    "/api/sessions/:session_id/intervene",
    { bodyLimit: MESSAGE_BODY_LIMIT },
    async (request, reply) => {
      const sessionId = sessionParams(request).session_id;
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionId,
      );
      if (denied) return reply;
      const result = await executeSessionIntervention(options, request, sessionId, request.body);
      return reply.code(result.status).send(result.body);
    },
  );

  app.post<{ Params: SessionParams }>(
    "/api/sessions/:session_id/review/acknowledge",
    async (request, reply) => {
      const sessionId = sessionParams(request).session_id;
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionId,
      );
      if (denied) return reply;
      const payload: AcknowledgeSessionReviewNodeCommandPayload = {
        type: "acknowledge_session_review",
        agentSessionId: sessionId,
      };
      return sendReviewAcknowledgeCommand(reply, options, payload);
    },
  );

  app.post<{ Params: SessionParams }>(
    "/api/sessions/:session_id/message",
    async (request, reply) => {
      const sessionId = sessionParams(request).session_id;
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionId,
      );
      if (denied) return reply;
      return deprecatedSessionMessage(reply, sessionId);
    },
  );

  app.post<{ Params: SessionParams }>(
    "/api/sessions/:session_id/interrupt",
    async (request, reply) => {
      const sessionId = sessionParams(request).session_id;
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionId,
      );
      if (denied) return reply;
      const payload: InterruptNodeCommandPayload = {
        type: "interrupt_session",
        agentSessionId: sessionId,
      };
      const audit = await options.commandAudit?.(request, sessionId, "stop");
      await audit?.accepted();
      let acknowledgmentUnknown = false;
      const result = await sendActionCommand(reply, options, payload, sendInterruptAckError, () => { acknowledgmentUnknown = true; });
      await audit?.outcome(reply.statusCode, { acknowledgmentUnknown });
      return result;
    },
  );

  app.post<{ Params: ApprovalParams }>(
    "/api/sessions/:session_id/tool-approvals/:approval_id/approve",
    async (request, reply) => {
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionParams(request).session_id,
      );
      if (denied) return reply;
      const payload = toolApprovalPayload(
        approvalParams(request),
        request.body,
        "approve_tool",
      );
      if (!payload.ok) return invalidRequest(reply, payload.message);
      return sendActionCommand(reply, options, payload.value, sendToolApprovalAckError);
    },
  );

  app.post<{ Params: ApprovalParams }>(
    "/api/sessions/:session_id/tool-approvals/:approval_id/reject",
    async (request, reply) => {
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionParams(request).session_id,
      );
      if (denied) return reply;
      const payload = toolApprovalPayload(
        approvalParams(request),
        request.body,
        "reject_tool",
      );
      if (!payload.ok) return invalidRequest(reply, payload.message);
      return sendActionCommand(reply, options, payload.value, sendToolApprovalAckError);
    },
  );

  app.post<{ Params: SessionParams }>(
    "/api/sessions/:session_id/realtime/call",
    async (request, reply) => {
      const sessionId = sessionParams(request).session_id;
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionId,
      );
      if (denied) return reply;
      const body = parseObjectBody(request.body);
      if (!body.ok) {
        return invalidRequest(reply, body.message);
      }

      const payload = realtimeCreateCallPayload(sessionId, body.value);
      if (!payload.ok) return invalidRequest(reply, payload.message);

      return sendActionCommand(reply, options, payload.value, sendRealtimeAckError);
    },
  );

  app.post<{ Params: SessionParams }>(
    "/api/sessions/:session_id/realtime/events",
    async (request, reply) => {
      const sessionId = sessionParams(request).session_id;
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionId,
      );
      if (denied) return reply;
      const body = parseObjectBody(request.body);
      if (!body.ok) {
        return invalidRequest(reply, body.message);
      }

      const payload = realtimeEventPayload(sessionId, body.value);
      if (!payload.ok) return invalidRequest(reply, payload.message);

      return sendActionCommand(reply, options, payload.value, sendRealtimeAckError);
    },
  );

  app.post<{ Params: ApprovalParams }>(
    "/api/sessions/:session_id/realtime/tool-approvals/:approval_id/resolve",
    async (request, reply) => {
      const denied = await requireRequestSessionAccess(
        options.accessProvider,
        request,
        reply,
        sessionParams(request).session_id,
      );
      if (denied) return reply;
      const body = parseObjectBody(request.body);
      if (!body.ok) {
        return invalidRequest(reply, body.message);
      }

      const payload = realtimeResolveToolApprovalPayload(
        approvalParams(request),
        body.value,
      );
      if (!payload.ok) return invalidRequest(reply, payload.message);

      return sendActionCommand(reply, options, payload.value, sendRealtimeAckError);
    },
  );
}

/** Shared body of the HTTP intervention route and orchestrator MCP message tool. */
export async function executeSessionIntervention(
  options: SessionActionCommandRouteOptions,
  caller: FastifyRequest | ServiceCaller,
  targetSessionId: string,
  input: unknown,
  auditSessionId?: string | null,
  verifiedOwner?: string | null,
  oauthPerson?: import("../audit/board_audit_actor.js").McpOAuthAuditIdentity,
): Promise<SessionActionResponse> {
  const body = parseObjectBody(input);
  if (!body.ok) return { status: 400, body: { error: { code: "INVALID_REQUEST", message: body.message } } };
  const payload = intervenePayload(targetSessionId, body.value);
  if (!payload.ok) return { status: 400, body: { error: { code: "INVALID_REQUEST", message: payload.message } } };
  if (options.resolveCallerInfo !== undefined) {
    payload.value.caller_info = await options.resolveCallerInfo(caller, payload.value.caller_info, targetSessionId);
  }
  const automaticNotification = payload.value.caller_info?.source === "system"
    || typeof body.value.completion_source_session_id === "string";
  // 카드 질문 장에 대한 답이면 본문을 담당 세션으로 보내지 않고 카드 답으로 접수한다. 첨부 수락과 durable 등록보다 먼저 끝낸다.
  if (options.acceptPersistentReportReply !== undefined) {
    let reply: { handled: boolean; failure?: { status: number; body: unknown } } | undefined;
    try {
      reply = await options.acceptPersistentReportReply(targetSessionId, payload.value.extra_context_items, payload.value.caller_info, caller);
    } catch (error) {
      // 카드 질문 답의 처리 예외는 일반 intervention으로 흘리지 않는다(질문을 닫으면 안 된다).
      if (isCardQuestionReplyContext(payload.value.extra_context_items)) {
        const status = typeof (error as { statusCode?: unknown }).statusCode === "number" ? (error as { statusCode: number }).statusCode : 500;
        const code = typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "CARD_QUESTION_REPLY_FAILED";
        const message = status >= 400 && status < 500 && error instanceof Error ? error.message : "카드 질문 답을 저장하지 못했습니다";
        return { status, body: { detail: { error: { code, message } } } };
      }
      if ("log" in caller) caller.log.warn({ err: error }, "Report answer update failed; delivering the user message");
    }
    if (reply?.failure) return { status: reply.failure.status, body: reply.failure.body };
    if (reply?.handled) return cardQuestionAnsweredResponse(targetSessionId);
  }
  const workerRelay = !isServiceCaller(caller) && options.isWorkerRelay?.(caller) === true;
  let workerSender: WorkerSteeringSender | undefined;
  try {
    let checkedCompletion = false;
    const relaySource = body.value.completion_source_session_id;
    if (workerRelay && (typeof relaySource === "string" || payload.value.source === "completion_notifier")) {
      auditSessionId = await options.resolveWorkerCompletionCaller?.(
        caller, targetSessionId, typeof relaySource === "string" ? relaySource : undefined, payload.value.delivery_id,
      ) ?? null;
      if (!auditSessionId) verifiedOwner = null;
      else if (options.completionProfile) {
        const source = auditSessionId;
        const profile = options.completionProfile;
        await profile.requireResume(targetSessionId, agentId => profile.requireCompletion(source, targetSessionId, agentId));
        checkedCompletion = true;
      }
    } else if (workerRelay && payload.value.caller_info?.source === "agent") {
      workerSender = await options.resolveWorkerSteeringSender?.(caller, targetSessionId, payload.value.caller_info);
      if (!workerSender) throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Authenticated steering sender required", 403);
      auditSessionId = workerSender.sessionId;
    }
    if (!checkedCompletion) await options.requireResumeProfile?.(workerRelay ? SERVICE_CALLER : caller, targetSessionId, auditSessionId, verifiedOwner);
  } catch (error) {
    if (error instanceof ProfileUseDenied || error instanceof SessionResourceAccessError) {
      return { status: error.statusCode, body: { error: { code: error.code, message: error.message } } };
    }
    throw error;
  }
  const audit = await options.commandAudit?.(caller, targetSessionId, "steer", auditSessionId, verifiedOwner, oauthPerson);
  const attributionRequired = Boolean(workerSender) || !workerRelay && (Boolean(auditSessionId || verifiedOwner) ||
    (!isServiceCaller(caller) && Boolean(options.commandAudit || options.allowUnattributedSteering) &&
      !await options.allowUnattributedSteering?.(caller)));
  const actor = audit?.actor ?? (auditSessionId || verifiedOwner ? {
    actorSessionId: auditSessionId, actorUserId: verifiedOwner,
  } : undefined);
  if (attributionRequired) {
    if (!actor || !(actor.actorSessionId || actor.actorUserId) || !options.deliveryRepositoryProvider) {
      return { status: 403, body: { error: { code: "SESSION_ACCESS_DENIED", message: "Authenticated steering sender required" } } };
    }
    if (payload.value.delivery_intent && payload.value.delivery_intent !== "human_live_steer") {
      return { status: 403, body: { error: { code: "SESSION_ACCESS_DENIED", message: "Authenticated steering requires an ordinary message delivery" } } };
    }
  }
  const warn = (fields: Record<string, unknown>, message: string) => {
    if ("log" in caller) caller.log.warn(fields, message);
    else console.warn(message, fields);
  };
  if (!automaticNotification
    && (payload.value.delivery_intent === undefined || payload.value.delivery_intent === "human_live_steer")) {
    const removed = await removedWorktreeRefusal(options, targetSessionId, warn);
    if (removed !== undefined) return removed;
  }
  // Attachments were uploaded to the node the session is on now, so resolve them to file ids there first.
  // Then move a resting PAS to its saved run node, before routing picks the node the message goes to.
  const admitted = await admitAttachmentInput(options, caller, payload.value);
  if ("response" in admitted) return admitted.response;
  await options.moveToPersistentRunNode?.(targetSessionId);
  let durable: Awaited<ReturnType<typeof admitDurableHumanIntervention>>;
  try {
    durable = await admitDurableHumanIntervention(options, admitted.payload, workerRelay, (audit || attributionRequired) ? (async (tx, id) => {
      if (actor && attributionRequired) await recordSteeringDeliveryInvoker(tx, id, actor, true, workerSender?.turnId);
      await audit?.accepted(tx, id);
    }) : undefined, attributionRequired && actor
      ? (tx, id) => requireMatchingSteeringDeliveryInvoker(tx, id, targetSessionId, actor) : undefined, workerSender?.sessionId);
  } catch (error) {
    if (error instanceof SessionResourceAccessError) {
      return { status: error.statusCode, body: { error: { code: error.code, message: error.message } } };
    }
    throw error;
  }
  if (durable.conflict) return { status: 409, body: { error: {
    code: "DELIVERY_IDENTITY_CONFLICT", message: `Delivery identity conflict: ${durable.deliveryId}`, deliveryId: durable.deliveryId,
  } } };
  if (durable.deliveryId === undefined) await audit?.accepted();
  const { ack_mode: ackMode, ...command } = durable.payload;
  const detached = ackMode === "durable" && durable.deliveryId !== undefined;
  const forward = async (): Promise<SessionActionResponse> => {
    const response = await executeInterveneCommand(options, command, durable.deliveryId,
      durable.deliveryId === undefined ? undefined : async (verdict) => await settleInterventionDelivery({
        verdict, preClaim: durable.preClaim, agentSessionId: targetSessionId, deliveryId: durable.deliveryId!,
        detached, onSessionDeliveryFailed: options.onSessionDeliveryFailed, warn,
      }), automaticNotification);
    const result = parseObjectBody(response.body);
    const reason = result.ok ? result.value.reason : undefined;
    await audit?.outcome(response.status, {
      deliveryId: durable.deliveryId,
      acknowledgmentUnknown: reason === "verdict_unknown" || reason === "next_turn_required",
    });
    if (response.status>=200 && response.status<300 && "log" in caller
      && (isDirectHumanSessionInput(payload.value.caller_info) || payload.value.caller_info?.source==="browser" || payload.value.caller_info?.source==="soul-app")
      && options.onHumanSessionInput) {
      try { await options.onHumanSessionInput(targetSessionId, payload.value.text, payload.value.caller_info); }
      catch (error) { caller.log.warn({err:error,targetSessionId},"Card update after human session input failed"); }
    }
    return response;
  };
  if (!detached) return await forward();
  void forward().then(
    (response) => {
      if (response.status >= 300) warn({ targetSessionId, response }, "Durably accepted intervention was rejected");
    },
    (err) => warn({ err, targetSessionId }, "Durably accepted intervention forwarding failed"),
  );
  return durableAcceptedResponse(targetSessionId, durable.deliveryId!);
}

function durableAcceptedResponse(agentSessionId: string, deliveryId: string): SessionActionResponse {
  return { status: 200, body: {
    type: "intervene_ack", status: "ok", outcome: "queued", agentSessionId, deliveryId,
    delivered: false, consumeWhen: "next_turn", reason: "durable_accepted",
  } };
}

async function removedWorktreeRefusal(
  options: SessionActionCommandRouteOptions,
  targetSessionId: string,
  warn: (fields: Record<string, unknown>, message: string) => void,
): Promise<SessionActionResponse | undefined> {
  if (options.deliveryRepositoryProvider === undefined) return undefined;
  try {
    const repository = await options.deliveryRepositoryProvider();
    if (repository.getSessionWorktreeState === undefined) return undefined;
    const target = await repository.getSessionWorktreeState(targetSessionId);
    if (target === null || isSessionActive({ status: target.sessionStatus })) return undefined;
    if (!isRemovedTargetWorktree(target.worktreeId, target.worktreeState)) return undefined;
    return { status: 422, body: { error: {
      code: WORKTREE_REMOVED_CODE,
      message: WORKTREE_REMOVED_MESSAGE,
    } } };
  } catch (error) {
    warn({ error, targetSessionId }, "Target session worktree state lookup failed");
    return undefined;
  }
}

/** 카드 질문에 판에서 답한 경우. 담당 세션에는 보내지 않았지만 사용자 답변은 기록되었으니 전달 완료로 알린다. */
function cardQuestionAnsweredResponse(agentSessionId: string): SessionActionResponse {
  return { status: 200, body: {
    type: "intervene_ack", status: "ok", outcome: "delivered", agentSessionId,
    delivered: true, consumeWhen: null, reason: "card_question_answered",
  } };
}

async function admitAttachmentInput(
  options: SessionActionCommandRouteOptions,
  caller: FastifyRequest | ServiceCaller,
  payload: InterveneNodeCommandPayload,
): Promise<{ payload: InterveneNodeCommandPayload } | { response: SessionActionResponse }> {
  const inlineAttachments = payload.inline_attachments ?? [];
  const basePayload: InterveneNodeCommandPayload = { ...payload };
  delete basePayload.inline_attachments;
  if (inlineAttachments.length > 0 && options.uploadInlineAttachment === undefined) {
    return unavailableAttachmentInput();
  }
  if (payload.attachment_ids === undefined && payload.attachment_paths === undefined
    && inlineAttachments.length === 0) {
    return { payload: basePayload };
  }

  // 인라인 첨부는 업로드 전에 요청별 delivery_id를 확정한다. 같은 delivery_id의 재전송은
  // 같은 업로드 ID를 재사용하고, delivery_id가 없는 새 요청은 고유한 업로드 ID를 갖는다.
  const deliveryId = inlineAttachments.length > 0
    ? payload.delivery_id ?? randomUUID()
    : undefined;
  if (deliveryId !== undefined) basePayload.delivery_id = deliveryId;

  const attachmentIds = [...(payload.attachment_ids ?? [])];
  const attachmentPaths = [...(payload.attachment_paths ?? [])];
  for (const [index, file] of inlineAttachments.entries()) {
    const uploadId = inlineUploadId(`${deliveryId}:${index}:${file.name}`);
    const uploaded = await options.uploadInlineAttachment!(
      caller, payload.agentSessionId, file, uploadId,
    );
    attachmentPaths.push(uploaded.path);
    attachmentIds.push(uploaded.assetId ?? uploadId);
  }

  const withUploads: InterveneNodeCommandPayload = { ...basePayload };
  if (attachmentPaths.length > 0) withUploads.attachment_paths = attachmentPaths;
  if (attachmentIds.length > 0) withUploads.attachment_ids = attachmentIds;
  if (options.admitAttachmentInput === undefined) {
    return inlineAttachments.length > 0
      ? { payload: withUploads }
      : payload.attachment_ids === undefined
        ? { payload }
        : unavailableAttachmentInput();
  }
  try {
    const admitted = await options.admitAttachmentInput(caller, {
      sessionId: payload.agentSessionId,
      ...(attachmentIds.length === 0 ? {} : { attachmentIds }),
      ...(attachmentPaths.length === 0 ? {} : { attachmentPaths }),
    });
    const admittedPayload: InterveneNodeCommandPayload = { ...basePayload };
    const admittedPaths = admitted.attachment_paths.length > 0 ? admitted.attachment_paths : attachmentPaths;
    const admittedIds = admitted.attachment_ids.length > 0 ? admitted.attachment_ids : attachmentIds;
    if (admittedPaths.length > 0) admittedPayload.attachment_paths = admittedPaths;
    if (admittedIds.length > 0) admittedPayload.attachment_ids = admittedIds;
    if (admitted.attachment_bindings.length > 0) {
      admittedPayload.attachment_bindings = admitted.attachment_bindings;
    }
    return { payload: admittedPayload };
  } catch (error) {
    const { code, statusCode } = error as { code?: unknown; statusCode?: unknown };
    if (typeof code !== "string" || typeof statusCode !== "number") throw error;
    return { response: { status: statusCode, body: { error: {
      code, message: error instanceof Error ? error.message : code,
    } } } };
  }
}

function unavailableAttachmentInput(): { response: SessionActionResponse } {
  return { response: { status: 503, body: { error: {
    code: "ATTACHMENT_INPUT_UNAVAILABLE", message: "Attachment input is unavailable",
  } } } };
}

function deprecatedSessionMessage(
  reply: FastifyReply,
  sessionId: string,
): FastifyReply {
  const deprecatedPath = `/api/sessions/${sessionId}/message`;
  const replacementPath = `/api/sessions/${sessionId}/intervene`;
  const replacementMethod = "POST";
  return reply
    .code(410)
    .headers({
      "X-Soulstream-Deprecated-Path": deprecatedPath,
      "X-Soulstream-Replacement-Path": replacementPath,
      "X-Soulstream-Desktop-Action": "hard-reload",
      "Cache-Control": "no-store",
    })
    .send({
      error: {
        code: "DEPRECATED_API_PATH",
        message:
          "Deprecated API path. Refresh the dashboard bundle and use " +
          `${replacementMethod} ${replacementPath}.`,
        deprecatedPath,
        replacementPath,
        replacementMethod,
        desktopAction: "hard-reload",
      },
    });
}

function sessionParams(request: FastifyRequest): SessionParams {
  return request.params as SessionParams;
}

function approvalParams(request: FastifyRequest): ApprovalParams {
  return request.params as ApprovalParams;
}
