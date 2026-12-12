import { pathToFileURL } from "node:url";
import postgres from "postgres";

import type { ArchivePart } from "../src/archive/archive_format.js";
import { readArchivePart, type ArchiveRow } from "../src/archive/archive_read.js";
import { ArchiveStorageError } from "../src/archive/object_store.js";
import { createArchiveRunSettings } from "../src/archive/run_settings.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { restorePartsInTransaction } from "../src/archive/transfer_db.js";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";

type Storage = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve">;

export type ArchiveRehydrateCliOutcome = {
  exitCode: 0 | 1 | 2;
  dryRun?: boolean;
  sessions?: number;
  parts?: number;
  compressedBytes?: number;
  requiredBytes?: number;
  processedSessions?: number;
  restoredRows?: number;
  errorCode?: string;
  message?: string;
};

function originalBytes(parts: readonly ArchivePart[]): number {
  let bytes = 0;
  for (const part of parts) for (const row of [...part.events, ...part.facts]) bytes += Buffer.byteLength(row, "utf8");
  return bytes;
}

export async function runRehydrateCli(sql: SqlClient, args: readonly string[], storage?: Storage): Promise<ArchiveRehydrateCliOutcome> {
  let dryRun = false;
  for (const arg of args) {
    if (arg === "--dry-run") dryRun = true;
    else return { exitCode: 2, errorCode: "invalid_arguments", message: `Unknown argument: ${String(arg)}` };
  }
  const { value } = await createArchiveRunSettings(async () => sql).getSettings();
  if (value.mode !== "off") return { exitCode: 2, errorCode: "archive_run_enabled", message: "Turn archive runs off before rehydrating" };
  const store = storage ?? createArchiveStorageSettings(async () => sql);
  const rows = await sql<ArchiveRow[]>`SELECT * FROM session_event_archives ORDER BY session_id, part_seq`;
  const sessionIds = [...new Set(rows.map(row => String(row.session_id)))];
  const committed = rows.filter(row => row.state === "committed");
  const compressedBytes = committed.reduce((total, row) => total + Number(row.compressed_bytes), 0);
  if (dryRun) {
    const parts: ArchivePart[] = [];
    try {
      for (const row of committed) parts.push(await readArchivePart(store, row));
    } catch (error) {
      return { exitCode: 1, errorCode: error instanceof ArchiveStorageError ? error.code : "rehydrate_failed", message: error instanceof Error ? error.message : String(error) };
    }
    return { exitCode: 0, dryRun: true, sessions: sessionIds.length, parts: rows.length, compressedBytes, requiredBytes: originalBytes(parts) };
  }
  const lock = await sql.reserve();
  let locked = false;
  try {
    const [result] = await lock`SELECT pg_try_advisory_lock(hashtextextended('soulstream_archive_run', 0)) AS locked`;
    locked = Boolean(result?.locked);
    if (!locked) return { exitCode: 1, errorCode: "already_running" };
    let processedSessions = 0;
    let restoredRows = 0;
    for (const sessionId of sessionIds) {
      let restored = 0;
      try {
        await sql.begin(async tx => {
          await tx`SELECT 1 FROM sessions WHERE session_id=${sessionId} FOR UPDATE`;
          const partRows = await tx<ArchiveRow[]>`SELECT * FROM session_event_archives WHERE session_id=${sessionId} ORDER BY part_seq`;
          const parts: ArchivePart[] = [];
          for (const row of partRows) if (row.state === "committed") parts.push(await readArchivePart(store, row));
          if (parts.length > 0) await restorePartsInTransaction(tx as unknown as SqlClient, sessionId, parts);
          await tx`DELETE FROM session_event_archives WHERE session_id=${sessionId}`;
          restored = parts.reduce((total, part) => total + part.events.length, 0);
        });
      } catch (error) {
        return {
          exitCode: 1,
          errorCode: error instanceof ArchiveStorageError ? error.code : "rehydrate_failed",
          message: error instanceof Error ? error.message : String(error),
          processedSessions,
          restoredRows,
        };
      }
      processedSessions += 1;
      restoredRows += restored;
    }
    return { exitCode: 0, processedSessions, restoredRows };
  } finally {
    try { if (locked) await lock`SELECT pg_advisory_unlock(hashtextextended('soulstream_archive_run', 0))`; }
    finally { lock.release(); }
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();

async function main(): Promise<void> {
  const sql = postgres(requiredEnv("DATABASE_URL"), { max: 3 });
  try {
    const outcome = await runRehydrateCli(sql, process.argv.slice(2));
    const { exitCode, ...output } = outcome;
    process.stdout.write(`${JSON.stringify(output)}\n`);
    process.exitCode = exitCode;
  } finally {
    await sql.end();
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}
