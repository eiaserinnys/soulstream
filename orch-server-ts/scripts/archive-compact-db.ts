import { pathToFileURL } from "node:url";
import postgres from "postgres";

import { readDatabaseUrl } from "../../packages/db-schema/scripts/migration-contract.mjs";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";

const ARCHIVE_TABLES = ["events", "event_ingress_receipts", "session_statistics_facts"] as const;
const SEARCH_INDEX_TABLES = ["event_search_postings", "event_search_documents"] as const;
const COMPACT_TABLES = [...ARCHIVE_TABLES, ...SEARCH_INDEX_TABLES] as const;

export type CompactDbTableSize = { name: string; beforeBytes: number; afterBytes?: number };
export type ArchiveCompactDbCliOutcome = {
  exitCode: 0 | 1 | 2;
  warning?: string;
  tables: CompactDbTableSize[];
  removedSearchDocuments?: number;
  errorCode?: string;
  message?: string;
};

async function relationBytes(sql: SqlClient, name: string): Promise<number> {
  const [row] = await sql`SELECT pg_total_relation_size(${name}::regclass)::bigint AS bytes`;
  return Number(row!.bytes);
}

async function isTableOwner(sql: SqlClient, name: string): Promise<boolean> {
  const [row] = await sql`
    SELECT pg_has_role(current_user, relation.relowner, 'USAGE') AS owned
    FROM pg_class relation
    WHERE relation.oid = to_regclass(${name})`;
  return row?.owned === true;
}

async function cleanupEventSearchIndex(sql: SqlClient): Promise<number> {
  return await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('event_search_outbox_worker'))`;
    const removed = await tx`
      DELETE FROM event_search_documents d
      USING event_search_session_keys k
      WHERE d.session_key = k.session_key
        AND NOT EXISTS (
          SELECT 1 FROM events e WHERE e.session_id = k.session_id AND e.id = d.event_id
        )
      RETURNING d.event_id`;
    await tx`
      DELETE FROM event_search_postings p
      WHERE NOT EXISTS (
        SELECT 1 FROM event_search_documents d
        WHERE d.session_key = p.session_key AND d.event_id = p.event_id
      )`;
    await tx`TRUNCATE event_search_term_document_frequency`;
    await tx`
      INSERT INTO event_search_term_document_frequency (term, document_count)
      SELECT dictionary.term, COUNT(*)::BIGINT
      FROM event_search_postings posting
      JOIN event_search_dictionary dictionary USING (term_id)
      GROUP BY dictionary.term
      ORDER BY dictionary.term COLLATE "C"`;
    await tx`
      INSERT INTO event_search_corpus_stats (id, total_docs, total_doc_len, updated_at)
      SELECT
        TRUE,
        COUNT(*)::BIGINT,
        COALESCE(SUM(doc_len), 0)::BIGINT,
        NOW()
      FROM event_search_documents docs
      ON CONFLICT (id) DO UPDATE
      SET total_docs = EXCLUDED.total_docs,
          total_doc_len = EXCLUDED.total_doc_len,
          updated_at = NOW()`;
    return removed.length;
  });
}

export async function runCompactDbCli(sql: SqlClient, args: readonly string[]): Promise<ArchiveCompactDbCliOutcome> {
  let confirmed = false;
  for (const arg of args) {
    if (arg === "--yes") confirmed = true;
    else return { exitCode: 2, tables: [], errorCode: "invalid_arguments", message: `Unknown argument: ${String(arg)}` };
  }
  const tables: CompactDbTableSize[] = [];
  for (const name of COMPACT_TABLES) tables.push({ name, beforeBytes: await relationBytes(sql, name) });
  if (!confirmed) {
    return { exitCode: 0, warning: "VACUUM FULL은 테이블을 잠가 서비스가 멈출 수 있습니다. 실제 실행에는 --yes가 필요합니다.", tables };
  }
  const unowned: string[] = [];
  for (const name of COMPACT_TABLES) {
    if (!(await isTableOwner(sql, name))) unowned.push(name);
  }
  if (unowned.length > 0) {
    return {
      exitCode: 1,
      tables,
      errorCode: "not_table_owner",
      message: `현재 역할은 소유자 권한이 없는 테이블이 있습니다(${unowned.join(", ")}). 소유자 역할 접속을 MIGRATION_DATABASE_URL로 지정하세요.`,
    };
  }
  let removedSearchDocuments = 0;
  try {
    for (const name of ARCHIVE_TABLES) await sql.unsafe(`VACUUM (FULL, ANALYZE) ${name}`);
    removedSearchDocuments = await cleanupEventSearchIndex(sql);
    for (const name of SEARCH_INDEX_TABLES) await sql.unsafe(`VACUUM (FULL, ANALYZE) ${name}`);
  } catch (error) {
    return { exitCode: 1, tables, errorCode: "compact_failed", message: error instanceof Error ? error.message : String(error) };
  }
  for (const table of tables) table.afterBytes = await relationBytes(sql, table.name);
  return { exitCode: 0, tables, removedSearchDocuments };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();

async function main(): Promise<void> {
  const sql = postgres(readDatabaseUrl(process.env), { max: 1 });
  try {
    const { exitCode, ...output } = await runCompactDbCli(sql, process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(output)}\n`);
    process.exitCode = exitCode;
  } finally {
    await sql.end();
  }
}
