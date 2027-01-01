import type { SqlClient } from "../control_plane/control_plane_types.js";

export type ResumableCardCandidate = {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status: "on_hold" | "queued";
  readonly folderName?: string | null;
};

export type ResumableCardsSummary = {
  readonly onHoldCount: number;
  readonly queuedCount: number;
  readonly candidates: readonly ResumableCardCandidate[];
};

type ResumableCardRow = {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status: "on_hold" | "queued";
  readonly folder_name: string | null;
  readonly on_hold_count: number;
  readonly queued_count: number;
};

export async function readResumableCardsSummary(
  sql: SqlClient,
  limit = 5,
): Promise<ResumableCardsSummary> {
  const safeLimit = Math.max(1, Math.trunc(limit));
  const rows = await sql<ResumableCardRow[]>`
    SELECT
      c.id,
      c.number,
      c.title,
      c.status,
      f.name AS folder_name,
      (count(*) FILTER (WHERE c.status = 'on_hold') OVER ())::int AS on_hold_count,
      (count(*) FILTER (WHERE c.status = 'queued') OVER ())::int AS queued_count
    FROM cards c
    JOIN folders f ON f.id = c.folder_id
    WHERE NOT c.archived AND NOT f.archived AND c.status IN ('on_hold', 'queued')
    ORDER BY CASE WHEN c.status = 'queued' THEN 0 ELSE 1 END, c.status_changed_at DESC, c.number ASC
    LIMIT ${safeLimit}
  `;
  const first = rows[0];
  return {
    onHoldCount: Number(first?.on_hold_count ?? 0),
    queuedCount: Number(first?.queued_count ?? 0),
    candidates: rows.map(row => ({
      id: row.id,
      number: Number(row.number),
      title: row.title,
      status: row.status,
      folderName: row.folder_name ?? null,
    })),
  };
}
