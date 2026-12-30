import { expect, it, onTestFinished } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { withQueryBudget } from "./helpers/with_query_budget.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { readCardBoardSessions, boardCandidatesQuery, loadBoardFacts, projectCardBoardSessions } from "../src/session/card_board_connections.js";
import { projectPolicy, projectTransitions, readPolicy, transitionsFromFacts } from "../src/cards/card_policy.js";
import { resolveRules } from "../src/cards/state/card_rules.js";
import { claimableCardSessions, claimableSessionsQuery } from "../src/cards/card_assignee.js";
import { detachSummary, projectDetachSummary } from "../src/cards/detach_agents.js";
import { prepareCardAttachments, projectCardAttachmentRows, projectCardQuestionRows, questionsFromFacts,
  projectLegacyAliases, projectAttachmentAssets } from "../src/cards/card_attachment_projection.js";

it.each([2,20])("loads board access in four reads for %i owners", async count => {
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
  const result = await withQueryBudget(sql,{maxQueries:4})(() => readCardBoardSessions(client,id));
  expect(result).toEqual(new Set(Array.from({length:count/2},(_,i)=>"s"+(2*i+1))));
});

it("matches preloaded review, claim, board, detach and attachment facts", async () => {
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
});
