import type { SqlClient } from "../control_plane/control_plane_types.js";
import { isTerminalSessionStatus } from "../session/session_status.js";
import { ArchiveStorageError } from "./object_store.js";
import { deleteTraceRows, type ArchiveRange } from "./trace_rows.js";

class CutoverSkipped extends Error {}
export type CutoverResult = { committed: true; deletedRows: number } | { committed: false; reason: string };

export async function cutoverArchiveSession(sql: SqlClient, sessionId: string, expectedRows: number): Promise<CutoverResult> {
  try {
    return await sql.begin<CutoverResult>(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('event_search_outbox_worker'))`;
      const [session] = await tx`SELECT status FROM sessions WHERE session_id=${sessionId} FOR UPDATE`;
      if (!session || !isTerminalSessionStatus(session.status)) throw new CutoverSkipped("not_terminal");
      const parts = await tx`SELECT first_event_id,last_event_id,state FROM session_event_archives
        WHERE session_id=${sessionId} ORDER BY part_seq FOR UPDATE`;
      if (!parts.length || parts.some(part => part.state !== "uploaded")) throw new CutoverSkipped("parts_changed");
      const [boundary] = await tx`SELECT max(id) AS id FROM events WHERE session_id=${sessionId}`;
      if (boundary?.id == null || Number(boundary.id) !== Math.max(...parts.map(part => Number(part.last_event_id)))) {
        throw new CutoverSkipped("events_changed");
      }
      const pending = await tx`SELECT 1 FROM event_search_outbox WHERE session_id=${sessionId} LIMIT 1`;
      if (pending.length) throw new CutoverSkipped("search_pending");
      const ranges: ArchiveRange[] = parts.map(part => ({ firstEventId: Number(part.first_event_id), lastEventId: Number(part.last_event_id) }));
      const deletedRows = await deleteTraceRows(tx as unknown as SqlClient, sessionId, ranges);
      if (deletedRows !== expectedRows) throw new CutoverSkipped("rows_changed");
      await tx`UPDATE session_event_archives SET state='committed', updated_at=now() WHERE session_id=${sessionId}`;
      return { committed: true, deletedRows };
    });
  } catch (error) {
    if (error instanceof CutoverSkipped) return { committed: false, reason: error.message };
    if (error instanceof ArchiveStorageError && error.code === "delete_count_mismatch") return { committed: false, reason: "rows_changed" };
    if ((error as { code?: string }).code === "40P01") return { committed: false, reason: "deadlock" };
    throw error;
  }
}
