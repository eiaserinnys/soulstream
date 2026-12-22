import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { requestAuditChannel } from "../audit/request_audit_channel.js";
import { recordChange } from "../audit/audit_writer.js";
import { isUuid } from "../http/uuid.js";
import { requireAdmin } from "./admin_access.js";
import type { AdminUsersRouteProvider } from "./admin_users_routes.js";

const path = "/api/admin/agent-owners";
export const agentOwnersRequirements = {
  "GET /api/admin/agent-owners": true,
  "POST /api/admin/agent-owners/hand-over": true,
} as const;

const target = { id: z.string().min(1), owner_user_id: z.string().uuid() };
const handOverBody = z.discriminatedUnion("kind", [
  z.object({ ...target, kind: z.literal("profile"), expected_version: z.number().int().positive() }),
  z.object({ ...target, kind: z.literal("persistent_session") }),
]);

export function registerAgentOwnersRoutes(
  app: FastifyInstance,
  provider: Pick<AdminUsersRouteProvider, "roleSql" | "agentActor" | "currentEmail" | "isAdminEmail">,
) {
  app.get(path, async (request, reply) => {
    if (!await requireAdmin(request, reply, provider)) return reply;
    if (!provider.roleSql) return reply.code(503).send();
    const sql = await provider.roleSql();
    const [agents, users] = await Promise.all([
      sql`
        WITH agents AS (
          SELECT 'profile' AS kind, agent_id AS id, name, owner_user_id, version
          FROM agent_profiles
          UNION ALL
          SELECT 'persistent_session', session_id, COALESCE(NULLIF(display_name, ''), session_id), agent_owner_user_id, NULL
          FROM sessions s
          WHERE (
            SELECT entry->'value'->'enabled'
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.metadata) = 'array' THEN s.metadata ELSE '[]'::jsonb END)
              WITH ORDINALITY AS markers(entry, position)
            WHERE entry->>'type' = 'persistent_session'
            ORDER BY position DESC LIMIT 1
          ) = 'true'::jsonb
        )
        SELECT agents.*, COALESCE(u.display_name, u.email) AS owner_display_name,
          (SELECT MAX(e.occurred_at) FROM audit_entries e
           WHERE e.subject_user_id = u.id AND e.action = 'user.disable' AND e.result = 'allowed') AS owner_disabled_at
        FROM agents LEFT JOIN users u ON u.id = agents.owner_user_id
        WHERE agents.owner_user_id IS NULL OR u.disabled
        ORDER BY agents.name, agents.kind, agents.id
      `,
      sql`SELECT id, email, display_name FROM users WHERE NOT disabled ORDER BY display_name NULLS LAST, email`,
    ]);
    return { agents, users };
  });

  app.post(path + "/hand-over", async (request, reply) => {
    const admin = await requireAdmin(request, reply, provider);
    if (!admin) return reply;
    if (!provider.roleSql) return reply.code(503).send();
    const parsed = handOverBody.safeParse(request.body);
    if (!parsed.success) return reply.code(422).send({ detail: "Invalid hand-over request" });
    const input = parsed.data;
    const sql = await provider.roleSql();
    if (!sql.begin) throw new Error("Hand-over requires transactions");

    const outcome = await sql.begin(async tx => {
      const [recipient] = await tx`SELECT id FROM users WHERE id = ${input.owner_user_id} AND NOT disabled FOR SHARE`;
      if (!recipient) return "recipient_unavailable";

      const [changed] = input.kind === "profile" ? await tx`
        UPDATE agent_profiles p SET owner_user_id = ${input.owner_user_id}, version = version + 1, updated_at = NOW()
        WHERE p.agent_id = ${input.id} AND p.version = ${input.expected_version}
          AND (p.owner_user_id IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = p.owner_user_id AND disabled))
        RETURNING p.agent_id, p.name, p.version
      ` : await tx`
        UPDATE sessions s SET agent_owner_user_id = ${input.owner_user_id}
        WHERE s.session_id = ${input.id}
          AND (s.agent_owner_user_id IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = s.agent_owner_user_id AND disabled))
          AND (
            SELECT entry->'value'->'enabled'
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.metadata) = 'array' THEN s.metadata ELSE '[]'::jsonb END)
              WITH ORDINALITY AS markers(entry, position)
            WHERE entry->>'type' = 'persistent_session'
            ORDER BY position DESC LIMIT 1
          ) = 'true'::jsonb
        RETURNING s.agent_id, s.display_name AS name
      `;
      if (!changed) return "agent_changed";

      const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE email = ${admin}`;
      await recordChange(tx, {
        action: "agent_owner.hand_over",
        channel: requestAuditChannel(request),
        userId: actor?.id,
        agentProfileId: typeof changed.agent_id === "string" ? changed.agent_id : undefined,
        agentSessionId: input.kind === "persistent_session" && isUuid(input.id) ? input.id : undefined,
        agentOwnerUserId: input.owner_user_id,
        itemKind: input.kind === "profile" ? "agent_profile" : "persistent_session",
        itemId: input.id,
        itemTitle: typeof changed.name === "string" ? changed.name : undefined,
        itemVersion: typeof changed.version === "number" ? changed.version : undefined,
      });
      return "handed_over";
    });

    if (outcome === "recipient_unavailable") return reply.code(422).send({ detail: "Choose an enabled user" });
    if (outcome === "agent_changed") return reply.code(409).send({ detail: "Agent changed. Refresh the list." });
    return reply.code(204).send();
  });
}
