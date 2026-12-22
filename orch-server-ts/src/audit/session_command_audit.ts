import type { FastifyRequest } from "fastify";
import type { ServiceCaller } from "../auth/service_caller.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";
import { boardAuditActor } from "./board_audit_actor.js";
import { recordChange } from "./audit_writer.js";
import { requestAuditChannel } from "./request_audit_channel.js";

export function createSessionCommandAudit(
  resolveSql: () => Promise<SqlClient>,
  resolveUser: (request: FastifyRequest) => string | null | Promise<string | null>,
) {
  return async (
    request: FastifyRequest | ServiceCaller,
    sessionId: string,
    action: "stop" | "steer" | "answer",
    callerSessionId?: string | null,
  ) => {
    const http = "id" in request ? request : undefined;
    const actorUserId = http ? await resolveUser(http) : null;
    const actor = {
      actorSessionId: callerSessionId ?? null,
      actorKind: callerSessionId ? "agent" : actorUserId ? "user" : "system",
      actorUserId,
    };
    const requestId = http?.id ?? crypto.randomUUID();
    async function write(tx: SqlClient, phase: "accepted" | "outcome", result?: "allowed" | "failed", reason?: string) {
      const [session] = await tx`SELECT display_name, folder_id FROM sessions WHERE session_id = ${sessionId}`;
      await recordChange(tx as unknown as PostgresQuerySql, {
        ...(await boardAuditActor(tx as unknown as PostgresQuerySql, actor)),
        ...(http ? { channel: requestAuditChannel(http) } : {}),
        action: `session.${action}.${phase}`, itemKind: "session", itemId: sessionId,
        itemTitle: session?.display_name ?? undefined, itemCategory: session?.folder_id ?? undefined,
        requestId, result, reason,
      });
    }
    async function commit(phase: "accepted" | "outcome", result?: "allowed" | "failed", reason?: string) {
      const sql = await resolveSql();
      await sql.begin(tx => write(tx as unknown as SqlClient, phase, result, reason));
    }
    return {
      accepted: (tx?: SqlClient) => tx ? write(tx, "accepted") : commit("accepted"),
      outcome: async (status: number) => {
        try {
          await commit("outcome", status >= 400 ? "failed" : "allowed", String(status));
        } catch (err) {
          if (http) http.log.error({ err, requestId }, "Could not record session command outcome");
          else console.error("Could not record session command outcome", requestId, err);
        }
      },
    };
  };
}
