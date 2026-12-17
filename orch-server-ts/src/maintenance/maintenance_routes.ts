import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  isWorkerRequest,
  systemBearer,
  verifyServiceBearerAuthorization,
  type ServiceBearerOptions,
} from "../auth/service_bearer.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";

export const maintenanceRouteAuthRequirements = {
  "GET /api/maintenance/codex-protected-threads": true,
  "GET /api/maintenance/card-prune-state": true,
} as const;

export type CodexProtectedThreadsResponse = {
  readonly openCardCount: number;
  readonly persistentSessionCount: number;
  readonly protectedThreadIds: string[];
};

export type CardPruneStateEntry = {
  readonly number: number;
  readonly status: string;
  readonly statusChangedAt: string;
};

export type CardPruneStateResponse = {
  readonly cards: CardPruneStateEntry[];
};

export type MaintenanceReadProvider = {
  readonly codexProtectedThreads: () => Promise<CodexProtectedThreadsResponse>;
  readonly cardPruneState: () => Promise<CardPruneStateResponse>;
};

export type MaintenanceRouteOptions = {
  readonly systemBearerToken?: string;
  readonly auth: ServiceBearerOptions;
  readonly provider: MaintenanceReadProvider;
};

export function registerMaintenanceRoutes(
  app: FastifyInstance,
  options: MaintenanceRouteOptions | undefined,
): void {
  const handle = (
    read: (provider: MaintenanceReadProvider) => Promise<unknown>,
  ) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (options === undefined) {
      return reply.code(503).send({ detail: "Maintenance routes are not configured" });
    }
    if (rejectMaintenanceRequest(request, reply, options)) return reply;
    return reply.send(await read(options.provider));
  };
  app.get(
    "/api/maintenance/codex-protected-threads",
    handle((provider) => provider.codexProtectedThreads()),
  );
  app.get(
    "/api/maintenance/card-prune-state",
    handle((provider) => provider.cardPruneState()),
  );
}

function rejectMaintenanceRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  options: MaintenanceRouteOptions,
): boolean {
  const system = systemBearer(request, options.systemBearerToken);
  if (system === "denied") {
    reply.code(403).send({ detail: "System token cannot act as a session" });
    return true;
  }
  if (system === "system") return false;
  const credential = verifyServiceBearerAuthorization(
    request.headers.authorization,
    options.auth,
  );
  if (isWorkerRequest(request.headers, credential)) return false;
  reply.code(403).send({ detail: "Worker or system credential required" });
  return true;
}

type CountRow = { readonly count: number };
type ProtectedThreadRow = { readonly thread_id: string };
type CardPruneRow = {
  readonly number: number;
  readonly status: string;
  readonly status_changed_at: Date | string;
};

export function createSqlMaintenanceReadProvider(sql: SqlClient): MaintenanceReadProvider {
  return {
    async codexProtectedThreads() {
      const [openCards] = await sql<CountRow[]>`
        SELECT COUNT(*)::int AS count
        FROM cards
        WHERE archived = FALSE AND status NOT IN ('done', 'cancelled')
      `;
      const [persistentSessions] = await sql<CountRow[]>`
        SELECT COUNT(*)::int AS count
        FROM sessions
        WHERE metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb
      `;
      const threads = await sql<ProtectedThreadRow[]>`
        SELECT DISTINCT btrim(s.claude_session_id) AS thread_id
        FROM sessions s
        WHERE s.claude_session_id IS NOT NULL
          AND btrim(s.claude_session_id) <> ''
          AND (
            s.session_id IN (
              SELECT c.assignee_session_id
              FROM cards c
              WHERE c.archived = FALSE
                AND c.status NOT IN ('done', 'cancelled')
                AND c.assignee_session_id IS NOT NULL
            )
            OR s.metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb
          )
        ORDER BY thread_id ASC
      `;
      return {
        openCardCount: Number(openCards?.count ?? 0),
        persistentSessionCount: Number(persistentSessions?.count ?? 0),
        protectedThreadIds: threads.map((row) => row.thread_id),
      };
    },
    async cardPruneState() {
      const rows = await sql<CardPruneRow[]>`
        SELECT number, status, status_changed_at
        FROM cards
        WHERE archived = FALSE
          AND status IN ('done', 'cancelled')
          AND number IS NOT NULL
          AND status_changed_at IS NOT NULL
        ORDER BY number ASC
      `;
      return {
        cards: rows.map((row) => ({
          number: Number(row.number),
          status: row.status,
          statusChangedAt: new Date(row.status_changed_at).toISOString(),
        })),
      };
    },
  };
}
