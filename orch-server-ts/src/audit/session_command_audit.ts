import type { FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import type { ServiceCaller } from "../auth/service_caller.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";
import { boardAuditActor, mcpOAuthAuditActor, type McpOAuthAuditIdentity } from "./board_audit_actor.js";
import { recordChange } from "./audit_writer.js";
import { requestAuditChannel } from "./request_audit_channel.js";

export function createSessionCommandAudit(
  resolveSql: () => Promise<SqlClient>,
  resolveUser: (request: FastifyRequest) => string | null | Promise<string | null>,
  resolveAgent?: (request: FastifyRequest) => string | undefined,
) {
  return async (
    request: FastifyRequest | ServiceCaller,
    sessionId: string,
    action: "stop" | "steer" | "answer" | "create",
    callerSessionId?: string | null,
    verifiedOwner?: string | null,
    oauthPerson?: McpOAuthAuditIdentity,
  ) => {
    const http = "id" in request ? request : undefined;
    callerSessionId ??= http ? resolveAgent?.(http) : undefined;
    let actorUserId = http ? await resolveUser(http) : null;
    if (!http && !oauthPerson && verifiedOwner) {
      const sql = await resolveSql();
      const [user] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${verifiedOwner}`;
      actorUserId = user?.id ?? null;
    }
    const actor = oauthPerson ? mcpOAuthAuditActor(oauthPerson) : {
      actorSessionId: callerSessionId ?? null,
      actorKind: callerSessionId ? "agent" as const : actorUserId ? "user" as const : "system" as const,
      actorUserId,
    };
    const requestId = randomUUID();
    type Phase = "accepted" | "outcome" | "ack_unknown";
    async function write(tx: SqlClient, phase: Phase, result?: "allowed" | "failed", reason?: string, deliveryId?: string) {
      const [session] = await tx`SELECT display_name, folder_id FROM sessions WHERE session_id = ${sessionId}`;
      await recordChange(tx as unknown as PostgresQuerySql, {
        ...(await boardAuditActor(tx as unknown as PostgresQuerySql, actor)),
        ...(http ? { channel: requestAuditChannel(http) } : {}),
        action: `session.${action}.${phase}`, itemKind: "session", itemId: sessionId,
        itemTitle: session?.display_name ?? undefined, itemCategory: session?.folder_id ?? undefined,
        requestId: deliveryId ? `delivery:${deliveryId}` : requestId, result, reason,
      });
    }
    async function commit(phase: Phase, result?: "allowed" | "failed", reason?: string, deliveryId?: string) {
      const sql = await resolveSql();
      await sql.begin(tx => write(tx as unknown as SqlClient, phase, result, reason, deliveryId));
    }
    return {
      actor,
      accepted: (tx?: SqlClient, deliveryId?: string) => tx ? write(tx, "accepted", undefined, undefined, deliveryId) : commit("accepted"),
      outcome: async (status: number, options?: { deliveryId?: string; acknowledgmentUnknown?: boolean }) => {
        try {
          const unknown = status === 504 || options?.acknowledgmentUnknown;
          await commit(unknown ? "ack_unknown" : "outcome", unknown || status < 400 ? "allowed" : "failed",
            unknown ? "worker_acknowledgment_unknown" : String(status), options?.deliveryId);
        } catch (err) {
          if (http) http.log.error({ err, requestId }, "Could not record session command outcome");
          else console.error("Could not record session command outcome", requestId, err);
        }
      },
    };
  };
}
