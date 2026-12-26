import type { FastifyInstance, FastifyReply } from "fastify";

import { etagMatches, quotedSha256Etag } from "../attachments/attachment_read_http.js";
import { sendCodedError } from "../http/route_validation.js";
import type { SessionHistoryRouteOptions } from "./session_history_routes.js";
import { SessionResourceAccessError } from "./session_resource_access.js";

type EventAttachmentParams = {
  session_id: string;
  event_id: string;
};

export const sessionEventAttachmentRouteAuthRequirements = {
  "GET /api/sessions/:session_id/events/:event_id/attachments": true,
} as const;

export function registerSessionEventAttachmentRoutes(
  app: FastifyInstance,
  options: Pick<SessionHistoryRouteOptions, "provider" | "accessProvider">,
): void {
  app.get(
    "/api/sessions/:session_id/events/:event_id/attachments",
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const { session_id: sessionId, event_id: rawEventId } =
        request.params as EventAttachmentParams;
      if (options.accessProvider === undefined) {
        return sendUnavailable(reply);
      }

      try {
        await options.accessProvider.requireSessionAccess({ request, sessionId });
      } catch (error) {
        return sendAccessFailure(reply, error);
      }

      const eventId = positiveSafeInteger(rawEventId);
      if (eventId === undefined) {
        return sendCodedError(reply, 400, "ATTACHMENT_EVENT_INVALID_ID", "event_id must be a positive safe integer");
      }

      if (options.provider.readEventAttachments === undefined) {
        return sendUnavailable(reply);
      }

      try {
        const projection = await options.provider.readEventAttachments(sessionId, eventId);
        if (projection === null) {
          return sendCodedError(reply, 404, "ATTACHMENT_EVENT_NOT_FOUND", "Attachment event not found");
        }
        const etag = quotedSha256Etag(JSON.stringify(projection));
        reply.header("ETag", etag).header("Cache-Control", "private, max-age=3600");
        const ifNoneMatch = typeof request.headers["if-none-match"] === "string"
          ? request.headers["if-none-match"]
          : undefined;
        if (etagMatches(ifNoneMatch, etag)) return reply.code(304).send();
        return reply.send(projection);
      } catch {
        return sendUnavailable(reply);
      }
    },
  );
}

function positiveSafeInteger(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function sendAccessFailure(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SessionResourceAccessError) {
    return sendCodedError(reply, error.statusCode, error.code, error.message);
  }
  return sendUnavailable(reply);
}

function sendUnavailable(reply: FastifyReply): FastifyReply {
  return sendCodedError(reply, 503, "ATTACHMENT_PROJECTION_UNAVAILABLE", "Attachment projection is unavailable");
}
