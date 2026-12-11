import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { installCurrentSchema } from "./helpers/schema_test_setup.js";

const indexedPairs = [
  ["blocks", "created"], ["blocks", "updated"],
  ["pages", "created"], ["pages", "updated"],
  ["block_operations", "actor"],
  ["board_custom_views", "created"], ["board_custom_views", "updated"],
  ["folders", "created"], ["folders", "completed"],
] as const;
const eventPairs = [
  ...indexedPairs, ["cards", "created"], ["cards", "updated"],
  ["cards", "completed"], ["folder_operations", "actor"],
] as const;
const migration = readFileSync(fileURLToPath(new URL(
  "../../packages/db-schema/sql/migrations/010_archive_schema_base.sql", import.meta.url,
)), "utf8");

describe("archive P1 schema", () => {
  let db: FullSchemaPostgresHarness;
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness();
    await installCurrentSchema(db.sql);
  }, 60_000);
  afterAll(async () => { await db?.cleanup(); });

  async function expectEventKeys(pairs: readonly (readonly [string, string])[]) {
    for (const [table, prefix] of pairs) {
      const rows = await db.sql`
        SELECT c.confdeltype, c.confdelsetcols = ARRAY[e.attnum] AS event_only
        FROM pg_constraint c
        JOIN pg_attribute s ON s.attrelid = c.conrelid AND s.attname = ${`${prefix}_session_id`}
        JOIN pg_attribute e ON e.attrelid = c.conrelid AND e.attname = ${`${prefix}_event_id`}
        WHERE c.contype = 'f' AND c.conrelid = to_regclass(${table})
          AND c.confrelid = 'events'::regclass AND c.conkey = ARRAY[s.attnum, e.attnum]`;
      expect(rows, `${table}.${prefix}`).toHaveLength(1);
      expect(rows[0], `${table}.${prefix}`).toMatchObject({ confdeltype: "n", event_only: true });
    }
  }

  it("keeps session provenance when an event is deleted and defines all event keys", async () => {
    await db.sql`INSERT INTO sessions(session_id) VALUES ('provenance')`;
    await db.sql`INSERT INTO events(session_id,id,event_type) VALUES ('provenance',1,'test')`;
    await db.sql`INSERT INTO folders(id,name,completed_session_id,completed_event_id)
      VALUES ('archive-folder','Folder','provenance',1)`;
    await db.sql`INSERT INTO cards(id,folder_id,position_key,title,created_session_id,created_event_id)
      VALUES ('archive-card','archive-folder','a','Card','provenance',1)`;
    await db.sql`INSERT INTO pages(id,title) VALUES ('archive-page','Page')`;
    await db.sql`INSERT INTO blocks(id,page_id,position_key,created_session_id,created_event_id)
      VALUES ('archive-block','archive-page','a','provenance',1)`;
    await db.sql`DELETE FROM events WHERE session_id='provenance' AND id=1`;
    const [card] = await db.sql`SELECT created_session_id AS session_id, created_event_id AS event_id FROM cards WHERE id='archive-card'`;
    const [block] = await db.sql`SELECT created_session_id AS session_id, created_event_id AS event_id FROM blocks WHERE id='archive-block'`;
    const [folder] = await db.sql`SELECT completed_session_id AS session_id, completed_event_id AS event_id FROM folders WHERE id='archive-folder'`;
    for (const row of [card, block, folder]) expect(row).toMatchObject({ session_id: "provenance", event_id: null });
    await expectEventKeys(eventPairs);
  });

  it("creates all ten partial event and receipt indexes", async () => {
    const indexes = await db.sql`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema()`;
    for (const [table, prefix] of indexedPairs) {
      const index = indexes.find((row) => row.indexname === `idx_${table}_${prefix}_event`);
      expect(index?.indexdef).toContain(`(${prefix}_session_id, ${prefix}_event_id)`);
      expect(index?.indexdef).toContain(`${prefix}_session_id IS NOT NULL`);
    }
    const receiptIndex = indexes.find((row) => row.indexname === "idx_event_ingress_receipts_prunable");
    expect(receiptIndex?.indexdef).toContain("(created_at)");
    expect(receiptIndex?.indexdef).toContain("effect_application IS NULL");
  });

  it("replaces differently named old keys and can apply the migration twice", async () => {
    await db.sql.unsafe(`ALTER TABLE cards DROP CONSTRAINT cards_created_session_id_created_event_id_fkey;
      ALTER TABLE cards ADD CONSTRAINT old_card_event FOREIGN KEY (created_session_id, created_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL;
      ALTER TABLE blocks DROP CONSTRAINT blocks_updated_event_fkey;
      ALTER TABLE blocks ADD CONSTRAINT old_block_event FOREIGN KEY (updated_session_id, updated_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL;`);
    for (let run = 0; run < 2; run++) {
      await db.sql.unsafe(migration);
      await expectEventKeys(eventPairs);
    }
  }, 60_000);

  it("enqueues archive objects on direct and cascading deletion", async () => {
    await db.sql`INSERT INTO sessions(session_id) VALUES ('archive-direct'), ('archive-cascade')`;
    await db.sql`INSERT INTO session_event_archives
      (session_id,part_seq,backend_id,object_key,format_version,first_event_id,last_event_id,event_count,compressed_bytes,sha256,state)
      VALUES ('archive-direct',1,'backend-a','object-a',1,1,2,2,50,${"a".repeat(64)},'committed'),
             ('archive-cascade',2,'backend-b','object-b',1,3,4,2,60,${"b".repeat(64)},'uploaded')`;
    await db.sql`DELETE FROM session_event_archives WHERE session_id='archive-direct'`;
    await db.sql`DELETE FROM sessions WHERE session_id='archive-cascade'`;
    const rows = await db.sql`SELECT backend_id,object_key,session_id,part_seq,
      abs(extract(epoch FROM (delete_after - now() - interval '7 days'))) < 60 AS due_in_seven_days
      FROM archive_deletion_outbox ORDER BY part_seq`;
    expect(rows).toEqual([
      expect.objectContaining({ backend_id: "backend-a", object_key: "object-a", session_id: "archive-direct", part_seq: 1, due_in_seven_days: true }),
      expect.objectContaining({ backend_id: "backend-b", object_key: "object-b", session_id: "archive-cascade", part_seq: 2, due_in_seven_days: true }),
    ]);
  });

  it("skips deferred search triggers only when the transaction-local guard is enabled", async () => {
    await db.sql`INSERT INTO sessions(session_id) VALUES ('archive-search')`;
    await db.sql`INSERT INTO events(session_id,id,event_type,searchable_text) VALUES
      ('archive-search',1,'test','old one'), ('archive-search',2,'test','old two')`;
    await db.sql`DELETE FROM event_search_outbox WHERE session_id='archive-search'`;
    await db.sql.begin(async (tx) => {
      await tx`SET LOCAL soulstream.skip_event_search_index = 'on'`;
      await tx`INSERT INTO events(session_id,id,event_type,searchable_text) VALUES ('archive-search',3,'test','guarded')`;
      await tx`DELETE FROM events WHERE session_id='archive-search' AND id=1`;
    });
    expect(await db.sql`SELECT event_id,op FROM event_search_outbox WHERE session_id='archive-search'`).toHaveLength(0);
    await db.sql.begin(async (tx) => {
      await tx`INSERT INTO events(session_id,id,event_type,searchable_text) VALUES ('archive-search',4,'test','normal')`;
      await tx`DELETE FROM events WHERE session_id='archive-search' AND id=2`;
    });
    const rows = await db.sql`SELECT event_id,op FROM event_search_outbox WHERE session_id='archive-search' ORDER BY event_id`;
    expect(rows).toEqual([
      expect.objectContaining({ event_id: 2, op: "delete" }),
      expect.objectContaining({ event_id: 4, op: "upsert" }),
    ]);
  });
});
