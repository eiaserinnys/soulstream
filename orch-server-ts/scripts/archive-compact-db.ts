import { pathToFileURL } from "node:url";
import postgres from "postgres";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";

const VACUUM_TABLES = ["events", "event_ingress_receipts", "session_statistics_facts"] as const;
const REINDEX_TABLES = ["event_search_postings", "event_search_documents"] as const;

export type CompactDbTableSize = { name: string; beforeBytes: number; afterBytes?: number };
export type ArchiveCompactDbCliOutcome = {
  exitCode: 0 | 1 | 2;
  warning?: string;
  tables: CompactDbTableSize[];
  errorCode?: string;
  message?: string;
};

async function relationBytes(sql: SqlClient, name: string): Promise<number> {
  const [row] = await sql`SELECT pg_total_relation_size(${name}::regclass)::bigint AS bytes`;
  return Number(row!.bytes);
}

export async function runCompactDbCli(sql: SqlClient, args: readonly string[]): Promise<ArchiveCompactDbCliOutcome> {
  let confirmed = false;
  for (const arg of args) {
    if (arg === "--yes") confirmed = true;
    else return { exitCode: 2, tables: [], errorCode: "invalid_arguments", message: `Unknown argument: ${String(arg)}` };
  }
  const tables: CompactDbTableSize[] = [];
  for (const name of VACUUM_TABLES) tables.push({ name, beforeBytes: await relationBytes(sql, name) });
  if (!confirmed) {
    return { exitCode: 0, warning: "VACUUM FULL은 테이블을 잠가 서비스가 멈출 수 있습니다. 실제 실행에는 --yes가 필요합니다.", tables };
  }
  try {
    for (const name of VACUUM_TABLES) await sql.unsafe(`VACUUM (FULL, ANALYZE) ${name}`);
    for (const name of REINDEX_TABLES) await sql.unsafe(`REINDEX TABLE CONCURRENTLY ${name}`);
  } catch (error) {
    return { exitCode: 1, tables, errorCode: "compact_failed", message: error instanceof Error ? error.message : String(error) };
  }
  for (const table of tables) table.afterBytes = await relationBytes(sql, table.name);
  return { exitCode: 0, tables };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();

async function main(): Promise<void> {
  const sql = postgres(requiredEnv("DATABASE_URL"), { max: 1 });
  try {
    const { exitCode, ...output } = await runCompactDbCli(sql, process.argv.slice(2));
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
