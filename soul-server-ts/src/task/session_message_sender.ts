import type { Logger } from "pino";
import { MESSAGE_RECIPIENT_DENIED, readOrchErrorEnvelopeText } from "@soulstream/mcp-contract";
import type { EventOutbox } from "../upstream/event_outbox.js";
import { isConnectionRefused, PersistenceHostRequestError, RESTART_WINDOW_STATUSES } from "../control_plane/persistence_host_transport.js";

import {
  ensureHumanDeliveryIdentity,
  type AddInterventionParams,
} from "./task_intervention_route.js";
import { OrchInterveneClient, OrchInterveneRequestError } from "./orch_intervene_client.js";
import { TaskOwnedByAnotherNodeError } from "./task_hydration_errors.js";
import { NodeResponseRejectedError } from "./state/node_response_handling.js";
import type { DeliveryIntent } from "@soulstream/wire-schema/session-delivery";
import type { CallerInfo } from "./task_models.js";
import type {
  AddInterventionResult,
  StartExecutionCallback,
  TaskManager,
} from "./task_manager.js";

export interface SessionMessageOrchConfig {
  baseUrl: string;
  headers: Record<string, string>;
}

export interface SendMessageToSessionDeps {
  taskManager: Pick<TaskManager, "addIntervention">;
  nodeId: string;
  ownerLookup: {
    getSessionOwnerNode(sessionId: string): Promise<{ node_id: string | null } | null>;
  };
  onResume: StartExecutionCallback;
  logger: Logger;
  orch?: SessionMessageOrchConfig;
  fetchImpl?: typeof fetch;
  outbox?: Pick<EventOutbox, "append">;
}

export interface SendMessageToSessionParams {
  targetSessionId: string;
  message: string;
  callerInfo?: CallerInfo;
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
  centralOnly?: boolean;
}

/**
 * What the relayed intervention actually achieved, as reported by the owning
 * node through the orchestrator.
 *
 * `delivered: null` is not "undelivered" — it means the orchestrator returned
 * no verdict, so we genuinely do not know. Callers that treat unknown as
 * failure will retry an intervention the agent already consumed; callers that
 * treat it as success will lose one silently. The distinction has to survive.
 */
export type RelayedInterventionVerdict = {
  delivered: boolean | null;
  outcome: string | null;
  reason: string | null;
  consume_when: string | null;
  queue_position: number | null;
};

type DeliveryNumber = { delivery_id?: string };

export type SendMessageToSessionResult =
  | { ok: true; detail: AddInterventionResult & DeliveryNumber }
  | { ok: true; detail: { delivery_id: string; waiting_for_server: true; delivered: false } }
  | {
      ok: true;
      detail: {
        relayed: true;
        target_session_id: string;
        local_error: string | null;
      } & RelayedInterventionVerdict & DeliveryNumber;
    }
  | {
      ok: false;
      error: string | null;
      fallback_error: string;
      /** Next step for the caller when the failure is a missing target session. */
      hint?: string;
      code?: "MCP_POLICY_DENIED" | "PROFILE_USE_DENIED" | "SESSION_ISOLATION_UNAVAILABLE" | "WORKTREE_BUSY" | "WORKTREE_REMOVED";
    };

export async function sendMessageToSession(
  deps: SendMessageToSessionDeps,
  params: SendMessageToSessionParams,
): Promise<SendMessageToSessionResult> {
  const {
    targetSessionId,
    message,
    callerInfo,
    centralOnly,
    ...deliveryMetadata
  } = params;
  const request = {
    ...ensureHumanDeliveryIdentity({
      agentSessionId: targetSessionId,
      text: message,
      user: "agent",
      callerInfo,
      ...deliveryMetadata,
    }),
    closeOnWorktreeBusy: true as const,
  };
  if (centralOnly) return relayThroughOrch(deps, request, null);

  let ownerNodeId: string | null;
  try {
    ownerNodeId = await resolveOwnerNodeId(deps, targetSessionId);
  } catch (err) {
    // The owner is unknown, so no local admission here (it could create a
    // non-owner admission). The orchestrator finds the owner on its own.
    const lookupError = errorMessage(err);
    deps.logger.warn(
      { err, targetSessionId },
      "send_message_to_session owner lookup failed — relaying through orch",
    );
    return withLookupFailure(
      await relayThroughOrch(deps, request, null),
      "target owner lookup failed",
      lookupError,
    );
  }
  if (ownerNodeId !== null && ownerNodeId !== deps.nodeId) {
    return await relayThroughOrch(deps, request, null);
  }

  let localError: string | null = null;
  try {
    const detail = await deps.taskManager.addIntervention(
      request,
      deps.onResume,
    );
    return { ok: true, detail: { ...detail, ...deliveryNumber(request) } };
  } catch (err) {
    if (err instanceof PersistenceHostRequestError && err.code === "MCP_POLICY_DENIED") {
      return { ok: false, code: err.code, error: MESSAGE_RECIPIENT_DENIED, fallback_error: MESSAGE_RECIPIENT_DENIED };
    }
    if (err instanceof NodeResponseRejectedError && err.verdict.facts.reason === "worktree_busy") {
      return { ok: false, code: "WORKTREE_BUSY", error: WORKTREE_BUSY_MESSAGE, fallback_error: WORKTREE_BUSY_MESSAGE };
    }
    localError = err instanceof Error ? err.message : String(err);
    deps.logger.warn(
      { err, targetSessionId },
      "send_message_to_session local delivery failed",
    );
    if (err instanceof TaskOwnedByAnotherNodeError) {
      let relookedUpOwnerNodeId: string | null;
      try {
        relookedUpOwnerNodeId = await resolveOwnerNodeId(deps, targetSessionId);
      } catch (ownerError) {
        return withLookupFailure(
          await relayThroughOrch(deps, request, localError),
          "target owner relookup failed",
          errorMessage(ownerError),
        );
      }
      if (relookedUpOwnerNodeId === null || relookedUpOwnerNodeId === deps.nodeId) {
        return {
          ok: false,
          error: localError,
          fallback_error: "target owner remained local after NOT_OWNER",
        };
      }
      return await relayThroughOrch(deps, request, localError);
    }
    return {
      ok: false,
      error: localError,
      fallback_error: "orch relay is reserved for a confirmed remote owner",
      ...(ownerNodeId === null
        ? {
          hint:
            "대상 세션을 찾지 못했습니다. 세션 ID 전체가 맞는지 확인하세요. "
            + "영구 세션(PAS)이면 list_persistent_sessions로 전체 ID를 찾습니다.",
        }
        : {}),
    };
  }

  return { ok: false, error: localError, fallback_error: "local delivery failed" };
}

async function resolveOwnerNodeId(
  deps: Pick<SendMessageToSessionDeps, "ownerLookup">,
  targetSessionId: string,
): Promise<string | null> {
  const owner = await deps.ownerLookup.getSessionOwnerNode(targetSessionId);
  return owner?.node_id ?? null;
}

/** Keeps the owner lookup failure visible when the relay it fell back to also fails. */
function withLookupFailure(
  relayed: SendMessageToSessionResult,
  label: string,
  lookupError: string,
): SendMessageToSessionResult {
  if (relayed.ok) return relayed;
  return {
    ...relayed,
    error: relayed.error ?? lookupError,
    fallback_error: `${label}: ${lookupError}; ${relayed.fallback_error}`,
  };
}

async function relayThroughOrch(
  deps: SendMessageToSessionDeps,
  request: AddInterventionParams,
  localError: string | null,
): Promise<SendMessageToSessionResult> {
  const orch = deps.orch;
  if (!orch) {
    return {
      ok: false,
      error: localError,
      fallback_error: "orch fallback unavailable",
    };
  }

  const client = new OrchInterveneClient(orch, deps.fetchImpl);
  for (let attempt = 0; ; attempt += 1) {
    try {
      const ack = await client.send(request);
      if (ack.verdict.kind === "unknown") {
        deps.logger.warn(
          { targetSessionId: request.agentSessionId, reason: ack.verdict.reason },
          "send_message_to_session relayed without a delivery verdict",
        );
      }
      return {
        ok: true,
        detail: {
          relayed: true,
          target_session_id: request.agentSessionId,
          local_error: localError,
          delivered: ack.delivered,
          outcome: ack.outcome,
          reason: ack.reason,
          consume_when: ack.consumeWhen,
          queue_position: ack.queuePosition,
          ...deliveryNumber(request),
        },
      };
    } catch (err) {
      if (err instanceof OrchInterveneRequestError) {
        const refusal = readOrchErrorEnvelopeText({ status: err.status, statusText: "" }, err.responseBody);
        if (refusal.code === "MCP_POLICY_DENIED") {
          return { ok: false, code: "MCP_POLICY_DENIED", error: MESSAGE_RECIPIENT_DENIED, fallback_error: MESSAGE_RECIPIENT_DENIED };
        }
        if (refusal.code === "PROFILE_USE_DENIED" || refusal.code === "SESSION_ISOLATION_UNAVAILABLE"
          || refusal.code === "WORKTREE_BUSY" || refusal.code === "WORKTREE_REMOVED") {
          return { ok: false, code: refusal.code, error: refusal.message, fallback_error: refusal.message };
        }
      }
      const status = err instanceof OrchInterveneRequestError ? err.status : undefined;
      const retryable = status === undefined || status >= 500;
      if (attempt === 0 && retryable) continue;
      const restartFailure = status === undefined ? isConnectionRefused(err) : RESTART_WINDOW_STATUSES.has(status);
      if (restartFailure && deps.outbox && request.deliveryId
        && request.deliveryIntent === "human_live_steer" && request.source === "user_message"
        && request.callerInfo && Object.values(request.callerInfo).some(value => value !== undefined)) {
        try {
          await deps.outbox.append({
            session_id: request.agentSessionId,
            event_type: "deferred_agent_message",
            payload: {
              delivery_id: request.deliveryId,
              text: request.text,
              caller_info: request.callerInfo,
              completion_id: request.completionId,
              relation_key: request.relationKey,
            },
            created_at: request.deliveryCreatedAt ?? new Date().toISOString(),
            searchable_text: null,
            semantic_dedupe_key: null,
            session_effect: null,
          });
          return {
            ok: true,
            detail: { delivery_id: request.deliveryId, waiting_for_server: true, delivered: false },
          };
        } catch (appendError) {
          return { ok: false, error: localError, fallback_error: errorMessage(appendError) };
        }
      }
      return { ok: false, error: localError, fallback_error: errorMessage(err) };
    }
  }
}

const WORKTREE_BUSY_MESSAGE =
  "같은 워크트리를 다른 세션이 쓰는 중이라 이 세션을 깨우지 못했습니다. 메시지는 전달되지 않았습니다. 그 세션이 끝난 뒤 다시 보내세요.";

function deliveryNumber(request: AddInterventionParams): DeliveryNumber {
  return request.deliveryId ? { delivery_id: request.deliveryId } : {};
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
