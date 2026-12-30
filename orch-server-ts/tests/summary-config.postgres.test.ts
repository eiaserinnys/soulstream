import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerAdminSurfaces } from "../src/admin/admin_access.js";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { createLiveAgentProfileRepository } from "../src/runtime/live_agent_profile_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("requires manage and commits only valid summary changes alongside their audits", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const sql = db.sql as unknown as LivePostgresSql;
    const [admin, user] = await sql<{ id: string; email: string }[]>`
      INSERT INTO users(email,is_admin) VALUES ('summary-admin@example.test',true),('manager@example.test',false)
      RETURNING id,email`;
    const [role] = await sql<{ id: string }[]>`INSERT INTO roles(name) VALUES ('Summary managers') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${user!.id})`;
    let caller = admin!;
    registerAdminSurfaces(app, {
      currentEmail: () => caller.email, isAdminEmail: email => email === admin!.email, roleSql: async () => sql,
    });
    const portraits = createFakeAgentPortraits();
    registerAgentProfileRoutes(app, {
      repository: createLiveAgentProfileRepository({ resolveSql: async () => sql, close: async () => {} }, portraits),
      bundleRepository: { list: async () => [] } as never, portraits, resolveActorId: async () => caller.id,
    });
    const put = (payload: object, headers = {}) =>
      app.inject({ method: "PUT", url: "/api/agent-profiles/summary", payload, headers });
    const form = { ready: { type: "boolean" } };
    const enable = { summary_mode: true, summary_result_form: form };
    const settings = { env: { FIXTURE_TOKEN: "fake-value" }, allowed_tools: ["Read"] };
    expect((await put({
      expected_version: null, name: "Summary", allow_host_and_knowledge: true, ...settings,
    })).statusCode).toBe(200);
    expect((await put({ expected_version: 1, ...enable })).statusCode).toBe(400);
    expect((await put({ expected_version: 1, allow_host_and_knowledge: false })).statusCode).toBe(200);
    expect((await put({ expected_version: 2, summary_mode: true })).statusCode).toBe(400);
    expect((await put({ expected_version: 2, summary_mode: true, summary_result_form: {} })).statusCode).toBe(400);
    caller = user!;
    for (const level of ["view", "use", "edit", "manage"]) {
      await sql`DELETE FROM role_entries WHERE role_id = ${role!.id}`;
      await sql`INSERT INTO role_entries(role_id,resource_kind,agent_profile_id,level)
        VALUES (${role!.id}, 'agent_profile', 'summary', ${level})`;
      if (level === "manage") break;
      expect((await put({ expected_version: 2, ...enable })).statusCode).toBe(403);
    }
    expect((await put({ expected_version: 2, ...enable }, { "x-soulstream-agent-session-id": "agent" })).statusCode).toBe(403);
    expect((await put({ expected_version: 2, ...enable, name: "Other" })).statusCode).toBe(403);
    const enabled = await put({ expected_version: 2, ...enable });
    expect(enabled.statusCode, enabled.body).toBe(200);
    expect(enabled.json()).toEqual({ agent_id: "summary", ...enable, version: 3 });
    expect(await sql`SELECT env,allowed_tools FROM agent_profiles WHERE agent_id = 'summary'`).toEqual([settings]);
    caller = admin!;
    expect((await put({ expected_version: 3, allow_host_and_knowledge: true })).statusCode).toBe(400);
    const disabled = await put({ expected_version: 3, summary_mode: false });
    expect(disabled.statusCode).toBe(200);
    expect(disabled.json()).toMatchObject({ ...settings, summary_mode: false, version: 4 });
    expect((await put({ expected_version: 4, summary_mode: true })).statusCode).toBe(200);
    expect((await put({ expected_version: 5, summary_result_form: form })).statusCode).toBe(200);
    expect(await sql`SELECT item_version,user_id FROM audit_entries WHERE action='summary.config.update' ORDER BY item_version`)
      .toEqual([{ item_version: 3, user_id: user!.id }, { item_version: 4, user_id: admin!.id }, { item_version: 5, user_id: admin!.id }]);
    const edited = { count: { type: "number" } };
    caller = user!;
    expect((await put({ expected_version: 6, summary_result_form: edited })).statusCode).toBe(200);
    expect(await sql`SELECT item_version,user_id FROM audit_entries WHERE action='summary.config.update' AND item_version=7`)
      .toEqual([{ item_version: 7, user_id: user!.id }]);
    await sql`ALTER TABLE audit_entries ADD CONSTRAINT reject_new_summary_audit
      CHECK (action <> 'summary.config.update' OR item_version < 8)`;
    expect((await put({ expected_version: 7, summary_mode: false })).statusCode).toBe(500);
    expect(await sql`SELECT summary_mode,summary_result_form,version FROM agent_profiles WHERE agent_id='summary'`)
      .toEqual([{ summary_mode: true, summary_result_form: edited, version: 7 }]);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120_000);
