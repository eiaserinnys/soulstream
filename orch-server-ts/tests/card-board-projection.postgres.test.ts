import { afterAll,beforeAll,beforeEach,expect,it,vi } from "vitest";
import { createPagePostgresHarness,type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { appendCardEventTx,prepareCardWorkSchema } from "./card-work-postgres-fixture.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { PersistentReportService } from "../src/session/persistent_report_service.js";
import { readFile } from "node:fs/promises";
let h:PagePostgresHarness,cards:CardControlPlaneService,reports:PersistentReportService;
const publish=vi.fn();
const agent={actorKind:"agent" as const,actorSessionId:"pas"};
beforeAll(async()=>{
  h=await createPagePostgresHarness();await prepareCardWorkSchema(h);
  const schema=await readFile(new URL("../../packages/db-schema/sql/schema.sql",import.meta.url),"utf8");
  const start=schema.indexOf("CREATE OR REPLACE FUNCTION session_apply_metadata_entry(");
  await h.sql.unsafe(schema.slice(start,schema.indexOf("$$;",start)+3));
  await h.sql`INSERT INTO folders(id,name) VALUES('projection','판 계산')`;
  const sql=createFolderContentSqlAdapter(h.liveSql);
  cards=new CardControlPlaneService(sql,{appendEventTx:appendCardEventTx},undefined,undefined,publish);
  reports=new PersistentReportService(sql,publish);
},60000);
beforeEach(async()=>{
  await h.sql`DELETE FROM folder_operations`;await h.sql`DELETE FROM cards`;await h.sql`DELETE FROM sessions`;
  await h.sql`INSERT INTO sessions(session_id,agent_id,metadata) VALUES('pas','worker','[{"type":"persistent_session","value":{"enabled":true}}]')`;
});
afterAll(async()=>h?.cleanup());
async function make(){return (await cards.createCard({...agent,folderId:"projection",title:"카드",request:"검증",assignee:{kind:"session",sessionId:"pas"}})).operation.target_id;}
async function ask(id:string){await cards.askQuestion({...agent,cardId:id,text:"진행?",options:["진행"]});return String((await cards.getCard(id))!.questions[0]!.id);}
it("clears legacy direct and closed question entries at boot for boards with and without cards",async()=>{
  await h.sql`INSERT INTO sessions(session_id,agent_id,metadata) VALUES('empty','worker','[{"type":"persistent_session","value":{"enabled":true}}]')`;
  const id=await make();const q=await ask(id);
  const stale=(await reports.get("pas")).find(e=>e.key===`cq_${q}`)!;
  await cards.answerQuestion({actorKind:"user",actorSessionId:null,cardId:id,questionId:q,answer:"진행"});
  await cards.setCardStatus({actorKind:"user",actorSessionId:null,cardId:id,status:"review"});
  const direct={key:"todo_login",kind:"ask",title:"로그인",context:"",action:"",options:["했어"],card_numbers:[],state:"open",answer:"",updated_at:new Date().toISOString()};
  const report={type:"persistent_report",value:{entries:[direct,stale]}};
  await h.sql`SELECT session_apply_metadata_entry('pas',${JSON.stringify(report)},'persistent_report',NOW())`;
  await h.sql`SELECT session_apply_metadata_entry('empty',${JSON.stringify(report)},'persistent_report',NOW())`;
  const warn=vi.fn();await reports.syncActiveBoards(warn);
  expect((await reports.get("pas")).map(e=>e.key)).toEqual([`card_${id}`]);
  expect(await reports.get("empty")).toEqual([]);
  expect(await reports.syncBoard("pas")).toMatchObject({ok:true,changed:false});
  expect(await reports.syncBoard("empty")).toMatchObject({ok:true,changed:false});
  expect(warn).not.toHaveBeenCalled();
});
it.each(["done","cancelled","on_hold"] as const)("restores questions after reopening %s",async status=>{
  const id=await make();const q=await ask(id);
  await cards.setCardStatus({actorKind:"user",actorSessionId:null,cardId:id,status});
  expect(await reports.get("pas")).toEqual([]);
  await cards.setCardStatus({actorKind:"user",actorSessionId:null,cardId:id,status:"awaiting_verification",wakeAt:new Date(Date.now()+60000).toISOString(),waitingFor:"검증"});
  expect((await reports.get("pas")).map(e=>e.key)).toEqual([`cq_${q}`]);
});
it("rejects deletion of a question entry with the report error shape",async()=>{
  const id=await make();const q=await ask(id);
  // Production normally places the question via its question callback.
  await reports.placeQuestion(id,q);
  expect(await reports.remove("pas",`cq_${q}`)).toMatchObject({ok:false,code:"INVALID_REPORT",errors:[{path:"key",reason:"질문 장은 답하거나 철회하면 내려갑니다"}]});
});
it("shows a blocked card again despite a stored dismissal record that matches it",async()=>{
  const id=await make();await cards.setCardStatus({...agent,cardId:id,status:"blocked",blockedKind:"no_report"});
  const card=(await h.sql`SELECT status,blocked_kind,status_changed_at FROM cards WHERE id=${id}`)[0]!;
  const record={card_id:id,status:card.status,blocked_kind:card.blocked_kind,status_changed_at:new Date(card.status_changed_at).toISOString()};
  await h.sql`SELECT session_apply_metadata_entry('pas',${JSON.stringify({type:"persistent_report",value:{entries:[],dismissed_cards:[record]}})},'persistent_report',NOW())`;
  expect(await reports.get("pas")).toEqual([]);
  expect(await reports.syncBoard("pas")).toMatchObject({ok:true,changed:true});
  expect((await reports.get("pas")).map(e=>e.key)).toEqual([`card_${id}`]);
});
it("rebuilds from current facts on PAS activation and at boot",async()=>{
  await h.sql`UPDATE sessions SET metadata='[]' WHERE session_id='pas'`;
  const id=await make();const q=await ask(id);
  expect(await reports.get("pas")).toEqual([]);
  await h.sql`UPDATE sessions SET metadata='[{"type":"persistent_session","value":{"enabled":true}}]' WHERE session_id='pas'`;
  await reports.acceptNodeEvents([{type:"node_session_event",nodeId:"node",data:{agentSessionId:"pas",event:{type:"metadata",metadata_type:"persistent_session",value:{enabled:true}}}}]);
  expect((await reports.get("pas")).map(e=>e.key)).toEqual([`cq_${q}`]);
  const before=await reports.get("pas");
  const metadata=[{type:"persistent_session",value:{enabled:true}},{type:"persistent_report",value:{entries:[{...before[0]!,key:"cq_stale"}]}}];
  await h.sql`UPDATE sessions SET metadata=${h.sql.json(metadata as never)} WHERE session_id='pas'`;
  const warn=vi.fn();await reports.syncActiveBoards(warn);
  expect(await reports.get("pas")).toEqual(before);
  expect(warn).not.toHaveBeenCalled();
  expect(await reports.syncBoard("pas")).toMatchObject({ok:true,changed:false});
});
it("projects the same entries to every board and multiple questions from the DB",async()=>{
  await h.sql`INSERT INTO sessions(session_id,agent_id,metadata) VALUES('second','worker','[{"type":"persistent_session","value":{"enabled":true}}]')`;
  const id=await make();
  await cards.addComment({actorKind:"user",actorSessionId:"second",cardId:id,body:"감독 참여"});
  await cards.setCardStatus({...agent,cardId:id,status:"blocked",blockedKind:"no_report"});
  expect((await reports.get("second")).map(e=>e.key)).toEqual([`card_${id}`]);
  expect((await reports.remove("pas",`card_${id}`)).ok).toBe(false);
  await cards.updateCardNow({...agent,cardId:id,now:"상황 갱신",turn:"agent"});
  expect(await reports.get("pas")).toHaveLength(1);
  expect(await reports.get("second")).toHaveLength(1);
  await ask(id);await cards.askQuestion({...agent,cardId:id,text:"두 번째",options:["확인"]});
  expect((await reports.get("pas")).filter(e=>e.key.startsWith("cq_"))).toHaveLength(2);
  expect((await reports.get("second")).filter(e=>e.key.startsWith("cq_"))).toHaveLength(2);
  await cards.patchCard({...agent,cardId:id,archived:true});
  expect(await reports.get("pas")).toEqual([]);expect(await reports.get("second")).toEqual([]);
});
