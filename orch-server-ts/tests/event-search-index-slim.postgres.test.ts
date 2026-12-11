import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { installCurrentSchema } from "./helpers/schema_test_setup.js";

describe("event search index pruning", () => {
  let db: FullSchemaPostgresHarness;
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness();
    await installCurrentSchema(db.sql);
  }, 60_000);
  beforeEach(async () => {
    await db.sql`DELETE FROM sessions`;
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    await db.sql`DELETE FROM event_search_outbox`;
    await db.sql`DELETE FROM event_search_prune_cursors`;
    await db.sql`INSERT INTO sessions(session_id) VALUES ('search-test')`;
  });
  afterAll(async () => { await db?.cleanup(); });

  async function indexEvents(ids: number[]) {
    await db.sql`DELETE FROM event_search_outbox`;
    for (const id of ids) {
      await db.sql`INSERT INTO event_search_outbox(session_id, event_id, op) VALUES ('search-test', ${id}, 'upsert')`;
    }
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
  }
  async function prune(days: number | null, scanLimit = 5000, enqueueLimit = 1000) {
    const [row] = await db.sql`SELECT prune_event_search_index_batch(${days}, ${scanLimit}, ${enqueueLimit}) AS enqueued`;
    return Number(row!.enqueued);
  }
  async function queued() {
    return await db.sql`SELECT event_id, op FROM event_search_outbox ORDER BY event_id`;
  }

  it("skips duplicate completions and results while indexing different messages", async () => {
    await db.sql`INSERT INTO events(session_id,id,event_type,searchable_text) VALUES
      ('search-test',1,'user_message','question'), ('search-test',2,'assistant_message','hello world'),
      ('search-test',3,'complete','  hello world '), ('search-test',4,'result','hello world'),
      ('search-test',5,'complete','different response')`;
    expect(await queued()).toEqual([
      expect.objectContaining({ event_id: 1, op: "upsert" }),
      expect.objectContaining({ event_id: 2, op: "upsert" }),
      expect.objectContaining({ event_id: 5, op: "upsert" }),
    ]);
    await db.sql`UPDATE events SET searchable_text = 'hello world' WHERE session_id='search-test' AND id=5`;
    expect(await queued()).toContainEqual(expect.objectContaining({ event_id: 5, op: "delete" }));
  });

  it("queues only already indexed duplicate responses and does not repeat them", async () => {
    await db.sql`INSERT INTO events(session_id,id,event_type,searchable_text) VALUES
      ('search-test',1,'assistant_message','hello world'), ('search-test',2,'complete','hello world'),
      ('search-test',3,'complete','different response')`;
    await indexEvents([1, 2, 3]);
    expect(await prune(null)).toBe(1);
    expect(await queued()).toEqual([expect.objectContaining({ event_id: 2, op: "delete" })]);
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    expect(await prune(null)).toBe(0);
    const docs = await db.sql`SELECT event_id FROM event_search_documents ORDER BY event_id`;
    expect(docs.map(row => row.event_id)).toEqual([1, 3]);
  });

  it("prunes old tool output only when retention is configured", async () => {
    await db.sql`INSERT INTO events(session_id,id,event_type,searchable_text,created_at) VALUES
      ('search-test',1,'tool_result','old output', NOW() - INTERVAL '40 days'),
      ('search-test',2,'tool_result','recent output', NOW() - INTERVAL '5 days'),
      ('search-test',3,'tool_start','old tool start', NOW() - INTERVAL '40 days'),
      ('search-test',4,'thinking','old thought', NOW() - INTERVAL '40 days')`;
    await indexEvents([1, 2, 3, 4]);
    expect(await prune(null)).toBe(0);
    expect(await db.sql`SELECT * FROM event_search_prune_cursors WHERE cursor_key LIKE 'retention:%'`).toHaveLength(0);
    expect(await prune(30)).toBe(3);
    expect((await queued()).map(row => row.event_id)).toEqual([1, 3, 4]);
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    expect((await db.sql`SELECT id FROM events WHERE session_id='search-test' ORDER BY id`).map(row => row.id)).toEqual([1, 2, 3, 4]);
  });

  it("pauses for a full outbox and respects scan and enqueue limits", async () => {
    await db.sql`INSERT INTO events(session_id,id,event_type,searchable_text) VALUES
      ('search-test',1,'assistant_message','hello world'), ('search-test',2,'complete','different'),
      ('search-test',3,'complete','hello world'), ('search-test',4,'complete','hello world')`;
    await indexEvents([1, 2, 3, 4]);
    await db.sql`INSERT INTO event_search_outbox(session_id,event_id,op)
      SELECT 'search-test', n, 'delete' FROM generate_series(100,1099) n`;
    expect(await prune(null)).toBe(0);
    expect(await db.sql`SELECT * FROM event_search_prune_cursors`).toHaveLength(0);
    await db.sql`DELETE FROM event_search_outbox`;
    expect(await prune(null, 1, 1)).toBe(0);
    expect(await prune(null, 5000, 1)).toBe(1);
    expect(await queued()).toEqual([expect.objectContaining({ event_id: 3, op: "delete" })]);
    await db.sql`SELECT process_event_search_outbox_batch(10000)`;
    expect(await prune(null, 5000, 1)).toBe(1);
    expect(await queued()).toEqual([expect.objectContaining({ event_id: 4, op: "delete" })]);
  });
});
