import postgres from "postgres";
import { expect, it, vi } from "vitest";
import { createAuditRetention } from "../src/audit/audit_retention.js";
import { recordChange } from "../src/audit/audit_writer.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("prepares next month's audit partition for a runtime role that cannot create tables", async () => {
  const db = await openIsolatedPostgres();
  const role = `audit_app_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const password = `audit_${Math.random().toString(36).slice(2)}`;
  let app: ReturnType<typeof postgres> | undefined;
  try {
    await db.sql.unsafe(`CREATE ROLE ${role} LOGIN NOSUPERUSER PASSWORD '${password}'`);
    await db.sql.unsafe(`GRANT USAGE ON SCHEMA ${db.schema} TO ${role}`);
    await db.sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON audit_entries TO ${role}`);
    const appUrl = new URL(db.url);
    appUrl.username = role;
    appUrl.password = password;
    app = postgres(appUrl.toString(), { max: 1, onnotice: () => undefined });
    await expect(app.unsafe("CREATE TABLE audit_probe (id int)")).rejects.toMatchObject({ code: "42501" });

    await db.sql.unsafe("DROP TABLE IF EXISTS audit_entries_2027_01");
    const resolver = { resolveSql: async () => app as unknown as LivePostgresSql, close: async () => {} };
    await createAuditRetention(resolver).prepare(new Date("2026-12-31T23:59:00Z"));
    const [created] = await db.sql`SELECT to_regclass('audit_entries_2027_01')::text AS name`;
    expect(created?.name).toBe("audit_entries_2027_01");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T00:00:01Z"));
    const appSql = app as unknown as LivePostgresSql;
    await appSql.begin!(async (tx) => {
      await recordChange(tx, { channel: "system", action: "test.audit.partition_prepare" });
    });
    const rows = await db.sql`SELECT action FROM audit_entries WHERE action = 'test.audit.partition_prepare'`;
    expect(rows).toEqual([{ action: "test.audit.partition_prepare" }]);
  } finally {
    vi.useRealTimers();
    await app?.end({ timeout: 2 });
    await db.sql.unsafe(`DROP OWNED BY ${role}`).catch(() => undefined);
    await db.sql.unsafe(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    await db.cleanup();
  }
});
