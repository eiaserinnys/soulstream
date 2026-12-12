import type { SqlClient } from "../control_plane/control_plane_types.js";
import { encodeArchive, type ArchivePart } from "./archive_format.js";
import { readArchivePart, type ArchiveRow } from "./archive_read.js";
import { planArchiveChunks } from "./chunk_plan.js";
import { ArchiveStorageError, sha256, validateKey } from "./object_store.js";
import type { createArchiveStorageSettings } from "./settings.js";
import { archiveColumns, eventSizes, readPart, restoreParts, saveUploading } from "./transfer_db.js";

export { createArchiveThawService } from "./thaw_service.js";
export type { ThawLimits, ThawResult, ThawService } from "./thaw_service.js";
export { refreezeSession, refreezeThawedSessions } from "./refreeze.js";
export type { RefreezeResult, RefreezeSweepOptions, RefreezeSweepResult, RefreezeSkipReason } from "./refreeze.js";
export { deleteTraceRows, selectTraceRows, TRACE_EVENT_TYPES } from "./trace_rows.js";
export type { ArchiveRange } from "./trace_rows.js";
export { purgeArchiveDeletions, type ArchiveDeletionPurgeOptions, type ArchiveDeletionPurgeResult } from "./purge.js";

type Storage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve" | "resolveActive">;

export async function exportSession(sql: SqlClient, settings: Storage, sessionId: string): Promise<void> {
  const { backendId, store } = await settings.resolveActive();
  const [session] = await sql`SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY/MM') AS path FROM sessions WHERE session_id=${sessionId}`;
  if (!session) throw new ArchiveStorageError("session_not_found", "Session not found");
  if (!/^[a-zA-Z0-9._-]+$/.test(sessionId)) throw new ArchiveStorageError("invalid_key", "Invalid archive session ID");
  validateKey(sessionId);
  const archived = await sql`SELECT 1 FROM session_event_archives WHERE session_id=${sessionId} AND state IN ('committed','thawed') LIMIT 1`;
  if (archived.length) throw new ArchiveStorageError("already_archived", "Session has committed archives");
  const [boundary] = await sql`SELECT max(id) AS id FROM events WHERE session_id=${sessionId}`;
  const columns = { events: await archiveColumns(sql, "events"), session_statistics_facts: await archiveColumns(sql, "session_statistics_facts") };
  const sizes = boundary?.id == null ? [] : await eventSizes(sql, sessionId, Number(boundary.id), columns);
  const chunks = planArchiveChunks(sizes);
  for (const [partSeq, chunk] of chunks.entries()) {
    const key = `events/v1/${session.path}/${sessionId}/p${String(partSeq).padStart(4, "0")}-${chunk.firstEventId}-${chunk.lastEventId}.ndjson.zst`;
    validateKey(key);
    const rows = await readPart(sql, sessionId, chunk.firstEventId, chunk.lastEventId);
    const part: ArchivePart = { header: { format: 1, sessionId, partSeq, ...chunk, eventCount: rows.events.length, factCount: rows.facts.length,
      columns: { events: columns.events.map(c => c.name), session_statistics_facts: columns.session_statistics_facts.map(c => c.name) } }, ...rows };
    const bytes = await encodeArchive(part); const hash = sha256(bytes);
    await saveUploading(sql, { sessionId, partSeq, backendId, key, first: chunk.firstEventId, last: chunk.lastEventId, count: rows.events.length, bytes: bytes.length, hash });
    await store.put(key, bytes, { byteSize: bytes.length, sha256: hash });
    const head = await store.head(key);
    if (!head) throw new ArchiveStorageError("not_found", "Uploaded archive object not found");
    if (head.byteSize !== bytes.length) throw new ArchiveStorageError("size_mismatch", "Uploaded archive size mismatch");
    await sql`UPDATE session_event_archives SET state='uploaded',updated_at=now() WHERE session_id=${sessionId} AND part_seq=${partSeq}`;
  }
  await sql`DELETE FROM session_event_archives WHERE session_id=${sessionId} AND part_seq >= ${chunks.length}`;
}

export async function restoreSession(sql: SqlClient, settings: Storage, sessionId: string): Promise<void> {
  const rows = await sql<ArchiveRow[]>`SELECT * FROM session_event_archives WHERE session_id=${sessionId} AND state IN ('uploaded','committed','thawed') ORDER BY part_seq`;
  const parts: ArchivePart[] = [];
  for (const row of rows) parts.push(await readArchivePart(settings, row));
  await restoreParts(sql, sessionId, parts);
}
