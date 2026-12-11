import type { SqlClient } from "../../src/control_plane/control_plane_types.js";
import { deleteTraceRows, exportSession, type ThawService } from "../../src/archive/index.js";
import type { createArchiveStorageSettings } from "../../src/archive/settings.js";
import type { FullSchemaPostgresHarness } from "../board_yjs_postgres_harness.js";

type Sql = FullSchemaPostgresHarness["sql"];
type Settings = ReturnType<typeof createArchiveStorageSettings>;

export const KEPT_EVENT_IDS = [1, 2, 3, 4, 7, 10, 11];
export const DELETED_TRACE_IDS = [5, 6, 8, 9, 12];
export const PROTECTED_TRACE_IDS = [3, 4, 7];

const SESSION_ROWS: [number, string, number | null][] = [
  [1, "user_message", null],
  [2, "assistant_message", 1],
  [3, "tool_start", 2],
  [4, "tool_result", 3],
  [5, "thinking", 2],
  [6, "progress", 2],
  [7, "debug", 2],
  [8, "system_message", 2],
  [9, "claude_runtime_hook_event", 2],
  [10, "assistant_message", 7],
  [11, "user_message", 1],
  [12, "tool_result", 11],
];

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await sleep(10);
  }
}

export async function resetArchiveTables(sql: Sql): Promise<void> {
  await sql`TRUNCATE sessions, folders, cards, archive_deletion_outbox, event_search_session_keys,
    event_search_outbox, event_search_corpus_stats, event_search_term_document_frequency, event_search_prune_cursors
    RESTART IDENTITY CASCADE`;
}

export async function seedPerfSession(sql: Sql, sessionId: string, count: number): Promise<void> {
  await sql`INSERT INTO sessions(session_id, status) VALUES (${sessionId}, 'idle')`;
  await sql`INSERT INTO events(session_id, id, event_type, payload, searchable_text, created_at, parent_event_id)
    SELECT ${sessionId}, n,
      CASE WHEN n % 5 = 0 THEN 'tool_result' WHEN n % 3 = 0 THEN 'tool_start' ELSE 'message' END,
      jsonb_build_object('n', n), 'perf ' || n, '2026-01-01T00:00:00Z'::timestamptz,
      CASE WHEN n > 1 THEN 1 ELSE NULL END
    FROM generate_series(1, ${count}) AS n`;
  await sql`INSERT INTO session_statistics_facts(session_id, event_id, part_key, fact_kind, recorded_at, source_event_type,
      normalization_version, provider, input_total)
    SELECT session_id, id, 'part', 'usage', created_at, event_type, 1, 'fixture', 10
    FROM events WHERE session_id=${sessionId}`;
  await sql`SELECT process_event_search_outbox_batch(10000)`;
}

export async function preparePerfCommitted(sql: Sql, settings: Settings, sessionId: string): Promise<void> {
  await exportSession(sql, settings, sessionId);
  const parts = await sql`SELECT first_event_id, last_event_id FROM session_event_archives
    WHERE session_id=${sessionId} ORDER BY part_seq`;
  await sql.begin(async (tx) => {
    await deleteTraceRows(
      tx as unknown as SqlClient,
      sessionId,
      parts.map((row) => ({ firstEventId: Number(row.first_event_id), lastEventId: Number(row.last_event_id) })),
    );
    await tx`UPDATE session_event_archives SET state='committed' WHERE session_id=${sessionId}`;
  });
}

export async function seedSession(sql: Sql, sessionId: string): Promise<void> {
  await sql`INSERT INTO sessions(session_id, status, updated_at) VALUES (${sessionId}, 'idle', '2026-01-01T00:00:00Z')`;
  for (const [id, eventType, parent] of SESSION_ROWS) {
    await sql`INSERT INTO events(session_id, id, event_type, payload, searchable_text, created_at, parent_event_id)
      VALUES (${sessionId}, ${id}, ${eventType}, jsonb_build_object('n', ${id}::int), ${`text ${id}`},
        '2026-01-01T00:00:00Z'::timestamptz, ${parent})`;
  }
  await sql`INSERT INTO session_statistics_facts(session_id, event_id, part_key, fact_kind, recorded_at, source_event_type,
      normalization_version, provider, input_total, known_cost_usd, usage_snapshot)
    SELECT session_id, id, 'part', 'usage', created_at, event_type, 1, 'fixture', 10, 0.25, '{"nested":null}'::jsonb
    FROM events WHERE session_id=${sessionId}`;
  await sql`SELECT process_event_search_outbox_batch(10000)`;
}

export async function protectRows(sql: Sql, sessionId: string): Promise<void> {
  await sql`INSERT INTO folders(id, name) VALUES (${`folder-${sessionId}`}, 'folder')`;
  await sql`INSERT INTO cards(id, folder_id, position_key, title, created_session_id, created_event_id)
    VALUES (${`card-${sessionId}`}, ${`folder-${sessionId}`}, 'a', 'card', ${sessionId}, 3)`;
  await sql`INSERT INTO event_ingress_receipts(node_id, stream_id, source_seq, session_id, payload_hash, event_id, effect_application)
    VALUES (${`node-${sessionId}`}, gen_random_uuid(), 1, ${sessionId}, ${"a".repeat(64)}, 4, '{"ok":true}'::jsonb)`;
}

export async function snapshot(sql: Sql, sessionId: string) {
  const [events] = await sql`SELECT count(*)::int AS count,
      md5(coalesce(string_agg(md5(e::text), '' ORDER BY id), '')) AS hash
    FROM events e WHERE session_id=${sessionId}`;
  const [facts] = await sql`SELECT count(*)::int AS count,
      md5(coalesce(string_agg(md5(f::text), '' ORDER BY event_id, part_key), '')) AS hash
    FROM session_statistics_facts f WHERE session_id=${sessionId}`;
  const [session] = await sql`SELECT updated_at::text AS updated_at FROM sessions WHERE session_id=${sessionId}`;
  return { events, facts, session };
}

export async function searchSnapshot(sql: Sql) {
  const [row] = await sql`SELECT
    (SELECT md5(coalesce(string_agg(o::text, '' ORDER BY id), '')) FROM event_search_outbox o) AS outbox,
    (SELECT md5(coalesce(string_agg(c::text, '' ORDER BY id), '')) FROM event_search_corpus_stats c) AS corpus,
    (SELECT md5(coalesce(string_agg(t::text, '' ORDER BY term), '')) FROM event_search_term_document_frequency t) AS terms`;
  return row;
}

export async function eventIds(sql: Sql, sessionId: string): Promise<number[]> {
  const rows = await sql`SELECT id FROM events WHERE session_id=${sessionId} ORDER BY id`;
  return rows.map((row) => Number(row.id));
}

export async function archiveStates(sql: Sql, sessionId: string): Promise<string[]> {
  const rows = await sql`SELECT state FROM session_event_archives WHERE session_id=${sessionId} ORDER BY part_seq`;
  return rows.map((row) => String(row.state));
}

export async function prepareCommitted(sql: Sql, settings: Settings, sessionId: string) {
  await seedSession(sql, sessionId);
  await protectRows(sql, sessionId);
  const before = await snapshot(sql, sessionId);
  await exportSession(sql, settings, sessionId);
  const parts = await sql`SELECT first_event_id, last_event_id FROM session_event_archives
    WHERE session_id=${sessionId} ORDER BY part_seq`;
  await sql.begin(async (tx) => {
    await deleteTraceRows(
      tx as unknown as SqlClient,
      sessionId,
      parts.map((row) => ({ firstEventId: Number(row.first_event_id), lastEventId: Number(row.last_event_id) })),
    );
    await tx`UPDATE session_event_archives SET state='committed' WHERE session_id=${sessionId}`;
  });
  return before;
}

export async function prepareThawed(sql: Sql, settings: Settings, service: ThawService, sessionId: string) {
  const before = await prepareCommitted(sql, settings, sessionId);
  await service.ensureThawed(sessionId, { userKey: `user-${sessionId}`, waitMs: 10_000 });
  return before;
}
