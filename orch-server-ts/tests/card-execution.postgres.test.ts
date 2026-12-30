import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { appendCardEventTx, recordWorkReceipt } from "./card-work-postgres-fixture.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { createCardDispatchRuntime } from "../src/cards/card_dispatch_runtime.js";
import { CardExecutionService, confirmedCommandFailure, readCardExecutionRegistration, type CardExecutionOptions, type CardExecutionRequest } from "../src/cards/card_execution_service.js";
import { createSessionOwnerResolver } from "../src/session/session_owner.js";
import type { RepositorySql } from "../src/cards/control_plane/card_types.js";
import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import { PendingNodeCommandRejectedError, PendingNodeCommandTimeoutError } from "../src/node/pending_commands.js";
import { NodeCommandTransportError } from "../src/session/session_command_transport.js";

describe("user card execution transport",()=>{
  let h:PagePostgresHarness,cards:CardControlPlaneService;
  beforeAll(async()=>{
    h=await createPagePostgresHarness({ currentSchema: true });
    await h.sql`INSERT INTO folders(id,name) VALUES('work','작업'),('target','대상')`;
    cards=new CardControlPlaneService(createFolderContentSqlAdapter(h.liveSql),{appendEventTx:appendCardEventTx},
      undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined);
  },60000);
  afterAll(async()=>h?.cleanup());
  type FailureHooks=Pick<CardExecutionOptions,"requireProfile"|"onConfirmedFailureTx"|"onConfirmedFailureCommitted">;
  async function fixture(mode:"ok"|"pending"|"reject"|"ack"|"ack-proof"="ok",owner=false,hooks:Partial<FailureHooks>={}){
    const made=await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"work",title:"요청",request:"원문 그대로",assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"});
    const cardId=made.operation.target_id;
    const proof={registrationId:`reg-${cardId}`,executionCommandId:`cmd-${cardId}`};
    const launch=vi.fn(async(input:any)=>{
      if(mode==="reject") throw Object.assign(new Error("노드 거부"),{code:"NODE_REJECTED"});
      if(mode==="ack") throw new PendingNodeCommandRejectedError({commandType:"create_session",requestId:"transport-request",message:"노드 거부",response:{type:"error",status:"error",code:"CREATE_REJECTED",requestId:"transport-request",message:"노드 거부"}});
      await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${input.sessionId},'node','profile','initializing',${cardId},'model')`;
      if(mode==="ok"||mode==="ack-proof") await recordWorkReceipt(h,input.sessionId,"running",proof);
      if(mode==="ack-proof") throw new PendingNodeCommandRejectedError({commandType:"create_session",requestId:"transport-request",message:"late node rejection",response:{type:"error",code:"CREATE_REJECTED",requestId:"transport-request"}});
    });
    const ensure=vi.fn(async(input:any)=>{await recordWorkReceipt(h,input.sessionId,"running",proof);return {state:"started" as const,execution:proof};});
    if(owner){const id=`owner-${cardId}`;await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${id},'node','profile','completed',${cardId},'owner-model')`;await h.sql`UPDATE cards SET assignee_kind='session',assignee_agent_id=NULL,assignee_session_id=${id} WHERE id=${cardId}`;}
    const service=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,validate:async(card)=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),launch,ensure,...hooks});
    return {service,cardId,launch,ensure,proof};
  }
  const actor={actorKind:"user" as const,actorSessionId:null,actorUserId:"user"};
  const input=(id:string,key:string)=>({...actor,cardId:id,expectedVersion:1,idempotencyKey:key});
  const agentActor={actorKind:"agent" as const,actorSessionId:"agent-caller",actorUserId:null};
  const agentInput=(id:string,key:string,expectedVersion=1,sessionId="agent-caller")=>({...agentActor,actorSessionId:sessionId,cardId:id,expectedVersion,idempotencyKey:key});
  const llmActor={actorKind:"llm" as const,actorSessionId:null,actorUserId:null};
  const llmInput=(id:string,key:string)=>({...llmActor,cardId:id,expectedVersion:1,idempotencyKey:key});
  it("checks each direct starter and closes only the server request",async()=>{
    const f=await fixture("ok",false,{requireProfile:async caller=>{
      if(caller.actorUserId==="denied") throw new Error("refused");
    }});
    const cardId=f.cardId;
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status) VALUES('question-author','node','profile','running')`;
    const request={cardId,kind:"request" as const,title:"Access needed",text:"Same text"};
    await cards.askQuestion({...agentActor,actorSessionId:"question-author",...request});
    await cards.askQuestion({...actor,...request});
    await cards.askQuestion({actorKind:"system",actorSessionId:null,...request});
    await cards.askQuestion({actorKind:"system",actorSessionId:null,...request});
    const before=(await cards.getCard(cardId))!;
    expect(before.questions.filter(q=>!q.withdrawn_at)).toHaveLength(3);
    const expectedVersion=before.card.version;
    await expect(f.service.execute({...input(cardId,"refused"),expectedVersion,actorUserId:"denied"})).rejects.toThrow("refused");
    expect((await cards.getCard(cardId))!).toMatchObject({card:before.card,questions:before.questions});
    await f.service.execute({...input(cardId,"allowed"),expectedVersion,actorUserId:"starter"});
    const other=await fixture();
    await other.service.execute(input(other.cardId,"separate"));
    expect((await cards.getCard(cardId))!.questions.filter(q=>!q.withdrawn_at)).toHaveLength(2);
    for(const [id,user] of [[cardId,"starter"],[other.cardId,"user"]] as const){
      const rows=await h.sql`SELECT actor_user_id FROM card_execution_requests WHERE card_id=${id}`;
      expect(rows.map(row=>row.actor_user_id)).toEqual([user]);
    }
  });
  it("keeps the access question open through session linkage until execution is confirmed",async()=>{
    const f=await fixture("pending");
    const cardId=f.cardId;
    await cards.askQuestion({actorKind:"system",actorSessionId:null,cardId,kind:"request",title:"Access",text:"Access needed"});
    const read=async()=> (await cards.getCard(cardId))!;
    const expectedVersion=(await read()).card.version;
    const {execution}=await f.service.execute({...input(cardId,"access-start"),expectedVersion});
    const linked=await read();
    expect(linked.card).toMatchObject({status:"blocked",assignee_session_id:execution.sessionId});
    expect(linked.questions[0]!.withdrawn_at).toBeNull();
    await recordWorkReceipt(h,execution.sessionId,"running",f.proof);
    await f.service.observe(cardId,execution.requestId,actor);
    const started=await read();
    expect(started.card.status).toBe("running");
    expect(started.questions[0]!.withdrawn_at).not.toBeNull();
  });
  it("keeps linkage pending and rejects old proof after retry",async()=>{
    const f=await fixture("pending"), args=input(f.cardId,"fence");
    const first=await f.service.execute(args);
    const request=async()=> (await h.sql`SELECT * FROM card_execution_requests WHERE card_id=${f.cardId}`)[0]!;
    const a=await request();
    expect(a.state).toBe("pending");
    await f.service.execute(input(f.cardId,"fence-alias"));
    expect((await request()).attempt_id).toBe(a.attempt_id);
    await h.sql`UPDATE card_execution_requests SET state='failed' WHERE id=${a.id}`;
    f.ensure.mockImplementationOnce(async()=>{throw new PendingNodeCommandTimeoutError({commandType:"create_session",requestId:"timeout",timeoutMs:1})});
    await f.service.execute(args);
    const b=await request();
    expect(b.attempt_id).not.toBe(a.attempt_id);
    for(const execution of [undefined,f.proof]){
      await expect(cards.recordExecution({...actor,cardId:f.cardId,sessionId:first.execution.sessionId,requestId:a.id,attemptId:a.attempt_id,execution})).rejects.toMatchObject({message:expect.stringMatching(/stale/i),statusCode:409});
    }
    expect(await request()).toEqual(b);
    await recordWorkReceipt(h,a.session_id,"running",f.proof);
    await f.service.observe(f.cardId,a.id,actor);
    expect((await request()).state).toBe("succeeded");
    expect(await h.sql`SELECT r.xmin=op.xmin AS atomic FROM card_execution_requests r
      JOIN folder_operations op ON op.target_id=r.card_id AND op.operation_type='execute_card'
      WHERE r.id=${a.id} AND op.payload_json->'execution'->>'registrationId'=${f.proof.registrationId}`).toEqual([{atomic:true}]);
  });
  it("expires a lost launch only at ten minutes and fences the earlier expiry on retry",async()=>{
    const f=await fixture("pending"), args=input(f.cardId,"expiry-lost");
    f.launch.mockResolvedValue(undefined);
    await f.service.execute(args);
    await h.sql`UPDATE cards SET status='running' WHERE id=${f.cardId}`;
    const read=async()=> (await h.sql`SELECT * FROM card_execution_requests WHERE card_id=${f.cardId}`)[0]!;
    const a=await read(),now=new Date(a.updated_at).getTime();
    await cards.expirePendingRequests(now+599999,vi.fn());
    expect(await read()).toEqual(a);
    await cards.expirePendingRequests(now+600001,vi.fn());
    expect((await read()).state).toBe("failed");
    expect((await cards.getCard(f.cardId))!.card).toMatchObject({status:"blocked",blocked_kind:"no_report"});
    await f.service.execute(args);
    const b=await read();
    expect(b.attempt_id).not.toEqual(a.attempt_id);
    expect(b.state).toBe("pending");
    await h.sql`UPDATE cards SET status='running',blocked_kind=NULL WHERE id=${f.cardId}`;
    await expect(cards.setCardStatus({...actor,cardId:f.cardId,status:"blocked",blockedKind:"no_report",
      liveness:{now:now+700000,root:"",row:a as CardExecutionRequest}})).rejects.toThrow(/stale/i);
    expect(await read()).toEqual(b);
    expect((await cards.getCard(f.cardId))!.card.status).toBe("running");
  });
  it("cancels during launch and rejects late callbacks",async()=>{
    const f=await fixture("pending");
    f.launch.mockImplementationOnce(async()=>{
      await cards.setCardStatus({...actor,cardId:f.cardId,status:"cancelled"});
      throw new Error("late failure");
    });
    await expect(f.service.execute(input(f.cardId,"cancel-launch"))).rejects.toThrow(/late failure/);
    const a=(await h.sql`SELECT * FROM card_execution_requests WHERE card_id=${f.cardId}`)[0]!;
    expect(a.state).toBe("failed");
    for(const execution of [undefined,f.proof])await expect(cards.recordExecution({...actor,cardId:f.cardId,
      sessionId:a.session_id,requestId:a.id,attemptId:a.attempt_id,execution})).rejects.toThrow(/stale/i);
    expect((await cards.getCard(f.cardId))!.card).toMatchObject({status:"cancelled",assignee_session_id:null});
    await cards.setCardStatus({...actor,cardId:f.cardId,status:"todo"});
  });
  it.each(["fail","confirmed","ack"])("ignores delayed %s after the same key retries",async kind=>{
    const delivery=vi.fn(),committed=vi.fn();
    const f=await fixture("pending",true,{onConfirmedFailureTx:delivery,onConfirmedFailureCommitted:committed});
    const args=input(f.cardId,"deferred-"+kind);
    let signal!:()=>void,finish!:()=>void;
    const entered=new Promise<void>(resolve=>{signal=resolve});
    const release=new Promise<void>(resolve=>{finish=resolve});
    f.ensure.mockImplementationOnce(async()=>{
      signal();
      await release;
      if(kind==="fail")throw new Error("late");
      if(kind==="confirmed")throw new PendingNodeCommandRejectedError({commandType:"create_session",requestId:"late",
        message:"late",response:{type:"error",status:"error",code:"CREATE_REJECTED",requestId:"late",message:"late"}});
      return {state:"started",execution:{registrationId:"late",executionCommandId:"late"}};
    });
    const first=f.service.execute(args).catch(error=>error);
    await entered;
    const read=async()=> (await h.sql`SELECT * FROM card_execution_requests WHERE card_id=${f.cardId}`)[0]!;
    const a=await read();
    await cards.expirePendingRequests(Date.now()+610000,vi.fn());
    f.ensure.mockRejectedValueOnce(new PendingNodeCommandTimeoutError({commandType:"create_session",requestId:"new",timeoutMs:1}));
    await f.service.execute(args);
    const b=await read();
    expect(b.state).toBe("pending");
    expect(b.attempt_id).not.toBe(a.attempt_id);
    finish();
    await first;
    expect(await read()).toEqual(b);
    expect(delivery).not.toHaveBeenCalled();
    expect(committed).not.toHaveBeenCalled();
    await recordWorkReceipt(h,b.session_id,"running",f.proof);
    await f.service.observe(f.cardId,b.id,actor);
    expect(await read()).toMatchObject({state:"succeeded",execution:f.proof,attempt_id:b.attempt_id});
  });
  it("creates once, links the actual session and replays without another turn",async()=>{
    const f=await fixture();const result=await f.service.execute(input(f.cardId,"success"));
    expect(result.execution.state).toBe("started");expect(result.card.status).toBe("running");
    expect(result.card.assignee_session_id).toBe(result.execution.sessionId);
    expect(f.launch.mock.calls[0]![0].callerSource).toBe("browser");
    await f.service.execute(input(f.cardId,"success"));expect(f.launch).toHaveBeenCalledTimes(1);expect(f.ensure).not.toHaveBeenCalled();
  });
  it("executes a draft for an agent and records the caller as the actor",async()=>{
    const f=await fixture();
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,model_preset) VALUES('agent-caller','node','profile','running','model')`;
    const result=await f.service.execute(agentInput(f.cardId,"agent-run"));
    expect(f.launch).toHaveBeenCalledTimes(1);
    expect(f.launch.mock.calls[0]![0].callerSource).toBe("system");
    expect(result.card.status).toBe("running");
    const operations=await h.sql`SELECT actor_kind,actor_session_id FROM folder_operations WHERE target_id=${f.cardId} AND operation_type='execute_card'`;
    expect(operations.length).toBeGreaterThan(0);
    expect(operations.every(row=>row.actor_kind==='agent'&&row.actor_session_id==='agent-caller')).toBe(true);
  });
  it("resolves a browser execution owner from the persisted card execution request",async()=>{
    const ownerEmail="owner@example.test";
    const f=await fixture();
    const result=await f.service.execute({...input(f.cardId,"browser-owner"),actorUserId:ownerEmail});
    expect(await h.sql`SELECT actor_user_id FROM card_execution_requests WHERE id=${result.execution.requestId}`)
      .toEqual([{actor_user_id:ownerEmail}]);

    const repository=new CardDispatchRepository(async()=>createFolderContentSqlAdapter(h.liveSql));
    const resolve=createSessionOwnerResolver({
      getSession:async id=>(await h.sql`SELECT * FROM sessions WHERE session_id=${id}`)[0]??null,
      findUserByEmail:async email=>email===ownerEmail?{email,isAdmin:true,allowedFolderIds:[]}:null,
      findExternalAgent:async()=>null,
      findCardExecutionUser:sessionId=>repository.cardExecutionActorUser(sessionId),
    });
    expect(await resolve(result.execution.sessionId)).toEqual({
      ownerEmail,
      callerInfo:{source:"browser",email:ownerEmail},
    });

    const unregistered=await fixture();
    const unknownResult=await unregistered.service.execute({...input(unregistered.cardId,"browser-unknown"),actorUserId:"unknown@example.test"});
    expect(await resolve(unknownResult.execution.sessionId)).toBeNull();
  });
  it("executes a draft for an external LLM and records a sessionless actor",async()=>{
    const f=await fixture();const result=await f.service.execute(llmInput(f.cardId,"llm-run"));
    expect(f.launch).toHaveBeenCalledTimes(1);
    expect(f.launch.mock.calls[0]![0].callerSource).toBe("system");
    expect(result.card.status).toBe("running");
    expect(result.card.assignee_session_id).toBe(result.execution.sessionId);
    const operations=await h.sql`SELECT actor_kind,actor_session_id FROM folder_operations WHERE target_id=${f.cardId} AND operation_type='execute_card'`;
    expect(operations.length).toBeGreaterThan(0);
    expect(operations.every(row=>row.actor_kind==='llm'&&row.actor_session_id===null)).toBe(true);
  });
  it("sends verified owners on system execution commands and resolves direct browser executions",async()=>{
    const ownerEmail="owner@example.test";
    const repository=new CardDispatchRepository(async()=>createFolderContentSqlAdapter(h.liveSql));
    const findUserByEmail=async(email:string)=>email===ownerEmail?{email,isAdmin:true,allowedFolderIds:[]}:null;
    const resolveSessionOwner=createSessionOwnerResolver({
      getSession:async id=>(await h.sql`SELECT * FROM sessions WHERE session_id=${id}`)[0]??null,
      findUserByEmail,
      findExternalAgent:async()=>null,
      findCardExecutionUser:sessionId=>repository.cardExecutionActorUser(sessionId),
    });
    const createSession=vi.fn((payload:any)=>({node:{nodeId:"node"},command:{payload},modelPresetId:"model"}));
    const routeExisting=vi.fn(async(payload:any)=>({node:{nodeId:"node"},command:{payload}}));
    const bridge={sendPendingCommand:async(routed:any)=>{
      const payload=routed.command.payload;
      if(payload.type==="create_session"){
        await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,folder_id,model_preset,metadata)
          VALUES(${payload.agentSessionId},'node','profile','initializing',${payload.cardId},'work','model',${h.sql.json([{type:"caller_info",value:payload.caller_info}])})
          ON CONFLICT(session_id) DO NOTHING`;
        const proof={registrationId:`registration-${payload.agentSessionId}`,executionCommandId:`command-${payload.agentSessionId}`};
        await recordWorkReceipt(h,payload.agentSessionId,"running",proof);
        return {type:"session_created",agentSessionId:payload.agentSessionId,status:"ok"};
      }
      if(payload.type==="ensure_session_running"){
        return {state:"started",execution:{registrationId:`registration-${payload.agentSessionId}`,executionCommandId:`command-${payload.agentSessionId}`}};
      }
      return {type:"ack",status:"ok"};
    }};
    const runtime=await createCardDispatchRuntime({ resolveAccountLanguage: async () => "en", defaultExecutionNodeId:()=>"node-a",
      sqlResolver:{resolveSql:async()=>h.liveSql,close:async()=>undefined},
      router:{selectNodeForCreate:({nodeId,profileId,modelPresetId}:{nodeId:string;profileId:string;modelPresetId?:string})=>({nodeId,profileId,modelPresetId:modelPresetId??"model"}),
        createSession,routeExistingSessionPendingCommand:routeExisting,waitForCreatedSession:async()=>true} as any,
      bridge:bridge as any,
      availability:{resolveForNode:()=>({available:true}),requireAvailable:()=>undefined} as any,
      notifier:{} as any,admin:{} as any,broadcaster:{append:()=>undefined} as any,warn:vi.fn(),
      onFolderHeaderUpdated:async()=>undefined,
      resolveSessionOwner,findUserByEmail,
    });
    try{
      const execution=await runtime.executionServiceProvider();
      await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,model_preset,metadata) VALUES
        ('owned-caller','node','profile','running','model',${h.sql.json([{type:"caller_info",value:{source:"browser",email:ownerEmail}}])}),
        ('ownerless-caller','node','profile','running','model',${h.sql.json([{type:"caller_info",value:{source:"agent"}}])})`;

      const ownedCard=(await cards.createCard({actorKind:"user",actorSessionId:null,actorUserId:ownerEmail,folderId:"work",title:"에이전트 실행",request:"수행",
        assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"})).operation.target_id;
      const ownedCurrent=(await cards.getCard(ownedCard))!.card;
      await execution.execute({actorKind:"agent",actorSessionId:"owned-caller",actorUserId:null,cardId:ownedCard,expectedVersion:ownedCurrent.version,idempotencyKey:"owned-execution"});
      expect(createSession).toHaveBeenLastCalledWith(expect.objectContaining({caller_info:{source:"system",email:ownerEmail,language:"en",card_launch:true},caller_session_id:"owned-caller",notify_completion:false}),expect.anything());

      const ownerlessCard=(await cards.createCard({actorKind:"user",actorSessionId:null,actorUserId:ownerEmail,folderId:"work",title:"주인 없는 실행",request:"수행",
        assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"})).operation.target_id;
      const ownerlessCurrent=(await cards.getCard(ownerlessCard))!.card;
      await execution.execute({actorKind:"agent",actorSessionId:"ownerless-caller",actorUserId:null,cardId:ownerlessCard,expectedVersion:ownerlessCurrent.version,idempotencyKey:"ownerless-execution"});
      expect(createSession).toHaveBeenLastCalledWith(expect.objectContaining({caller_info:{source:"system",card_launch:true}}),expect.anything());
      expect(createSession.mock.calls.at(-1)![0].caller_info).not.toHaveProperty("email");

      const resumeCard=(await cards.createCard({actorKind:"user",actorSessionId:null,actorUserId:ownerEmail,folderId:"work",title:"에이전트 재개",request:"수행",
        assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"})).operation.target_id;
      await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,folder_id,model_preset)
        VALUES('existing-card-owner','node','profile','completed',${resumeCard},'work','model')`;
      await h.sql`UPDATE cards SET assignee_kind='session',assignee_agent_id=NULL,assignee_session_id='existing-card-owner' WHERE id=${resumeCard}`;
      const resumeCurrent=(await cards.getCard(resumeCard))!.card;
      await execution.execute({actorKind:"agent",actorSessionId:"owned-caller",actorUserId:null,cardId:resumeCard,expectedVersion:resumeCurrent.version,idempotencyKey:"owned-resume"});
      expect(routeExisting).toHaveBeenCalledWith(expect.objectContaining({caller_info:{source:"system",email:ownerEmail,language:"en"}}));

      const browserCard=(await cards.createCard({actorKind:"user",actorSessionId:null,actorUserId:ownerEmail,folderId:"work",title:"사람 실행",request:"수행",
        assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"})).operation.target_id;
      const browserCurrent=(await cards.getCard(browserCard))!.card;
      const browserExecution=await execution.execute({actorKind:"user",actorSessionId:null,actorUserId:ownerEmail,cardId:browserCard,
        expectedVersion:browserCurrent.version,idempotencyKey:"browser-execution"});
      const browserPayload=createSession.mock.calls.at(-1)![0];
      expect(browserPayload.caller_info).toEqual({source:"browser",language:"en",card_launch:true});
      expect(await h.sql`SELECT actor_user_id FROM card_execution_requests WHERE id=${browserExecution.execution.requestId}`)
        .toEqual([{actor_user_id:ownerEmail}]);
      expect(await resolveSessionOwner(browserExecution.execution.sessionId)).toEqual({
        ownerEmail,callerInfo:{source:"browser",email:ownerEmail},
      });
    }finally{await runtime.dispatcher.drain();}
  });
  it.each(["running","done","cancelled"] as const)("refuses agent execution while a card is %s",async status=>{
    const f=await fixture();
    await cards.setCardStatus({...actor,cardId:f.cardId,status,idempotencyKey:`state-${status}`});
    const current=(await cards.getCard(f.cardId))!.card;
    await expect(f.service.execute(agentInput(f.cardId,`agent-${status}`,current.version)))
      .rejects.toMatchObject({statusCode:422,message:`드래프트(todo), 대기(queued), 보류(on_hold) 카드만 실행할 수 있습니다. 현재 상태: ${status}`});
    expect(f.launch).not.toHaveBeenCalled();expect(f.ensure).not.toHaveBeenCalled();
    expect((await h.sql`SELECT id FROM card_execution_requests WHERE card_id=${f.cardId}`)).toHaveLength(0);
  });
  it("allows agent execution of a held card",async()=>{
    const f=await fixture();
    await cards.setCardStatus({...actor,cardId:f.cardId,status:"on_hold",idempotencyKey:"state-on-hold"});
    const current=(await cards.getCard(f.cardId))!.card;
    const result=await f.service.execute(agentInput(f.cardId,"agent-on-hold",current.version));
    expect(result.execution.state).toBe("started");expect(f.launch).toHaveBeenCalledTimes(1);
  });
  it("resumes a held card assigned to a session without a card link",async()=>{
    const f=await fixture();const ownerId=`owner-${f.cardId}`;
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,model_preset) VALUES(${ownerId},'node','profile','completed','owner-model')`;
    await h.sql`UPDATE cards SET assignee_kind='session',assignee_agent_id=NULL,assignee_session_id=${ownerId} WHERE id=${f.cardId}`;
    await h.sql`UPDATE cards SET status='on_hold',status_changed_at=NOW(),version=version+1 WHERE id=${f.cardId}`;
    const current=(await cards.getCard(f.cardId))!.card;
    const result=await f.service.execute(agentInput(f.cardId,"agent-on-hold-unlinked",current.version,ownerId));
    expect(result.execution.state).toBe("started");expect(result.card.status).toBe("running");
    expect(result.card.assignee_session_id).toBe(ownerId);expect(f.ensure).toHaveBeenCalledTimes(1);
    expect(await h.sql`SELECT card_id FROM sessions WHERE session_id=${ownerId}`).toEqual([{card_id:null}]);
  });
  it("rejects execution proof from a session other than the card assignee",async()=>{
    const f=await fixture("ok",true);
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,model_preset) VALUES('other-session','node','profile','running','model')`;
    await expect(cards.recordExecution({...agentActor,actorSessionId:"other-session",cardId:f.cardId,sessionId:"other-session",
      requestId:"foreign-request",idempotencyKey:"foreign-execution-proof"}))
      .rejects.toMatchObject({message:"실행 세션과 카드 담당이 일치하지 않습니다."});
  });
  it("different concurrent keys share one pending reservation and fixed session",async()=>{
    const f=await fixture("pending");const results=await Promise.all([f.service.execute(input(f.cardId,"concurrent-a")),f.service.execute(input(f.cardId,"concurrent-b"))]);
    expect(new Set(results.map(r=>r.execution.sessionId)).size).toBe(1);expect(f.launch).toHaveBeenCalledTimes(1);
    expect(results.every(r=>r.execution.state==="pending" && r.card.status==="todo")).toBe(true);
    await f.service.execute(input(f.cardId,"concurrent-a"));expect(f.launch).toHaveBeenCalledTimes(1);
  });
  it("GET reconciles a quickly completed execution from its registration receipt without resuming",async()=>{
    const f=await fixture("pending");const result=await f.service.execute(input(f.cardId,"lost"));
    await recordWorkReceipt(h,result.execution.sessionId,"running",f.proof);
    const request=(await h.sql<CardExecutionRequest[]>`SELECT * FROM card_execution_requests WHERE id=${result.execution.requestId}`)[0]!;
    expect(await readCardExecutionRegistration(createFolderContentSqlAdapter(h.liveSql),request)).toEqual(f.proof);
    await recordWorkReceipt(h,result.execution.sessionId,"completed",null);
    const checked=await f.service.observe(f.cardId,result.execution.requestId,actor);
    expect(checked.execution.state).toBe("started");expect(f.ensure).not.toHaveBeenCalled();expect(f.launch).toHaveBeenCalledTimes(1);
  });
  it("confirmed failure preserves request/settings/status",async()=>{
    const f=await fixture("reject");await expect(f.service.execute(input(f.cardId,"rejected"))).rejects.toThrow("노드 거부");
    expect((await cards.getCard(f.cardId))!.card).toMatchObject({status:"todo",request:"원문 그대로",node_id:"node",model_preset:"model"});
    const failed=(await h.sql`SELECT id,state,error FROM card_execution_requests WHERE card_id=${f.cardId}`)[0]!;
    await expect(f.service.startReserved(failed.id,actor)).rejects.toMatchObject({statusCode:422});
    expect(await h.sql`SELECT state,error FROM card_execution_requests WHERE id=${failed.id}`).toEqual([{state:"failed",error:failed.error}]);
  });
  it("classifies only fixed typed failure evidence and keeps a stable ACK identity",()=>{
    const response={type:"error",status:"error",code:"CREATE_REJECTED",requestId:"transport-a",message:"rejected"};
    const first=confirmedCommandFailure(new PendingNodeCommandRejectedError({commandType:"create_session",requestId:"pending-a",message:"rejected",response}),"work-1");
    const second=confirmedCommandFailure(new PendingNodeCommandRejectedError({commandType:"create_session",requestId:"pending-b",message:"rejected",response:{...response,requestId:"transport-b"}}),"work-1");
    expect(first).toEqual({failureId:"work-1:error_ack:CREATE_REJECTED",message:"rejected",evidence:{kind:"error_ack",response}});
    expect(second?.failureId).toBe(first?.failureId);
    const noCode=confirmedCommandFailure(new PendingNodeCommandRejectedError({commandType:"create_session",requestId:"pending-c",message:"rejected",response:{type:"error",requestId:"transport-c"}}),"work-1");
    expect(noCode?.failureId).toBe("work-1:error_ack:error_ack");
    expect(confirmedCommandFailure(new PendingNodeCommandRejectedError({commandType:"create_session",requestId:"pending-existing",message:"Task already exists: session-1",response:{type:"error",code:"CREATE_REJECTED"}}),"work-1")).toBeNull();
    expect(confirmedCommandFailure(new NodeCommandTransportError({code:"TRANSPORT_MISSING",nodeId:"node",connectionId:"connection",message:"missing"}),"work-1"))
      .toMatchObject({failureId:"work-1:before_send:TRANSPORT_MISSING",evidence:{kind:"before_send",code:"TRANSPORT_MISSING"}});
    expect(confirmedCommandFailure(new PendingNodeCommandTimeoutError({commandType:"create_session",requestId:"pending-d",timeoutMs:1000}),"work-1")).toBeNull();
    expect(confirmedCommandFailure(new Error("unknown"),"work-1")).toBeNull();
  });
  it("persists a confirmed failure delivery in the failure transaction and calls the port after commit",async()=>{
    let resolveCommitted!:(value:{requestState:string;deliveryState:string})=>void;
    const committed=new Promise<{requestState:string;deliveryState:string}>(resolve=>{resolveCommitted=resolve;});
    let deliveryId="";
    const hooks:FailureHooks={
      onConfirmedFailureTx:async(sql,request,failure)=>{
        deliveryId=failure.failureId;
        expect(request.state).toBe("failed");
        expect((await sql<{state:string}[]>`SELECT state FROM card_execution_requests WHERE id=${request.id}`)[0]?.state).toBe("failed");
        const rows=await sql<Record<string,unknown>[]>`INSERT INTO session_deliveries(delivery_id,relation_key,intent,source,producer_kind,producer_id,payload_hash,payload,state,aggregate_state)
          VALUES(${failure.failureId},${failure.failureId},'durable_next_turn','card_error','card_execution',${request.id},${"a".repeat(64)},${sql.json({failure})},'pending','pending') RETURNING *`;
        return rows[0] as unknown as SessionDeliveryRow;
      },
      onConfirmedFailureCommitted:row=>{void h.peerSql<{requestState:string;deliveryState:string}[]>`SELECT request.state AS "requestState",delivery.state AS "deliveryState" FROM card_execution_requests request JOIN session_deliveries delivery ON delivery.delivery_id=${row.delivery_id}
        WHERE request.id=${row.producer_id}`
        .then(rows=>resolveCommitted(rows[0]!));},
    };
    const f=await fixture("ack",false,hooks);
    await expect(f.service.execute(input(f.cardId,"confirmed-ack"))).rejects.toMatchObject({statusCode:422});
    await expect(committed).resolves.toEqual({requestState:"failed",deliveryState:"pending"});
    expect(await h.sql`SELECT state FROM card_execution_requests WHERE card_id=${f.cardId}`).toEqual([{state:"failed"}]);
    expect(deliveryId).toBeTruthy();
    expect(await h.sql`SELECT delivery_id,source,producer_id FROM session_deliveries WHERE delivery_id=${deliveryId}`)
      .toEqual([{delivery_id:deliveryId,source:"card_error",producer_id:expect.any(String)}]);
  });
  it("rolls back request failure when the same-transaction delivery callback fails",async()=>{
    let deliveryId="";
    const onConfirmedFailureCommitted=vi.fn();
    const hooks:FailureHooks={
      onConfirmedFailureTx:async(sql,request,failure)=>{
        deliveryId=failure.failureId;
        await sql`INSERT INTO session_deliveries(delivery_id,relation_key,intent,source,payload_hash,payload,state,aggregate_state)
          VALUES(${failure.failureId},${failure.failureId},'durable_next_turn','card_error',${"b".repeat(64)},${sql.json({requestId:request.id})},'pending','pending')`;
        throw new Error("delivery insert callback failed");
      },
      onConfirmedFailureCommitted,
    };
    const f=await fixture("ack",false,hooks);
    await expect(f.service.execute(input(f.cardId,"callback-rollback"))).rejects.toThrow("delivery insert callback failed");
    const row=(await h.sql`SELECT id,state,sent FROM card_execution_requests WHERE card_id=${f.cardId}`)[0]!;
    expect(row).toMatchObject({state:"pending",sent:true});
    expect(await h.sql`SELECT delivery_id FROM session_deliveries WHERE delivery_id=${deliveryId}`).toHaveLength(0);
    expect(onConfirmedFailureCommitted).not.toHaveBeenCalled();
  });
  it("lets a registration proof win over an ACK and keeps callbacks off normal failures",async()=>{
    const onConfirmedFailureTx=vi.fn(async()=>null);
    const onConfirmedFailureCommitted=vi.fn();
    const hooks={onConfirmedFailureTx,onConfirmedFailureCommitted};
    const f=await fixture("ack-proof",false,hooks);
    const result=await f.service.execute(input(f.cardId,"proof-wins"));
    expect(result.execution.state).toBe("started");
    expect(onConfirmedFailureTx).not.toHaveBeenCalled();expect(onConfirmedFailureCommitted).not.toHaveBeenCalled();

    const ordinary=await fixture("reject",false,hooks);
    await expect(ordinary.service.execute(input(ordinary.cardId,"generic-error"))).rejects.toThrow("노드 거부");
    expect(onConfirmedFailureTx).not.toHaveBeenCalled();expect(onConfirmedFailureCommitted).not.toHaveBeenCalled();
  });
  it("reserves in an external transaction before starting the fixed request",async()=>{
    const made=await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"work",title:"예약",request:"외부 트랜잭션",assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"});
    const cardId=made.operation.target_id;
    let signalLaunch!:()=>void;
    let releaseLaunch!:()=>void;
    const launchStarted=new Promise<void>(resolve=>{signalLaunch=resolve;});
    const launchGate=new Promise<void>(resolve=>{releaseLaunch=resolve;});
    const launch=vi.fn(async()=>{signalLaunch();await launchGate;});
    const service=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async card=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),
      launch,ensure:async()=>({state:"started" as const,execution:{registrationId:"unused",executionCommandId:"unused"}})});
    const params=input(cardId,"external-reservation");
    const reserved=await h.sql.begin(sql=>service.reserveTx(sql as unknown as RepositorySql,params));

    expect(launch).not.toHaveBeenCalled();
    const started=service.startReserved(reserved.id,actor);
    await launchStarted;
    expect(await h.sql`SELECT state,sent FROM card_execution_requests WHERE id=${reserved.id}`)
      .toEqual([{state:"pending",sent:true}]);
    releaseLaunch();
    const response=await started;
    expect(response.execution).toMatchObject({requestId:reserved.id,sessionId:reserved.session_id,state:"pending"});
    expect(launch).toHaveBeenCalledTimes(1);
  },60_000);
  it('a created session with failed startup retries that same owner',async()=>{
    const f=await fixture('pending');const first=await f.service.execute(input(f.cardId,'startup-failure'));
    await h.sql`UPDATE sessions SET status='error' WHERE session_id=${first.execution.sessionId}`;
    await expect(f.service.observe(f.cardId,first.execution.requestId,actor)).rejects.toThrow('실행 시작');
    expect((await cards.getCard(f.cardId))!.card).toMatchObject({status:'todo',assignee_session_id:first.execution.sessionId,node_id:'node',model_preset:'model'});
    const retried=await f.service.execute(input(f.cardId,'startup-failure'));
    expect(retried.execution).toMatchObject({...first.execution,state:'started'});
    expect(f.launch).toHaveBeenCalledTimes(1);expect(f.ensure).toHaveBeenCalledTimes(1);
  });
  it("resumes the owner with its identity and never creates a replacement",async()=>{
    const f=await fixture("ok",true);const result=await f.service.execute(input(f.cardId,"resume"));expect(result.execution.state).toBe("started");expect(f.launch).not.toHaveBeenCalled();expect(f.ensure).toHaveBeenCalledTimes(1);
    expect(f.ensure.mock.calls[0]![0].target.modelPreset).toBe("owner-model");
    expect(f.ensure.mock.calls[0]![0].callerSource).toBe("browser");
  });
  it("resumes an existing owner for an agent with system caller source",async()=>{
    const f=await fixture("ok",true);
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,model_preset) VALUES('agent-caller-resume','node','profile','running','model')`;
    const current=(await cards.getCard(f.cardId))!.card;
    const result=await f.service.execute(agentInput(f.cardId,"agent-resume",current.version,"agent-caller-resume"));
    expect(result.execution.state).toBe("started");expect(f.launch).not.toHaveBeenCalled();expect(f.ensure).toHaveBeenCalledTimes(1);
    expect(f.ensure.mock.calls[0]![0].callerSource).toBe("system");
  });
  it("an undelivered create retries the same identity and replay survives unavailable catalog",async()=>{
    const f=await fixture();
    const delivered=f.launch.getMockImplementation()!;
    f.launch.mockImplementationOnce(async()=>undefined);
    const first=await f.service.execute(input(f.cardId,'undelivered'));
    expect(first.execution.state).toBe('pending');
    await f.service.observe(f.cardId,first.execution.requestId,actor);
    expect(f.launch).toHaveBeenCalledTimes(1);
    f.launch.mockImplementation(delivered);
    const second=await f.service.execute(input(f.cardId,'undelivered'));
    expect(second.execution).toMatchObject({...first.execution,state:'started'});
    expect(f.launch.mock.calls[0]![0]).toEqual(f.launch.mock.calls[1]![0]);
    const replay=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async()=>{throw new Error('catalog unavailable');},launch:f.launch,ensure:f.ensure});
    // HTTP success was lost: same POST after first execution completed is only replay.
    await recordWorkReceipt(h,first.execution.sessionId,'completed',null);
    expect((await replay.execute(input(f.cardId,'undelivered'))).execution.state).toBe('started');
    expect(f.launch).toHaveBeenCalledTimes(2);expect(f.ensure).not.toHaveBeenCalled();
  });
  it.each(['review','done'] as const)('late startup confirmation preserves formal %s and a new intent still starts',async status=>{
    const f=await fixture('pending');const first=await f.service.execute(input(f.cardId,`late-${status}`));
    await recordWorkReceipt(h,first.execution.sessionId,'running',f.proof);
    await cards.startCardWork({actorKind:'agent',actorSessionId:first.execution.sessionId,cardId:f.cardId,
      expectedVersion:(await cards.getCard(f.cardId))!.card.version,idempotencyKey:`accepted-${status}`,execution:f.proof});
    await cards.setCardStatus({...actor,cardId:f.cardId,status,expectedVersion:(await cards.getCard(f.cardId))!.card.version,idempotencyKey:`finished-${status}`});
    await recordWorkReceipt(h,first.execution.sessionId,'completed',null);
    const checked=await f.service.observe(f.cardId,first.execution.requestId,actor);
    expect(checked.execution.state).toBe('started');expect(checked.card.status).toBe(status);
    const next=await f.service.execute({...input(f.cardId,`new-intent-${status}`),expectedVersion:checked.card.version});
    expect(next.card.status).toBe('running');expect(f.ensure).toHaveBeenCalledTimes(1);expect(f.launch).toHaveBeenCalledTimes(1);
  });
  it("confirms a receipt-backed pending request for its node without relaunching",async()=>{
    const f=await fixture("pending");const result=await f.service.execute(input(f.cardId,"node-scan"));
    expect(result.execution.state).toBe("pending");
    await recordWorkReceipt(h,result.execution.sessionId,"running",f.proof);
    const warn=vi.fn();
    await f.service.observePendingForNode("node",warn);
    expect(await h.sql`SELECT state,execution FROM card_execution_requests WHERE id=${result.execution.requestId}`)
      .toEqual([{state:"succeeded",execution:f.proof}]);
    expect(f.launch).toHaveBeenCalledTimes(1);expect(f.ensure).not.toHaveBeenCalled();expect(warn).not.toHaveBeenCalled();
  });
  it("confirms from a fresh service object after a restart without a GET",async()=>{
    const f=await fixture("pending");const result=await f.service.execute(input(f.cardId,"scan-restart"));
    expect(result.execution.state).toBe("pending");
    await recordWorkReceipt(h,result.execution.sessionId,"running",f.proof);
    const restarted=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async card=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),launch:vi.fn(),ensure:vi.fn()});
    const warn=vi.fn();
    await restarted.observePendingForNode("node",warn);
    expect(await h.sql`SELECT state FROM card_execution_requests WHERE id=${result.execution.requestId}`).toEqual([{state:"succeeded"}]);
    expect(warn).not.toHaveBeenCalled();
  });
  it("keeps evidence-free observe-mode requests pending",async()=>{
    const f=await fixture("pending");const planned=await f.service.execute(input(f.cardId,"scan-no-proof"));
    const warn=vi.fn();
    await f.service.observePendingForNode("node",warn);
    expect(await h.sql`SELECT state FROM card_execution_requests WHERE id=${planned.execution.requestId}`).toEqual([{state:"pending"}]);
    expect(f.launch).toHaveBeenCalledTimes(1);expect(f.ensure).not.toHaveBeenCalled();
  });
  it("fails a pending request whose registration-less initializing owner exceeded the start timeout",async()=>{
    const f=await fixture("pending");
    const timed=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async card=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),
      launch:f.launch,ensure:f.ensure,startTimeoutMs:60_000});
    const started=await timed.execute(input(f.cardId,"start-timeout"));
    expect(started.execution.state).toBe("pending");
    expect((await h.sql`SELECT state FROM card_execution_requests WHERE id=${started.execution.requestId}`)[0]!.state).toBe("pending");
    await h.sql`UPDATE card_execution_requests SET updated_at=NOW()-INTERVAL '2 minutes' WHERE id=${started.execution.requestId}`;
    await expect(timed.observe(f.cardId,started.execution.requestId,actor))
      .rejects.toMatchObject({statusCode:422,message:"실행 시작에 실패했습니다. 같은 담당 세션에서 다시 실행하세요."});
    expect(await h.sql`SELECT state,error FROM card_execution_requests WHERE id=${started.execution.requestId}`)
      .toEqual([{state:"failed",error:"세션은 생성됐지만 실행 시작에 실패했습니다."}]);
  });
  it("keeps a retried pending request whose created_at predates the start timeout",async()=>{
    const f=await fixture("pending");
    const timed=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async card=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),
      launch:f.launch,ensure:f.ensure,startTimeoutMs:60_000});
    const started=await timed.execute(input(f.cardId,"start-timeout-retried"));
    expect(started.execution.state).toBe("pending");
    // reserveTx keeps created_at from the first attempt and only moves updated_at
    // when it flips a failed request back to pending.
    await h.sql`UPDATE card_execution_requests SET created_at=NOW()-INTERVAL '2 minutes' WHERE id=${started.execution.requestId}`;
    await timed.observe(f.cardId,started.execution.requestId,actor);
    expect((await h.sql`SELECT state FROM card_execution_requests WHERE id=${started.execution.requestId}`)[0]!.state).toBe("pending");
  });
  it("keeps a pending request inside the start timeout and confirms one whose owner registered execution",async()=>{
    const f=await fixture("pending");
    const timed=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async card=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),
      launch:f.launch,ensure:f.ensure,startTimeoutMs:60_000});
    const inside=await timed.execute(input(f.cardId,"start-timeout-inside"));
    await timed.observe(f.cardId,inside.execution.requestId,actor);
    expect((await h.sql`SELECT state FROM card_execution_requests WHERE id=${inside.execution.requestId}`)[0]!.state).toBe("pending");

    const registered=await fixture("pending");
    const timedRegistered=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async card=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),
      launch:registered.launch,ensure:registered.ensure,startTimeoutMs:60_000});
    const started=await timedRegistered.execute(input(registered.cardId,"start-timeout-registered"));
    await h.sql`UPDATE card_execution_requests SET updated_at=NOW()-INTERVAL '2 minutes' WHERE id=${started.execution.requestId}`;
    await recordWorkReceipt(h,started.execution.sessionId,"running",registered.proof);
    const confirmed=await timedRegistered.observe(registered.cardId,started.execution.requestId,actor);
    expect(confirmed.execution.state).toBe("started");
    expect((await h.sql`SELECT state FROM card_execution_requests WHERE id=${started.execution.requestId}`)[0]!.state).toBe("succeeded");
  });
  it("confirms a pending request without overwriting a later done status",async()=>{
    const f=await fixture("pending");const first=await f.service.execute(input(f.cardId,"scan-late-done"));
    await recordWorkReceipt(h,first.execution.sessionId,"running",f.proof);
    await cards.startCardWork({actorKind:"agent",actorSessionId:first.execution.sessionId,cardId:f.cardId,
      expectedVersion:(await cards.getCard(f.cardId))!.card.version,idempotencyKey:"scan-accepted",execution:f.proof});
    await cards.setCardStatus({...actor,cardId:f.cardId,status:"done",expectedVersion:(await cards.getCard(f.cardId))!.card.version,idempotencyKey:"scan-finished"});
    await f.service.observePendingForNode("node",vi.fn());
    expect(await h.sql`SELECT state FROM card_execution_requests WHERE id=${first.execution.requestId}`).toEqual([{state:"succeeded"}]);
    expect((await cards.getCard(f.cardId))!.card.status).toBe("done");
  });
  it("scans only the requests targeting the given node",async()=>{
    const f=await fixture("pending");const mine=await f.service.execute(input(f.cardId,"scan-mine"));
    await recordWorkReceipt(h,mine.execution.sessionId,"running",f.proof);
    const otherCard=(await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"work",title:"다른 노드",request:"원문",assignee:{kind:"agent",agentId:"profile"},nodeId:"other",modelPreset:"model"})).operation.target_id;
    const otherService=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async card=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),
      launch:vi.fn(async(value:any)=>{await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${value.sessionId},'other','profile','initializing',${otherCard},'model')`;}),ensure:vi.fn()});
    const other=await otherService.execute(input(otherCard,"scan-other"));
    expect(other.execution.state).toBe("pending");
    await recordWorkReceipt(h,other.execution.sessionId,"running",{registrationId:"reg-other",executionCommandId:"cmd-other"});
    await f.service.observePendingForNode("node",vi.fn());
    expect(await h.sql`SELECT state FROM card_execution_requests WHERE id=${mine.execution.requestId}`).toEqual([{state:"succeeded"}]);
    expect(await h.sql`SELECT state FROM card_execution_requests WHERE id=${other.execution.requestId}`).toEqual([{state:"pending"}]);
  });
  it("warns and continues when one pending request fails observation",async()=>{
    const f=await fixture("pending");const broken=await f.service.execute(input(f.cardId,"scan-broken"));
    await h.sql`UPDATE sessions SET status='error' WHERE session_id=${broken.execution.sessionId}`;
    const okCard=(await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"work",title:"정상 확인",request:"원문",assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"})).operation.target_id;
    const okProof={registrationId:`reg-ok-${okCard}`,executionCommandId:`cmd-ok-${okCard}`};
    const okService=new CardExecutionService({sql:createFolderContentSqlAdapter(h.liveSql),cards,
      validate:async card=>({nodeId:card.node_id!,agentId:card.assignee_agent_id!,modelPreset:card.model_preset!}),
      launch:vi.fn(async(value:any)=>{await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${value.sessionId},'node','profile','initializing',${okCard},'model')`;}),ensure:vi.fn()});
    const ok=await okService.execute(input(okCard,"scan-ok"));
    expect(ok.execution.state).toBe("pending");
    await recordWorkReceipt(h,ok.execution.sessionId,"running",okProof);
    const warn=vi.fn();
    await okService.observePendingForNode("node",warn);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain(broken.execution.requestId);
    expect(await h.sql`SELECT state FROM card_execution_requests WHERE id=${ok.execution.requestId}`).toEqual([{state:"succeeded"}]);
    expect(await h.sql`SELECT state FROM card_execution_requests WHERE id=${broken.execution.requestId}`).toEqual([{state:"failed"}]);
  });
  it("settings save is atomic and refuses an assigned card",async()=>{
    const f=await fixture();const params={...input(f.cardId,"settings"),folderId:"target",nodeId:"next",agentId:"profile",modelPreset:"new"};
    await cards.saveExecutionSettings(params);
    expect((await cards.getCard(f.cardId))!.card).toMatchObject({folder_id:"target",node_id:"next",model_preset:"new"});
    const fresh=await fixture();await expect(cards.saveExecutionSettings({...params,...input(fresh.cardId,'rollback'),folderId:'missing-folder'})).rejects.toThrow();
    expect((await cards.getCard(fresh.cardId))!.card).toMatchObject({folder_id:'work',node_id:'node',model_preset:'model'});
    const owner=await fixture("ok",true);await expect(cards.saveExecutionSettings({...params,...input(owner.cardId,"assigned")})).rejects.toThrow("담당");
  });
  it("pending execution blocks settings changes",async()=>{
    const f=await fixture("pending");await f.service.execute(input(f.cardId,"pending-settings"));
    await h.sql`UPDATE cards SET status='queued' WHERE id=${f.cardId}`;
    await expect(cards.recordDispatch({cardId:f.cardId,sessionId:'automatic-competing',nodeId:'node',expectedVersion:(await cards.getCard(f.cardId))!.card.version})).rejects.toThrow('확인');
    await expect(cards.saveExecutionSettings({...input(f.cardId,"pending-write"),expectedVersion:(await cards.getCard(f.cardId))!.card.version,folderId:"target",nodeId:"next",agentId:"profile",modelPreset:"new"})).rejects.toThrow("확인");
  });
  it("keeps a running owner's card row and version on a late execution confirmation",async()=>{
    const f=await fixture("pending");
    const started=await f.service.execute(input(f.cardId,"late-confirmation"));
    await recordWorkReceipt(h,started.execution.sessionId,"running",f.proof);
    await cards.startCardWork({actorKind:"agent",actorSessionId:started.execution.sessionId,cardId:f.cardId,
      expectedVersion:(await cards.getCard(f.cardId))!.card.version,idempotencyKey:"late-start",execution:f.proof});
    await cards.setCardItems({actorKind:"agent",actorSessionId:started.execution.sessionId,cardId:f.cardId,
      expectedVersion:(await cards.getCard(f.cardId))!.card.version,idempotencyKey:"late-items",items:["항목 하나"]});
    const before=(await cards.getCard(f.cardId))!.card;
    expect(before).toMatchObject({status:"running",assignee_kind:"session",assignee_session_id:started.execution.sessionId});
    const checked=await f.service.observe(f.cardId,started.execution.requestId,actor);
    expect(checked.execution.state).toBe("started");
    const after=(await cards.getCard(f.cardId))!.card;
    expect(after.version).toBe(before.version);
    expect(after.status).toBe(before.status);
    expect(after.assignee_kind).toBe(before.assignee_kind);
    expect(after.assignee_session_id).toBe(before.assignee_session_id);
  });
  it("still starts a todo card and bumps its version on execution confirmation",async()=>{
    const f=await fixture("pending");
    const started=await f.service.execute(input(f.cardId,"early-confirmation"));
    await recordWorkReceipt(h,started.execution.sessionId,"running",f.proof);
    const before=(await cards.getCard(f.cardId))!.card;
    expect(before.status).toBe("todo");
    const checked=await f.service.observe(f.cardId,started.execution.requestId,actor);
    expect(checked.execution.state).toBe("started");
    const after=(await cards.getCard(f.cardId))!.card;
    expect(after.status).toBe("running");
    expect(after.version).toBe(before.version+1);
  });
  it("assigns the requesting session when execution confirmation changes the assignee",async()=>{
    const made=await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"work",title:"담당 교체",request:"요청",
      assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"});
    const cardId=made.operation.target_id;
    const sessionId=`confirm-${cardId}`;
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${sessionId},'node','profile','running',${cardId},'model')`;
    const before=(await cards.getCard(cardId))!.card;
    expect(before.assignee_kind).toBe("agent");
    await cards.recordExecution({actorKind:"system",actorSessionId:null,cardId,sessionId,requestId:"confirm-request",
      execution:{registrationId:"confirm-registration",executionCommandId:"confirm-command"},idempotencyKey:"confirm-assignee"});
    const after=(await cards.getCard(cardId))!.card;
    expect(after.assignee_kind).toBe("session");
    expect(after.assignee_session_id).toBe(sessionId);
    expect(after.status).toBe("running");
    expect(after.version).toBe(before.version+1);
  });
  it("turns off completion notice on a replacement assignee session command",async()=>{
    const warn=vi.fn();
    const createSession=vi.fn((payload:any)=>({node:{nodeId:"node"},command:{payload},modelPresetId:"model"}));
    const routeExisting=vi.fn(async(payload:any)=>({node:{nodeId:"node"},command:{payload}}));
    const bridge={sendPendingCommand:async(routed:any)=>{
      const payload=routed.command.payload;
      if(payload.type==="create_session"){
        await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,folder_id,model_preset)
          VALUES(${payload.agentSessionId},'node','profile','initializing',${payload.cardId},'work','model')
          ON CONFLICT(session_id) DO NOTHING`;
        return {type:"session_created",agentSessionId:payload.agentSessionId,status:"ok"};
      }
      return {type:"ack",status:"ok"};
    }};
    const runtime=await createCardDispatchRuntime({ resolveAccountLanguage: async () => undefined, defaultExecutionNodeId:()=>"node-a",
      sqlResolver:{resolveSql:async()=>h.liveSql,close:async()=>undefined},
      router:{selectNodeForCreate:({nodeId,profileId,modelPresetId}:{nodeId:string;profileId:string;modelPresetId?:string})=>({nodeId,profileId,modelPresetId:modelPresetId??"model"}),
        createSession,routeExistingSessionPendingCommand:routeExisting,waitForCreatedSession:async()=>true} as any,
      bridge:bridge as any,
      availability:{resolveForNode:()=>({available:true}),requireAvailable:()=>undefined} as any,
      notifier:{} as any,admin:{} as any,broadcaster:{append:()=>undefined} as any,warn,
      onFolderHeaderUpdated:async()=>undefined,
      resolveSessionOwner:async()=>null,findUserByEmail:async()=>null,
    });
    try{
      const cardId=(await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"work",title:"담당 교체 실행",request:"수행",
        assignee:{kind:"agent",agentId:"profile"},nodeId:"node",modelPreset:"model"})).operation.target_id;
      const caller=`replace-caller-${cardId}`,owner=`replace-owner-${cardId}`;
      await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,model_preset) VALUES(${caller},'node','profile','running','model')`;
      await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${owner},'node','profile','error',${cardId},'model')`;
      await h.sql`UPDATE cards SET assignee_kind='session',assignee_agent_id=NULL,assignee_session_id=${owner} WHERE id=${cardId}`;
      const dispatch=await runtime.workDispatchServiceProvider(async()=>undefined);
      const receipt=await dispatch.accept({kind:"replace",cardId,request:"이어 주세요",idempotencyKey:`replace-${cardId}`},{actorKind:"agent",actorSessionId:caller});
      await dispatch.kick(receipt);
      expect(warn).not.toHaveBeenCalled();
      expect(createSession).toHaveBeenCalledTimes(1);
      expect(createSession.mock.calls[0]![0]).toMatchObject({caller_session_id:caller,notify_completion:false,cardId});
    }finally{await runtime.dispatcher.drain();}
  });
});
