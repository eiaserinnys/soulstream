import { randomUUID } from "node:crypto";
import { browserCardCallerInfo, queuedCardCallerInfo } from "../src/cards/card_caller_language.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import type { RepositorySql, SqlClient } from "../src/cards/control_plane/card_types.js";
import { appendFolderOperation } from "../src/folders/folder_operation_store.js";
import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import { createAgentOwnerAccessChange } from "../src/admin/agent_owner_access_change.js";
import { resolveCardOwnerEmail } from "../src/cards/card_question_board.js";
import { registerSessionDelivery } from "../src/control_plane/repositories/session_delivery_relation_repository.js";
import { recordSteeringDeliveryInvoker, setSteeringExecutionTurn } from "../src/session/steering_delivery_invoker.js";
import { applyEventSessionEffect } from "../src/node/event_session_effect_applier.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerAgentOwnersRoutes } from "../src/admin/agent_owners_routes.js";
import { resolveAgentEffectivePermission, sessionToolOwner } from "../src/session/agent_effective_permission.js";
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
    const give = (owner = admin!.id) => app.inject({method:"POST",url:path+"/hand-over",payload:{id:"pas",kind:"persistent_session",owner_user_id:owner}});
    await sql`UPDATE sessions SET status='running' WHERE session_id='pas'`;
    expect((await give()).statusCode).toBe(409);
    await sql`UPDATE sessions SET status='completed' WHERE session_id='pas'`;
    email = creator!.email;
    expect((await give()).statusCode).toBe(403);
    email = admin!.email;
    expect((await give(creator!.id)).statusCode).toBe(422);
    await sql`INSERT INTO role_entries(role_id,resource_kind,agent_profile_id,level)
      VALUES (${role!.id},'agent_profile','team','use')`;
    await sql`DELETE FROM role_entries WHERE role_id=${role!.id} AND resource_kind='folder'`;
    expect((await give(creator!.id)).statusCode).toBe(422);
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

it("keeps original card callers when a different user controls the team PAS", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [original, later] = await sql<{id:string; email:string}[]>`
      INSERT INTO users(email) VALUES ('original@example.test'),('later@example.test') RETURNING id,email`;
    await sql`INSERT INTO folders(id,name) VALUES ('A','A')`;
    const [profile] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('agent','Agent',${original!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO sessions(session_id,pas_kind,agent_id,caller_session_id,agent_owner_user_id,metadata,node_id,execution_registration_id)
      VALUES ('team','team','agent',NULL,NULL,'[]','worker','reg'),
        ('child',NULL,'agent','team',NULL,'[]',NULL,NULL),
        ('personal','extra','agent','team',${original!.id},'[{"type":"persistent_session","value":{"enabled":true}}]',NULL,NULL)`;
    await sql`INSERT INTO steering_launch_invokers VALUES ('session','child',ARRAY[${original!.id}::uuid],'{}')`;
    const steer = async (userId: string) => {
      const deliveryId = randomUUID();
      await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
        VALUES (${deliveryId},'team',${deliveryId},'human_live_steer','user_message','x')`;
      await recordSteeringDeliveryInvoker(sql, deliveryId, { actorUserId: userId }, true);
      expect(await setSteeringExecutionTurn(sql, {
        sessionId: "team", nodeId: "worker", registrationId: "reg", turnId: deliveryId, deliveryIds: [deliveryId],
      })).toBe(true);
    };
    const create = async (cardId: string, sessionId: string) => {
      await sql`INSERT INTO cards(id,folder_id,position_key,title,request)
        VALUES (${cardId},'A',${cardId},${cardId},'request')`;
      await appendFolderOperation(sql as unknown as RepositorySql, {
        id: randomUUID(), folderId: "A", targetKind: "card", targetId: cardId,
        operationType: "create_card", actorKind: "agent", actorSessionId: sessionId,
        actorEventId: null, payload: {},
      });
    };
    await create("unattributed", "team");
    await steer(original!.id);
    await create("direct", "team");
    await create("child-card", "child");
    await create("personal-card", "personal");
    await steer(later!.id);

    const repository = new CardDispatchRepository(async () => sql as unknown as SqlClient);
    const resolveSessionOwner = async (id: string) => sessionToolOwner(await resolveAgentEffectivePermission(sql, id), false);
    const ownerEmail = (cardId: string) => resolveCardOwnerEmail(cardId, {
      cardCreatorActor: id => repository.cardCreatorActor(id),
      findUserByEmail: async () => null,
      resolveSessionOwner,
    });
    expect((await resolveSessionOwner("team"))?.ownerEmail).toBe(later!.email);
    expect(await ownerEmail("unattributed")).toBeNull();
    const launch = { ownerEmail, resolveAccountLanguage: async (email: string) => email === original!.email ? "ko" as const : "en" as const };
    for (const id of ["direct", "child-card", "personal-card"]) {
      expect(await ownerEmail(id)).toBe(original!.email);
      expect(await queuedCardCallerInfo(id, launch)).toEqual({ source: "system", email: original!.email, language: "ko" });
      expect(await browserCardCallerInfo(id, null, launch)).toEqual({ source: "browser", language: "ko" });
    }
  } finally { await db.cleanup(); }
});

it("selects only the team turn invoked by the departing user", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [user] = await sql<{id:string}[]>`INSERT INTO users(email)
      VALUES ('departing@example.test') RETURNING id`;
    await sql`INSERT INTO sessions(session_id,pas_kind,status,node_id,execution_registration_id,created_by_user_id)
      VALUES ('steered','team','running','worker','reg',${user!.id}),
        ('unsteered','team','running','worker','reg',${user!.id})`;
    await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
      VALUES ('steer','steered','steer','human_live_steer','user_message','x')`;
    await recordSteeringDeliveryInvoker(sql, "steer", { actorUserId: user!.id }, true);
    expect(await setSteeringExecutionTurn(sql, {
      sessionId: "steered", nodeId: "worker", registrationId: "reg", turnId: "turn", deliveryIds: ["steer"],
    })).toBe(true);
    const access = createAgentOwnerAccessChange({} as Parameters<typeof createAgentOwnerAccessChange>[0]);
    const snapshot = await access.snapshot(sql as unknown as LivePostgresSql, user!.id, true);
    expect(snapshot.sessions.map(session => session.id)).toEqual(["steered"]);
  } finally { await db.cleanup(); }
});

it("accepts delivery from a team-launched child to its parent after creator deactivation", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [creator] = await sql<{id:string}[]>`INSERT INTO users(email,disabled)
      VALUES ('departed@example.test',true) RETURNING id`;
    await sql`INSERT INTO sessions(session_id,pas_kind,created_by_user_id,caller_session_id)
      VALUES ('team','team',${creator!.id},NULL),('child',NULL,${creator!.id},'team'),
        ('unrelated',NULL,${creator!.id},NULL)`;
    const send = (sender: string, target: string) => {
      const id = sender + "-" + target;
      const source = "user_message";
      return registerSessionDelivery(sql, {
        ...buildCanonicalDeliveryPayload({
          text: "child report", user: "agent", callerInfo: { source: "agent", caller_session_id: sender },
          source, relationKey: id, completionId: id,
        }),
        source, intent: "human_live_steer", deliveryId: id, targetSessionId: target, relationKey: id,
      });
    };
    await expect(send("child", "team")).resolves.toMatchObject({ inserted: true });
    await expect(send("child", "unrelated")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
    await expect(send("unrelated", "team")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
  } finally { await db.cleanup(); }
});
