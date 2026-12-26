import { applyEventSessionEffect } from "../src/node/event_session_effect_applier.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerAgentOwnersRoutes } from "../src/admin/agent_owners_routes.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { boardAuditActor } from "../src/audit/board_audit_actor.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("converts a PAS, drops launch identity, limits senders and returns it to a person", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const app = Fastify();
  try {
    const [admin, creator] = await sql<{id:string,email:string}[]>`INSERT INTO users(email,is_admin)
      VALUES ('admin@example.test',true),('creator@example.test',false) RETURNING id,email`;
    const [profile] = await sql<{principal_id:string}[]>`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('team','Team',${admin!.id}) RETURNING principal_id`;
    await sql`INSERT INTO folders(id,name) VALUES ('A','A'),('B','B')`;
    const [role] = await sql<{id:string}[]>`INSERT INTO roles(name) VALUES ('One folder') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','A','edit')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${creator!.id})`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,agent_owner_user_id,metadata,status,folder_id)
      VALUES ('pas','team',${creator!.id},${creator!.id},'[{"type":"persistent_session","value":{"enabled":true}}]','completed','A')`;
    let email = creator!.email;
    registerAgentOwnersRoutes(app, {roleSql:async()=>sql as unknown as LivePostgresSql, currentEmail:()=>email,isAdminEmail:async e=>e===admin!.email});
    const path = "/api/admin/agent-owners";
    const make = (headers = {}) => app.inject({method:"POST",url:path+"/make-team",payload:{id:"pas"},headers});
    expect((await make()).statusCode).toBe(403);
    email = admin!.email;
    expect((await make({"x-soulstream-agent-session-id":"pas"})).statusCode).toBe(403);
    await sql`UPDATE sessions SET pas_kind='main' WHERE session_id='pas'`;
    expect((await make()).statusCode).toBe(409);
    await sql`UPDATE sessions SET pas_kind=NULL,status='running' WHERE session_id='pas'`;
    expect((await make()).statusCode).toBe(409);
    await sql`UPDATE sessions SET status='completed',metadata='[]' WHERE session_id='pas'`;
    expect((await make()).statusCode).toBe(409);
    await sql`UPDATE sessions SET metadata='[{"type":"persistent_session","value":{"enabled":true}},{"type":"settings","value":{"key":123}}]' WHERE session_id='pas'`;
    await sql`WITH h AS (INSERT INTO handovers(user_id,atom_state) VALUES (${creator!.id},'not_connected') RETURNING id)
      INSERT INTO handover_items(handover_id,kind,item_id,title) SELECT id,'persistent_session','pas','PAS' FROM h`;
    expect((await make()).statusCode).toBe(409);
    await sql`UPDATE handover_items SET decision='kept',decided_at=now() WHERE item_id='pas'`;
    await sql`UPDATE handovers SET ended_at=now()`;
    await sql`INSERT INTO events(session_id,id,event_type,payload) VALUES ('pas',1,'user_message','{"text":"hello"}')`;
    const snapshot = () => sql`SELECT session_id,folder_id,metadata,(SELECT payload FROM events WHERE session_id='pas') AS message FROM sessions WHERE session_id='pas'`;
    const before = await snapshot();
    expect((await make()).statusCode).toBe(204);
    expect(await snapshot()).toEqual(before);
    expect((await app.inject(path)).json().agents).toEqual([]);
    const permission = () => resolveAgentEffectivePermission(sql,"pas");
    expect((await permission()).explain("A").level).toBe("none");
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'agent_profile',${profile!.principal_id})`;
    expect((await permission()).explain("A").level).toBe("edit");
    expect((await permission()).explain("B").level).toBe("none");
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    expect((await permission()).access.restricted).toBe(false);
    const steered = await resolveAgentEffectivePermission(sql,"pas",undefined,[{kind:"user",userId:creator!.id}]);
    expect(steered.explain("B").level).toBe("none");
    expect(steered.ownerEmail).toBe(creator!.email);
    const mixed = await resolveAgentEffectivePermission(sql,"pas",undefined,[{kind:"user",userId:creator!.id},{kind:"user",userId:admin!.id}]);
    expect(mixed.ownerEmail).toBeNull();
    const audit = (actorSessionId:string) => boardAuditActor(sql as unknown as Parameters<typeof boardAuditActor>[0],{actorKind:"agent",actorSessionId});
    expect((await audit("pas")).userId).toBeUndefined();
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,caller_session_id) VALUES ('child','team',${creator!.id},'pas')`;
    await sql`INSERT INTO steering_launch_invokers VALUES ('session','child',ARRAY[${creator!.id}::uuid],'{}')`;
    expect((await resolveAgentEffectivePermission(sql,"child")).explain("B").level).toBe("none");
    const give = () => app.inject({method:"POST",url:path+"/hand-over",payload:{id:"pas",kind:"persistent_session",owner_user_id:admin!.id}});
    await sql`UPDATE sessions SET status='running' WHERE session_id='pas'`;
    expect((await give()).statusCode).toBe(409);
    await sql`UPDATE sessions SET status='completed' WHERE session_id='pas'`;
    email = creator!.email;
    expect((await give()).statusCode).toBe(403);
    email = admin!.email;
    expect((await give()).statusCode).toBe(204);
    expect(await snapshot()).toEqual(before);
    expect((await permission()).ownerEmail).toBe(admin!.email);
    expect((await audit("pas")).userId).toBe(admin!.id);
    expect((await audit("child")).userId).toBe(admin!.id);
    expect(await sql`SELECT pas_kind,folder_id FROM sessions WHERE session_id='pas'`).toMatchObject([{pas_kind:"extra",folder_id:"A"}]);
    expect(await sql`SELECT action FROM audit_entries WHERE item_id='pas'`).toHaveLength(2);
  } finally { await app.close(); await db.cleanup(); }
});

it("retains team ownership across persistence changes with an inactive creator", async () => {
  const db = await openIsolatedPostgres();
  const {sql} = db;
  try {
    const [creator, admin] = await sql<{id:string}[]>`INSERT INTO users(email,disabled)
      VALUES ('inactive@example.test',true),('person@example.test',false) RETURNING id`;
    await sql`INSERT INTO sessions(session_id,pas_kind,created_by_user_id,metadata)
      VALUES ('team','team',${creator!.id},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
    for (const [enabled,person] of [[true,admin!.id],[false,null],[true,null],[true,creator!.id]] as const) {
      const result = await applyEventSessionEffect(sql as unknown as Parameters<typeof applyEventSessionEffect>[0], {
        nodeId:"node",warn:()=>{},envelope:{session_id:"team"},eventId:1,
        effect:{kind:"append_metadata",entry:{type:"persistent_session",value:{enabled}},
          replace_existing_type:"persistent_session",updated_at:new Date().toISOString(),...(person && {owner_user_id:person})},
      } as unknown as Parameters<typeof applyEventSessionEffect>[1]);
      expect(result.applied).toBe(true);
      expect(await sql`SELECT pas_kind,agent_owner_user_id,metadata FROM sessions WHERE session_id='team'`)
        .toMatchObject([{pas_kind:"team",agent_owner_user_id:null,metadata:[{type:"persistent_session",value:{enabled}}]}]);
    }
  } finally { await db.cleanup(); }
});
