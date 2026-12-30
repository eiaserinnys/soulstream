import type { FastifyInstance, FastifyRequest } from "fastify";
import { isPostgresStatementTimeout, type CogitoSearchAccess } from "./cogito_routes.js";
import { teamSearch, type SearchDependencies } from "../search/team_search.js";

export type TeamSearchOptions = SearchDependencies & {
  person: (request: FastifyRequest) => Promise<{ id: string; isAdmin: boolean } | null>;
  access: (request: FastifyRequest) => Promise<CogitoSearchAccess> | CogitoSearchAccess;
};

export function registerTeamSearch(app: FastifyInstance, options: TeamSearchOptions) {
  app.get("/api/team-search", async (request, reply) => {
    if (request.headers["x-soulstream-agent-session-id"] !== undefined)
      return reply.code(403).send({ detail: "People only" });
    const { q = "", limit = "20" } = request.query as Record<string, unknown>;
    if (typeof q !== "string" || typeof limit !== "string" || !/^\d+$/.test(limit) || Number(limit) < 1)
      return reply.code(400).send({ detail: "Expected a query and a positive limit" });
    const disconnected = () => request.raw.aborted || reply.raw.destroyed;
    if (disconnected()) return reply;
    const deadline = Date.now() + 14900;
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    const onClose = () => { if (!reply.raw.writableFinished) disconnect(); };
    request.raw.once("aborted", disconnect);
    reply.raw.once("close", onClose);
    const run = async () => {
      const person = await options.person(request);
      if (!person) return null;
      const scope = await options.access(request);
      return teamSearch(
        options,
        scope,
        person.isAdmin,
        q.trim(),
        Math.min(50, Number(limit)),
        controller.signal,
        deadline,
        async () => person,
        undefined,
        undefined,
        { allowArchivedCardNumberLookup: true },
      );
    };
    let timer: NodeJS.Timeout;
    const expired = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(undefined);
      }, 14950);
    });
    const stop = setTimeout(() => controller.abort(), 14900);
    try {
      const result = await Promise.race([run(), expired]);
      if (disconnected()) return reply;
      if (result === null) return reply.code(401).send({ detail: "Sign in required" });
      if (!result) return reply.code(504).send({ detail: "Search timed out" });
      return result;
    } catch (error) {
      if (disconnected()) return reply;
      if (controller.signal.aborted) return reply.code(504).send({ detail: "Search timed out" });
      if (isPostgresStatementTimeout(error))
        return reply.code(504).send({ detail: "Search timed out" });
      throw error;
    } finally {
      clearTimeout(timer!);
      clearTimeout(stop);
      request.raw.off("aborted", disconnect);
      reply.raw.off("close", onClose);
    }
  });
}
