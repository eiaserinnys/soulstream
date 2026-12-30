import { cardActivityQuery, projectActivityRows, projectCardActivity } from "../src/cards/card_latest_activity.js";
import { automaticReservationQuery, activeAutomaticReservation, projectAutomaticReservation } from "../src/cards/card_execution_service.js";
import { nowHistoryQuery, projectNowHistory, cardNowHistoryLatest } from "../src/cards/card_now_history.js";
import { cardDependenciesQuery, dependencySettingQuery, projectDependencies, readCardDependencies } from "../src/cards/card_dependencies.js";
import { outgoingLinksQuery, incomingLinksQuery, projectCardLinks, readCardLinks } from "../src/cards/card_links.js";
import { expect, it, onTestFinished } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createPagePostgresHarness } from "./page/page_postgres_harness.js";
import { withQueryBudget } from "./helpers/with_query_budget.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { readCardBoardSessions, boardCandidatesQuery, boardFactsQuery, loadBoardFacts, projectCardBoardSessions } from "../src/session/card_board_connections.js";
import { policySessionQuery, folderRulesQuery, policySourceQuery, currentReviewLinksQuery, projectSessionInfo, projectPolicy, projectTransitions, readPolicy, transitionsFromFacts } from "../src/cards/card_policy.js";
import { resolveRules } from "../src/cards/state/card_rules.js";
import { claimableCardSessions, claimableSessionsQuery } from "../src/cards/card_assignee.js";
import { detachSummary, detachTargetsQuery, projectDetachSummary } from "../src/cards/detach_agents.js";
import { prepareCardAttachments, projectCardAttachmentRows, projectCardQuestionRows, questionsFromFacts,
  attachmentAssetsQuery, legacyAliasesQuery, answerPreviewsQuery, projectAnswerPreviews, projectLegacyAliases, projectAttachmentAssets } from "../src/cards/card_attachment_projection.js";

it.each([2,20])("loads board access in one read for %i owners", async count => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const { sql } = db;
  const client = createFolderContentSqlAdapter(sql as never);
  const cards = new CardControlPlaneService(client, { appendEventTx: async () => { throw new Error("unexpected event"); } });
  await sql`INSERT INTO folders(id,name) VALUES ('f','Folder')`;
  const id = (await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"f",title:"Task",request:""})).operation.target_id;
  await sql`INSERT INTO users(id,email) SELECT md5(i::text)::uuid,i||'@example.test' FROM generate_series(1,${count}::int) i`;
  await sql`INSERT INTO roles(id,name) VALUES ('00000000-0000-0000-0000-000000000001','editor')`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES ('00000000-0000-0000-0000-000000000001','folder','f','edit')`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    SELECT '00000000-0000-0000-0000-000000000001','user',md5(i::text)::uuid FROM generate_series(1,${count}::int,2) i`;
  await sql`INSERT INTO sessions(session_id,folder_id,node_id,metadata,created_by_user_id)
    SELECT 's'||i,'f','node','[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb,md5(i::text)::uuid
    FROM generate_series(1,${count}::int) i`;
  await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_session_id)
    SELECT 'op'||i,'f','card',${id},'add_card_comment','s'||i FROM generate_series(1,${count}::int) i`;
  await sql`UPDATE sessions SET pas_kind='team',agent_id='missing' WHERE session_id='s2'`;
  const result = await withQueryBudget(sql,{maxQueries:1})(() => readCardBoardSessions(client,id));
  expect(result).toEqual(new Set(Array.from({length:count/2},(_,i)=>"s"+(2*i+1))));
});

it.each([2,20])("matches embedded card facts with %i candidates", async count => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const {sql} = db;
  const client = createFolderContentSqlAdapter(sql as never);
  const cards = new CardControlPlaneService(client, { appendEventTx: async () => { throw new Error("unexpected event"); } });
  const config = {version:1, ruleSet:"independent-review@1"};
  await sql`INSERT INTO folders(id,name,settings) VALUES ('f','Folder',${sql.json({cardRules:config})})`;
  const create = async (title:string) => (await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"f",title,request:""})).operation.target_id;
  const parent = await create("Parent");
  const id = await create("Review");
  const card = (await cards.getCard(id))!.card;
  expect(await detachSummary(client,card)).toEqual(projectDetachSummary(card,[]));
  await sql`INSERT INTO agent_profiles(agent_id,name) VALUES ('worker','Worker')`;
  await sql`INSERT INTO sessions(session_id,folder_id,node_id,model_preset,agent_id,metadata,pas_kind)
    VALUES ('writer','f','node','a','worker','[]',NULL),
           ('reader','f','node','b','worker','[]',NULL),
           ('team','f','node','a','worker','[{"type":"persistent_session","value":{"enabled":true}}]','team')`;
  await sql`INSERT INTO card_links(id,from_card_id,to_card_id,on_status,link_type,created_by_session_id)
    VALUES ('l',${id},${parent},'done','review','writer'),('old',${parent},${id},'done','previous','writer')`;
  await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_session_id,payload_json)
    VALUES ('reopen','f','card',${id},'set_card_status',NULL,'{"reopened_from":"done"}'),
           ('actor','f','card',${id},'add_card_comment','team','{}')`;
  expect(await readCardBoardSessions(client,id)).toEqual(new Set());
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    SELECT r.id,'agent_profile',p.principal_id FROM roles r,agent_profiles p WHERE r.system_key='admin' AND p.agent_id='worker'`;
  const sessions = await boardCandidatesQuery(client,id);
  const board = projectCardBoardSessions("f",sessions,await loadBoardFacts(client,sessions));
  expect(board).toEqual(new Set(["team"]));
  expect(await readCardBoardSessions(client,id)).toEqual(board);
  const actor = {actorKind:"agent" as const, actorSessionId:"reader"};
  const presets = () => ["a","b"].map(id=>({id,backend:id,available:true}));
  const policy = projectPolicy(actor,{rules:resolveRules(config),links:[],source:{link_type:"review",created_by_session_id:"writer"},
    info:{backend:"b"},writer:{backend:"a"}});
  expect(policy.facts["actor.independentOfSource"]).toBe(true);
  expect(await readPolicy(client,card,actor,presets)).toEqual(policy);
  expect(await projectTransitions(client,card,actor,presets)).toEqual(transitionsFromFacts(card,actor,policy,board,[],Date.now()));
  await sql`UPDATE cards SET assignee_kind='agent',assignee_agent_id='worker' WHERE id=${id}`;
  await sql`UPDATE sessions SET card_id=${id} WHERE session_id IN ('reader','writer')`;
  await sql`UPDATE sessions SET caller_session_id='reader' WHERE session_id='writer'`;
  const claims = await client`SELECT * FROM (${claimableSessionsQuery(client,id)}) eligible`;
  expect([...claims]).toEqual([{session_id:"reader"}]);
  expect(await claimableCardSessions(client,id)).toEqual(claims);
  await sql`INSERT INTO file_assets(id,storage_key,storage_purpose,storage_endpoint,storage_bucket,owner_kind,owner_key,
    registration_scope,source_session_id,original_name,mime_type,byte_size,upload_status)
    SELECT key,'private/'||key,'attachment','https://example.test','bucket','agent_session','reader',
    ${sql.json({type:"card",id})},'reader','image.png','image/png',8,status FROM (VALUES ('asset','committed'),('pending','pending')) a(key,status)`;
  await sql`INSERT INTO attachment_legacy_aliases(node_id,normalized_path,asset_id,original_path,availability)
    VALUES ('node','/legacy.png','asset','/legacy.png','resolved')`;
  const assets = projectAttachmentAssets(await sql<Parameters<typeof projectAttachmentAssets>[0][number][]>`SELECT * FROM file_assets`);
  const aliases = projectLegacyAliases(await sql<Parameters<typeof projectLegacyAliases>[0][number][]>`SELECT * FROM attachment_legacy_aliases`);
  const evidence = ["asset","pending","missing"].map(attachment_id=>({attachment_id,type:"image",label:"proof"}));
  const rows = [{id,request:"![image](/api/attachments/files?nodeId=node&path=%2Flegacy.png)",attachment_refs:evidence,items:[{evidence}]}];
  const projected = prepareCardAttachments(rows,assets).project(aliases);
  expect(projected[0]!.request).toContain("context_type=card");
  expect(await projectCardAttachmentRows(client,rows)).toEqual(projected);
  const questions = [{card_id:id,attachments:evidence}];
  expect(await projectCardQuestionRows(client,questions)).toEqual(questionsFromFacts(questions,assets,new Set()));

  await sql`INSERT INTO sessions(session_id,node_id,folder_id,metadata)
    SELECT 'extra'||i,'node','f','[]' FROM generate_series(1,${count - 1}::int) i`;
  await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_session_id)
    SELECT 'extra'||i,'f','card',${id},'add_card_comment','extra'||i FROM generate_series(1,${count - 1}::int) i`;
  await sql`INSERT INTO card_dependencies(card_id,depends_on_card_id) VALUES (${id},${parent})`;
  await sql`UPDATE cards SET status='running', request='Live request' WHERE id=${id}`;
  await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,payload_json)
    VALUES ('reserve','f','card',${id},'dispatch_card','{"session_id":"extra1"}'),
      ('now','f','card',${id},'update_card_now','{"text":"working","turn":"agent"}')`;
  await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,idempotency_key,payload_json)
    VALUES ('preview','f','card',${id},'ask_card_question','system','ask-preview:q','{"question_id":"q","previous":{}}')`;
  const previewQuestions = [{...questions[0]!,id:"q",session_id:null,revision:1}];
  const live = (await cards.getCard(id))!.card;
  const facts = await withQueryBudget(sql,{maxQueries:2})(async () => {
    const first = { source: policySourceQuery(client,id), folder: folderRulesQuery(client,"f"),
      candidates: boardCandidatesQuery(client,id), automatic: automaticReservationQuery(client,live) };
    const [head] = await client<{ [K in keyof typeof first]: Awaited<typeof first[K]> }[]>`
      SELECT (SELECT json_agg(x) FROM (${first.source}) x) AS source,
        (SELECT json_agg(x) FROM (${first.folder}) x) AS folder,
        (SELECT json_agg(x) FROM (${first.candidates}) x) AS candidates,
        (SELECT json_agg(x) FROM (${first.automatic}) x) AS automatic`;
    const queries = {
      board: boardFactsQuery(client,boardCandidatesQuery(client,id)),
      actor: policySessionQuery(client,actor.actorSessionId),
      writer: policySessionQuery(client,head!.source[0]?.created_by_session_id),
      reviews: currentReviewLinksQuery(client,id), claims: claimableSessionsQuery(client,id),
      targets: detachTargetsQuery(client,live,automaticReservationQuery(client,live)),
      assets: attachmentAssetsQuery(client,["asset","pending","missing"]),
      aliases: legacyAliasesQuery(client,[{nodeId:"node",path:"/legacy.png"}]),
      previews: answerPreviewsQuery(client,["ask-preview:q"]),
      activity: cardActivityQuery(client,[id]), history: nowHistoryQuery(client,id),
      dependencies: cardDependenciesQuery(client,[id]), settings: dependencySettingQuery(client),
      outgoing: outgoingLinksQuery(client,id), incoming: incomingLinksQuery(client,id),
    };
    const columns = Object.entries(queries).map(([key,query]) =>
      client`COALESCE((SELECT json_agg(x) FROM (${query}) x),'[]') AS ${client.unsafe(key)}`);
    const [rest] = await client<{ [K in keyof typeof queries]: Awaited<typeof queries[K]> }[]>`
      SELECT ${columns.reduce((a,b) => client`${a}, ${b}`)}`;
    return { ...head!, ...rest! };
  });
  expect(facts.candidates).toHaveLength(count);
  expect(projectCardBoardSessions("f",facts.candidates,facts.board[0]!)).toEqual(board);
  expect(projectAutomaticReservation(facts.automatic)).toBe("extra1");
  expect(await activeAutomaticReservation(client,live)).toBe("extra1");
  expect(facts.targets.map(t=>t.id)).toContain("extra1");
  expect(projectDetachSummary(live,facts.targets)).toEqual(await detachSummary(client,live));
  expect(facts.claims).toEqual(await claimableCardSessions(client,id));
  expect(projectPolicy(actor,{rules:resolveRules(facts.folder[0]?.policy),source:facts.source[0],
    info:projectSessionInfo(facts.actor[0],presets),writer:projectSessionInfo(facts.writer[0],presets),
    links:facts.reviews})).toEqual(await readPolicy(client,live,actor,presets));
  const embeddedAssets = projectAttachmentAssets(facts.assets);
  expect(prepareCardAttachments(rows,embeddedAssets).project(projectLegacyAliases(facts.aliases))).toEqual(projected);
  expect(projectAnswerPreviews(facts.previews)).toEqual(new Set(["q"]));
  expect(questionsFromFacts(previewQuestions,embeddedAssets,projectAnswerPreviews(facts.previews))).toEqual(await projectCardQuestionRows(client,previewQuestions));
  expect(projectActivityRows(rows,facts.activity)).toEqual(await projectCardActivity(sql as never,rows));
  expect(projectNowHistory(id,facts.history)).toEqual(await cardNowHistoryLatest(client,id));
  expect(projectDependencies(facts.dependencies,facts.settings[0])).toEqual(await readCardDependencies(client,[id]));
  expect(projectCardLinks(facts.outgoing,facts.incoming)).toEqual(await readCardLinks(client,id));
});

it("keeps team grants separate from owners and excludes ineligible sessions", async () => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const {sql} = db;
  const client = createFolderContentSqlAdapter(sql as never);
  const cards = new CardControlPlaneService(client, { appendEventTx: async () => { throw new Error("unexpected event"); } });
  await sql`INSERT INTO folders(id,name) VALUES ('f','Folder')`;
  const id = (await cards.createCard({actorKind:"user",actorSessionId:null,folderId:"f",title:"Task",request:""})).operation.target_id;
  expect(await readCardBoardSessions(client,id)).toEqual(new Set());
  await sql`INSERT INTO users(id,email,is_admin,disabled)
    SELECT md5(k)::uuid,k||'@example.test',k IN ('admin','disabled','llm','ordinary'),k='disabled'
    FROM unnest(ARRAY['direct','group','deny','admin','disabled','llm','ordinary']) k`;
  await sql`INSERT INTO agent_profiles(agent_id,name) VALUES ('boss','Boss'),('editor','Editor'),('none','None')`;
  await sql`INSERT INTO roles(id,name) VALUES (md5('edit')::uuid,'test-edit'),(md5('deny')::uuid,'test-deny')`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level,effect) VALUES
    (md5('edit')::uuid,'folder','f','edit','allow'),(md5('deny')::uuid,'folder','f',NULL,'deny')`;
  await sql`INSERT INTO groups(id,name) VALUES (md5('members')::uuid,'Members')`;
  await sql`INSERT INTO group_members(group_id,user_id) VALUES (md5('members')::uuid,md5('group')::uuid)`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES
    (md5('edit')::uuid,'user',md5('direct')::uuid),(md5('edit')::uuid,'group',md5('members')::uuid),
    (md5('edit')::uuid,'user',md5('deny')::uuid)`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    SELECT r.id,'agent_profile',p.principal_id FROM roles r,agent_profiles p
    WHERE (r.system_key='admin' AND p.agent_id='boss') OR (r.id=md5('edit')::uuid AND p.agent_id='editor')`;
  await sql`INSERT INTO sessions(session_id,node_id,folder_id,metadata,created_by_user_id,session_type,pas_kind,agent_id)
    SELECT k,'node','f',CASE WHEN k='ordinary' THEN '[]' ELSE '[{"type":"persistent_session","value":{"enabled":true}}]' END::jsonb,
      CASE WHEN team THEN md5('admin')::uuid ELSE md5(k)::uuid END,CASE WHEN k='llm' THEN 'llm' END,
      CASE WHEN team THEN 'team' END,k FROM (SELECT k,k IN ('boss','editor','none','missing') AS team FROM
      unnest(ARRAY['direct','group','deny','admin','disabled','llm','ordinary','boss','editor','none','missing']) k) t`;
  await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_session_id)
    SELECT session_id,'f','card',${id},'add_card_comment',session_id FROM sessions`;
  expect(await readCardBoardSessions(client,id)).toContain("deny");
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    VALUES (md5('deny')::uuid,'user',md5('deny')::uuid)`;
  expect(await readCardBoardSessions(client,id)).toEqual(new Set(["direct","group","admin","boss","editor"]));
});

it.each([false,true])("accepts knowledge folders and requires a home owner (currentSchema=%s)", async currentSchema => {
  const { sql, cleanup } = await createPagePostgresHarness({ currentSchema });
  onTestFinished(cleanup);
  const [folder] = await sql`INSERT INTO folders(id,name,kind) VALUES ('k','Knowledge','knowledge')
    RETURNING kind,home_user_id`;
  expect(folder).toEqual({ kind: "knowledge", home_user_id: null });
  await expect(sql`INSERT INTO folders(id,name,kind) VALUES ('h','Home','home')`).rejects.toMatchObject({ code: "23514" });
});
