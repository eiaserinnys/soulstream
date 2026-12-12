import type { SqlClient } from "../control_plane/control_plane_types.js";
import {
  SESSION_START_ABORT_DELIVERY_PREFIX,
  type SessionStartAbortCandidate,
  type SessionStartAbortNotifyTarget,
} from "./session_start_abort_check.js";

const NO_USER_MESSAGE = `NOT EXISTS (
  SELECT 1 FROM events e WHERE e.session_id = s.session_id AND e.event_type = 'user_message'
)`;

export class SessionStartAbortRepository {
  constructor(private readonly resolveSql: () => Promise<SqlClient>) {}

  /** 열 모양은 captureNodeStartupTargets와 같아 재시작 정리의 스냅샷 보호가 그대로 동작한다. */
  async listCandidates(): Promise<SessionStartAbortCandidate[]> {
    const sql = await this.resolveSql();
    return await sql.unsafe<SessionStartAbortCandidate[]>(`
      SELECT s.node_id AS "nodeId", s.session_id AS "sessionId", s.updated_at::text AS "updatedAt",
             s.status, s.execution_registration_id AS "executionRegistrationId",
             s.execution_command_id AS "executionCommandId"
      FROM sessions s
      WHERE s.status = 'initializing'
        AND s.execution_registration_id IS NULL
        AND s.node_id IS NOT NULL
        AND s.updated_at < now() - interval '10 minutes'
        AND ${NO_USER_MESSAGE}
      ORDER BY s.session_id
    `);
  }

  async listNotifyTargets(): Promise<SessionStartAbortNotifyTarget[]> {
    const sql = await this.resolveSql();
    return await sql.unsafe<SessionStartAbortNotifyTarget[]>(`
      SELECT s.session_id AS "sessionId", s.caller_session_id AS "callerSessionId"
      FROM sessions s
      WHERE s.status = 'interrupted'
        AND s.termination_event_id IS NULL
        AND s.termination_detail IN ('startup_reconciliation', 'node_disconnect', 'node_disconnect_timeout')
        AND s.notify_completion = TRUE
        AND s.caller_session_id IS NOT NULL
        AND s.caller_session_id <> s.session_id
        AND s.updated_at > now() - interval '1 hour'
        AND ${NO_USER_MESSAGE}
        AND NOT EXISTS (
          SELECT 1 FROM session_deliveries d
          WHERE d.delivery_id = '${SESSION_START_ABORT_DELIVERY_PREFIX}' || s.session_id
        )
      ORDER BY s.session_id
    `);
  }
}
