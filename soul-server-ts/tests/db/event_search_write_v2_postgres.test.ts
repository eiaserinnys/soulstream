import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFullSchemaPostgresHarness, hasFullSchemaPostgresBackend, type FullSchemaPostgresHarness } from "./full_schema_postgres_harness.js";
const describePostgres = hasFullSchemaPostgresBackend ? describe.sequential : describe.skip;

describePostgres("event search direct writer migration", () => {
  let harness: FullSchemaPostgresHarness;
  beforeAll(async () => { harness = await createFullSchemaPostgresHarness(); }, 120_000);
  afterAll(async () => { await harness?.cleanup(); });

  it("keeps search results and corpus statistics consistent across event insert, update and delete", async () => {
    const sql = harness.sql;
    expect((await sql`SELECT to_regclass('event_search_terms') AS relation`)[0]?.relation).toBeNull();
    const writers = await sql`SELECT proname FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
      AND proname IN ('refresh_event_search_terms', 'decrement_event_search_corpus_stats') ORDER BY proname`;
    expect(writers.map((row) => row.proname)).toEqual(["decrement_event_search_corpus_stats", "refresh_event_search_terms"]);
    const steps = await runLifecycle(harness);
    expect(steps).toHaveLength(7);
    const [inserted, updated, cleared, added, removed, sessionADeleted, sessionBDeleted] = steps;
    expect(inserted!.search.map((r) => r.session_id)).toEqual(["write-a"]);
    expect(updated!.search.map((r) => r.session_id)).toEqual(["write-a"]);
    expect(updated!.df.map((r) => r.term)).toContain("gamma");
    expect(cleared!.search).toEqual([]);
    expect(cleared!.documents.map((r) => `${r.session_id}:${r.event_id}`)).toEqual(["write-b:1"]);
    expect(added!.search.map((r) => `${r.session_id}:${r.id}`)).toEqual(["write-a:3"]);
    expect(removed!.search).toEqual([]);
    expect(sessionADeleted!.documents.map((r) => r.session_id)).toEqual(["write-b"]);
    expect([sessionBDeleted!.postings.length, sessionBDeleted!.documents.length]).toEqual([0, 0]);
    expect(sessionBDeleted!.df.every((r) => Number(r.document_count) === 0)).toBe(true);
    expect(Number(sessionBDeleted!.corpus[0]?.total_docs)).toBe(0);
    for (const step of steps) {
      expect(Number(step.corpus[0]?.total_docs)).toBe(step.documents.length);
      expect(Number(step.corpus[0]?.total_doc_len)).toBe(step.documents.reduce((sum, r) => sum + Number(r.doc_len), 0));
      for (const row of step.df) {
        expect(Number(row.document_count)).toBe(step.postings.filter((p) => p.term === row.term).length);
      }
    }
    await resetFixture(harness);
  }, 60_000);
});

async function resetFixture(harness: FullSchemaPostgresHarness) {
  const sql = harness.sql;
  await sql`DELETE FROM sessions WHERE session_id IN ('write-a', 'write-b')`;
  await sql`TRUNCATE event_search_postings, event_search_documents, event_search_dictionary,
    event_search_session_keys, event_search_event_types, event_search_term_document_frequency`;
  await sql`UPDATE event_search_corpus_stats SET total_docs = 0, total_doc_len = 0 WHERE id = TRUE`;
}

async function runLifecycle(harness: FullSchemaPostgresHarness) {
  const sql = harness.sql;
  const results: Awaited<ReturnType<typeof snapshot>>[] = [];
  const record = async () => {
    await drainOutbox(harness);
    results.push(await snapshot(harness));
  };
  const longRandom = Array.from({ length: 30 }, (_, i) => createHash("sha256").update(String(i)).digest("hex")).join("");
  await sql`INSERT INTO sessions (created_by_user_id, session_id, status) VALUES (creation_owner(NULL, NULL), 'write-a', 'idle'), (creation_owner(NULL, NULL), 'write-b', 'idle')`;
  await sql`INSERT INTO events (session_id, id, event_type, searchable_text, created_at) VALUES
    ('write-a', 1, 'user_message', 'alpha 디스크 디스크', '2026-10-28T00:00:00Z'),
    ('write-a', 2, 'assistant_message', '', NULL),
    ('write-b', 1, 'user_message', ${`beta ${longRandom} ${"가".repeat(1000)}`}, '2026-10-29T00:00:00Z')`;
  await record();
  await sql`UPDATE events SET searchable_text = 'alpha gamma gamma' WHERE session_id = 'write-a' AND id = 1`;
  await record();
  await sql`UPDATE events SET searchable_text = '' WHERE session_id = 'write-a' AND id = 1`;
  await record();
  await sql`INSERT INTO events (session_id, id, event_type, searchable_text, created_at)
    VALUES ('write-a', 3, 'user_message', 'alpha 디스크위생', '2026-10-30T00:00:00Z')`;
  await record();
  await sql`DELETE FROM events WHERE session_id = 'write-a' AND id = 3`;
  await record();
  await sql`DELETE FROM sessions WHERE session_id = 'write-a'`;
  await record();
  await sql`DELETE FROM sessions WHERE session_id = 'write-b'`;
  await record();
  return results;
}

async function drainOutbox(harness: FullSchemaPostgresHarness) {
  let processed = 1;
  while (processed > 0) {
    const rows = await harness.sql`SELECT process_event_search_outbox_batch(500) AS processed`;
    processed = Number(rows[0]?.processed);
  }
}

async function snapshot(harness: FullSchemaPostgresHarness) {
  const sql = harness.sql;
  const postings = await sql`SELECT k.session_id, p.event_id, d.term, p.term_freq, m.doc_len,
      y.event_type, m.created_at::text AS created_at
    FROM event_search_postings p JOIN event_search_session_keys k USING (session_key)
    JOIN event_search_dictionary d USING (term_id)
    LEFT JOIN event_search_documents m USING (session_key, event_id)
    LEFT JOIN event_search_event_types y USING (event_type_id)
    ORDER BY k.session_id, p.event_id, d.term`;
  const documents = await sql`SELECT k.session_id, m.event_id, m.doc_len, y.event_type,
      m.created_at::text AS created_at FROM event_search_documents m
    JOIN event_search_session_keys k USING (session_key) JOIN event_search_event_types y USING (event_type_id)
    ORDER BY k.session_id, m.event_id`;
  const df = await sql`SELECT term, document_count FROM event_search_term_document_frequency ORDER BY term`;
  const corpus = await sql`SELECT total_docs, total_doc_len FROM event_search_corpus_stats`;
  const search = await sql`SELECT id, session_id, score FROM event_search('alpha 디스크', NULL, 50,
      NULL, NULL, 2, 3) ORDER BY score DESC, session_id, id`;
  const orphans = await sql`SELECT count(*)::int AS n FROM event_search_postings p
    LEFT JOIN event_search_documents m USING (session_key, event_id) WHERE m.event_id IS NULL`;
  expect(orphans[0]?.n).toBe(0);
  return { postings, documents, df, corpus, search };
}
