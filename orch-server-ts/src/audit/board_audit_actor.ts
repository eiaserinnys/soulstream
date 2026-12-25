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
    const chain = await sql<{ session_id: string; agent_id: string | null; created_by_user_id: string | null }[]>`
      WITH RECURSIVE chain AS (
        SELECT session_id, agent_id, created_by_user_id, caller_session_id, ARRAY[session_id] AS path
        FROM sessions WHERE session_id = ${actor.actorSessionId}
        UNION ALL
        SELECT parent.session_id, parent.agent_id, parent.created_by_user_id, parent.caller_session_id,
               chain.path || parent.session_id
        FROM chain JOIN sessions parent ON parent.session_id = chain.caller_session_id
        WHERE NOT parent.session_id = ANY(chain.path)
      )
      SELECT session_id, agent_id, created_by_user_id FROM chain ORDER BY cardinality(path)
    `;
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
