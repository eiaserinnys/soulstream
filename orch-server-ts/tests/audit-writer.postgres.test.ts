import { createAuthAudit } from "../src/audit/auth_audit.js";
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
    const key = await recordChange(db.sql as unknown as LivePostgresSql, {
      action: "summary.invoke", channel: "mcp",
    });
    const [audit] = await db.sql`SELECT id::text AS id, occurred_at::text AS "occurredAt"
      FROM audit_entries WHERE action = 'summary.invoke'`;
    expect(key).toEqual(audit);
    if (!key) throw new Error("Audit key unavailable");
    await db.sql`INSERT INTO summary_invocations (
      caller_user_id, agent_profile_id, agent_owner_user_id, request_text,
      status, audit_entry_id, audit_occurred_at
    ) VALUES
      (gen_random_uuid(), 'summary', gen_random_uuid(), 'expired',
        'allowed', 0, now() - interval '31 days'),
      (gen_random_uuid(), 'summary', gen_random_uuid(), 'current',
        'allowed', ${key.id}::bigint, ${key.occurredAt}::timestamptz)`;
    await expireAuditPartitions(db.sql as unknown as LivePostgresSql, 30);
    expect(await db.sql`SELECT request_text FROM summary_invocations`).toEqual([
      { request_text: "current" },
    ]);
    const [row] = await db.sql`SELECT to_regclass('audit_entries_2000_01') AS old,
      to_regclass('audit_entries_' || to_char(now() AT TIME ZONE 'UTC', 'YYYY_MM'))::text AS current`;
    expect(row?.old).toBeNull();
    expect(row?.current).toMatch(/^audit_entries_/);
    expect(await db.sql`SELECT channel FROM audit_entries WHERE action = 'audit.expire'`).toEqual([{ channel: "system" }]);
  } finally {
    await db.cleanup();
  }
});

it("opens and expires partitions for a role that may not create tables", async () => {
  const db = await openIsolatedPostgres();
  try {
    const [schema] = await db.sql`SELECT current_schema() AS name`;
    await db.sql`GRANT USAGE ON SCHEMA ${db.sql(String(schema!.name))} TO ${db.sql("pg_database_owner")}`;
    await db.sql`GRANT SELECT, INSERT, UPDATE, DELETE ON audit_entries TO ${db.sql("pg_database_owner")}`;
    const seen = await db.sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE pg_database_owner`;
      await expect(tx.savepoint((sp) => sp.unsafe("CREATE TABLE audit_probe (id int)")))
        .rejects.toMatchObject({ code: "42501" });
      await tx`SELECT ensure_audit_entries_partition('2000-01-01T00:00:00Z')`;
      await tx`INSERT INTO audit_entries (occurred_at, entry_type, action, result, channel)
        VALUES ('2000-01-15T00:00:00Z', 'change', 'test.old', 'allowed', 'system')`;
      const [opened] = await tx`SELECT to_regclass('audit_entries_2000_01')::text AS name`;
      await tx`SELECT expire_audit_entries_partitions(30)`;
      const [expired] = await tx`SELECT to_regclass('audit_entries_2000_01')::text AS name`;
      return { opened: opened?.name, expired: expired?.name };
    });
    expect(seen).toEqual({ opened: "audit_entries_2000_01", expired: null });
  } finally {
    await db.cleanup();
  }
});

it("fails audit expiry on lock contention without logging a run or blocking writes", async () => {
  const db = await openIsolatedPostgres({ max: 3 });
  const sql = db.sql as unknown as LivePostgresSql;
  try {
    const lockConnection = await db.sql.reserve();
    try {
      await lockConnection`BEGIN`;
      await lockConnection`LOCK TABLE ONLY audit_entries IN ACCESS SHARE MODE`;
      const startedAt = Date.now();
      await expect(expireAuditPartitions(sql, 30, 100)).rejects.toMatchObject({ code: "55P03" });
      expect(Date.now() - startedAt).toBeLessThan(1500);
      expect(await db.sql`SELECT id FROM audit_entries WHERE action = 'audit.expire'`).toHaveLength(0);
      await recordChange(sql, { channel: "system", action: "test.audit.write" });
      expect(await db.sql`SELECT action FROM audit_entries WHERE action = 'test.audit.write'`).toEqual([
        { action: "test.audit.write" },
      ]);
    } finally {
      await lockConnection`ROLLBACK`.catch(() => undefined);
      lockConnection.release();
    }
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

it("limits Admin notices while logging each buffered audit failure", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const notify = vi.fn(async () => {});
  const writer = createAuthAudit({
    resolveSql: async () => { throw new Error("database unavailable"); },
    close: async () => {},
  }, notify);
  try {
    writer.refusal("auth.sign_in.password", "first");
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
    writer.refusal("auth.sign_in.password", "second");
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    expect(notify).toHaveBeenCalledOnce();
    clock.mockReturnValue(601000);
    writer.refusal("auth.sign_in.password", "third");
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(3));
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    await writer.close();
    clock.mockRestore();
    log.mockRestore();
  }
});

it("audits agent role assignments and category changes through the Admin routes", async () => {
  const { agentRolesTestApp } = await import("./helpers/agent_roles_test_app.js");
  const { app, sql, adminId, principalId, close } = await agentRolesTestApp();
  try {
    const role = await app.inject({ method: "POST", url: "/api/admin/roles", payload: { name: "Agent role", entries: [] } });
    expect(role.statusCode, role.body).toBe(200);
    const assignment = await app.inject({ method: "PUT", url: "/api/admin/role-assignments",
      payload: { principalKind: "agent_profile", principalId, roleIds: [role.json().id] } });
    expect(assignment.statusCode, assignment.body).toBe(200);
    const category = await app.inject({ method: "POST", url: "/api/admin/agent-categories",
      payload: { action: "save", name: "Private", parentId: null } });
    expect(category.statusCode, category.body).toBe(200);
    expect(await sql`SELECT action,user_id,item_kind,item_id FROM audit_entries
      WHERE action IN ('agent_category.create','role.assign') ORDER BY action`).toEqual([
      { action: "agent_category.create", user_id: adminId, item_kind: "agent_category", item_id: category.json().id },
      { action: "role.assign", user_id: adminId, item_kind: "agent_profile", item_id: principalId },
    ]);
  } finally {
    await close();
  }
});
