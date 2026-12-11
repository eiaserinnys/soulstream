import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deleteExpiredEventIngressReceipts } from "../src/node/event_ingress_receipt_retention.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { installCurrentSchema } from "./helpers/schema_test_setup.js";

describe("event ingress receipt retention", () => {
  let db: FullSchemaPostgresHarness;

  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness();
    await installCurrentSchema(db.sql);
  }, 60_000);
  afterAll(async () => { await db?.cleanup(); });

  beforeEach(async () => {
    await db.sql`DELETE FROM sessions`;
    await db.sql`DELETE FROM soulstream_node_heartbeats`;
    await db.sql`INSERT INTO sessions (session_id, termination_event_id) VALUES ('receipt-session', 4)`;
    await db.sql`
      INSERT INTO events (session_id, id, event_type)
      SELECT 'receipt-session', n, 'test' FROM generate_series(1, 11) n
    `;
    await db.sql`
      INSERT INTO soulstream_node_heartbeats (node_id, last_seen_at) VALUES
        ('node-a', NOW()),
        ('node-b', NOW() - INTERVAL '19 days 12 hours')
    `;
    await db.sql`
      INSERT INTO event_ingress_receipts
        (node_id, stream_id, source_seq, session_id, payload_hash, event_id, effect_application, created_at)
      VALUES
        ('node-a', '00000000-0000-4000-8000-000000000001', 1, 'receipt-session', repeat('a', 64), 1, NULL, NOW() - INTERVAL '20 days 1 hour'),
        ('node-a', '00000000-0000-4000-8000-000000000001', 2, 'receipt-session', repeat('a', 64), 2, NULL, NOW() - INTERVAL '20 days'),
        ('node-a', '00000000-0000-4000-8000-000000000001', 3, 'receipt-session', repeat('a', 64), 3, '{}'::jsonb, NOW() - INTERVAL '20 days'),
        ('node-a', '00000000-0000-4000-8000-000000000001', 4, 'receipt-session', repeat('a', 64), 4, NULL, NOW() - INTERVAL '20 days'),
        ('node-a', '00000000-0000-4000-8000-000000000001', 5, 'receipt-session', repeat('a', 64), 5, NULL, NOW() - INTERVAL '20 days'),
        ('node-a', '00000000-0000-4000-8000-000000000002', 1, 'receipt-session', repeat('a', 64), 6, NULL, NOW() - INTERVAL '10 days'),
        ('node-a', '00000000-0000-4000-8000-000000000002', 2, 'receipt-session', repeat('a', 64), 7, NULL, NOW()),
        ('node-b', '00000000-0000-4000-8000-000000000001', 1, 'receipt-session', repeat('a', 64), 8, NULL, NOW() - INTERVAL '20 days'),
        ('node-b', '00000000-0000-4000-8000-000000000001', 2, 'receipt-session', repeat('a', 64), 9, NULL, NOW()),
        ('node-c', '00000000-0000-4000-8000-000000000001', 1, 'receipt-session', repeat('a', 64), 10, NULL, NOW() - INTERVAL '20 days'),
        ('node-c', '00000000-0000-4000-8000-000000000001', 2, 'receipt-session', repeat('a', 64), 11, NULL, NOW())
    `;
  });

  it("deletes only old acknowledged receipts while preserving protected rows", async () => {
    expect(await deleteExpiredEventIngressReceipts(db.sql)).toBe(2);
    const remaining = await db.sql`SELECT event_id FROM event_ingress_receipts ORDER BY event_id`;
    expect(remaining.map((row) => row.event_id)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("deletes the oldest eligible receipt first when limited to one", async () => {
    expect(await deleteExpiredEventIngressReceipts(db.sql, 1)).toBe(1);
    const remaining = await db.sql`SELECT event_id FROM event_ingress_receipts ORDER BY event_id`;
    expect(remaining.map((row) => row.event_id)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
});
