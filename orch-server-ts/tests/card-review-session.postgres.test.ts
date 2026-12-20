import { afterAll, beforeAll, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { mutateCardRouteBody } from "../src/cards/card_route_body.js";
import { readBoardCards } from "../src/session/card_board_connections.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

let db: IsolatedPostgres;
let cards: CardControlPlaneService;
let reader: CardMcpReadService;
const actor = (actorSessionId:string) => ({actorKind:"agent" as const, actorSessionId});
const create = (creator:string, worker:string, reviewSessionId?:string, folderId="home") =>
  cards.createCard({...actor(creator), folderId, title:worker, request:"", reviewSessionId,
    idempotencyKey:"create-"+worker, assignee:{kind:"session",sessionId:worker}});
beforeAll(async () => {
  db = await openIsolatedPostgres({});
  const {sql} = db;
  await sql`INSERT INTO folders(id,name) VALUES ('home','Home'),('other','Other')`;
  await sql`INSERT INTO sessions(session_id,folder_id,node_id,metadata)
    SELECT id,'home','node',CASE WHEN id IN ('operator','unrelated','llm','limited')
      THEN '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb ELSE '[]'::jsonb END
    FROM unnest(ARRAY['operator','unrelated','limited','llm','chat','direct','a','b','c','d','e','f','parent','child']) id`;
  await sql`UPDATE sessions SET session_type='llm' WHERE session_id='llm'`;
  const adapted = createFolderContentSqlAdapter(sql as never);
  reader = new CardMcpReadService(adapted);
  cards = new CardControlPlaneService(adapted, {appendEventTx: async (tx,p) => {
    const [row] = await tx`SELECT event_append(${p.sessionId},${p.eventType},${p.payload},${p.searchableText},${p.createdAt},${p.dedupeKey ?? null}) AS id`;
    return Number(row!.id);
  }});
}, 90000);
afterAll(async()=>db?.cleanup());

it.each([["chat","direct"],["chat","abc"],["operator","def"]])("routes first review from %s through %s", async (creator, chain) => {
  let cardId = "";
  for (const worker of chain === "direct" ? [chain] : [...chain]) {
    const named = creator === "chat" ? "operator" : undefined;
    cardId = (await create(creator,worker,named)).operation.target_id;
    expect((await create(creator,worker,named)).operation.target_id).toBe(cardId);
    expect((await reader.getCard(cardId,{},null)).card).toMatchObject({reviewSessionId:"operator"});
    creator = worker;
  }
  await cards.requestCardReview({...actor(creator),cardId,reviewer:"supervisor",ask:"Check",report:"Ready"});
  expect(await db.sql`SELECT target_session_id FROM session_deliveries WHERE delivery_id LIKE ${"card-review:"+cardId+":%"}`)
    .toEqual([{target_session_id:"operator"}]);
  expect(await readBoardCards(createFolderContentSqlAdapter(db.sql as never),"operator")).toContainEqual(expect.objectContaining({id:cardId}));
  await expect(cards.setCardStatus({...actor("unrelated"),cardId,status:"review"})).rejects.toMatchObject({statusCode:403});
  await cards.setCardStatus({...actor("operator"),cardId,status:"review"});
  await cards.setCardStatus({...actor("operator"),cardId,status:"done"});
});

it("rejects invalid or foreign sessions and drops an ineligible inherited link",async()=>{
  const {sql}=db;
  const [member]=await sql`INSERT INTO users(email,is_admin) VALUES ('member@test.local',false) RETURNING id`;
  const folders=[{id:"home",parent_folder_id:null}];
  const [role]=await sql`INSERT INTO roles(name) VALUES ('member') RETURNING id`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','home','edit')`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${member!.id})`;
  const policy=await readFolderPolicy(sql,member!.id);
  const options={provider:{listFolders:async()=>folders},cardServiceProvider:async()=>cards};
  await expect(mutateCardRouteBody(options as never,"create_card",undefined,
    {folderId:"home",title:"forbidden",request:"",reviewSessionId:"operator",idempotencyKey:"foreign"},
    ()=>({restricted:true,policy}),()=>({actorKind:"user",actorUserId:member!.id,actorSessionId:null}))).rejects.toMatchObject({statusCode:403});
  for (const invalid of ["missing","chat","llm"])
    await expect(create("chat","parent",invalid)).rejects.toMatchObject({statusCode:422});
  expect(await sql`SELECT id FROM cards WHERE title IN ('forbidden','parent')`).toHaveLength(0);
  await sql`UPDATE sessions SET created_by_user_id=${member!.id} WHERE session_id='limited'`;
  const result=await mutateCardRouteBody(options as never,"create_card",undefined,
    {folderId:"home",title:"parent",request:"",reviewSessionId:"limited",idempotencyKey:"own",assignee:{kind:"session",sessionId:"parent"}},
    ()=>({restricted:true,policy}),()=>actor("chat"));
  expect(result.body).toMatchObject({card:{reviewSessionId:"limited"}});
  const id=(await create("parent","child",undefined,"other")).operation.target_id;
  expect((await reader.getCard(id,{},null)).card).toMatchObject({reviewSessionId:null});
  expect(await readBoardCards(createFolderContentSqlAdapter(sql as never),"limited")).not.toContainEqual(expect.objectContaining({id}));
});

it("installs the same nullable reference on fresh and pre-link cards",async()=>{
  const {sql}=db;
  const check=async()=>expect(await sql`SELECT a.attnotnull, c.confdeltype, c.confrelid='sessions'::regclass AS sessions
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.conrelid='cards'::regclass AND a.attname='review_session_id' AND c.contype='f'`)
    .toEqual([{attnotnull:false,confdeltype:"n",sessions:true}]);
  await check();
  await sql`ALTER TABLE cards DROP COLUMN review_session_id`;
  await sql.unsafe(readFileSync(new URL("../../packages/db-schema/sql/migrations/028_card_review_session.sql",import.meta.url),"utf8"));
  await check();
});
