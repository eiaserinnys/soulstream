import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditCsvRowLimit, registerAuditRoutes } from "../src/audit/audit_routes.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

const member = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const admin = "10000000-0000-4000-8000-000000000003";

describe("audit entries", () => {
  const app = Fastify();
  let db: IsolatedPostgres;
  beforeAll(async () => {
    db = await openIsolatedPostgres();
    app.addHook("preHandler", async (request, reply) => {
      if (request.headers["x-fixture-denied"]) return reply.code(403).send();
    });
    registerAuditRoutes(app, {
      sql: db.sql,
      resolvePerson: async request => {
        const actor = request.headers["x-fixture-person"];
        return typeof actor === "string" ? { id: actor, isAdmin: actor === admin } : null;
      },
    });
    await db.sql`SELECT ensure_audit_entries_partition(now())`;
    await db.sql`
      INSERT INTO audit_entries (entry_type, action, result, channel, user_id, agent_owner_user_id, agent_profile_id, actor_label, reported_by, subject_user_id)
      VALUES ('change', 'fixture.member', 'allowed', 'web', ${member}, NULL, NULL, NULL, NULL, NULL),
        ('change', 'fixture.owned', 'allowed', 'mcp', ${other}, ${member}, 'owned-agent', NULL, NULL, ${admin}),
        ('change', 'fixture.other', 'allowed', 'haniel', ${other}, NULL, NULL, 'Haniel operator', '{"agent":"reporter"}'::jsonb, NULL),
        ('read', 'fixture.read', 'allowed', 'web', ${member}, NULL, NULL, NULL, NULL, NULL),
        ('search', 'fixture.search', 'allowed', 'web', ${member}, NULL, NULL, NULL, NULL, NULL)
    `;
  }, 120000);
  afterAll(async () => { await app.close(); await db?.cleanup(); }, 30000);

  const get = (person: string, suffix = "") => app.inject({
    url: "/api/audit/entries" + suffix, headers: { "x-fixture-person": person },
  });

  it("applies caller scope in addition to the requested person filter", async () => {
    const actions = async (person: string, suffix?: string) => {
      const response = await get(person, suffix);
      expect(response.statusCode, response.body).toBe(200);
      return response.json().entries.map((row: { action: string }) => row.action);
    };
    expect(await actions(member)).toEqual(["fixture.owned", "fixture.member"]);
    expect(await actions(member, "?user_id=" + other)).toEqual(["fixture.owned"]);
    expect(await actions(admin)).toEqual(["fixture.other", "fixture.owned", "fixture.member"]);
    expect(await actions(admin, "?own=true")).toEqual([]);
    const haniel = (await get(admin, "?channel=haniel")).json().entries;
    expect(haniel).toHaveLength(1);
    expect(haniel[0]).toMatchObject({ actor_label: "Haniel operator", reported_by: { agent: "reporter" } });
    const first = (await get(admin, "?limit=1")).json();
    expect(first.entries[0].action).toBe("fixture.other");
    expect(await actions(admin, "?before=" + first.next_before)).toEqual(["fixture.owned", "fixture.member"]);
  });

  it("allows explicit reads and searches, exports the same filtered rows, and logs each call", async () => {
    const count = async () => (await db.sql`
      SELECT action, result, entry_type FROM audit_entries WHERE action IN ('audit.read', 'audit.export') ORDER BY id
    `);
    const initial = (await count()).length;
    const read = await get(member, "?entry_type=read&action=fixture.read");
    expect(read.json().entries[0].action).toBe("fixture.read");
    const search = await get(member, "?entry_type=search");
    expect(search.json().entries[0].action).toBe("fixture.search");
    const filter = "?user_id=" + other;
    const json = (await get(member, filter)).json();
    const csv = await get(member, ".csv" + filter);
    expect(json.entries[0].subject_user_id).toBe(admin);
    expect(csv.body.split("\r\n")[0]).toMatch(/,subject_user_id$/);
    expect(csv.body).toContain(`,"${admin}"\r\n`);
    expect(csv.body.split("\r\n")[0]).not.toContain("item_link");
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body.trim().split("\r\n").slice(1).map(line => line.split(",")[0])).toEqual(
      json.entries.map((row: { id: string }) => JSON.stringify(row.id)),
    );
    expect((await app.inject({ url: "/api/audit/entries" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/audit/entries.csv", headers: { "x-fixture-denied": "true" } })).statusCode).toBe(403);
    expect((await get(member, "?channel=invalid")).statusCode).toBe(400);
    expect((await count()).slice(initial)).toEqual([
      { action: "audit.read", result: "allowed", entry_type: "read" },
      { action: "audit.read", result: "allowed", entry_type: "read" },
      { action: "audit.read", result: "allowed", entry_type: "read" },
      { action: "audit.export", result: "allowed", entry_type: "read" },
      { action: "audit.read", result: "refused", entry_type: "refused" },
      { action: "audit.export", result: "refused", entry_type: "refused" },
      { action: "audit.read", result: "failed", entry_type: "read" },
    ]);
  });
  it("collapses internal team check outcomes in the asker's JSON and CSV", async () => {
    await db.sql`
      INSERT INTO audit_entries (entry_type, action, result, channel, user_id, reason)
      SELECT 'change', 'team.check', 'allowed', 'web', ${member}, reason
      FROM unnest(ARRAY['found', 'not_found', 'unavailable', 'limited']) AS outcomes(reason)
    `;
    const reasons = async (person: string) => {
      const response = await get(person, "?action=team.check");
      expect(response.statusCode).toBe(200);
      return response.json().entries.map((row: { reason: string | null }) => row.reason);
    };
    expect(await reasons(member)).toEqual(["limited", null, null, null]);
    expect(await reasons(admin)).toEqual(["limited", "unavailable", "not_found", "found"]);
    const csv = await get(member, ".csv?action=team.check");
    expect(csv.statusCode).toBe(200);
    expect(csv.body.trimEnd().split("\r\n")).toHaveLength(5);
    expect(csv.body).toContain('"limited"');
    expect(csv.body).not.toMatch(/found|unavailable/);
  });

  it("exports the row limit and asks for narrower filters above it", async () => {
    await db.sql`
      INSERT INTO audit_entries (entry_type, action, result, channel, user_id)
      SELECT 'change', 'fixture.bulk', 'allowed', 'web', ${member}
      FROM generate_series(1, ${auditCsvRowLimit}::int)
    `;
    const atLimit = await get(member, ".csv?action=fixture.bulk");
    expect(atLimit.statusCode).toBe(200);
    expect(atLimit.body.trimEnd().split("\r\n")).toHaveLength(auditCsvRowLimit + 1);
    const tooMany = await get(member, ".csv");
    expect(tooMany.statusCode).toBe(422);
    expect(tooMany.headers["content-disposition"]).toBeUndefined();
    expect(tooMany.json()).toMatchObject({ code: "audit_export_limit", limit: auditCsvRowLimit });
  });
});
