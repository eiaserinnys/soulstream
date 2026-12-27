import { cardLaunchJoins, launchParentId, resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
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

export async function boardAuditActor(sql: PostgresQuerySql, actor: BoardAuditActor, teamLaunchOnly = false): Promise<Pick<AuditEntry, "channel"> & Partial<AuditEntry>> {
  if (actor.actorKind === "agent" && actor.actorSessionId) {
    const chain = await sql<{
      session_id: string; agent_id: string | null; created_by_user_id: string | null;
      person: string | null; caller_session_id: string | null; team: boolean;
    }[]>`
      WITH RECURSIVE chain AS (
        SELECT session_id, ARRAY[session_id] AS path FROM sessions WHERE session_id = ${actor.actorSessionId}
        UNION ALL
        SELECT parent.session_id, chain.path || parent.session_id
        FROM chain JOIN sessions s USING(session_id)
        ${cardLaunchJoins(sql)}
        JOIN sessions parent ON parent.session_id = ${launchParentId(sql)}
        WHERE s.pas_kind IS DISTINCT FROM 'team' AND NOT parent.session_id = ANY(chain.path)
      )
      SELECT s.session_id,s.agent_id,s.created_by_user_id,s.caller_session_id,
        ${effectiveSessionPerson(sql)} AS person, s.pas_kind='team' AS team
      FROM chain JOIN sessions s USING(session_id) ORDER BY cardinality(path)
    `;
    // Preserve the caller-only audit chain for ordinary launches.
    const teamLaunch = chain.at(-1)?.team;
    if (!teamLaunch && teamLaunchOnly) return { channel: actor.auditChannel ?? "system" };
    if (!teamLaunch) {
      const root = chain.findIndex(row => !row.caller_session_id);
      if (root >= 0) chain.splice(root + 1);
    }
    const changed = chain.find(row => row.person !== row.created_by_user_id);
    if (changed?.person) {
      chain.splice(chain.indexOf(changed) + 1);
      const recipient = changed.person;
      for (const row of chain) {
        if (row.created_by_user_id === changed.created_by_user_id) row.created_by_user_id = recipient;
      }
    }
    if (teamLaunch) {
      const permission = await resolveAgentEffectivePermission(sql, actor.actorSessionId);
      const people = new Set(permission.invokerChain.flatMap(row => row.userId ? [row.userId] : []));
      const userId = permission.personOwnedPas ? permission.agentOwnerUserId ?? undefined
        : people.size === 1 ? [...people][0] : undefined;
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
