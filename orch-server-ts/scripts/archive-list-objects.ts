import { pathToFileURL } from "node:url";
import postgres from "postgres";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";

export type ArchiveListObjectsCliOutcome = { exitCode: 0 | 2; lines: string[]; errorCode?: string; message?: string };

export async function runListObjectsCli(sql: SqlClient, args: readonly string[] = []): Promise<ArchiveListObjectsCliOutcome> {
  if (args.length > 0) return { exitCode: 2, lines: [], errorCode: "invalid_arguments", message: `Unknown argument: ${String(args[0])}` };
  const rows = await sql`SELECT session_id,part_seq,backend_id,object_key,sha256,compressed_bytes,state
    FROM session_event_archives ORDER BY session_id,part_seq`;
  return {
    exitCode: 0,
    lines: rows.map(row => JSON.stringify({
      sessionId: String(row.session_id),
      partSeq: Number(row.part_seq),
      backendId: String(row.backend_id),
      objectKey: String(row.object_key),
      sha256: String(row.sha256),
      compressedBytes: Number(row.compressed_bytes),
      state: String(row.state),
    })),
  };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();

async function main(): Promise<void> {
  const sql = postgres(requiredEnv("DATABASE_URL"), { max: 1 });
  try {
    const outcome = await runListObjectsCli(sql, process.argv.slice(2));
    if (outcome.exitCode === 0) for (const line of outcome.lines) process.stdout.write(`${line}\n`);
    else process.stdout.write(`${JSON.stringify({ status: "failed", errorCode: outcome.errorCode, message: outcome.message })}\n`);
    process.exitCode = outcome.exitCode;
  } finally {
    await sql.end();
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}
