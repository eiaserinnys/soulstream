import { expect, it, vi } from "vitest";
import { createAuditRetention } from "../src/audit/audit_retention.js";
import { recordChange } from "../src/audit/audit_writer.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("prepares next month's audit partition for a runtime role that cannot create tables", async () => {
  const db = await openIsolatedPostgres();
  try {
    const [schema] = await db.sql`SELECT current_schema() AS name`;
    await db.sql`GRANT USAGE ON SCHEMA ${db.sql(String(schema!.name))} TO ${db.sql("pg_database_owner")}`;
    await db.sql`GRANT SELECT, INSERT, UPDATE, DELETE ON audit_entries TO ${db.sql("pg_database_owner")}`;
    const runtimeSql = {
      begin: <T>(callback: (tx: LivePostgresSql) => Promise<T>) =>
        db.sql.begin(async (tx) => {
          await tx`SET LOCAL ROLE pg_database_owner`;
          return callback(tx as unknown as LivePostgresSql);
        }),
    } as unknown as LivePostgresSql;
    await expect(db.sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE pg_database_owner`;
      await tx.savepoint((sp) => sp.unsafe("CREATE TABLE audit_probe (id int)"));
    })).rejects.toMatchObject({ code: "42501" });

    await db.sql.unsafe("DROP TABLE IF EXISTS audit_entries_2027_01");
    const resolver = { resolveSql: async () => runtimeSql, close: async () => {} };
    await createAuditRetention(resolver).prepare(new Date("2026-12-31T23:59:00Z"));
    const [created] = await db.sql`SELECT to_regclass('audit_entries_2027_01')::text AS name`;
    expect(created?.name).toBe("audit_entries_2027_01");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T00:00:01Z"));
    await runtimeSql.begin!(async (tx) => {
      await recordChange(tx, { channel: "system", action: "test.audit.partition_prepare" });
    });
    const rows = await db.sql`SELECT action FROM audit_entries WHERE action = 'test.audit.partition_prepare'`;
    expect(rows).toEqual([{ action: "test.audit.partition_prepare" }]);
  } finally {
    vi.useRealTimers();
    await db.cleanup();
  }
});
