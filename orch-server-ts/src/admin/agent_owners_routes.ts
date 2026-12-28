import { decideBranch } from "../atom/atom_branch_handover.js";
import { retryAtomHandovers } from "../atom/atom_handover.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { HomeAccessConflict, canReceiveAgent, decide, readHandovers, saveInventory } from "./handover.js";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";

import { requestAuditChannel } from "../audit/request_audit_channel.js";
import { recordChange } from "../audit/audit_writer.js";
import { isUuid } from "../http/uuid.js";
import { requireAdmin } from "./admin_access.js";
import type { AdminUsersRouteProvider } from "./admin_users_routes.js";
import { isSessionActive } from "../session/state/session_state_classifiers.js";

const path = "/api/admin/agent-owners";
export const handoverRequirements = {
  "GET /api/admin/handovers": true,
  "POST /api/admin/handovers": true,
  "POST /api/admin/handovers/decide": true,
} as const;
export const agentOwnersRequirements = {
  "GET /api/admin/agent-owners": true,
  "POST /api/admin/agent-owners/make-team": true,
  "POST /api/admin/agent-owners/hand-over": true,
} as const;

const target = { id: z.string().min(1), owner_user_id: z.string().uuid() };
const handOverBody = z.discriminatedUnion("kind", [
  z.object({ ...target, kind: z.literal("profile"), expected_version: z.number().int().positive() }),
  z.object({ ...target, kind: z.literal("persistent_session") }),
]);

function isOwnershipConflict(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "23505";
}

async function transferAgent(
  tx: LivePostgresSql,
  kind: string,
  id: string,
  owner: string,
  revision: string | null,
  version?: number,
) {
  return kind === "agent_profile"
    ? await tx`
        UPDATE agent_profiles p SET owner_user_id = ${owner}, version = version + 1, updated_at = NOW()
        WHERE p.agent_id = ${id} AND (${version ?? null}::int IS NULL OR p.version=${version ?? null}) AND (${revision}::text IS NULL OR p.xmin::text=${revision})
          AND (p.owner_user_id IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = p.owner_user_id AND disabled))
        RETURNING p.agent_id, p.name, p.version
      `
    : await tx`
        UPDATE sessions s SET agent_owner_user_id = ${owner},
          pas_kind = CASE WHEN s.pas_kind IN ('team','main') THEN 'extra' ELSE s.pas_kind END
        WHERE s.session_id = ${id} AND (${revision}::text IS NULL OR s.xmin::text=${revision})
          AND (s.pas_kind IS DISTINCT FROM 'team' OR s.status NOT IN ('running','initializing'))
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
}

export function registerAgentOwnersRoutes(
  app: FastifyInstance,
  provider: Pick<AdminUsersRouteProvider, "homeHandover" | "roleSql" | "atomConfig" | "agentActor" | "currentEmail" | "isAdminEmail"> & Partial<Pick<AdminUsersRouteProvider, "broadcastAccessChange">>,
) {
  async function signedInAdmin(request: FastifyRequest, reply: FastifyReply) {
    if (
      request.headers["x-soulstream-agent-session-id"] !== undefined ||
      (await provider.agentActor?.(request)) != null
    ) {
      reply.code(403).send();
      return undefined;
    }
    return requireAdmin(request, reply, { ...provider, agentActor: undefined });
  }
  app.get(path, async (request, reply) => {
    if (!(await signedInAdmin(request, reply))) return reply;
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
          WHERE s.pas_kind IS DISTINCT FROM 'team' AND (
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
        WHERE (agents.owner_user_id IS NULL OR u.disabled)
          AND NOT EXISTS (
            SELECT 1 FROM handover_items i JOIN handovers h ON h.id=i.handover_id
            WHERE h.ended_at IS NULL AND h.user_id=agents.owner_user_id AND i.item_id=agents.id
              AND i.kind=CASE WHEN agents.kind='profile' THEN 'agent_profile' ELSE agents.kind END
              AND i.decision='kept'
          )
        ORDER BY agents.name, agents.kind, agents.id
      `,
      sql`SELECT id, email, display_name FROM users WHERE NOT disabled ORDER BY display_name NULLS LAST, email`,
    ]);
    return { agents, users };
  });

  app.post(path + "/make-team", async (request, reply) => {
    const admin = await signedInAdmin(request, reply);
    if (!admin) return reply;
    const parsed = z.object({ id: target.id }).safeParse(request.body);
    if (!parsed.success) return reply.code(422).send();
    const sql = await provider.roleSql?.();
    if (!sql?.begin) return reply.code(503).send();
    const { id } = parsed.data;
    const changed = await sql.begin(async tx => {
      const [actor] = await tx<{id:string}[]>`SELECT id FROM users WHERE email=${admin}`;
      if (!actor) return false;
      const [row] = await tx`
        UPDATE sessions s SET pas_kind='team', agent_owner_user_id=NULL
        WHERE s.session_id=${id} AND (s.pas_kind IS NULL OR s.pas_kind='extra')
          AND s.status NOT IN ('running','initializing')
          AND (SELECT entry->'value'->'enabled'
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.metadata)='array' THEN s.metadata ELSE '[]'::jsonb END)
              WITH ORDINALITY AS markers(entry, position)
            WHERE entry->>'type'='persistent_session' ORDER BY position DESC LIMIT 1)='true'::jsonb
          AND NOT EXISTS (SELECT 1 FROM handover_items i JOIN handovers h ON h.id=i.handover_id
            WHERE i.kind='persistent_session' AND i.item_id=s.session_id AND h.ended_at IS NULL AND i.decision IS NULL)
        RETURNING session_id`;
      if (!row) return false;
      await recordChange(tx, { action: "agent_owner.make_team", channel: requestAuditChannel(request),
        userId: actor.id, agentSessionId: isUuid(id) ? id : undefined, itemKind:"persistent_session", itemId:id });
      return true;
    });
    if (!changed) return reply.code(409).send();
    await provider.broadcastAccessChange?.();
    return reply.code(204).send();
  });

  app.post(path + "/hand-over", async (request, reply) => {
    const admin = await signedInAdmin(request, reply);
    if (!admin) return reply;
    if (!provider.roleSql) return reply.code(503).send();
    const parsed = handOverBody.safeParse(request.body);
    if (!parsed.success) return reply.code(422).send({ detail: "Invalid hand-over request" });
    const input = parsed.data;
    const sql = await provider.roleSql();
    if (!sql.begin) throw new Error("Hand-over requires transactions");

    const outcome = await sql.begin(async (tx) => {
      const [recipient] = await tx`SELECT id, is_admin FROM users WHERE id = ${input.owner_user_id} AND NOT disabled FOR SHARE`;
      if (!recipient) return "recipient_unavailable";
      const kind = input.kind === "profile" ? "agent_profile" : "persistent_session";
      const [pending] = await tx<{ id: string; revision: string; version: number; actor: string; decision: string | null }[]>`
        SELECT i.id,COALESCE(p.xmin,s.xmin)::text AS revision,p.version,u.id AS actor,i.decision
        FROM handover_items i JOIN handovers h ON h.id=i.handover_id
        JOIN users u ON u.email=${admin}
        LEFT JOIN agent_profiles p ON i.kind='agent_profile' AND p.agent_id=i.item_id
        LEFT JOIN sessions s ON i.kind='persistent_session' AND s.session_id=i.item_id
        WHERE h.ended_at IS NULL AND i.kind=${kind} AND i.item_id=${input.id}
          AND h.user_id=COALESCE(p.owner_user_id,s.agent_owner_user_id)`;
      if (pending) {
        if (pending.decision === "kept") return "kept";
        if (input.kind === "profile" && pending.version !== input.expected_version) return "agent_changed";
        const status = await decide(tx, transferAgent, pending.actor, {
          item_id: pending.id,
          revision: pending.revision,
          decision: "given",
          owner_user_id: input.owner_user_id,
        });
        return status === 204 ? "handed_over" : status === 422 ? "recipient_unavailable" : "agent_changed";
      }

      // Legacy transfers can predate the departure list. Remember the previous
      // person before changing ownership, even when the old owner was null.
      const [previous] = kind === "persistent_session" ? await tx<{ person: string; pas_kind: string | null; folder_id: string | null; agent_id: string | null; status: string }[]>`
        SELECT COALESCE(agent_owner_user_id,created_by_user_id) AS person, pas_kind, folder_id, agent_id, status
        FROM sessions WHERE session_id=${input.id} FOR UPDATE` : [];
      if (previous?.pas_kind === "team" || previous?.pas_kind === "main") {
        if (previous.pas_kind === "team" && isSessionActive(previous)) return "agent_changed";
        if (!recipient.is_admin && !await canReceiveAgent(tx, input.owner_user_id, previous.folder_id, previous.agent_id)) {
          return "recipient_unavailable";
        }
      }
      const [changed] = await transferAgent(
        tx,
        kind,
        input.id,
        input.owner_user_id,
        null,
        input.kind === "profile" ? input.expected_version : undefined,
      );
      if (!changed) return "agent_changed";

      const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE email = ${admin}`;
      if (kind === "persistent_session") {
        await tx`WITH closed AS (
          INSERT INTO handovers(user_id,started_by,atom_state,ended_at)
          VALUES (${previous?.person ?? input.owner_user_id},${actor?.id ?? null},'not_connected',now()) RETURNING id
        ) INSERT INTO handover_items(handover_id,kind,item_id,title,decision,given_to_user_id,decided_by,decided_at)
          SELECT id,'persistent_session',${input.id},${changed.name ?? input.id},'given',
            ${input.owner_user_id},${actor?.id ?? null},now() FROM closed`;
      }
      await recordChange(tx, {
        action: "agent_owner.hand_over",
        channel: requestAuditChannel(request),
        userId: actor?.id,
        agentProfileId: typeof changed.agent_id === "string" ? changed.agent_id : undefined,
        agentSessionId: input.kind === "persistent_session" && isUuid(input.id) ? input.id : undefined,
        agentOwnerUserId: input.owner_user_id,
        itemKind: input.kind === "profile" ? "agent_profile" : "persistent_session",
        itemId: input.id,
        itemVersion: typeof changed.version === "number" ? changed.version : undefined,
      });
      return "handed_over";
    }).catch((error: unknown) => {
      if (isOwnershipConflict(error)) return "agent_changed";
      throw error;
    });

    if (outcome === "recipient_unavailable") return reply.code(422).send({ detail: "Choose an enabled user" });
    if (outcome === "kept") return reply.code(409).send({ detail: "Agent was marked kept for this departure." });
    if (outcome === "agent_changed") return reply.code(409).send({ detail: "Agent changed. Refresh the list." });
    if (input.kind === "persistent_session") await provider.broadcastAccessChange?.();
    return reply.code(204).send();
  });

  for (const route of ["list", "collect", "decide"] as const) {
    app.route({
      method: route === "list" ? "GET" : "POST",
      url: "/api/admin/handovers" + (route === "decide" ? "/decide" : ""),
      async handler(request, reply) {
        const email = await signedInAdmin(request, reply);
        if (!email) return reply;
        if (!provider.roleSql) return reply.code(503).send();
        const sql = await provider.roleSql();
        if (route === "list") return readHandovers(sql);
        if (!sql.begin) throw new Error("Hand-over requires transactions");
        const choice = z.object({
          item_id: z.string().uuid(), revision: z.string().min(1),
          decision: z.enum(["given", "kept", "deleted"]), owner_user_id: z.string().uuid().optional(),
        }).safeParse(request.body);
        if (route === "decide" && choice.success) {
          const branch = await decideBranch(sql, provider.atomConfig, email, choice.data);
          if (branch) return reply.code(branch.status).send("reason" in branch ? { reason: branch.reason } : undefined);
        }
        let collectUser: string | undefined;
        let refreshBoard = false;
        const home = provider.homeHandover;
        const publish: Array<() => Promise<void>> = [];
        const begin = sql.begin;
        const run = async () => {
          const status = await begin(async (tx) => {
            const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE email=${email} AND NOT disabled`;
            if (!actor) return 403;
            if (route === "collect") {
              const parsed = z.object({ user_id: z.string().uuid() }).safeParse(request.body);
              if (!parsed.success) return 422;
              const user = parsed.data.user_id;
              const [disabled] = await tx`SELECT id FROM users WHERE id=${user} AND disabled FOR UPDATE`;
              if (!disabled) return 409;
              await tx`INSERT INTO handovers(user_id,started_by,atom_state,atom_retry_at)
                VALUES (${user},${actor.id},'waiting',now()) ON CONFLICT (user_id) WHERE ended_at IS NULL DO UPDATE SET atom_retry_at=now()`;
              collectUser = user;
              await saveInventory(tx, user);
              return 204;
            }
            const parsed = choice;
            if (!parsed.success) return 422;
            const status = await decide(tx, transferAgent, actor.id, parsed.data, home && {
              ...home.sync, afterCommit: task => publish.push(task),
            });
            if (status === 204 && parsed.data.decision === "given") {
              const [pas] = await tx`SELECT id FROM handover_items WHERE id=${parsed.data.item_id} AND kind='persistent_session'`;
              refreshBoard = !!pas;
            }
            return status;
          }).catch((error: unknown) => {
            if (error instanceof HomeAccessConflict) return error;
            if (route === "decide" && isOwnershipConflict(error)) return 409;
            throw error;
          });
          if (status === 204) for (const task of publish) await task();
          return status;
        };
        const result = home?.gate && route === "decide" ? await home.gate.run(run) : await run();
        if (result instanceof HomeAccessConflict) {
          return reply.code(422).send({ reason: "home_access", gained: result.gained, lost: result.lost });
        }
        if (collectUser) await retryAtomHandovers(sql as unknown as SqlClient, provider.atomConfig, collectUser);
        if (route === "decide" && result === 409) return reply.code(409).send({ detail: "Agent changed. Refresh the list." });
        if (refreshBoard) await provider.broadcastAccessChange?.();
        return reply.code(result).send();
      },
    });
  }
}
