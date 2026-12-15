import { isRecord } from "@soulstream/wire-schema/json-record";
import type { SessionDeliveryRepository } from "../control_plane/repositories/session_delivery_repository.js";
import type { SessionReadRepository } from "../control_plane/repositories/session_read_repository.js";
import { isUuid } from "../http/uuid.js";
import type { EventIngressWarnSink } from "../node/event_ingress_repository.js";
import type { EventIngressEnvelope } from "../node/event_ingress_types.js";
import { registerDurableHumanIntervention } from "./session_action_command_delivery.js";

export async function registerDeferredAgentMessage(
  event: EventIngressEnvelope,
  deliveries: Pick<SessionDeliveryRepository, "register">,
  sessions: Pick<SessionReadRepository, "getSessionOwnerNode">,
  warn: EventIngressWarnSink,
): Promise<"registered" | "rejected"> {
  const payload = event.payload;
  if (!isRecord(payload) || typeof payload.delivery_id !== "string"
    || !isUuid(payload.delivery_id, "rfc4122")) {
    return "rejected";
  }
  const deliveryId = payload.delivery_id;
  const reject = (reason: string): "rejected" => {
    warn({ delivery_id: deliveryId, reason }, "Deferred agent message rejected");
    return "rejected";
  };
  if (typeof payload.text !== "string"
    || (payload.caller_info !== undefined && !isRecord(payload.caller_info))
    || (payload.completion_id !== undefined && typeof payload.completion_id !== "string")
    || (payload.relation_key !== undefined && typeof payload.relation_key !== "string")) {
    return reject("invalid_payload");
  }
  if (!await sessions.getSessionOwnerNode(event.session_id)) return reject("recipient_missing");
  try {
    const result = await registerDurableHumanIntervention(
      params => deliveries.register(params, true),
      {
        agentSessionId: event.session_id,
        text: payload.text,
        user: "agent",
        callerInfo: payload.caller_info,
        deliveryId,
        completionId: payload.completion_id,
        relationKey: payload.relation_key,
        createdAt: event.created_at,
      },
    );
    return result.conflict ? reject("delivery_identity_conflict") : "registered";
  } catch (error) {
    if (isRecord(error) && error.code === "MCP_POLICY_DENIED") return reject("recipient_denied");
    throw error;
  }
}
