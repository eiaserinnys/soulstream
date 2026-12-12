import type { SqlClient } from "../control_plane/control_plane_types.js";
import { ArchiveStorageError } from "./object_store.js";
import type { ArchivePart } from "./archive_format.js";

export const ARCHIVE_STATES = ["uploading", "uploaded", "committed", "thawed"] as const;
type Table = "events" | "session_statistics_facts";
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export async function archiveColumns(sql: SqlClient, table: Table) {
  const rows = await sql`SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name=${table} AND is_generated='NEVER' ORDER BY ordinal_position`;
  return rows.map(row => ({ name: String(row.column_name), jsonb: row.data_type === "jsonb" }));
}

export async function eventSizes(sql: SqlClient, sessionId: string, maxId: number, columns: Record<Table, Awaited<ReturnType<typeof archiveColumns>>>) {
  const nullCheck = (table: Table, alias: string) => columns[table].filter(c => c.jsonb)
    .map(c => `${alias}.${quote(c.name)} = 'null'::jsonb`).join(" OR ") || "false";
  const rows = await sql.unsafe(`SELECT e.id, octet_length(row_to_json(e)::text)+1 + COALESCE(
    (SELECT sum(octet_length(row_to_json(f)::text)+1) FROM session_statistics_facts f WHERE f.session_id=e.session_id AND f.event_id=e.id), 0) AS bytes,
    (${nullCheck("events", "e")}) OR EXISTS (SELECT 1 FROM session_statistics_facts f WHERE f.session_id=e.session_id AND f.event_id=e.id AND (${nullCheck("session_statistics_facts", "f")})) AS unsupported
    FROM events e WHERE e.session_id=$1 AND e.id <= $2 ORDER BY e.id`, [sessionId, maxId]);
  if (rows.some(row => row.unsupported)) throw new ArchiveStorageError("unsupported_row", "JSON null in a JSONB column cannot be archived losslessly");
  return rows.map(row => ({ id: Number(row.id), bytes: Number(row.bytes) }));
}

export async function readPart(sql: SqlClient, sessionId: string, first: number, last: number) {
  const events = await sql`SELECT row_to_json(e)::text AS row FROM events e WHERE session_id=${sessionId} AND id BETWEEN ${first} AND ${last} ORDER BY id`;
  const facts = await sql`SELECT row_to_json(f)::text AS row FROM session_statistics_facts f WHERE session_id=${sessionId} AND event_id BETWEEN ${first} AND ${last} ORDER BY event_id,part_key`;
  return { events: events.map(row => String(row.row)), facts: facts.map(row => String(row.row)) };
}

export async function saveUploading(sql: SqlClient, row: { sessionId: string; partSeq: number; backendId: string; key: string; first: number; last: number; count: number; bytes: number; hash: string }) {
  await sql.begin(async tx => {
    await tx`DELETE FROM archive_deletion_outbox WHERE backend_id=${row.backendId} AND object_key=${row.key}`;
    await tx`INSERT INTO archive_deletion_outbox (backend_id,object_key,session_id,part_seq,delete_after)
      SELECT backend_id,object_key,session_id,part_seq,now()+interval '7 days' FROM session_event_archives
      WHERE session_id=${row.sessionId} AND part_seq=${row.partSeq} AND (backend_id<>${row.backendId} OR object_key<>${row.key})`;
    await tx`INSERT INTO session_event_archives (session_id,part_seq,backend_id,object_key,format_version,first_event_id,last_event_id,event_count,compressed_bytes,sha256,state)
      VALUES (${row.sessionId},${row.partSeq},${row.backendId},${row.key},1,${row.first},${row.last},${row.count},${row.bytes},${row.hash},'uploading')
      ON CONFLICT (session_id,part_seq) DO UPDATE SET backend_id=excluded.backend_id,object_key=excluded.object_key,format_version=excluded.format_version,
        first_event_id=excluded.first_event_id,last_event_id=excluded.last_event_id,event_count=excluded.event_count,compressed_bytes=excluded.compressed_bytes,
        sha256=excluded.sha256,state='uploading',updated_at=now()`;
  });
}

export async function insertRows(sql: SqlClient, table: Table, rows: string[], archivedColumns: string[], currentColumns: string[]) {
  const columns = archivedColumns.filter(column => currentColumns.includes(column));
  const names = columns.map(quote).join(",");
  for (let start = 0; start < rows.length; start += 100) {
    const json = `[${rows.slice(start, start + 100).join(",")}]`;
    await sql.unsafe(`INSERT INTO ${quote(table)} (${names}) SELECT ${names} FROM json_populate_recordset(NULL::${quote(table)}, $1::text::json) ON CONFLICT DO NOTHING`, [json]);
  }
}

async function currentColumns(sql: SqlClient) {
  return {
    events: (await archiveColumns(sql, "events")).map(c => c.name),
    session_statistics_facts: (await archiveColumns(sql, "session_statistics_facts")).map(c => c.name),
  };
}

async function insertPartRows(tx: SqlClient, sessionId: string, parts: ArchivePart[], current: Awaited<ReturnType<typeof currentColumns>>) {
  for (const part of parts) {
    await insertRows(tx, "events", part.events, part.header.columns.events, current.events);
    await insertRows(tx, "session_statistics_facts", part.facts, part.header.columns.session_statistics_facts, current.session_statistics_facts);
    const [row] = await tx`SELECT count(*)::int AS count FROM events WHERE session_id=${sessionId} AND id BETWEEN ${part.header.firstEventId} AND ${part.header.lastEventId}`;
    if (row!.count !== part.header.eventCount) throw new ArchiveStorageError("row_count_mismatch", "Restored event count does not match archive");
  }
}

export async function restorePartsInTransaction(tx: SqlClient, sessionId: string, parts: ArchivePart[]) {
  const current = await currentColumns(tx);
  await tx`SET LOCAL soulstream.skip_event_search_index = 'on'`;
  await insertPartRows(tx, sessionId, parts, current);
}

export async function restoreParts(sql: SqlClient, sessionId: string, parts: ArchivePart[]) {
  await sql.begin(async tx => { await restorePartsInTransaction(tx as unknown as SqlClient, sessionId, parts); });
}

export async function thawParts(sql: SqlClient, sessionId: string, parts: ArchivePart[]) {
  const current = await currentColumns(sql);
  await sql.begin(async tx => {
    const rows = await tx`SELECT part_seq, state FROM session_event_archives
      WHERE session_id=${sessionId} ORDER BY part_seq FOR UPDATE`;
    const expected = parts.map(part => part.header.partSeq);
    const matches = rows.length === expected.length
      && rows.every((row, index) => Number(row.part_seq) === expected[index] && row.state === "committed");
    if (!matches) throw new ArchiveStorageError("state_conflict", "Archive parts changed before restore");
    await tx`SET LOCAL soulstream.skip_event_search_index = 'on'`;
    await insertPartRows(tx as unknown as SqlClient, sessionId, parts, current);
    await tx`UPDATE session_event_archives SET state='thawed', last_accessed_at=now(), updated_at=now()
      WHERE session_id=${sessionId} AND part_seq = ANY(${tx.array(expected)}::int[])`;
  });
}
