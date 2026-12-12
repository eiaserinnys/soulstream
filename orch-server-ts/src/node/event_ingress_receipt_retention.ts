import type { SqlClient } from "../control_plane/control_plane_types.js";

export const RECEIPT_RETENTION_DAYS = 14;
const HEARTBEAT_GRACE_DAYS = 1;
const DEFAULT_DELETE_LIMIT = 10_000;

export async function deleteExpiredEventIngressReceipts(
  sql: SqlClient,
  limit = DEFAULT_DELETE_LIMIT,
): Promise<number> {
  const result = await sql`
    WITH candidates AS (
      SELECT r.node_id, r.stream_id, r.source_seq
      FROM event_ingress_receipts r
      JOIN soulstream_node_heartbeats h ON h.node_id = r.node_id
      WHERE r.effect_application IS NULL
        AND r.created_at < NOW() - ${RECEIPT_RETENTION_DAYS} * INTERVAL '1 day'
        AND h.last_seen_at > r.created_at + ${HEARTBEAT_GRACE_DAYS} * INTERVAL '1 day'
        AND r.source_seq < (
          SELECT MAX(m.source_seq) FROM event_ingress_receipts m
          WHERE m.node_id = r.node_id AND m.stream_id = r.stream_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM sessions s
          WHERE s.session_id = r.session_id AND s.termination_event_id = r.event_id
        )
      ORDER BY r.created_at
      LIMIT ${limit}
    )
    DELETE FROM event_ingress_receipts d USING candidates c
    WHERE d.node_id = c.node_id AND d.stream_id = c.stream_id AND d.source_seq = c.source_seq
  `;
  return result.count;
}
