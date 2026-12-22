import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { registerAgentOwnersRoutes } from "../src/admin/agent_owners_routes.js";
import { registerAuditRoutes } from "../src/audit/audit_routes.js";
import { recordChange } from "../src/audit/audit_writer.js";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { createLiveAgentProfileRepository } from "../src/runtime/live_agent_profile_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

const admin = "10000000-0000-4000-8000-000000000001";
const disabled = "10000000-0000-4000-8000-000000000002";
const recipient = "10000000-0000-4000-8000-000000000003";
const pas = "10000000-0000-4000-8000-000000000004";
const path = "/api/admin/agent-owners";
const profile = "/api/agent-profiles/lifecycle";

describe("agent owners", () => {
  const app = Fastify();
  let db: IsolatedPostgres;

  beforeAll(async () => {
    db = await openIsolatedPostgres();
    await db.sql`
      INSERT INTO users (id, email, display_name, disabled, is_admin)
      VALUES (${admin}, 'admin@example.test', 'Admin', FALSE, TRUE),
        (${disabled}, 'disabled@example.test', 'Former owner', TRUE, FALSE),
        (${recipient}, 'recipient@example.test', 'New owner', FALSE, FALSE)
    `;
    await recordChange(db.sql as unknown as LivePostgresSql, {
      action: "user.disable", channel: "web", userId: admin, subjectUserId: disabled,
    });
    await db.sql`
      INSERT INTO agent_profiles (agent_id, name, owner_user_id)
      VALUES ('orphan', 'Orphan profile', ${disabled}),
        ('owned', 'Owned profile', ${admin}), ('unassigned', 'Unassigned profile', NULL)
    `;
    const markers = [{ type: "persistent_session", value: { enabled: true } }];
    await db.sql`
      INSERT INTO sessions (session_id, display_name, metadata, agent_id, agent_owner_user_id)
      VALUES (${pas}, 'Orphan PAS', ${db.sql.json(markers)}, 'orphan', ${disabled}),
        ('regular-session', 'Regular session', '[]'::jsonb, 'orphan', ${disabled}),
        ('owned-pas', 'Owned PAS', ${db.sql.json(markers)}, 'owned', ${admin}),
        ('former-pas', 'Former PAS', ${db.sql.json([...markers, { type: "persistent_session", value: { enabled: false } }])}, 'orphan', ${disabled})
    `;
    const sql = db.sql as unknown as LivePostgresSql;
    registerAgentOwnersRoutes(app, {
      roleSql: async () => sql,
      currentEmail: request => request.headers["x-fixture-member"] ? "recipient@example.test" : "admin@example.test",
      isAdminEmail: email => email === "admin@example.test",
    });
    const portraits = createFakeAgentPortraits();
    registerAgentProfileRoutes(app, {
      repository: createLiveAgentProfileRepository({ resolveSql: async () => sql, close: async () => {} }, portraits),
      bundleRepository: { list: async () => [], get: async () => null, put: async () => { throw new Error("unused"); }, delete: async () => false },
      portraits,
      resolveActorId: async request => request.headers["x-fixture-member"] ? recipient : admin,
    });
    registerAuditRoutes(app, { sql: db.sql, resolvePerson: async () => ({ id: admin, isAdmin: true }) });
  }, 120000);

  afterAll(async () => { await app.close(); await db?.cleanup(); }, 30000);

  it("lists orphaned profiles and personal PAS with former owner details", async () => {
    const response = await app.inject({ url: path });
    expect(response.statusCode, response.body).toBe(200);
    const { agents, users } = response.json();
    expect(agents.map((row: { id: string }) => row.id)).toEqual([pas, "orphan", "unassigned"]);
    expect(agents[0]).toMatchObject({
      name: "Orphan PAS", owner_user_id: disabled, owner_display_name: "Former owner",
      owner_disabled_at: expect.any(String),
    });
    expect(users.map((row: { id: string }) => row.id)).toEqual([admin, recipient]);
  });

  it("allows only Admins and requires an enabled recipient and a current profile version", async () => {
    const payload = { id: "orphan", kind: "profile", expected_version: 1, owner_user_id: recipient };
    const headers = { "x-fixture-member": "true" };
    const post = (body = payload) => app.inject({ method: "POST", url: path + "/hand-over", payload: body });
    expect((await app.inject({ url: path, headers })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: path + "/hand-over", headers, payload })).statusCode).toBe(403);
    expect((await post({ ...payload, owner_user_id: disabled })).statusCode).toBe(422);
    expect((await post({ ...payload, expected_version: 2 })).statusCode).toBe(409);

    const change = await post();
    expect(change.statusCode, change.body).toBe(204);
    expect((await post({ ...payload, expected_version: 2 })).statusCode).toBe(409);
    expect(await db.sql`SELECT owner_user_id, version FROM agent_profiles WHERE agent_id = 'orphan'`)
      .toEqual([{ owner_user_id: recipient, version: 2 }]);

    const sessionChange = await post({ ...payload, id: pas, kind: "persistent_session" });
    expect(sessionChange.statusCode, sessionChange.body).toBe(204);
    expect(await db.sql`SELECT agent_owner_user_id FROM sessions WHERE session_id = ${pas}`)
      .toEqual([{ agent_owner_user_id: recipient }]);
    expect(await db.sql`SELECT item_version FROM audit_entries WHERE action = 'agent_owner.hand_over' AND item_id = 'orphan'`).toEqual([{ item_version: 2 }]);
    const audit = await app.inject({ url: "/api/audit/entries?agent_profile_id=orphan" });
    expect(audit.json().entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "agent_owner.hand_over", agent_owner_user_id: recipient, item_id: "orphan" }),
      expect.objectContaining({ action: "agent_owner.hand_over", agent_owner_user_id: recipient, agent_session_id: pas }),
    ]));
  });

  it("owns new profiles as their creator, preserves the owner on edit, and logs the profile lifecycle", async () => {
    const created = await app.inject({ method: "PUT", url: profile, payload: { name: "Lifecycle", expected_version: null } });
    expect(created.statusCode, created.body).toBe(200);
    expect(created.json()).toMatchObject({ owner_user_id: admin, owner_display_name: "Admin" });
    const updated = await app.inject({
      method: "PUT", url: profile, headers: { "x-fixture-member": "true" },
      payload: { name: "Renamed", expected_version: 1, owner_user_id: recipient },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json()).toMatchObject({ owner_user_id: admin, owner_display_name: "Admin", version: 2 });
    expect((await app.inject({ url: profile })).json()).toMatchObject({ owner_user_id: admin, owner_display_name: "Admin" });
    expect((await app.inject({ method: "DELETE", url: profile, payload: { expected_version: 2 } })).statusCode).toBe(204);
    const audit = await app.inject({ url: "/api/audit/entries?agent_profile_id=lifecycle" });
    expect(audit.statusCode, audit.body).toBe(200);
    expect(audit.json().entries).toEqual([
      expect.objectContaining({ action: "agent_profile.delete", agent_owner_user_id: admin, user_id: admin }),
      expect.objectContaining({ action: "agent_profile.update", agent_owner_user_id: admin, user_id: recipient }),
      expect.objectContaining({ action: "agent_profile.create", agent_owner_user_id: admin, user_id: admin }),
    ]);
  });
});
