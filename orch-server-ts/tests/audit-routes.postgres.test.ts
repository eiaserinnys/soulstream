import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerAuditRoutes } from "../src/audit/audit_routes.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

const member = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const admin = "10000000-0000-4000-8000-000000000003";

describe("audit entries", () => {
  const app = Fastify();
  let db: IsolatedPostgres;
  beforeAll(async () => {
    db = await openIsolatedPostgres();
    registerAuditRoutes(app, {
      sql: db.sql,
      resolvePerson: async request => {
        const actor = request.headers["x-fixture-person"];
        return typeof actor === "string" ? { id: actor, isAdmin: actor === admin } : null;
      },
    });
    await db.sql`SELECT ensure_audit_entries_partition(now())`;
    await db.sql`
      INSERT INTO audit_entries (entry_type, action, result, channel, user_id, agent_owner_user_id, agent_profile_id, actor_label, reported_by)
      VALUES ('change', 'fixture.member', 'allowed', 'web', ${member}, NULL, NULL, NULL, NULL),
        ('change', 'fixture.owned', 'allowed', 'mcp', ${other}, ${member}, 'owned-agent', NULL, NULL),
        ('change', 'fixture.other', 'allowed', 'haniel', ${other}, NULL, NULL, 'Haniel operator', '{"agent":"reporter"}'::jsonb),
        ('read', 'fixture.read', 'allowed', 'web', ${member}, NULL, NULL, NULL, NULL),
        ('search', 'fixture.search', 'allowed', 'web', ${member}, NULL, NULL, NULL, NULL)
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
      SELECT action, result FROM audit_entries WHERE action IN ('audit.read', 'audit.export') ORDER BY id
    `);
    const initial = (await count()).length;
    const read = await get(member, "?entry_type=read&action=fixture.read");
    expect(read.json().entries[0].action).toBe("fixture.read");
    const search = await get(member, "?entry_type=search");
    expect(search.json().entries[0].action).toBe("fixture.search");
    const filter = "?user_id=" + other;
    const json = (await get(member, filter)).json();
    const csv = await get(member, ".csv" + filter);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body.trim().split("\r\n").slice(1).map(line => line.split(",")[0])).toEqual(
      json.entries.map((row: { id: string }) => JSON.stringify(row.id)),
    );
    expect((await app.inject({ url: "/api/audit/entries" })).statusCode).toBe(401);
    expect((await get(member, "?channel=invalid")).statusCode).toBe(400);
    expect((await count()).slice(initial)).toEqual([
      { action: "audit.read", result: "allowed" },
      { action: "audit.read", result: "allowed" },
      { action: "audit.read", result: "allowed" },
      { action: "audit.export", result: "allowed" },
      { action: "audit.read", result: "refused" },
      { action: "audit.read", result: "failed" },
    ]);
  });
});
