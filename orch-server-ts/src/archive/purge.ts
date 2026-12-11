import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { createArchiveStorageSettings } from "./settings.js";

export type ArchiveDeletionPurgeOptions = { readonly now: Date; readonly batchSize: number };
export type ArchiveDeletionPurgeResult = {
  readonly deleted: number;
  readonly queueOnlyDeleted: number;
  readonly failed: number;
  readonly skipped: number;
};

type Storage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve">;
const RETRY_DELAY_MS = 60 * 60 * 1000;

export async function purgeArchiveDeletions(
  sql: SqlClient,
  settings: Storage,
  options: ArchiveDeletionPurgeOptions,
): Promise<ArchiveDeletionPurgeResult> {
  const rows = await sql<{ id: string; backend_id: string; object_key: string; referenced: boolean }[]>`
    SELECT o.id, o.backend_id, o.object_key,
      EXISTS (SELECT 1 FROM session_event_archives a WHERE a.backend_id = o.backend_id AND a.object_key = o.object_key) AS referenced
    FROM archive_deletion_outbox o
    WHERE o.delete_after <= ${options.now}
    ORDER BY o.delete_after, o.id
    LIMIT ${options.batchSize}`;
  const result = { deleted: 0, queueOnlyDeleted: 0, failed: 0, skipped: 0 };
  const failedBackends = new Set<string>();
  for (const row of rows) {
    if (failedBackends.has(row.backend_id)) { result.skipped += 1; continue; }
    if (row.referenced) {
      await sql`DELETE FROM archive_deletion_outbox WHERE id=${row.id}`;
      result.queueOnlyDeleted += 1;
      continue;
    }
    try {
      const store = await settings.resolve(row.backend_id);
      await store.delete(row.object_key);
    } catch (error) {
      failedBackends.add(row.backend_id);
      const retryAt = new Date(options.now.getTime() + RETRY_DELAY_MS);
      const message = error instanceof Error ? error.message : String(error);
      await sql`UPDATE archive_deletion_outbox SET attempts = attempts + 1, last_error = ${message}, delete_after = ${retryAt} WHERE id=${row.id}`;
      result.failed += 1;
      continue;
    }
    await sql`DELETE FROM archive_deletion_outbox WHERE id=${row.id}`;
    result.deleted += 1;
  }
  return result;
}
