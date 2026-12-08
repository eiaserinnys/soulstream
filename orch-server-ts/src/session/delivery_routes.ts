import type { FastifyInstance, FastifyReply } from "fastify";

import { queryValue } from "../http/route_validation.js";
import { isDeliveryVisibleStatus, type DeliveryVisibleStatus } from "../control_plane/delivery_visible_status.js";
import type { SessionDeliveryLookupRepository } from "../control_plane/repositories/session_delivery_lookup_repository.js";
import { requireRequestSessionAccess, type SessionRequestAccessGuard } from "./session_resource_access.js";

export type DeliveryRouteOptions = {
  lookup: Pick<SessionDeliveryLookupRepository, "get" | "list">
    & Partial<Pick<SessionDeliveryLookupRepository, "coordinatorSessionId" | "listOpenRequests" | "closeRequest">>;
  accessProvider: SessionRequestAccessGuard;
};

export const deliveryRouteAuthRequirements = {
  "GET /api/deliveries/:delivery_id": true,
  "GET /api/sessions/:session_id/deliveries": true,
} as const;

export const DELIVERY_LIST_DEFAULT_LIMIT = 50;
export const DELIVERY_LIST_MAX_LIMIT = 200;

export function registerDeliveryRoutes(app: FastifyInstance, options: DeliveryRouteOptions): void {
  app.get("/api/deliveries/:delivery_id", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const { delivery_id: deliveryId } = request.params as { delivery_id: string };
    const record = await options.lookup.get(deliveryId);
    if (record === null) return sendDeliveryNotFound(reply, deliveryId);
    const sessionId = record.target_session_id ?? record.source_session_id;
    if (sessionId === null) return sendDeliveryNotFound(reply, deliveryId);
    if (await requireRequestSessionAccess(options.accessProvider, request, reply, sessionId)) return reply;
    return record;
  });

  app.get("/api/sessions/:session_id/deliveries", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const { session_id: sessionId } = request.params as { session_id: string };
    const status = queryValue(request.query, "status");
    if (status !== undefined && status !== "" && !(typeof status === "string" && isDeliveryVisibleStatus(status))) {
      return sendInvalidQuery(reply, "status", "status must be one of pending, queued, consumed, closed, failed, superseded");
    }
    const limit = parseLimit(queryValue(request.query, "limit"));
    if (limit === null) {
      return sendInvalidQuery(reply, "limit", `limit must be between 1 and ${DELIVERY_LIST_MAX_LIMIT}`);
    }
    if (await requireRequestSessionAccess(options.accessProvider, request, reply, sessionId)) return reply;
    const deliveries = await options.lookup.list({
      session: { target_session_id: sessionId },
      ...(status ? { status: status as DeliveryVisibleStatus } : {}),
      limit,
    });
    return { deliveries };
  });
}

function parseLimit(value: unknown): number | null {
  if (value === undefined || value === "") return DELIVERY_LIST_DEFAULT_LIMIT;
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= DELIVERY_LIST_MAX_LIMIT ? parsed : null;
}

function sendDeliveryNotFound(reply: FastifyReply, deliveryId: string): FastifyReply {
  return reply.code(404).send({
    error: { code: "DELIVERY_NOT_FOUND", message: `전달을 찾을 수 없습니다: ${deliveryId}` },
  });
}

function sendInvalidQuery(reply: FastifyReply, field: string, message: string): FastifyReply {
  return reply.code(400).send({ error: { code: "INVALID_QUERY", message, details: { field } } });
}
