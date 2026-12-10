import { isRecord } from "@soulstream/wire-schema/json-record";
import type { SessionDeliveryRepository } from "../control_plane/repositories/session_delivery_repository.js";
import type { SessionReadRepository } from "../control_plane/repositories/session_read_repository.js";
import { isUuid } from "../http/uuid.js";
import type { EventIngressEnvelope } from "../node/event_ingress_types.js";
import { registerDurableHumanIntervention } from "./session_action_command_delivery.js";

export async function registerDeferredAgentMessage(
  event: EventIngressEnvelope,
  deliveries: Pick<SessionDeliveryRepository, "register">,
  sessions: Pick<SessionReadRepository, "getSessionOwnerNode">,
): Promise<"registered" | "rejected"> {
  const payload = event.payload;
  if (!isRecord(payload) || typeof payload.delivery_id !== "string"
    || !isUuid(payload.delivery_id, "rfc4122") || typeof payload.text !== "string"
    || (payload.caller_info !== undefined && !isRecord(payload.caller_info))) {
    return "rejected";
  }
  if (!await sessions.getSessionOwnerNode(event.session_id)) return "rejected";
  try {
    const result = await registerDurableHumanIntervention(
      params => deliveries.register(params),
      {
        agentSessionId: event.session_id,
        text: payload.text,
        user: "agent",
        callerInfo: payload.caller_info,
        deliveryId: payload.delivery_id,
        createdAt: event.created_at,
      },
    );
    return result.conflict ? "rejected" : "registered";
  } catch (error) {
    if (isRecord(error) && error.code === "MCP_POLICY_DENIED") return "rejected";
    throw error;
  }
}
