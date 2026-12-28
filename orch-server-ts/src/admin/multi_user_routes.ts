import type { FastifyInstance } from "fastify";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { HomeProvisioner } from "../folders/homes.js";
import { multiUserState, saveMultiUser } from "../settings/multi_user.js";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";

export function registerMultiUserRoutes(
  app: FastifyInstance,
  access: AdminAccessProvider,
  sql: SqlClient,
  legacy: () => boolean,
  provision: HomeProvisioner,
) {
  const db = sql as unknown as LivePostgresSql;
  app.route({
    method: ["GET", "PUT"],
    url: "/api/admin/multi-user",
    async handler(request, reply) {
      if (
        request.headers["x-soulstream-agent-session-id"] !== undefined ||
        (await access.agentActor?.(request)) != null
      )
        return reply.code(403).send({ code: "PERSON_REQUIRED" });
      const email = await requireAdmin(request, reply, access);
      if (!email) return;
      if (request.method === "PUT") {
        const body = request.body as { enabled?: unknown; expectedVersion?: unknown } | null;
        if (
          typeof body?.enabled !== "boolean" ||
          typeof body.expectedVersion !== "number" ||
          !Number.isSafeInteger(body.expectedVersion) ||
          body.expectedVersion < 0
        )
          return reply.code(400).send({ code: "INVALID_SETTING" });
        if (body.enabled && legacy()) return reply.code(409).send({ code: "LEGACY_SERVICE_ACCESS_ENABLED" });
        if (!(await saveMultiUser(sql, email, body.enabled, body.expectedVersion)))
          return reply.code(409).send({ code: "VERSION_CONFLICT" });
        if (body.enabled)
          for (const user of await sql`SELECT email FROM users WHERE NOT disabled ORDER BY email`)
            await provision(String(user.email));
      }
      const people = await sql`SELECT u.id, u.email, u.display_name AS "displayName", f.id AS "homeFolderId", s.session_id AS "mainPasId"
      FROM users u LEFT JOIN folders f ON f.home_user_id=u.id LEFT JOIN sessions s ON s.agent_owner_user_id=u.id AND s.pas_kind='main' WHERE NOT u.disabled ORDER BY u.email`;
      return { ...(await multiUserState(db)), people };
    },
  });
}
