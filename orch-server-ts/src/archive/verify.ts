import type { SqlClient } from "../control_plane/control_plane_types.js";
import { sha256 } from "./object_store.js";
import type { createArchiveStorageSettings } from "./settings.js";

type Storage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve">;

export type ArchiveVerifyOptions = { trigger: "schedule" | "api" | "cli"; sample?: number; now?: Date };
export type ArchiveVerifySummary = {
  checked: number;
  missing: number;
  sizeMismatch: number;
  hashChecked: number;
  hashMismatch: number;
  storageErrors: number;
  compressedBytes: number;
};
export type ArchiveVerifyResult = {
  status: "succeeded" | "failed" | "already_running";
  runId?: number;
  summary: ArchiveVerifySummary;
  errorCode?: string;
};

type VerifyRow = {
  backend_id: string;
  object_key: string;
  compressed_bytes: number | string;
  sha256: string;
};

function emptySummary(): ArchiveVerifySummary {
  return { checked: 0, missing: 0, sizeMismatch: 0, hashChecked: 0, hashMismatch: 0, storageErrors: 0, compressedBytes: 0 };
}

export async function verifyArchiveOnce(sql: SqlClient, settings: Storage, options: ArchiveVerifyOptions): Promise<ArchiveVerifyResult> {
  const sample = options.sample ?? 20;
  if (!Number.isSafeInteger(sample) || sample < 0) throw new RangeError("sample must be a non-negative integer");
  const now = options.now ?? new Date();
  const summary = emptySummary();
  const lock = await sql.reserve();
  let locked = false;
  try {
    const [result] = await lock`SELECT pg_try_advisory_lock(hashtextextended('soulstream_archive_verify', 0)) AS locked`;
    locked = Boolean(result?.locked);
    if (!locked) return { status: "already_running", summary };
    await sql`UPDATE archive_runs SET status='interrupted',finished_at=now() WHERE kind='verify' AND status='running'`;
    const [run] = await sql`INSERT INTO archive_runs(kind,trigger,status,started_at,summary)
      VALUES ('verify',${options.trigger},'running',${now},${sql.json(summary as never)}) RETURNING id`;
    const runId = Number(run!.id);
    let status: ArchiveVerifyResult["status"] = "succeeded";
    let errorCode: string | undefined;
    let errorMessage: string | undefined;
    try {
      const rows = await sql<VerifyRow[]>`SELECT backend_id,object_key,compressed_bytes,sha256
        FROM session_event_archives WHERE state IN ('committed','thawed') ORDER BY session_id,part_seq`;
      const missingKeys = new Set<string>();
      for (const row of rows) {
        const key = String(row.object_key);
        summary.checked += 1;
        summary.compressedBytes += Number(row.compressed_bytes);
        try {
          const store = await settings.resolve(String(row.backend_id));
          const head = await store.head(key);
          if (!head) { summary.missing += 1; missingKeys.add(key); }
          else if (head.byteSize !== Number(row.compressed_bytes)) summary.sizeMismatch += 1;
        } catch {
          summary.storageErrors += 1;
        }
      }
      for (const row of rows.slice(0, sample)) {
        const key = String(row.object_key);
        try {
          const store = await settings.resolve(String(row.backend_id));
          const bytes = await store.get(key);
          if (!bytes) {
            if (!missingKeys.has(key)) { summary.missing += 1; missingKeys.add(key); }
            continue;
          }
          summary.hashChecked += 1;
          if (sha256(bytes) !== String(row.sha256)) summary.hashMismatch += 1;
        } catch {
          summary.storageErrors += 1;
        }
      }
      if (summary.storageErrors > 0) {
        status = "failed"; errorCode = "storage_unavailable";
      } else if (summary.missing + summary.sizeMismatch + summary.hashMismatch > 0) {
        status = "failed"; errorCode = "archive_mismatch";
      }
    } catch (error) {
      status = "failed"; errorCode = "verify_failed";
      errorMessage = error instanceof Error ? error.message : String(error);
    }
    await sql`UPDATE archive_runs SET status=${status},finished_at=now(),summary=${sql.json(summary as never)},
      error_code=${errorCode ?? null},error_message=${errorMessage ?? null} WHERE id=${runId}`;
    return { status, runId, summary, ...(errorCode ? { errorCode } : {}) };
  } finally {
    try { if (locked) await lock`SELECT pg_advisory_unlock(hashtextextended('soulstream_archive_verify', 0))`; }
    finally { lock.release(); }
  }
}
