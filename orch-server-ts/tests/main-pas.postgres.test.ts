import { saveInventory } from "../src/admin/handover.js";
import { MainPas } from "../src/session/main_pas.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerAgentOwnersRoutes } from "../src/admin/agent_owners_routes.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
it.each([
  ["direct", true],
  ["direct", false],
  ["decide", true],
  ["decide", false],
] as const)(
  "transfers by %s with existing main %s",
  async (route, hasMain) => {
    const db = await openIsolatedPostgres();
    const { sql } = db;
    const app = Fastify();
    try {
      const [admin, creator] = await sql<{ id: string; email: string }[]>`INSERT INTO users(email,is_admin)
      VALUES ('admin@example.test',true),('creator@example.test',false) RETURNING id,email`;
      await sql<{ principal_id: string }[]>`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('team','Team',${admin!.id}) RETURNING principal_id`;
      await sql`INSERT INTO folders(id,name) VALUES ('A','A'),('B','B')`;
      await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,agent_owner_user_id,metadata,status,folder_id)
      VALUES ('pas','team',${creator!.id},${creator!.id},'[{"type":"persistent_session","value":{"enabled":true}}]','completed','A')`;
      await sql`UPDATE users SET disabled=true WHERE id=${creator!.id}`;
      await sql`UPDATE sessions SET pas_kind='main',display_name='Former PAS' WHERE session_id='pas'`;
      if (hasMain)
        await sql`INSERT INTO sessions(session_id,agent_owner_user_id,pas_kind,display_name)
      VALUES ('own',${admin!.id},'main','Own PAS')`;
      registerAgentOwnersRoutes(app, {
        roleSql: async () => sql as unknown as LivePostgresSql,
        currentEmail: () => admin!.email,
        isAdminEmail: async () => true,
      });
      const [other] = await sql`INSERT INTO users(email) VALUES ('other@test') RETURNING id`;
      const collect = await app.inject({ method: "POST", url: "/api/admin/handovers", payload: { user_id: other!.id } });
      expect(collect.statusCode).toBe(409);
      expect(collect.body).toBe("");
      const agents = (await app.inject({ url: "/api/admin/agent-owners" })).json().agents;
      expect(agents).toContainEqual(expect.objectContaining({ id: "pas", name: "Former PAS" }));
      if (route === "decide") {
        await sql`INSERT INTO handovers(user_id,started_by,atom_state) VALUES (${creator!.id},${admin!.id},'not_connected')`;
        await saveInventory(sql as unknown as LivePostgresSql, creator!.id);
      }
      const item = (await app.inject({ url: "/api/admin/handovers" })).json().items[0];
      if (route === "decide") expect(item.title).toBe("Former PAS");
      const give = (owner = admin!.id) =>
        app.inject({
          method: "POST",
          url: route === "direct" ? "/api/admin/agent-owners/hand-over" : "/api/admin/handovers/decide",
          payload:
            route === "direct"
              ? { id: "pas", kind: "persistent_session", owner_user_id: owner }
              : { item_id: item.id, revision: item.revision, decision: "given", owner_user_id: owner },
        });
      expect((await give(other!.id)).statusCode).toBe(422);
      await sql`CREATE FUNCTION clash() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE unique_violation; END $$`;
      await sql`CREATE TRIGGER clash AFTER UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION clash()`;
      const conflict = await give();
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().detail).toMatch(/Refresh/);
      expect(await sql`SELECT id FROM handover_items WHERE decision IS NOT NULL`).toHaveLength(0);
      expect(
        await sql`SELECT pas_kind FROM sessions WHERE session_id='pas' AND agent_owner_user_id=${creator!.id}`,
      ).toEqual([{ pas_kind: "main" }]);
      await sql`DROP TRIGGER clash ON sessions`;
      expect((await Promise.all([give(), give()])).map((r) => r.statusCode).sort()).toEqual([204, 409]);
      expect(await sql`SELECT decision,given_to_user_id FROM handover_items WHERE item_id='pas'`).toEqual([
        { decision: "given", given_to_user_id: admin!.id },
      ]);
      await sql`UPDATE users SET display_name='Changed' WHERE id IN (${creator!.id},${admin!.id})`;
      const main = new MainPas({
        sql: sql as unknown as LivePostgresSql,
        broadcastRename: async () => {},
        language: "en",
      } as never);
      await main.syncName(creator!.id);
      await main.syncName(admin!.id);
      expect(await main.find(admin!.id)).toBe(hasMain ? "own" : null);
      expect(
        await sql`SELECT display_name,pas_kind FROM sessions WHERE agent_owner_user_id=${admin!.id} ORDER BY session_id`,
      ).toEqual([
        ...(hasMain ? [{ display_name: "Changed's PAS", pas_kind: "main" }] : []),
        { display_name: "Former PAS", pas_kind: "extra" },
      ]);
    } finally {
      await app.close();
      await db.cleanup();
    }
  },
  60000,
);

it("waits for a home move and refuses late registration after the move commits", async () => {
  const db = await openIsolatedPostgres({ max: 3 });
  const { sql } = db;
  try {
    const [person] = await sql<{id:string}[]>`INSERT INTO users(email) VALUES ('person@test') RETURNING id`;
    const user = person!.id;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('old','Old','home',${user})`;
    await sql`INSERT INTO sessions(session_id,folder_id,agent_owner_user_id,metadata)
      VALUES ('pending','old',${user},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
    const main = new MainPas({ sql } as unknown as ConstructorParameters<typeof MainPas>[0]);
    let registration: Promise<unknown> | undefined;
    await sql.begin(async tx => {
      const [lock] = await tx`SELECT pg_backend_pid() AS pid FROM folders WHERE id='old' FOR UPDATE`;
      registration = main.register("pending", user, "old").catch(error => error);
      await expect.poll(async () => (await sql`SELECT 1 FROM pg_stat_activity
        WHERE ${lock!.pid} = ANY(pg_blocking_pids(pid))`).length).toBeGreaterThan(0);
      await tx`UPDATE folders SET kind='normal',home_user_id=NULL WHERE id='old'`;
    });
    expect(await registration).toMatchObject({ extra: { reason: "registration_failed" } });
    expect(await main.find(user)).toBeNull();
  } finally { await db.cleanup(); }
});
