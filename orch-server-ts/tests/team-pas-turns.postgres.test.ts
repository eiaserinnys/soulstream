import { cardHandlers } from "../src/mcp/card_handlers.js";
import { recurringJobHandlers } from "../src/mcp/recurring_job_handlers.js";
import { persistentDefaultsHandlers } from "../src/mcp/persistent_defaults_handlers.js";
import { webhookHandlers } from "../src/mcp/webhook_handlers.js";
import { ownedAgentHandlers } from "../src/mcp/owned_agent_handlers.js";
import { ownerScope } from "../src/mcp/owner_access.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { expect, it, vi } from "vitest";
import { boardAuditActor } from "../src/audit/board_audit_actor.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import { SessionMutationRepository } from "../src/control_plane/repositories/session_mutation_repository.js";
import { resolveAgentEffectivePermission, sessionToolOwner } from "../src/session/agent_effective_permission.js";
import { isEligibleBoardSessionForFolder, readCardBoardSessions } from "../src/session/card_board_connections.js";
import { captureSteeringLaunchInvokers, recordSteeringDeliveryInvoker, setSteeringExecutionTurn } from "../src/session/steering_delivery_invoker.js";
import { authorizeWorkerAgentSteering } from "../src/session/worker_agent_steering.js";
import { createPagePostgresHarness } from "./page/page_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";

async function withTeam(run: (db: Awaited<ReturnType<typeof createPagePostgresHarness>>, member: string) => Promise<void>) {
  const db = await createPagePostgresHarness({currentSchema:true});
  const {sql} = db;
  try {
    const [member] = await sql<{id:string}[]>`INSERT INTO users(email) VALUES ('member@x.test') RETURNING id`;
    await sql`INSERT INTO users(email,is_admin) VALUES ('admin@x.test',true)`;
    const [admin] = await sql`SELECT id FROM users WHERE is_admin ORDER BY created_at,id LIMIT 1`;
    const [profile] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('team','Team',${admin!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO folders(id,name) VALUES ('A','A'),('B','B')`;
    await sql`INSERT INTO sessions(session_id,agent_id,node_id,created_by_user_id,pas_kind,metadata,status,folder_id,execution_registration_id)
      VALUES ('pas','team','worker',${admin!.id},'team','[{"type":"persistent_session","value":{"enabled":true}}]','running','A','reg'),
      ('target','team','worker',${admin!.id},NULL,'[]','running','B',NULL)`;
    await sql`INSERT INTO cards(id,folder_id,position_key,title,request,review_session_id,created_by_user_id)
      VALUES ('card','B','a0','t','r','pas',${admin!.id})`;
    await run(db,member!.id);
  } finally { await db.cleanup(); }
}

it("keeps supervision stable while the sender limits deferred delivery and card access", async () => {
  await withTeam(async ({sql,liveSql},member) => {
    const sessions = new SessionReadRepository(sql);
    const board = createFolderContentSqlAdapter(liveSql);
    const send = () => authorizeWorkerAgentSteering({sql,sessions},"worker","target",{source:"agent",caller_session_id:"pas"});
    expect([...await readCardBoardSessions(board,"card")]).toEqual(["pas"]);
    await sql`INSERT INTO session_deliveries (delivery_id,target_session_id,relation_key,intent,source,payload_hash)
      VALUES ('d','pas','d','human_live_steer','user_message','x')`;
    await recordSteeringDeliveryInvoker(sql,"d",{actorUserId:member},true);
    expect(await setSteeringExecutionTurn(sql,{sessionId:"pas",nodeId:"worker",registrationId:"reg",turnId:"t",deliveryIds:["d"]})).toBe(true);
    expect((await resolveAgentEffectivePermission(sql,"pas")).explain("B").level).toBe("none");
    await expect(send()).rejects.toMatchObject({code:"SESSION_ACCESS_DENIED"});
    expect([...await readCardBoardSessions(board,"card")]).toEqual(["pas"]);
    expect(await isEligibleBoardSessionForFolder(board,"pas","B")).toBe(true);
    await sql`DELETE FROM role_assignments WHERE principal_kind='agent_profile'`;
    expect(await isEligibleBoardSessionForFolder(board,"pas","B")).toBe(false);
  });
});

it("authorizes deferred delivery from a system turn with no person", async () => {
  await withTeam(async ({sql}) => {
    const sessions = new SessionReadRepository(sql);
    await expect(authorizeWorkerAgentSteering({sql,sessions},"worker","target",
      {source:"agent",caller_session_id:"pas"})).resolves.toEqual({sessionId:"pas"});
  });
});

it("attributes queued work to the team PAS and any captured sender, never the registration fallback", async () => {
  await withTeam(async ({sql,liveSql},member) => {
    await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,actor_session_id,payload_json,created_at)
      VALUES ('op1','B','card','card','create_card','agent','pas','{"queue":"true"}',now()-interval '1 minute'),
             ('op2','B','card','card','dispatch_card','system',NULL,'{"session_id":"q"}',now())`;
    const register = (sessionId: string, cardId?: string) => new SessionMutationRepository(sql).registerSession({
      idempotencyKey: sessionId, sessionId, nodeId: "worker", agentId: "team", claudeSessionId: null,
      sessionType: "claude", prompt: "Work", clientId: null, status: "running",
      createdAt: new Date(), updatedAt: new Date(), callerSessionId: null, predecessorSessionId: null,
      cardId, callerInfo: {source: "system"},
    });
    const creationAudit = async (sessionId: string) => {
      const [entry] = await sql`SELECT user_id, invoker_chain FROM audit_entries
        WHERE item_id = ${sessionId} AND action = 'session.create'`;
      return entry;
    };
    await register("q", "card");
    expect(await creationAudit("q")).toEqual({
      user_id: null, invoker_chain: [{sessionId: "q"}, {sessionId: "pas"}],
    });
    await register("ordinary", "card");
    const [ordinary] = await sql`SELECT created_by_user_id FROM sessions WHERE session_id = 'ordinary'`;
    expect(await creationAudit("ordinary")).toEqual({user_id: ordinary!.created_by_user_id, invoker_chain: null});
    const audit = () => boardAuditActor(createFolderContentSqlAdapter(liveSql),{actorKind:"agent",actorSessionId:"q"});
    const system = await audit();
    expect((await resolveAgentEffectivePermission(sql,"q")).ownerEmail).toBeNull();
    expect(system.userId).toBeUndefined();
    expect(system.agentOwnerUserId).toBeUndefined();
    expect(system.invokerChain).toEqual([{sessionId:"q"},{sessionId:"pas"}]);
    await sql`INSERT INTO steering_launch_invokers VALUES ('card_operation','op1',ARRAY[${member}::uuid],'{}')`;
    await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,payload_json,created_at)
      VALUES ('op3','B','card','card','dispatch_card','system','{"session_id":"q-member"}',now())`;
    await register("q-member", "card");
    expect(await creationAudit("q-member")).toMatchObject({user_id: member});
    expect((await audit()).userId).toBe(member);
    expect((await resolveAgentEffectivePermission(sql,"q")).ownerEmail).toBe("member@x.test");
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,caller_session_id,card_id)
      SELECT 'direct',agent_id,created_by_user_id,session_id,'card' FROM sessions WHERE session_id='pas'`;
    await sql`INSERT INTO card_execution_requests
      (id,idempotency_key,keys,card_id,session_id,mode,target,previous_status,actor_user_id,state)
      VALUES ('execute','direct-card','{}','card','direct','create','{}','todo','member@x.test','succeeded')`;
    expect((await resolveAgentEffectivePermission(sql,"direct")).ownerEmail).toBe("member@x.test");
  });
});

it("keeps the current owner of personal assistants below a team launch", async () => {
  await withTeam(async ({sql,liveSql},member) => {
    const [owner] = await sql<{id:string}[]>`INSERT INTO users(email,is_admin) VALUES ('owner@x.test',true) RETURNING id`;
    const [leaver] = await sql<{id:string}[]>`INSERT INTO users(email,disabled) VALUES ('leaver@x.test',true) RETURNING id`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,agent_owner_user_id,caller_session_id,metadata)
      SELECT child.id, 'team', child.creator, ${owner!.id}, 'pas', metadata
      FROM sessions CROSS JOIN (VALUES ('own',${owner!.id}::uuid),('given',${leaver!.id}::uuid)) AS child(id,creator)
      WHERE session_id='pas'`;
    await sql`WITH h AS (
      INSERT INTO handovers(user_id,atom_state,ended_at) VALUES (${leaver!.id},'not_connected',now()) RETURNING id
    ) INSERT INTO handover_items(handover_id,kind,item_id,title,decision,decided_at,given_to_user_id)
      SELECT id,'persistent_session','given','Assistant','given',now(),${owner!.id} FROM h`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,caller_session_id,node_id,status,execution_registration_id)
      SELECT session_id || '-child',agent_id,created_by_user_id,session_id,'worker','running',session_id || '-reg'
      FROM sessions WHERE session_id IN ('own','given')`;
    await sql`DELETE FROM role_assignments WHERE principal_kind='agent_profile'`;
    for (const id of ["own", "given"]) {
      for (const senders of [[], [{kind: "user" as const, userId: member}]]) {
        const permission = await resolveAgentEffectivePermission(sql,id,undefined,senders);
        expect(sessionToolOwner(permission,senders.length > 0)?.ownerEmail).toBe("owner@x.test");
        expect(permission.explain("B").level).toBe("none");
      }
      const audit = await boardAuditActor(createFolderContentSqlAdapter(liveSql),{actorKind:"agent",actorSessionId:id});
      expect(audit).toMatchObject({userId: owner!.id, agentOwnerUserId: owner!.id,
        invokerChain: [{sessionId: id,userId: owner!.id},{sessionId:"pas"}]});

      const childId = id + "-child";
      const childAudit = () => boardAuditActor(createFolderContentSqlAdapter(liveSql),
        {actorKind:"agent",actorSessionId:childId});
      const childPermission = await resolveAgentEffectivePermission(sql,childId);
      expect(sessionToolOwner(childPermission,false)).toMatchObject({team:true,ownerEmail:""});
      expect(childPermission.explain("B").level).toBe("none");
      expect(await childAudit()).toMatchObject({userId:owner!.id,agentOwnerUserId:owner!.id,
        invokerChain:[{sessionId:childId},{sessionId:id},{sessionId:"pas"}]});

      await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
        VALUES (${childId},${childId},${childId},'human_live_steer','user_message','x')`;
      await recordSteeringDeliveryInvoker(sql,childId,{actorUserId:member},true);
      expect(await setSteeringExecutionTurn(sql,{sessionId:childId,nodeId:"worker",registrationId:id + "-reg",
        turnId:"member-turn",deliveryIds:[childId]})).toBe(true);
      const steered = await resolveAgentEffectivePermission(sql,childId);
      expect(sessionToolOwner(steered,true)).toMatchObject({team:true,ownerEmail:"member@x.test"});
      expect(steered.explain("B").level).toBe("none");
      expect(await childAudit()).toMatchObject({userId:owner!.id,agentOwnerUserId:owner!.id});
    }
  });
});

it("uses only the people behind a team launch for personal tools across generations", async () => {
  await withTeam(async ({sql},member) => {
    const [sender] = await sql<{id:string}[]>`INSERT INTO users(email,is_admin) VALUES ('sender@x.test',true) RETURNING id`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,caller_session_id)
      SELECT id,'team',created_by_user_id,parent FROM sessions CROSS JOIN
        (VALUES ('child','pas'),('grandchild','child'),('ordinary-child','target')) AS children(id,parent)
      WHERE session_id='pas'`;
    await sql`UPDATE sessions SET agent_owner_user_id=created_by_user_id, metadata='[{"type":"persistent_session","value":{"enabled":true}}]'
      WHERE session_id='target'`;
    const getCard = vi.fn(async () => ({card:{title:"Team work"}}));
    const create = vi.fn(async () => ({jobId:"saved"}));
    const put = vi.fn(async () => ({}));
    const resolve = async (id:string) => sessionToolOwner(await resolveAgentEffectivePermission(sql,id),false);
    const options = {
      resolveOwnerAccess:vi.fn(),resolveSessionOwner:resolve,webhooks:{},ownedAgents:{},
      cards:{provider:{listFolders:async()=>[]},cardServiceProvider:async()=>({mcpRead:{getCard}})},
      recurringJobs:{service:{create}},persistentDefaults:{resolveCaller:resolve,service:{put}},
    } as unknown as McpHostOptions;
    const context = {principal:"internal" as const,callerSessionId:"child",nodeId:"worker"};
    const jobs = () => recurringJobHandlers.create_recurring_job(options,{
      name:"Report",prompt:"Summarize",idempotency_key:"job",timezone:"UTC",schedule_expressions:["0 9 * * *"],
      node_id:"worker",agent_id:"team",model_preset:null,folder_id:"A",
    },context);
    const settings = () => persistentDefaultsHandlers.update_persistent_session_defaults(options,{expected_version:1,value:{}},context);
    const refused = {isError:true,content:[{text:expect.stringContaining("person must ask")}]};
    for (const result of [await jobs(),await settings(),await webhookHandlers.list_webhooks(options,{},context),
      await ownedAgentHandlers.register_existing_mcp_agent(options,{},context)]) expect(result).toMatchObject(refused);
    expect(create).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    await cardHandlers.get_card(await ownerScope(options,context),{card_id:"card"},context);
    expect(getCard).toHaveBeenCalledOnce();
    expect((await resolve("grandchild"))?.ownerEmail).toBe("");
    const ordinary = await resolve("ordinary-child");
    expect(ordinary?.team).toBe(false);
    expect(ordinary?.ownerEmail).toBe("admin@x.test");
    const messaged = await resolveAgentEffectivePermission(sql,"target",undefined,[{kind:"session",sessionId:"pas"}]);
    expect(messaged.teamLaunch).toBe(false);
    expect(messaged.ownerEmail).toBe("admin@x.test");
    expect((await resolveAgentEffectivePermission(sql,"child",undefined,[{kind:"user",userId:member}])).ownerEmail).toBe("member@x.test");

    await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
      VALUES ('request','pas','request','human_live_steer','user_message','x')`;
    await recordSteeringDeliveryInvoker(sql,"request",{actorUserId:sender!.id},true);
    expect(await setSteeringExecutionTurn(sql,{sessionId:"pas",nodeId:"worker",registrationId:"reg",turnId:"request",deliveryIds:["request"]})).toBe(true);
    await captureSteeringLaunchInvokers(sql,"session","child","pas");
    await captureSteeringLaunchInvokers(sql,"session","grandchild","child");
    await jobs();
    await settings();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({actorId:"child",ownerEmail:"sender@x.test"}),expect.anything());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({updatedBy:"sender@x.test"}));
    expect((await resolve("grandchild"))?.ownerEmail).toBe("sender@x.test");
    await sql`UPDATE steering_launch_invokers SET user_ids=array_append(user_ids,${member}::uuid) WHERE launch_id='child'`;
    expect(await jobs()).toMatchObject(refused);
    context.callerSessionId="grandchild";
    expect(await settings()).toMatchObject(refused);
  });
});
