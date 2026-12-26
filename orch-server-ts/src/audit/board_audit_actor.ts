import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { effectiveSessionPerson } from "../session/effective_session_person.js";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";
import type { AuditEntry } from "./audit_writer.js";
import { isUuid } from "../http/uuid.js";
import type { FastifyRequest } from "fastify";
import { requestAuditChannel } from "./request_audit_channel.js";

export type BoardAuditActor = {
  auditChannel?: AuditEntry["channel"];
  actorKind?: import("@soulstream/page-model").PageActorKind;
  actorSessionId: string | null;
  actorUserId?: string | null;
  oauthClient?: { clientId: string; clientName: string };
  ownedAgent?: { agentId: string; ownerEmail: string };
};

export type McpOAuthAuditIdentity = { userId: string; clientId: string; clientName: string };

export function mcpOAuthAuditActor(identity: McpOAuthAuditIdentity): BoardAuditActor {
  return {
    actorKind: "user",
    actorSessionId: null,
    actorUserId: identity.userId,
    auditChannel: "mcp",
    oauthClient: { clientId: identity.clientId, clientName: identity.clientName },
  };
}

export async function requestBoardAuditActor(request: FastifyRequest, resolveUser?: (request: FastifyRequest) => string | null | Promise<string | null>): Promise<BoardAuditActor | undefined> {
  const user = await resolveUser?.(request);
  if (user) return { actorKind: "user", actorSessionId: null, actorUserId: user, auditChannel: requestAuditChannel(request) };
  if (request.nodeCredentialPrincipal) return { actorKind: "system", actorSessionId: null, auditChannel: "worker" };
}

export async function boardAuditActor(sql: PostgresQuerySql, actor: BoardAuditActor): Promise<Pick<AuditEntry, "channel"> & Partial<AuditEntry>> {
  if (actor.actorKind === "agent" && actor.actorSessionId) {
    const chain = await sql<{ session_id: string; agent_id: string | null; created_by_user_id: string | null; person:string|null; dispatched:boolean }[]>`
      WITH RECURSIVE chain AS (
        SELECT session_id, agent_id, created_by_user_id, caller_session_id, ARRAY[session_id] AS path
        FROM sessions WHERE session_id = ${actor.actorSessionId}
        UNION ALL
        SELECT parent.session_id, parent.agent_id, parent.created_by_user_id, parent.caller_session_id,
               chain.path || parent.session_id
        FROM chain JOIN sessions parent ON parent.session_id = chain.caller_session_id
        WHERE NOT parent.session_id = ANY(chain.path)
      )
      SELECT c.session_id,c.agent_id,c.created_by_user_id,
        ${effectiveSessionPerson(sql)} AS person,
        s.caller_session_id IS NULL AND s.card_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM folder_operations op WHERE op.target_kind='card' AND op.target_id=s.card_id
            AND op.operation_type='dispatch_card' AND op.payload_json->>'session_id'=s.session_id
        ) AS dispatched
      FROM chain c JOIN sessions s USING(session_id) ORDER BY cardinality(path)
    `;
    const changed = chain.find(row => row.person !== row.created_by_user_id);
    if (changed?.person) {
      chain.splice(chain.indexOf(changed) + 1);
      const recipient = changed.person;
      for (const row of chain) {
        if (row.created_by_user_id === changed.created_by_user_id) row.created_by_user_id = recipient;
      }
    }
    // Queue dispatch stores the launch link in folder operations. Let the
    // permission resolver select the parent and the captured senders.
    const permission = !changed?.person && (changed || chain.at(-1)?.dispatched)
      ? await resolveAgentEffectivePermission(sql, actor.actorSessionId) : null;
    if (permission?.teamLaunch) {
      const people = new Set(permission.invokerChain.flatMap(row => row.userId ? [row.userId] : []));
      const userId = people.size === 1 ? [...people][0] : undefined;
      return {
        channel: actor.auditChannel ?? "mcp",
        agentSessionId: isUuid(actor.actorSessionId) ? actor.actorSessionId : undefined,
        agentProfileId: permission.agentProfileId ?? undefined,
        agentOwnerUserId: permission.team ? undefined : userId,
        userId, invokerChain: permission.invokerChain,
      };
    }
    return {
      channel: actor.auditChannel ?? "mcp",
      agentSessionId: isUuid(actor.actorSessionId) ? actor.actorSessionId : undefined,
      agentProfileId: chain[0]?.agent_id ?? undefined,
      agentOwnerUserId: chain[0]?.created_by_user_id ?? undefined,
      userId: chain.at(-1)?.created_by_user_id ?? undefined,
      invokerChain: chain.map(row => ({ sessionId: row.session_id, userId: row.created_by_user_id ?? undefined })),
    };
  }
  const identity = actor.actorUserId ?? actor.ownedAgent?.ownerEmail;
  const [user] = identity ? await sql`
    SELECT id FROM users WHERE id::text = ${identity} OR email = lower(btrim(${identity}))
    UNION SELECT user_id AS id FROM user_email_aliases WHERE email = lower(btrim(${identity}))
  ` : [];
  const userId = typeof user?.id === "string" ? user.id : undefined;
  return {
    channel: actor.auditChannel ?? (actor.actorKind === "user" ? "web" : "system"),
    userId,
    sourceClientId: actor.oauthClient?.clientId,
    actorLabel: actor.oauthClient?.clientName,
    ...(actor.ownedAgent ? { agentProfileId: actor.ownedAgent.agentId, agentOwnerUserId: userId } : {}),
  };
}
