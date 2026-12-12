import type { SqlClient } from "../control_plane/control_plane_types.js";
import { RECEIPT_RETENTION_DAYS } from "../node/event_ingress_receipt_retention.js";
import { TERMINAL_SESSION_STATUSES } from "../session/session_status.js";
import { SESSION_STATISTICS_DAILY_AGGREGATION_VERSION } from "../usage/session_statistics_daily_state.js";
import { TRACE_EVENT_TYPES } from "./trace_rows.js";

export type CandidateOptions = { retentionDays: number; timezone: string; now: Date; maxSessions?: number; sessionIds?: string[] };
export type ArchiveCandidates = { candidateSessionIds: string[]; skipped: Record<string, number> };

export async function selectArchiveCandidates(sql: SqlClient, options: CandidateOptions): Promise<ArchiveCandidates> {
  const cutoff = new Date(options.now.getTime() - options.retentionDays * 86_400_000);
  const receiptCutoff = new Date(options.now.getTime() - RECEIPT_RETENTION_DAYS * 86_400_000);
  const sessionIds = options.sessionIds === undefined || options.sessionIds.length === 0
    ? null : [...new Set(options.sessionIds)];
  const rows = await sql`SELECT s.session_id, CASE
    WHEN s.status IS NULL OR NOT (s.status = ANY(${sql.array([...TERMINAL_SESSION_STATUSES])}::text[])) THEN 'not_terminal'
    WHEN s.updated_at IS NULL OR s.updated_at >= ${cutoff} OR EXISTS
      (SELECT 1 FROM events e WHERE e.session_id=s.session_id AND (e.created_at IS NULL OR e.created_at >= ${cutoff})) THEN 'retention'
    WHEN s.metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb THEN 'persistent'
    WHEN EXISTS (SELECT 1 FROM session_event_archives a WHERE a.session_id=s.session_id AND a.state IN ('committed','thawed')) THEN 'archived'
    WHEN EXISTS (SELECT 1 FROM cards c WHERE c.id=s.card_id AND c.status NOT IN ('done','cancelled')) THEN 'card_active'
    WHEN EXISTS (SELECT 1 FROM cards c WHERE c.limit_resume_session_id=s.session_id) THEN 'resume_scheduled'
    WHEN EXISTS (SELECT 1 FROM event_ingress_receipts r WHERE r.session_id=s.session_id
      AND r.effect_application IS NULL AND r.created_at >= ${receiptCutoff}) THEN 'pending_receipt'
    WHEN EXISTS (SELECT 1 FROM session_delivery_notification_outbox n WHERE n.target_session_id=s.session_id AND n.state IN ('pending','claimed')) THEN 'pending_notification'
    WHEN COALESCE((SELECT max(e.id) FROM events e WHERE e.session_id=s.session_id AND e.event_type='turn_summary'),0)
      > COALESCE((SELECT d.narrative_through_event_id FROM session_digests d WHERE d.session_id=s.session_id),0) THEN 'unfolded'
    WHEN EXISTS (SELECT 1 FROM session_statistics_facts f WHERE f.session_id=s.session_id AND NOT EXISTS
      (SELECT 1 FROM session_statistics_daily_batches b WHERE b.day=(f.recorded_at AT TIME ZONE ${options.timezone})::date
        AND b.aggregation_version=${SESSION_STATISTICS_DAILY_AGGREGATION_VERSION} AND b.ready=true)) THEN 'facts_unready'
    WHEN NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id=s.session_id AND e.event_type = ANY(${sql.array([...TRACE_EVENT_TYPES])}::text[])) THEN 'no_trace'
    ELSE NULL END AS reason
    FROM sessions s
    WHERE (${sessionIds === null}::boolean OR s.session_id = ANY(${sql.array(sessionIds ?? [])}::text[]))
    ORDER BY s.updated_at ASC NULLS LAST, s.session_id`;
  const candidateSessionIds: string[] = []; const skipped: Record<string, number> = {};
  for (const row of rows) {
    const reason = row.reason as string | null;
    if (reason) skipped[reason] = (skipped[reason] ?? 0) + 1;
    else if (options.maxSessions === undefined || candidateSessionIds.length < options.maxSessions) candidateSessionIds.push(String(row.session_id));
    else skipped.limit = (skipped.limit ?? 0) + 1;
  }
  if (sessionIds !== null) {
    const found = new Set(rows.map(row => String(row.session_id)));
    for (const sessionId of sessionIds) if (!found.has(sessionId)) skipped.not_found = (skipped.not_found ?? 0) + 1;
  }
  return { candidateSessionIds, skipped };
}
