import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerAgentOwnersRoutes } from "../src/admin/agent_owners_routes.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
it("preserves both names and demotes only the transferred main PAS", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const app = Fastify();
  try {
    const [admin, creator] = await sql<{id:string,email:string}[]>`INSERT INTO users(email,is_admin)
      VALUES ('admin@example.test',true),('creator@example.test',false) RETURNING id,email`;
    await sql<{principal_id:string}[]>`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('team','Team',${admin!.id}) RETURNING principal_id`;
    await sql`INSERT INTO folders(id,name) VALUES ('A','A'),('B','B')`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,agent_owner_user_id,metadata,status,folder_id)
      VALUES ('pas','team',${creator!.id},${creator!.id},'[{"type":"persistent_session","value":{"enabled":true}}]','completed','A')`;
    await sql`UPDATE users SET disabled=true WHERE id=${creator!.id}`;
    await sql`UPDATE sessions SET pas_kind='main',display_name='Former PAS' WHERE session_id='pas'`;
    await sql`INSERT INTO sessions(session_id,agent_owner_user_id,pas_kind,display_name)
      VALUES ('own',${admin!.id},'main','Own PAS')`;
    registerAgentOwnersRoutes(app, {roleSql:async()=>sql as unknown as LivePostgresSql, currentEmail:()=>admin!.email,isAdminEmail:async()=>true});
    const give = () => app.inject({method:"POST",url:"/api/admin/agent-owners/hand-over",payload:{id:"pas",kind:"persistent_session",owner_user_id:admin!.id}});
    await sql`CREATE FUNCTION clash() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE unique_violation; END $$`;
    await sql`CREATE TRIGGER clash AFTER UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION clash()`;
    expect((await give()).statusCode).toBe(409);
    expect(await sql`SELECT pas_kind FROM sessions WHERE session_id='pas' AND agent_owner_user_id=${creator!.id}`).toEqual([{pas_kind:"main"}]);
    await sql`DROP TRIGGER clash ON sessions`;
    expect((await Promise.all([give(), give()])).map(r=>r.statusCode).sort()).toEqual([204,409]);
    expect(await sql`SELECT display_name,pas_kind FROM sessions WHERE agent_owner_user_id=${admin!.id} ORDER BY session_id`)
      .toEqual([{display_name:"Own PAS",pas_kind:"main"},{display_name:"Former PAS",pas_kind:"extra"}]);
  } finally { await app.close(); await db.cleanup(); }
}, 60000);
