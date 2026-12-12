import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

const migration = readFileSync(fileURLToPath(new URL(
  "../../packages/db-schema/sql/migrations/013_session_statistics_facts_session_fk.sql", import.meta.url,
)), "utf8");

describe("session statistics facts foreign keys", () => {
  let db: FullSchemaPostgresHarness;
  beforeAll(async () => { db = await createFullSchemaPostgresHarness(); }, 60_000);
  afterAll(async () => { await db?.cleanup(); });

  it("replaces the events key with the session key and applies twice", async () => {
    await db.sql`ALTER TABLE session_statistics_facts DROP CONSTRAINT session_statistics_facts_session_id_fkey`;
    await db.sql`ALTER TABLE session_statistics_facts ADD CONSTRAINT facts_events_fkey
      FOREIGN KEY (session_id, event_id) REFERENCES events(session_id, id) ON DELETE CASCADE`;
    for (let run = 0; run < 2; run++) {
      await db.sql.unsafe(migration);
      const eventKeys = await db.sql`SELECT conname FROM pg_constraint
        WHERE contype = 'f' AND conrelid = 'session_statistics_facts'::regclass
          AND confrelid = 'events'::regclass`;
      expect(eventKeys).toHaveLength(0);
      const sessionKeys = await db.sql`SELECT conname, confdeltype FROM pg_constraint
        WHERE contype = 'f' AND conrelid = 'session_statistics_facts'::regclass
          AND confrelid = 'sessions'::regclass`;
      expect(sessionKeys).toEqual([
        { conname: "session_statistics_facts_session_id_fkey", confdeltype: "c" },
      ]);
    }
  }, 60_000);

  it("deletes a session's facts even after its events are gone", async () => {
    await db.sql`INSERT INTO sessions(session_id) VALUES ('facts-only-session')`;
    await db.sql`INSERT INTO events(session_id, id, event_type) VALUES ('facts-only-session', 1, 'tool_start')`;
    await db.sql`INSERT INTO session_statistics_facts
      (session_id, event_id, part_key, fact_kind, recorded_at, source_event_type, normalization_version, provider)
      VALUES ('facts-only-session', 1, 'part', 'tool_call', '2026-01-01T00:00:00Z', 'tool_start', 1, 'fixture')`;
    await db.sql`DELETE FROM events WHERE session_id='facts-only-session'`;
    const [remaining] = await db.sql`SELECT count(*)::int AS count FROM session_statistics_facts
      WHERE session_id='facts-only-session'`;
    expect(remaining!.count).toBe(1);
    await db.sql`SELECT session_delete('facts-only-session')`;
    const [after] = await db.sql`SELECT count(*)::int AS count FROM session_statistics_facts
      WHERE session_id='facts-only-session'`;
    expect(after!.count).toBe(0);
  });
});
