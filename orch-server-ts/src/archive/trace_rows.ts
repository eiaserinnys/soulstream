import type { SqlClient } from "../control_plane/control_plane_types.js";
import { ArchiveStorageError } from "./object_store.js";

export const TRACE_EVENT_TYPES = [
  "tool_result", "claude_runtime_hook_event", "progress", "tool_start", "thinking", "debug", "system_message",
] as const;

export type ArchiveRange = { firstEventId: number; lastEventId: number };

const SET_NULL_EVENT_REFERENCES = [
  { table: "blocks", prefix: "created" },
  { table: "blocks", prefix: "updated" },
  { table: "pages", prefix: "created" },
  { table: "pages", prefix: "updated" },
  { table: "block_operations", prefix: "actor" },
  { table: "board_custom_views", prefix: "created" },
  { table: "board_custom_views", prefix: "updated" },
  { table: "folders", prefix: "created" },
  { table: "folders", prefix: "completed" },
  { table: "cards", prefix: "created" },
  { table: "cards", prefix: "updated" },
  { table: "cards", prefix: "completed" },
  { table: "folder_operations", prefix: "actor" },
] as const;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

const referenceProtection = SET_NULL_EVENT_REFERENCES.map(({ table, prefix }) =>
  `NOT EXISTS (SELECT 1 FROM ${quote(table)} p WHERE p.${quote(`${prefix}_session_id`)}=e.session_id AND p.${quote(`${prefix}_event_id`)}=e.id)`,
).join("\n    AND ");

const SELECT_TRACE_ROWS = `
WITH RECURSIVE candidates AS (
  SELECT e.id FROM events e
  WHERE e.session_id = $1
    AND e.event_type = ANY($2::text[])
    AND EXISTS (SELECT 1 FROM jsonb_array_elements($3::jsonb) r(value)
      WHERE e.id BETWEEN (r.value->>'firstEventId')::int AND (r.value->>'lastEventId')::int)
    AND ${referenceProtection}
    AND NOT EXISTS (SELECT 1 FROM event_ingress_receipts p
      WHERE p.session_id=e.session_id AND p.event_id=e.id AND p.effect_application IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM session_pending_attentions p WHERE p.session_id=e.session_id AND p.source_event_id=e.id)
    AND NOT EXISTS (SELECT 1 FROM session_feed_notices p WHERE p.session_id=e.session_id AND p.source_event_id=e.id)
), ancestors AS (
  SELECT e.parent_event_id AS id FROM events e
  WHERE e.session_id = $1 AND e.parent_event_id IS NOT NULL AND e.id NOT IN (SELECT id FROM candidates)
  UNION
  SELECT e.parent_event_id FROM events e JOIN ancestors a ON e.id = a.id
  WHERE e.session_id = $1 AND e.parent_event_id IS NOT NULL
)
SELECT c.id FROM candidates c
WHERE c.id NOT IN (SELECT a.id FROM ancestors a)
ORDER BY c.id`;

export async function selectTraceRows(tx: SqlClient, sessionId: string, ranges: ArchiveRange[]): Promise<number[]> {
  if (ranges.length === 0) return [];
  const rows = await tx.unsafe(SELECT_TRACE_ROWS, [sessionId, tx.array([...TRACE_EVENT_TYPES]), tx.json(ranges)]);
  return rows.map(row => Number(row.id));
}

export async function deleteTraceRows(tx: SqlClient, sessionId: string, ranges: ArchiveRange[]): Promise<number> {
  await tx`SET LOCAL soulstream.skip_event_search_index = 'on'`;
  const ids = await selectTraceRows(tx, sessionId, ranges);
  if (ids.length === 0) return 0;
  const deleted = await tx`DELETE FROM events WHERE session_id=${sessionId} AND id = ANY(${tx.array(ids)}::int[]) RETURNING id`;
  if (deleted.length !== ids.length) {
    const [remaining] = await tx`SELECT count(*)::int AS count FROM events
      WHERE session_id=${sessionId} AND id = ANY(${tx.array(ids)}::int[])`;
    if (Number(remaining!.count) !== 0) throw new ArchiveStorageError("delete_count_mismatch", "Deleted event count does not match selected rows");
  }
  return ids.length;
}
