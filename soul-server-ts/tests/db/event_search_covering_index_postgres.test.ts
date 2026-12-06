import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createFullSchemaPostgresHarness,
  hasFullSchemaPostgresBackend,
  type FullSchemaPostgresHarness,
} from "./full_schema_postgres_harness.js";

const CANONICAL_SCHEMA_PATH = fileURLToPath(new URL(
  "../../../packages/db-schema/sql/schema.sql",
  import.meta.url,
));
const SCHEMA = readFileSync(CANONICAL_SCHEMA_PATH, "utf8");
const describeWithDatabase = hasFullSchemaPostgresBackend ? describe : describe.skip;

describe("event search covering index schema text", () => {
  it("defines the posting, dictionary and event type indexes and no per-event terms table", () => {
    expect(SCHEMA).not.toContain("CREATE TABLE IF NOT EXISTS event_search_terms (");
    expect(SCHEMA).toContain("CREATE INDEX IF NOT EXISTS event_search_dictionary_korean_prefix");
    expect(SCHEMA).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_events_event_type_cover\s+ON events USING btree \(event_type\)\s+INCLUDE \(session_id, id, created_at\);/u,
    );
    expect(SCHEMA).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS event_search_postings_term_cover\s+ON event_search_postings \(term_id, session_key, event_id\)\s+INCLUDE \(term_freq\);/u,
    );
  });
});

describeWithDatabase.sequential("event search covering index catalog", () => {
  let harness: FullSchemaPostgresHarness;

  beforeAll(async () => {
    harness = await createFullSchemaPostgresHarness();
  }, 120_000);

  afterAll(async () => {
    await harness?.cleanup();
  });

  it("has no retired per-event terms table or staging index", async () => {
    const [retired] = await harness.sql<Array<Record<string, string | null>>>`
      SELECT to_regclass('event_search_terms')::text AS terms_table,
             to_regclass('idx_event_search_terms_term')::text AS terms_index,
             to_regclass('idx_event_search_terms_term_covering_101')::text AS staging_index
    `;
    expect(retired).toEqual({ terms_table: null, terms_index: null, staging_index: null });
  });

  it("keeps the covering posting, dictionary and event type indexes valid with the expected shape", async () => {
    const indexes = await harness.sql<Array<{
      name: string;
      indisunique: boolean;
      indisvalid: boolean;
      indisready: boolean;
      indislive: boolean;
      indnkeyatts: number;
      indnatts: number;
      definition: string;
    }>>`
      SELECT i.indexrelid::regclass::text AS name,
             i.indisunique, i.indisvalid, i.indisready, i.indislive,
             i.indnkeyatts, i.indnatts,
             pg_get_indexdef(i.indexrelid) AS definition
      FROM pg_index i
      WHERE i.indexrelid IN (
        to_regclass('event_search_postings_term_cover'),
        to_regclass('event_search_dictionary_korean_prefix'),
        to_regclass('idx_events_event_type_cover')
      )
      ORDER BY name
    `;
    expect(indexes.map((row) => row.name)).toEqual([
      "event_search_dictionary_korean_prefix",
      "event_search_postings_term_cover",
      "idx_events_event_type_cover",
    ]);
    for (const row of indexes) {
      expect(row).toMatchObject({ indisvalid: true, indisready: true, indislive: true });
    }
    const byName = new Map(indexes.map((row) => [row.name, row]));
    expect(byName.get("event_search_postings_term_cover")).toMatchObject({
      indisunique: true,
      indnkeyatts: 3,
      indnatts: 4,
    });
    expect(byName.get("event_search_postings_term_cover")!.definition)
      .toContain("(term_id, session_key, event_id) INCLUDE (term_freq)");
    expect(byName.get("idx_events_event_type_cover")).toMatchObject({
      indnkeyatts: 1,
      indnatts: 4,
    });
    expect(byName.get("idx_events_event_type_cover")!.definition)
      .toContain("USING btree (event_type) INCLUDE (session_id, id, created_at)");
    expect(byName.get("event_search_dictionary_korean_prefix")!.definition)
      .toContain("INCLUDE (term_id)");
  });

  it("sets insert-only autovacuum thresholds on the posting and document tables", async () => {
    const rows = await harness.sql<Array<{ relname: string; reloptions: string[] }>>`
      SELECT relname, reloptions
      FROM pg_class
      WHERE oid IN (
        to_regclass('event_search_postings'),
        to_regclass('event_search_documents')
      )
      ORDER BY relname
    `;
    expect(rows).toEqual([
      {
        relname: "event_search_documents",
        reloptions: [
          "autovacuum_vacuum_insert_scale_factor=0",
          "autovacuum_vacuum_insert_threshold=5000",
        ],
      },
      {
        relname: "event_search_postings",
        reloptions: [
          "autovacuum_vacuum_insert_scale_factor=0",
          "autovacuum_vacuum_insert_threshold=100000",
        ],
      },
    ]);
  });

  it("stores long multibyte terms, updates a posting and serves term lookups from the covering index", async () => {
    const longMultibyteTerm = makeHighEntropyTerm(2400);
    await harness.sql`INSERT INTO event_search_session_keys (session_id) VALUES ('session-a'), ('session-b')`;
    await harness.sql`
      INSERT INTO event_search_dictionary (term)
      VALUES ('검색'), ('업무'), (${longMultibyteTerm})
    `;
    await harness.sql`
      INSERT INTO event_search_postings (session_key, event_id, term_id, term_freq)
      SELECT sk.session_key, 1, d.term_id, 2
      FROM event_search_session_keys sk
      CROSS JOIN event_search_dictionary d
    `;
    const [stored] = await harness.sql<Array<{ term_bytes: number }>>`
      SELECT octet_length(term)::int AS term_bytes
      FROM event_search_dictionary
      WHERE term = ${longMultibyteTerm}
    `;
    expect(stored!.term_bytes).toBe(2400);

    await harness.sql`
      UPDATE event_search_postings AS posting
      SET term_freq = 4
      FROM event_search_dictionary AS dictionary, event_search_session_keys AS session_key
      WHERE dictionary.term_id = posting.term_id
        AND session_key.session_key = posting.session_key
        AND dictionary.term = '검색' AND session_key.session_id = 'session-a'
    `;
    const updated = await harness.sql<Array<{ session_id: string; term_freq: number }>>`
      SELECT sk.session_id, posting.term_freq
      FROM event_search_postings posting
      JOIN event_search_dictionary dictionary USING (term_id)
      JOIN event_search_session_keys sk USING (session_key)
      WHERE dictionary.term = '검색'
      ORDER BY sk.session_id
    `;
    expect(updated).toEqual([
      { session_id: "session-a", term_freq: 4 },
      { session_id: "session-b", term_freq: 2 },
    ]);

    await harness.sql`VACUUM (ANALYZE) event_search_postings`;
    await harness.sql`SET enable_seqscan = off`;
    const explain = await harness.sql`
      EXPLAIN (FORMAT JSON)
      SELECT session_key, event_id, term_freq
      FROM event_search_postings
      WHERE term_id = (SELECT term_id FROM event_search_dictionary WHERE term = '검색')
    `;
    const rawPlan = explain[0]!["QUERY PLAN"];
    const plan = typeof rawPlan === "string" ? JSON.parse(rawPlan) : rawPlan;
    expect(findIndexOnlyScan(plan)).toBe("event_search_postings_term_cover");
  });
});

function makeHighEntropyTerm(targetBytes: number) {
  let state = 0x6d2b79f5;
  let remaining = targetBytes;
  let value = "";
  while (remaining > 0) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    if (remaining >= 3 && state % 3 !== 0) {
      value += String.fromCodePoint(0xac00 + (state % 11172));
      remaining -= 3;
    } else {
      value += String.fromCharCode(48 + (state % 10));
      remaining -= 1;
    }
  }
  return value;
}

function findIndexOnlyScan(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const match = findIndexOnlyScan(item);
      if (match) return match;
    }
    return null;
  }
  if (value === null || typeof value !== "object") return null;
  const node = value as Record<string, unknown>;
  if (node["Node Type"] === "Index Only Scan") return String(node["Index Name"]);
  for (const child of Object.values(node)) {
    const match = findIndexOnlyScan(child);
    if (match) return match;
  }
  return null;
}
