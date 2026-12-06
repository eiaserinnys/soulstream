import Fastify from 'fastify';
import { beforeAll, afterAll, it, expect } from 'vitest';
import { createPagePostgresHarness, type PagePostgresHarness } from './page/page_postgres_harness.js';
import { createFolderContentSqlAdapter } from '../src/board/folder_content_sql.js';
import { CardControlPlaneService } from '../src/cards/card_control_plane_service.js';
import { registerCardRoutes } from '../src/cards/card_routes.js';
import { appendCardEventTx } from './card-work-postgres-fixture.js';
import { prepareCardDeliverySchema } from './card-reminder-postgres-fixture.js';

// Uses the existing disposable container, real routes, and event/operation provenance.
let h: PagePostgresHarness, cards: CardControlPlaneService;
const human={actorKind:'user' as const,actorSessionId:null,actorUserId:'director'};
let sequence=0;
const key=()=>`free-status-${++sequence}`;
beforeAll(async()=>{
 h=await createPagePostgresHarness(); await prepareCardDeliverySchema(h);
 await h.sql`INSERT INTO folders(id,name) VALUES('free','상태')`;
 await h.sql`ALTER TABLE sessions ADD COLUMN metadata JSONB`;
 await h.sql`INSERT INTO sessions(session_id,status) VALUES('owner','running'),('other','running')`;
 cards=new CardControlPlaneService(createFolderContentSqlAdapter(h.liveSql),{appendEventTx:appendCardEventTx});
},60000);
afterAll(async()=>h?.cleanup());
it.each(['user','agent'] as const)('allows reportless %s transitions with open questions, archive, completion and reopening',async actor=>{
 const made=await cards.createCard({...human,folderId:'free',title:'자유 상태',request:'원문',assignee:{kind:'session',sessionId:'owner'}});
 const id=made.operation.target_id;
 await h.sql`UPDATE cards SET archived=TRUE WHERE id=${id}`;
 await h.sql`INSERT INTO card_questions(id,card_id,session_id,text) VALUES(${key()},${id},'owner','미답')`;
 const app=Fastify();
 registerCardRoutes(app,{ nodeCredentials: null,provider:{listFolders:()=>[{id:'free'}],listSessionAssignments:()=>({})},accessProvider:{resolveAccess:()=>({restricted:false})},
  resolveDashboardUserId:()=>human.actorUserId,authBearerToken:'service',environment:'production',cardServiceProvider:async()=>cards});
 const headers=actor==='agent'?{authorization:'Bearer service','x-soulstream-agent-session-id':'owner'}:{};
 try {
  for(const resume of ['todo','queued','blocked','running','review','done','cancelled'] as const){
   let before=(await cards.getCard(id))!.card;
   const started=await app.inject({method:'POST',url:`/api/cards/${id}/status`,headers,payload:{status:resume,expectedVersion:before.version,idempotencyKey:key()}});
   expect(started.statusCode,started.body).toBe(200);
   before=(await cards.getCard(id))!.card;
   const held=await app.inject({method:'POST',url:`/api/cards/${id}/status`,headers,payload:{status:'on_hold',expectedVersion:before.version,idempotencyKey:key()}});
   expect(held.statusCode,held.body).toBe(200);
   expect((await cards.getCard(id))!.card.status).toBe('on_hold');
   before=(await cards.getCard(id))!.card;
   const resumed=await app.inject({method:'POST',url:`/api/cards/${id}/status`,headers,payload:{status:resume,expectedVersion:before.version,idempotencyKey:key()}});
   expect(resumed.statusCode,resumed.body).toBe(200);
   expect((await cards.getCard(id))!.card.status).toBe(resume);
  }
  for(const status of ['review','on_hold','done','running','cancelled','todo','queued','blocked'] as const){
   const before=(await cards.getCard(id))!.card;
   const changed=await app.inject({method:'POST',url:`/api/cards/${id}/status`,headers,payload:{status,expectedVersion:before.version,idempotencyKey:key()}});
   expect(changed.statusCode,changed.body).toBe(200);
   const detail=(await cards.getCard(id))!;
   expect(detail.card).toMatchObject({status,archived:true});expect(detail.reports).toEqual([]);expect(detail.questions[0]!.answer).toBeNull();
   if(status==='done')expect(detail.card).toMatchObject({completed_kind:actor,completed_session_id:actor==='agent'?'owner':null,completed_user_id:actor==='user'?'director':null,completed_at:expect.any(Date)});
   else expect(detail.card).toMatchObject({completed_kind:null,completed_session_id:null,completed_event_id:null,completed_user_id:null,completed_at:null});
   if(status==='blocked')expect(detail.card).toMatchObject({blocked_kind:null,blocked_detail:null,queue_position_key:null});
  }
  const before=(await cards.getCard(id))!;
  await cards.answerQuestion({...human,cardId:id,questionId:String(before.questions[0]!.id),answer:'확인',idempotencyKey:key()});
  expect((await cards.getCard(id))!.card.status).toBe('blocked');
 }finally{await app.close();}
});
it('lets a supervising persistent session complete a review card and refuses other attempts',async()=>{
 const metadata=(enabled:boolean)=>h.sql.json([{type:'persistent_session',value:{enabled}}]);
 await h.sql`INSERT INTO sessions(session_id,status,metadata) VALUES('pas','running',${metadata(true)}),('plain','running',${metadata(false)}),
  ('owner2','running',NULL),('owner3','running',NULL)`;
 const created=async(sessionId:string,title:string,assigneeSessionId:string)=>{
  const id=(await cards.createCard({actorKind:'agent',actorSessionId:sessionId,folderId:'free',title,request:'',assignee:{kind:'session',sessionId:assigneeSessionId}})).operation.target_id;
  const version=(await cards.getCard(id))!.card.version;
  await cards.setCardStatus({actorKind:'agent',actorSessionId:assigneeSessionId,cardId:id,status:'review',expectedVersion:version,idempotencyKey:key()});
  return id;
 };
 const supervised=await created('pas','감독 완료','owner');
 await cards.setCardStatus({actorKind:'agent',actorSessionId:'pas',cardId:supervised,status:'done',expectedVersion:(await cards.getCard(supervised))!.card.version,idempotencyKey:key()});
 expect((await cards.getCard(supervised))!.card).toMatchObject({status:'done',completed_kind:'agent',completed_session_id:'pas'});
 await cards.patchCard({...human,cardId:supervised,assignee:null});
 const other=await created('pas','비감독 완료','owner2');
 await expect(cards.setCardStatus({actorKind:'agent',actorSessionId:'other',cardId:other,status:'done',expectedVersion:(await cards.getCard(other))!.card.version,idempotencyKey:key()})).rejects.toMatchObject({statusCode:403});
 const plain=await created('plain','비영구 완료','owner3');
 await expect(cards.setCardStatus({actorKind:'agent',actorSessionId:'plain',cardId:plain,status:'done',expectedVersion:(await cards.getCard(plain))!.card.version,idempotencyKey:key()})).rejects.toMatchObject({statusCode:403});
});
it('keeps assignee authority, CAS and enum integrity for direct status changes',async()=>{
 const made=await cards.createCard({...human,folderId:'free',title:'권한',request:'',assignee:{kind:'session',sessionId:'owner'}});
 const id=made.operation.target_id;
 await expect(cards.setCardStatus({actorKind:'agent',actorSessionId:'other',cardId:id,status:'done',expectedVersion:1,idempotencyKey:key()})).rejects.toMatchObject({statusCode:403});
 await cards.setCardStatus({actorKind:'agent',actorSessionId:'owner',cardId:id,status:'done',expectedVersion:1,idempotencyKey:key()});
 await expect(cards.setCardStatus({...human,cardId:id,status:'todo',expectedVersion:1,idempotencyKey:key()})).rejects.toMatchObject({statusCode:409});
});
