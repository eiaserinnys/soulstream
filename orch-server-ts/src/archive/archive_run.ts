import type { SqlClient } from "../control_plane/control_plane_types.js";
import { selectArchiveCandidates, type ArchiveCandidates } from "./archive_candidates.js";
import { cutoverArchiveSession } from "./archive_cutover.js";
import { exportSession } from "./archive_transfer.js";
import { ArchiveStorageError } from "./object_store.js";
import { refreezeThawedSessions } from "./refreeze.js";
import { checkArchiveStore, type createArchiveStorageSettings } from "./settings.js";
import { selectTraceRows } from "./trace_rows.js";

type Storage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve" | "resolveActive">;
export type ArchiveRunOptions = { trigger: "schedule" | "api" | "cli"; retentionDays: number; timezone: string;
  now?: Date; maxSessions?: number; sessionIds?: string[]; dryRun?: boolean };
export type ArchiveRunSummary = ArchiveCandidates & { candidates: number; archived: number; failed: number;
  deletedRows: number; compressedBytes: number; refrozen: number };
export type ArchiveRunStatus = "running" | "succeeded" | "skipped" | "failed" | "interrupted";
export type ArchiveRunResult = { status: Exclude<ArchiveRunStatus, "running" | "interrupted"> | "already_running"; runId?: number;
  summary: ArchiveRunSummary; errorCode?: string };

const SESSION_DATA_ERRORS = new Set(["session_not_found", "invalid_key", "already_archived", "unsupported_row", "row_count_mismatch", "state_conflict"]);

function emptySummary(): ArchiveRunSummary {
  return { candidateSessionIds: [], skipped: {}, candidates: 0, archived: 0, failed: 0, deletedRows: 0, compressedBytes: 0, refrozen: 0 };
}

export async function runArchiveOnce(sql: SqlClient, settings: Storage, options: ArchiveRunOptions): Promise<ArchiveRunResult> {
  if (!Number.isSafeInteger(options.retentionDays) || options.retentionDays < 1) throw new RangeError("retentionDays must be a positive integer");
  if (options.maxSessions !== undefined && (!Number.isSafeInteger(options.maxSessions) || options.maxSessions < 1)) {
    throw new RangeError("maxSessions must be a positive integer");
  }
  const now = options.now ?? new Date();
  const summary = emptySummary();
  const select = async () => {
    const candidates = await sql.begin<ArchiveCandidates>(async tx => {
      await tx`SELECT set_config('statement_timeout', '600000ms', true)`;
      return await selectArchiveCandidates(tx as unknown as SqlClient, { ...options, now });
    });
    Object.assign(summary, candidates, { candidates: candidates.candidateSessionIds.length });
  };
  if (options.dryRun) { await select(); return { status: "succeeded", summary }; }
  const lock = await sql.reserve();
  let locked = false;
  let runId: number | undefined;
  try {
    const [result] = await lock`SELECT pg_try_advisory_lock(hashtextextended('soulstream_archive_run', 0)) AS locked`;
    locked = Boolean(result?.locked);
    if (!locked) return { status: "already_running", summary };
    await sql`UPDATE archive_runs SET status='interrupted',finished_at=now() WHERE kind='archive' AND status='running'`;
    const [run] = await sql`INSERT INTO archive_runs(kind,trigger,status,started_at,summary)
      VALUES ('archive',${options.trigger},'running',${now},${sql.json(summary as never)}) RETURNING id`;
    runId = Number(run!.id);
    let status: ArchiveRunResult["status"] = "succeeded";
    let errorCode: string | undefined; let errorMessage: string | undefined;
    try {
      let store;
      try { store = (await settings.resolveActive()).store; }
      catch (error) {
        if (error instanceof ArchiveStorageError && error.code === "storage_disabled") {
          status = "skipped"; errorCode = "storage_disabled"; errorMessage = error.message;
        } else { status = "failed"; errorCode = "storage_unavailable"; errorMessage = error instanceof Error ? error.message : String(error); }
      }
      if (store) {
        const check = await checkArchiveStore(store);
        if (!check.ok) {
          status = "failed"; errorCode = "storage_unavailable";
          errorMessage = check.steps.find(step => step.error)?.error?.message ?? "Archive storage check failed";
        }
      }
      if (status === "succeeded") {
        summary.refrozen = (await refreezeThawedSessions(sql, { now })).refrozen;
        await select();
        for (const sessionId of summary.candidateSessionIds) {
          try {
            await exportSession(sql, settings, sessionId);
            const parts = await sql`SELECT first_event_id,last_event_id,compressed_bytes FROM session_event_archives
              WHERE session_id=${sessionId} ORDER BY part_seq`;
            summary.compressedBytes += parts.reduce((total, part) => total + Number(part.compressed_bytes), 0);
            const ranges = parts.map(part => ({ firstEventId: Number(part.first_event_id), lastEventId: Number(part.last_event_id) }));
            const expectedRows = (await selectTraceRows(sql, sessionId, ranges)).length;
            const cutover = await cutoverArchiveSession(sql, sessionId, expectedRows);
            if (cutover.committed) { summary.archived++; summary.deletedRows += cutover.deletedRows; }
            else summary.skipped[cutover.reason] = (summary.skipped[cutover.reason] ?? 0) + 1;
          } catch (error) {
            if (error instanceof ArchiveStorageError) {
              if (SESSION_DATA_ERRORS.has(error.code)) {
                summary.skipped[error.code] = (summary.skipped[error.code] ?? 0) + 1;
                continue;
              }
              summary.failed++;
              status = "failed"; errorCode = "storage_failed"; errorMessage = error.message; break;
            }
            summary.failed++;
          }
        }
      }
    } catch (error) {
      status = "failed"; errorCode = "run_failed"; errorMessage = error instanceof Error ? error.message : String(error);
    }
    await sql`UPDATE archive_runs SET status=${status},finished_at=now(),summary=${sql.json(summary as never)},
      error_code=${errorCode ?? null},error_message=${errorMessage ?? null} WHERE id=${runId}`;
    return { status, runId, summary, ...(errorCode ? { errorCode } : {}) };
  } finally {
    try { if (locked) await lock`SELECT pg_advisory_unlock(hashtextextended('soulstream_archive_run', 0))`; }
    finally { lock.release(); }
  }
}
