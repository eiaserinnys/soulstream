import type { FastifyReply } from "fastify";
import type { ControlCommandType } from "@soulstream/wire-schema";
import { mapNodeCommandError } from "../http/api_errors.js";

import {
  PendingNodeCommandRejectedError,
  PendingNodeCommandTimeoutError,
  type NodeCommandResponse,
} from "../node/pending_commands.js";
import {
  isExecutionRefusalCode,
  SessionCommandRouteError,
  sessionCommandRouteErrorResponse,
  type SessionCommandRouter,
} from "./session_command_router.js";
import type { SessionCommandTransportBridge } from "./session_command_transport.js";
import type {
  ExistingSessionActionPayload,
  InterruptNodeCommandPayload,
  InterveneNodeCommandPayload,
} from "./session_action_command_payloads.js";
import type { InterventionVerdict } from "./session_action_command_delivery.js";
import type { SessionReviewAcknowledgeFallback } from "./session_review_acknowledge_fallback.js";

export type SessionActionCommandDispatchOptions = {
  router: SessionCommandRouter;
  bridge: SessionCommandTransportBridge;
  timeoutMs?: number;
};

export async function sendActionCommand<
  TPayload extends ExistingSessionActionPayload<ControlCommandType>,
>(
  reply: FastifyReply,
  options: SessionActionCommandDispatchOptions,
  payload: TPayload,
  ackErrorMapper: (reply: FastifyReply, response: NodeCommandResponse) => FastifyReply,
  onTimeout?: () => void,
): Promise<FastifyReply | NodeCommandResponse> {
  try {
    return mapActionCommandResponse(
      reply,
      await dispatchActionCommand(options, payload),
      ackErrorMapper,
    );
  } catch (error) {
    if (error instanceof PendingNodeCommandTimeoutError) onTimeout?.();
    return sendMappedActionError(reply, error, ackErrorMapper);
  }
}

export type SessionActionResponse = { status: number; body: unknown };

export async function executeInterveneCommand(
  options: SessionActionCommandDispatchOptions,
  payload: InterveneNodeCommandPayload,
  durableDeliveryId?: string,
  settleDelivery?: (verdict: InterventionVerdict) => Promise<void>,
  automaticNotification = false,
): Promise<SessionActionResponse> {
  try {
    const { deliveryLedgerDeferred, ...response } = await dispatchActionCommand(options, payload);
    if (deliveryLedgerDeferred === true) await settleDelivery?.({ deferredAck: response });
    if (isAckStatusError(response)) {
      return genericStatusErrorResponse(response);
    }
    return { status: 200, body: durableDeliveryId === undefined
      ? response
      : { ...response, deliveryId: durableDeliveryId } };
  } catch (error) {
    if (error instanceof SessionCommandRouteError && isExecutionRefusalCode(error.code)) {
      await settleDelivery?.({ resumeRejected: error.message });
      return sessionCommandRouteErrorResponse(error);
    }
    if (isResumeRejected(error)) {
      // 노드가 영구로 거절했다. durable로 접수됐어도 사용자는 다음 턴을 기다릴 필요가 없다.
      await settleDelivery?.({ resumeRejected: stringField(error.response.message, "Node command failed") });
      return genericStatusErrorResponse(error.response);
    }
    if (!automaticNotification && settleDelivery !== undefined && isWorktreeBusyRejection(error)) {
      await settleDelivery({ resumeRejected: WORKTREE_BUSY_MESSAGE });
      return { status: 422, body: { error: {
        code: WORKTREE_BUSY_CODE,
        message: WORKTREE_BUSY_MESSAGE,
      } } };
    }
    if (durableDeliveryId !== undefined) {
      return { status: 200, body: {
        type: "intervene_ack",
        status: "ok",
        outcome: "queued",
        agentSessionId: payload.agentSessionId,
        deliveryId: durableDeliveryId,
        delivered: false,
        consumeWhen: "next_turn",
        reason: "next_turn_required",
      } };
    }
    if (
      error instanceof PendingNodeCommandTimeoutError &&
      error.commandType === "intervene"
    ) {
      return { status: 200, body: {
        type: "intervene_ack",
        requestId: error.requestId,
        status: "ok",
        outcome: "unknown",
        agentSessionId: payload.agentSessionId,
        delivered: null,
        consumeWhen: null,
        reason: "verdict_unknown",
      } };
    }
    const mapped = mappedActionErrorResponse(error);
    return "response" in mapped ? genericStatusErrorResponse(mapped.response) : mapped;
  }
}

/**
 * Interrupt without a FastifyReply, for callers that map the outcome to their
 * own surface (the public access link stop route). The HTTP interrupt route
 * keeps its existing response mapping.
 */
export type InterruptCommandOutcome =
  | { outcome: "stopped" }
  | { outcome: "not_running" }
  | { outcome: "unavailable" };

export async function executeInterruptCommand(
  options: SessionActionCommandDispatchOptions,
  agentSessionId: string,
  reason?: string,
): Promise<InterruptCommandOutcome> {
  const payload: InterruptNodeCommandPayload = {
    type: "interrupt_session",
    agentSessionId,
    ...(reason ? { reason } : {}),
  };
  try {
    const response = await dispatchActionCommand(options, payload);
    if (!isAckStatusError(response)) return { outcome: "stopped" };
    const code = stringField(response.code, "INTERRUPT_SESSION_FAILED");
    return interruptStatusCode(code, response.message) === 409
      ? { outcome: "not_running" }
      : { outcome: "unavailable" };
  } catch {
    return { outcome: "unavailable" };
  }
}

export async function sendReviewAcknowledgeCommand<
  TPayload extends ExistingSessionActionPayload<"acknowledge_session_review">,
>(
  reply: FastifyReply,
  options: SessionActionCommandDispatchOptions & {
    reviewAcknowledgeFallback?: SessionReviewAcknowledgeFallback;
  },
  payload: TPayload,
): Promise<FastifyReply | NodeCommandResponse> {
  try {
    return mapActionCommandResponse(
      reply,
      await dispatchActionCommand(options, payload),
      sendReviewAcknowledgeAckError,
    );
  } catch (error) {
    if (
      options.reviewAcknowledgeFallback !== undefined &&
      isReviewAcknowledgeRouteFailure(error)
    ) {
      try {
        return mapActionCommandResponse(
          reply,
          await options.reviewAcknowledgeFallback.acknowledgeSessionReview(
            payload.agentSessionId,
          ),
          sendReviewAcknowledgeAckError,
        );
      } catch (fallbackError) {
        return reply.code(500).send({
          error: {
            code: "REVIEW_ACKNOWLEDGE_FALLBACK_FAILED",
            message:
              fallbackError instanceof Error
                ? fallbackError.message
                : String(fallbackError),
          },
        });
      }
    }
    return sendMappedActionError(reply, error, sendReviewAcknowledgeAckError);
  }
}

export function invalidRequest(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(400).send({
    error: {
      code: "INVALID_REQUEST",
      message,
    },
  });
}

const RESUME_REJECTED_CODE = "RESUME_REJECTED";
const WORKTREE_BUSY_CODE = "WORKTREE_BUSY";
const WORKTREE_BUSY_MESSAGE =
  "같은 워크트리를 다른 세션이 쓰는 중이라 이 세션을 깨우지 못했습니다. 메시지는 전달되지 않았습니다. 그 세션이 끝난 뒤 다시 보내세요.";
export const WORKTREE_REMOVED_CODE = "WORKTREE_REMOVED";
export const WORKTREE_REMOVED_MESSAGE =
  "이 세션이 쓰던 워크트리가 정리되어 세션을 다시 깨울 수 없습니다. 메시지는 전달되지 않았습니다. 같은 일을 맡은 다른 세션에 보내거나 새 세션을 만들어 보내세요.";

function isResumeRejected(
  error: unknown,
): error is PendingNodeCommandRejectedError & { response: NodeCommandResponse } {
  return error instanceof PendingNodeCommandRejectedError
    && error.response?.code === RESUME_REJECTED_CODE;
}

function isWorktreeBusyRejection(error: unknown): boolean {
  if (!(error instanceof PendingNodeCommandRejectedError)) return false;
  const response = error.response;
  if (response?.code !== "NODE_RESPONSE_REJECTED") return false;
  const details = response.details;
  return typeof details === "object" && details !== null && !Array.isArray(details)
    && (details as Record<string, unknown>).reason === "worktree_busy";
}

function genericStatusErrorResponse(response: NodeCommandResponse): SessionActionResponse {
  return { status: 422, body: { error: {
    code: stringField(response.code, "NODE_COMMAND_FAILED"),
    message: stringField(response.message, "Node command failed"),
  } } };
}

export function sendInterruptAckError(
  reply: FastifyReply,
  response: NodeCommandResponse,
): FastifyReply {
  const code = stringField(response.code, "INTERRUPT_SESSION_FAILED");
  return reply.code(interruptStatusCode(code, response.message)).send({
    error: {
      code,
      message: stringField(response.message, code),
    },
  });
}

export function sendReviewAcknowledgeAckError(
  reply: FastifyReply,
  response: NodeCommandResponse,
): FastifyReply {
  const code = stringField(response.code, "REVIEW_ACKNOWLEDGE_FAILED");
  return reply.code(code === "SESSION_NOT_FOUND" ? 404 : 409).send({
    error: {
      code,
      message: stringField(response.message, code),
    },
  });
}

export function sendToolApprovalAckError(
  reply: FastifyReply,
  response: NodeCommandResponse,
): FastifyReply {
  const code = stringField(response.code, "TOOL_APPROVAL_NOT_PENDING");
  return reply.code(toolApprovalStatusCode(code)).send({
    error: {
      code,
      message: stringField(response.message, code),
      approvalId: response.approvalId,
    },
  });
}

export function sendRealtimeAckError(
  reply: FastifyReply,
  response: NodeCommandResponse,
): FastifyReply {
  const code = stringField(response.code, "REALTIME_ERROR");
  return reply.code(422).send({
    error: {
      code,
      message: stringField(response.message, ""),
    },
  });
}

function isAckStatusError(response: NodeCommandResponse): boolean {
  return response.status === "error";
}

async function dispatchActionCommand<
  TPayload extends ExistingSessionActionPayload<ControlCommandType>,
>(
  options: SessionActionCommandDispatchOptions,
  payload: TPayload,
): Promise<NodeCommandResponse> {
  const routed = await options.router.routeExistingSessionPendingCommand(
    payload,
    { timeoutMs: options.timeoutMs },
  );
  return await options.bridge.sendPendingCommand(routed);
}

function mapActionCommandResponse(
  reply: FastifyReply,
  response: NodeCommandResponse,
  ackErrorMapper: (reply: FastifyReply, response: NodeCommandResponse) => FastifyReply,
): FastifyReply | NodeCommandResponse {
  return isAckStatusError(response)
    ? ackErrorMapper(reply, response)
    : response;
}

function isReviewAcknowledgeRouteFailure(error: unknown): boolean {
  return error instanceof SessionCommandRouteError && (
    error.code === "SESSION_OWNER_MISSING" ||
    error.code === "SESSION_OWNER_STALE" ||
    error.code === "NODE_UNAVAILABLE"
  );
}

function sendMappedActionError(
  reply: FastifyReply,
  error: unknown,
  ackErrorMapper: (reply: FastifyReply, response: NodeCommandResponse) => FastifyReply,
): FastifyReply {
  const result = mappedActionErrorResponse(error);
  return "response" in result ? ackErrorMapper(reply, result.response) : reply.code(result.status).send(result.body);
}

function mappedActionErrorResponse(error: unknown): SessionActionResponse | { response: NodeCommandResponse } {
  const nodeCommandError = mapNodeCommandError(error);
  if (nodeCommandError?.kind === "rejected") {
    const response = nodeCommandError.response;
    if (response !== undefined && isAckStatusError(response)) {
      return { response };
    }
    return { status: nodeCommandError.statusCode, body: { error: nodeCommandError.apiError } };
  }

  if (error instanceof SessionCommandRouteError) {
    return sessionCommandRouteErrorResponse(error);
  }

  if (nodeCommandError !== undefined) {
    return { status: nodeCommandError.statusCode, body: { error: nodeCommandError.apiError } };
  }

  return { status: 500, body: {
    error: {
      code: "SESSION_ACTION_COMMAND_ROUTE_ERROR",
      message: error instanceof Error ? error.message : String(error),
    },
  } };
}

function interruptStatusCode(code: string, message: unknown): number {
  const text = `${code} ${typeof message === "string" ? message : ""}`.toLowerCase();
  if (text.includes("not_found") || text.includes("not found")) return 404;
  if (text.includes("not_running") || text.includes("not running")) return 409;
  return 422;
}

function toolApprovalStatusCode(code: string): number {
  if (code === "SESSION_NOT_FOUND") return 404;
  if (code === "SESSION_NOT_RUNNING") return 409;
  return 422;
}

function stringField(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}
