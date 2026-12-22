import { createAuditRetention } from "../src/audit/audit_retention.js";
import { expect, it, vi } from "vitest";
import { createAuditWriter, expireAuditPartitions, recordChange } from "../src/audit/audit_writer.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("rolls back a change when its audit insert fails", async () => {
  const db = await openIsolatedPostgres();
  try {
    const sql = db.sql as unknown as LivePostgresSql;
    await db.sql`ALTER TABLE audit_entries ADD CHECK (action <> 'test.change')`;
    await expect(sql.begin!(async (tx) => {
      await tx`INSERT INTO users (email) VALUES ('audit-test@example.org')`;
      await recordChange(tx, { action: "test.change", channel: "system" });
    })).rejects.toMatchObject({ code: "23514" });
    expect(await db.sql`SELECT id FROM users WHERE email = 'audit-test@example.org'`).toHaveLength(0);
  } finally {
    await db.cleanup();
  }
});

it("stores each read and reports failed flushes independently of requests", async () => {
  const db = await openIsolatedPostgres();
  const onFailure = vi.fn();
  const writer = createAuditWriter(db.sql as unknown as LivePostgresSql, onFailure);
  try {
    const read = {
      channel: "web" as const,
      action: "card.read",
      itemKind: "card",
      itemId: "test-card",
      agentSessionId: "a3b000a7-19b6-4375-ad28-ece9b2b3d694",
    };
    for (let i = 0; i < 5; i++) writer.recordRead(read);
    await writer.flush();
    const rows = await db.sql`SELECT read_count FROM audit_entries WHERE action = 'card.read'`;
    expect(rows.map(row => row.read_count)).toEqual([1, 1, 1, 1, 1]);

    await db.sql`ALTER TABLE audit_entries ADD CHECK (action <> 'test.fail')`;
    expect(() => writer.recordRead({ ...read, action: "test.fail" })).not.toThrow();
    await expect(writer.flush()).resolves.toBeUndefined();
    expect(onFailure).toHaveBeenCalledOnce();
  } finally {
    await writer.close();
    await db.cleanup();
  }
});

it("expires old partitions, keeps the current one and logs the run", async () => {
  const db = await openIsolatedPostgres();
  try {
    await db.sql`SELECT ensure_audit_entries_partition('2000-01-01T00:00:00Z')`;
    await expireAuditPartitions(db.sql as unknown as LivePostgresSql, 30);
    const [row] = await db.sql`SELECT to_regclass('audit_entries_2000_01') AS old,
      to_regclass('audit_entries_' || to_char(now() AT TIME ZONE 'UTC', 'YYYY_MM'))::text AS current`;
    expect(row?.old).toBeNull();
    expect(row?.current).toMatch(/^audit_entries_/);
    expect(await db.sql`SELECT channel FROM audit_entries WHERE action = 'audit.expire'`).toEqual([{ channel: "system" }]);
  } finally {
    await db.cleanup();
  }
});

it("records old and new retention values in the setting transaction", async () => {
  const db = await openIsolatedPostgres();
  try {
    const resolver = { resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {} };
    await db.sql`INSERT INTO users (email, is_admin) VALUES ('retention@example.org', true)`;
    const retention = createAuditRetention(resolver);
    await retention.set(90, "retention@example.org");
    await retention.set(60, "retention@example.org");
    const rows = await db.sql`SELECT reason FROM audit_entries
      WHERE action = 'settings.change' AND item_id = 'audit_retention_days' ORDER BY id`;
    expect(rows.map(row => JSON.parse(row.reason))).toEqual([
      { old: 365, new: 90 },
      { old: 90, new: 60 },
    ]);
  } finally {
    await db.cleanup();
  }
});
