import type { SqlClient } from "../control_plane/control_plane_types.js";
import { isTerminalSessionStatus } from "../session/session_status.js";
import { SESSION_STATUS_LEAVES } from "../session/state/session_state_value.js";
import { deleteTraceRows, TRACE_EVENT_TYPES, type ArchiveRange } from "./trace_rows.js";

export type RefreezeSkipReason = "session_not_found" | "session_running" | "not_thawed" | "recent_access";
export type RefreezeResult =
  | { refrozen: true; deletedRows: number }
  | { refrozen: false; reason: RefreezeSkipReason };

export type RefreezeSweepOptions = {
  now?: Date;
  idleDays?: number;
  residencyMinutes?: number;
  maxRows?: number;
  maxBytes?: number;
};

export type RefreezeSweepResult = {
  refrozen: number;
  skipped: number;
  remainingRows: number;
  remainingBytes: number;
};

const DAY_MS = 86_400_000;
const WRITING_SESSION_STATUSES = new Set(
  SESSION_STATUS_LEAVES.filter(status => status !== "none" && !isTerminalSessionStatus(status)),
);

export async function refreezeSession(
  sql: SqlClient,
  sessionId: string,
  options: { now: Date; residencyMinutes?: number },
): Promise<RefreezeResult> {
  const residencyMs = (options.residencyMinutes ?? 15) * 60_000;
  return sql.begin<RefreezeResult>(async (tx) => {
    const [session] = await tx`SELECT status FROM sessions WHERE session_id=${sessionId}`;
    if (!session) return { refrozen: false, reason: "session_not_found" };
    if (WRITING_SESSION_STATUSES.has(session.status)) return { refrozen: false, reason: "session_running" };
    const parts = await tx`SELECT part_seq, first_event_id, last_event_id, state, last_accessed_at
      FROM session_event_archives WHERE session_id=${sessionId} ORDER BY part_seq FOR UPDATE`;
    const thawed = parts.filter(row => row.state === "thawed");
    if (thawed.length === 0) return { refrozen: false, reason: "not_thawed" };
    const cutoff = options.now.getTime() - residencyMs;
    if (parts.some(row => row.last_accessed_at != null && new Date(row.last_accessed_at as string).getTime() > cutoff)) {
      return { refrozen: false, reason: "recent_access" };
    }
    const ranges: ArchiveRange[] = thawed.map(row => ({
      firstEventId: Number(row.first_event_id),
      lastEventId: Number(row.last_event_id),
    }));
    const deletedRows = await deleteTraceRows(tx as unknown as SqlClient, sessionId, ranges);
    await tx`UPDATE session_event_archives SET state='committed', updated_at=${options.now}
      WHERE session_id=${sessionId} AND state='thawed'`;
    return { refrozen: true, deletedRows };
  });
}

async function thawedResidency(sql: SqlClient) {
  const rows = await sql`SELECT a.session_id, max(a.last_accessed_at) AS last_accessed_at,
      count(e.id)::int AS rows, coalesce(sum(pg_column_size(e)), 0)::bigint AS bytes
    FROM session_event_archives a
    LEFT JOIN events e ON e.session_id=a.session_id AND e.id BETWEEN a.first_event_id AND a.last_event_id
      AND e.event_type = ANY(${sql.array([...TRACE_EVENT_TYPES])}::text[])
    WHERE a.state='thawed'
    GROUP BY a.session_id
    ORDER BY max(a.last_accessed_at) ASC NULLS FIRST`;
  return rows.map(row => ({ sessionId: String(row.session_id), rows: Number(row.rows), bytes: Number(row.bytes) }));
}

export async function refreezeThawedSessions(sql: SqlClient, options: RefreezeSweepOptions = {}): Promise<RefreezeSweepResult> {
  const now = options.now ?? new Date();
  const idleDays = options.idleDays ?? 7;
  const residencyMinutes = options.residencyMinutes ?? 15;
  const maxRows = options.maxRows ?? 500_000;
  const maxBytes = options.maxBytes ?? 1.5 * 1024 ** 3;
  const attempted = new Set<string>();
  let refrozen = 0;
  let skipped = 0;

  const idleCutoff = now.getTime() - idleDays * DAY_MS;
  const thawedSessions = await sql`SELECT session_id, max(last_accessed_at) AS last_accessed_at
    FROM session_event_archives WHERE state='thawed' GROUP BY session_id`;
  for (const row of thawedSessions) {
    const lastAccessed = row.last_accessed_at == null ? null : new Date(row.last_accessed_at as string).getTime();
    if (lastAccessed !== null && lastAccessed >= idleCutoff) continue;
    const sessionId = String(row.session_id);
    attempted.add(sessionId);
    const result = await refreezeSession(sql, sessionId, { now, residencyMinutes });
    if (result.refrozen) refrozen += 1;
    else skipped += 1;
  }

  const residency = await thawedResidency(sql);
  let rows = residency.reduce((sum, item) => sum + item.rows, 0);
  let bytes = residency.reduce((sum, item) => sum + item.bytes, 0);
  for (const item of residency) {
    if (rows <= maxRows && bytes <= maxBytes) break;
    if (attempted.has(item.sessionId)) continue;
    attempted.add(item.sessionId);
    const result = await refreezeSession(sql, item.sessionId, { now, residencyMinutes });
    if (result.refrozen) {
      refrozen += 1;
      rows -= item.rows;
      bytes -= item.bytes;
    } else {
      skipped += 1;
    }
  }

  const remaining = await thawedResidency(sql);
  return {
    refrozen,
    skipped,
    remainingRows: remaining.reduce((sum, item) => sum + item.rows, 0),
    remainingBytes: remaining.reduce((sum, item) => sum + item.bytes, 0),
  };
}
