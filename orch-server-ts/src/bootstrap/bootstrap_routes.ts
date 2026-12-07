import type { FastifyInstance, FastifyRequest } from "fastify";
import { isRecord } from "@soulstream/wire-schema/json-record";

export const bootstrapRouteAuthRequirements = {
  "GET /api/bootstrap": false,
} as const;

const MIN_CACHE_SCHEMA_VERSION = 1;

const REQUEST_ONLY_HEADERS = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "content-type",
  "if-match",
  "if-modified-since",
  "if-none-match",
  "transfer-encoding",
  "upgrade",
]);

export function registerBootstrapRoutes(app: FastifyInstance): void {
  app.get("/api/bootstrap", async (request, reply) => {
    const read = routeReader(app, request);
    reply.header("cache-control", "no-store");

    const [config, status] = await Promise.all([
      read("/api/auth/config"),
      read("/api/auth/status"),
    ]);
    if (config === null || status === null) {
      return reply.code(503).send({ detail: "Auth state is unavailable" });
    }

    const verdict = { auth: { config, status }, minCacheSchemaVersion: MIN_CACHE_SCHEMA_VERSION };
    if (!isRecord(status) || status.authenticated !== true) return verdict;

    const [preferences, folders, starredFolders, persistentSessions] = await Promise.all([
      read("/api/user/preferences"),
      read("/api/folders?sessions=false"),
      read("/api/planner/starred-folders"),
      read("/api/persistent-sessions"),
    ]);
    return { ...verdict, preferences, folders, starredFolders, persistentSessions };
  });
}

/** Reads through the owning route so its auth guard and access filtering apply unchanged. */
function routeReader(app: FastifyInstance, request: FastifyRequest) {
  const headers = {
    ...Object.fromEntries(
      Object.entries(request.headers).filter(([name]) => !REQUEST_ONLY_HEADERS.has(name)),
    ),
    "accept-encoding": "identity",
  };
  return async (url: string): Promise<unknown> => {
    try {
      const response = await app.inject({
        method: "GET",
        url,
        headers,
        remoteAddress: request.socket.remoteAddress,
      });
      return response.statusCode === 200 ? response.json() : null;
    } catch (error) {
      request.log.warn({ err: error, url }, "bootstrap section read failed");
      return null;
    }
  };
}
