import { expect, it, onTestFinished } from "vitest";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { readBoardCards, readCardBoardSessions } from "../src/session/card_board_connections.js";
import { PersistentReportService } from "../src/session/persistent_report_service.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

const human = {actorKind:"user" as const, actorSessionId:null};
const worker = {actorKind:"agent" as const, actorSessionId:"worker"};
const board = {actorKind:"agent" as const, actorSessionId:"board"};

it.each(["move","revoke","view","disable","edit","admin"])("board access after %s", async (change) => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const {sql} = db;
  const adapted = createFolderContentSqlAdapter(sql as never);
  const cards = new CardControlPlaneService(adapted, {appendEventTx: async (tx,p) => {
    const [row] = await tx`SELECT event_append(${p.sessionId},${p.eventType},${p.payload},${p.searchableText},${p.createdAt},${p.dedupeKey ?? null}) AS id`;
    return Number(row!.id);
  }});
  const reports = new PersistentReportService(adapted, () => {});
  await sql`INSERT INTO folders(id,name) VALUES ('home','Home'),('other','Other')`;
  const [user] = await sql`INSERT INTO users(email,is_admin) VALUES ('board@example.test',${change==="admin"}) RETURNING id`;
  const [role] = await sql`INSERT INTO roles(name) VALUES ('editor') RETURNING id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${user!.id})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','home','edit')`;
  if (change==="edit") await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','other','edit')`;
  await sql`INSERT INTO sessions(session_id,folder_id,node_id,metadata,created_by_user_id)
    VALUES ('board','home','node','[{"type":"persistent_session","value":{"enabled":true}}]',${user!.id}),
      ('worker','home','node','[]',DEFAULT)`;
  const cardId = (await cards.createCard({...board,folderId:"home",title:"작업",request:"",
    assignee:{kind:"session",sessionId:"worker"}})).operation.target_id;
  async function ask(text:string, allowed:boolean) {
    await cards.askQuestion({...worker,cardId,text,options:["확인"]});
    const questionId = String((await cards.getCard(cardId))!.questions.find(q=>q.text===text)!.id);
    expect((await reports.placeQuestion(cardId,questionId)).placed).toEqual(allowed ? ["board"] : []);
    expect((await reports.get("board")).map(e=>e.key)).toEqual(allowed ? ["cq_"+questionId] : []);
    return questionId;
  }
  const first = await ask("첫 질문",true);
  const allowed = change==="edit" || change==="admin";
  if (change==="move" || allowed) {
    await cards.moveCard({...human,cardId,folderId:"other"});
    await reports.syncCard(cardId);
  } else {
    if (change==="disable") await sql`UPDATE users SET disabled=true WHERE id=${user!.id}`;
    if (change==="view") await sql`UPDATE role_entries SET level='view' WHERE role_id=${role!.id}`;
    if (change==="revoke") await sql`DELETE FROM role_assignments WHERE role_id=${role!.id}`;
    await reports.syncActiveBoards(message=>{throw new Error(message);});
  }
  const detail = await new CardMcpReadService(adapted).getCard(cardId,{},null);
  expect(detail.card).toMatchObject({reviewSessionId:change==="move" ? null : "board"});
  expect((await reports.get("board")).map(e=>e.key)).toEqual(allowed ? ["cq_"+first] : []);
  expect(await readCardBoardSessions(adapted,cardId)).toEqual(new Set(allowed ? ["board"] : []));
  expect((await readBoardCards(adapted,"board")).map(c=>c.id)).toEqual(allowed ? [cardId] : []);
  await cards.answerQuestion({...human,cardId,questionId:first,answer:"확인"});
  const deliveries = () => sql`SELECT delivery_id FROM session_deliveries WHERE target_session_id='board'`;
  const before = await deliveries();
  const second = await ask("다음 질문",allowed);
  if (!allowed) expect(await deliveries()).toEqual(before);
  await cards.answerQuestion({...human,cardId,questionId:second,answer:"확인"});
  const review = cards.requestCardReview({...worker,cardId,reviewer:"supervisor",ask:"검수",report:"준비"});
  if (allowed) await review;
  else await expect(review).rejects.toMatchObject({statusCode:422});
  expect((await deliveries()).filter(d=>d.delivery_id.startsWith("card-review:"))).toHaveLength(allowed ? 1 : 0);
  await cards.setCardStatus({...human,cardId,status:"review"});
  await reports.syncCard(cardId);
  expect((await reports.get("board")).map(e=>e.key)).toEqual(allowed ? ["card_"+cardId] : []);
  const done = cards.setCardStatus({...board,cardId,status:"done"});
  if (allowed) await done;
  else await expect(done).rejects.toMatchObject({statusCode:403});
});
