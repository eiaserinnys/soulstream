import type { SqlClient } from "../control_plane/control_plane_types.js";
import { readArchivePart, type ArchiveObjectStorage, type ArchiveRow } from "./archive_read.js";

export type RawEventStreamRow = { id: number; event_type: string; payload_text: string | null };

type ArchivedEventRow = { id: number; event_type: string; payload: unknown };

export async function readEventStreamRaw(
  sql: SqlClient,
  settings: ArchiveObjectStorage,
  sessionId: string,
  afterId = 0,
): Promise<RawEventStreamRow[]> {
  const parts = await sql<ArchiveRow[]>`
    SELECT * FROM session_event_archives
    WHERE session_id = ${sessionId} AND state = 'committed'
    ORDER BY part_seq
  `;
  if (parts.length === 0) {
    return await sql<RawEventStreamRow[]>`SELECT * FROM event_stream_raw(${sessionId}, ${afterId})`;
  }
  const rows: RawEventStreamRow[] = [];
  for (const part of parts) {
    if (Number(part.last_event_id) <= afterId) continue;
    const decoded = await readArchivePart(settings, part);
    for (const line of decoded.events) {
      const row = JSON.parse(line) as ArchivedEventRow;
      const id = Number(row.id);
      if (id <= afterId) continue;
      rows.push({ id, event_type: String(row.event_type), payload_text: payloadText(row.payload) });
    }
  }
  const live = await sql<RawEventStreamRow[]>`
    SELECT e.id, e.event_type, e.payload::text AS payload_text
    FROM events e
    WHERE e.session_id = ${sessionId}
      AND e.id > ${afterId}
      AND NOT EXISTS (
        SELECT 1 FROM session_event_archives a
        WHERE a.session_id = ${sessionId}
          AND a.state = 'committed'
          AND e.id BETWEEN a.first_event_id AND a.last_event_id
      )
    ORDER BY e.id
  `;
  rows.push(...live);
  rows.sort((left, right) => left.id - right.id);
  return rows;
}

function payloadText(payload: unknown): string | null {
  return payload === null || payload === undefined ? null : JSON.stringify(payload);
}
