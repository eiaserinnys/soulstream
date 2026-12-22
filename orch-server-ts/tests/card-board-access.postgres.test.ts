import { grantMoveFixtureAccess } from "./helpers/move_access_fixture.js";
import { FlatFolderContentHost } from "../src/board/flat_folder_content_host.js";
import { registerBoardItemRoutes } from "../src/board/board_item_routes.js";
import { MarkdownDocumentService } from "../src/board/markdown_document_service.js";
import { SessionFolderMoveRepository } from "../src/session/session_folder_move_repository.js";
import { SessionFolderMoveService } from "../src/session/session_folder_move_service.js";
import { createLiveDbSqlResolver, type LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { expect, it, onTestFinished } from "vitest";
import Fastify from "fastify";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { readBoardCards, readCardBoardSessions } from "../src/session/card_board_connections.js";
import { PersistentReportService } from "../src/session/persistent_report_service.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createAuthAudit } from "../src/audit/auth_audit.js";
import { registerBoardHttpAudit } from "../src/audit/board_http_audit.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";

const human = {actorKind:"user" as const, actorSessionId:null};
const worker = {actorKind:"agent" as const, actorSessionId:"worker"};
const board = {actorKind:"agent" as const, actorSessionId:"board"};

it("records card updates and moves atomically and folds repeated opens", async () => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const { sql } = db;
  const adapted = createFolderContentSqlAdapter(sql as never);
  const cards = new CardControlPlaneService(adapted, { appendEventTx: async () => { throw new Error("Human actions do not append session events"); } });
  await sql`INSERT INTO folders(id,name) VALUES ('source','Source'),('target','Target')`;
  const [user] = await sql`INSERT INTO users(email) VALUES ('audit@example.test') RETURNING id`;
  const actor = { ...human, actorUserId: String(user!.id) };
  const cardId = (await cards.createCard({ ...actor, folderId: "source", title: "Before", request: "" })).operation.target_id;
  await cards.patchCard({ ...actor, cardId, title: "After" });
  await cards.moveCard({ ...actor, cardId, folderId: "target" });
  const entries = await sql`
    SELECT action, item_title, item_category, user_id FROM audit_entries
    WHERE item_id = ${cardId} AND action IN ('card.update', 'card.move') ORDER BY id
  `;
  expect([...entries]).toEqual([
    { action: "card.update", item_title: "After", item_category: "source", user_id: user!.id },
    { action: "card.move", item_title: "After", item_category: "target", user_id: user!.id },
  ]);
  const result = await executeMcpTool({
    resolveOwnerAccess: async () => ({ restricted: false }),
    cards: {
      provider: { listFolders: async () => [] },
      cardServiceProvider: async () => cards,
    },
  } as unknown as McpHostOptions, "add_card_comment", { card_id: cardId, text: "External note" }, {
    principal: "external", nodeId: "local", callerSessionId: null,
    ownedAgent: { agentId: "external-agent", ownerEmail: "audit@example.test", credentialId: "credential" },
  });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  const [commentAudit] = await sql`
    SELECT channel, user_id, agent_owner_user_id, agent_profile_id, agent_session_id
    FROM audit_entries WHERE item_id = ${cardId} AND action = 'card.add_comment'
  `;
  expect(commentAudit).toEqual({
    channel: "mcp", user_id: user!.id, agent_owner_user_id: user!.id,
    agent_profile_id: "external-agent", agent_session_id: null,
  });
  await sql`ALTER TABLE audit_entries ADD CHECK (item_title IS DISTINCT FROM 'Rejected')`;
  await expect(cards.patchCard({ ...actor, cardId, title: "Rejected" })).rejects.toThrow();
  expect((await cards.getCard(cardId))?.card.title).toBe("After");
  const app = Fastify();
  const audit = createAuthAudit({ resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} });
  registerBoardHttpAudit(app, audit, () => "audit@example.test");
  app.addHook("onClose", () => audit.close());
  registerCardRoutes(app, {
    provider: {
      listFolders: () => [{ id: "source", name: "Source" }, { id: "target", name: "Target" }],
      listSessionAssignments: () => ({}),
    },
    accessProvider: { resolveAccess: () => ({ restricted: false }) },
    nodeCredentials: null,
    cardServiceProvider: async () => cards,
  } as FolderRouteOptions);
  try {
    for (let i = 0; i < 2; i++) {
      expect((await app.inject({ url: `/api/cards/${cardId}` })).statusCode).toBe(200);
    }
  } finally {
    await app.close();
  }
  const reads = await sql`SELECT read_count FROM audit_entries WHERE item_id = ${cardId} AND entry_type = 'read'`;
  expect(reads.map(row => row.read_count)).toEqual([2]);
});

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
    await cards.moveCard({...human,cardId,folderId:"other", ...(change === "move" ? { confirmAccessLoss: true } : {})});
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

it("requires confirmation when a card move removes its assignee's access", async () => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const { sql } = db;
  const cards = new CardControlPlaneService(createFolderContentSqlAdapter(sql as never), {
    appendEventTx: async () => { throw new Error("Human actions do not append session events"); },
  });
  await sql`INSERT INTO folders(id,name) VALUES ('source','Source'),('target','Target')`;
  const [user] = await sql`INSERT INTO users(email,display_name) VALUES ('assignee@example.test','Assignee') RETURNING id`;
  const [admin] = await sql`INSERT INTO users(email,is_admin) VALUES ('admin-mover@example.test',true) RETURNING id`;
  const [role] = await sql`INSERT INTO roles(name) VALUES ('reader') RETURNING id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${user!.id})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','source','use')`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder_root',NULL,'view')`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,effect) VALUES (${role!.id},'folder','target','deny')`;
  const cardId = (await cards.createCard({
    ...human, folderId: "source", title: "Assigned card", request: "",
    assignee: { kind: "human", userId: String(user!.id) },
  })).operation.target_id;

  const app = Fastify();
  onTestFinished(() => app.close());
  registerCardRoutes(app, {
    provider: {
      listFolders: () => [{ id: "source", name: "Source" }, { id: "target", name: "Target" }],
      listSessionAssignments: () => ({}),
    },
    accessProvider: { resolveAccess: () => ({ restricted: false }) },
    nodeCredentials: null,
    resolveDashboardUserId: () => String(admin!.id),
    cardServiceProvider: async () => cards,
  } as FolderRouteOptions);

  const resolver = createLiveDbSqlResolver({ sql: sql as unknown as LivePostgresSql });
  const host = new FlatFolderContentHost(resolver, new MarkdownDocumentService(resolver, async () => {}),
    new SessionFolderMoveService({ repository: new SessionFolderMoveRepository(resolver) }), async () => {}, async () => {});
  registerBoardItemRoutes(app, {
    host, accessProvider: { resolveAccess: () => ({ restricted: false }) },
    provider: {
      listFolders: () => [], listBoardItems: async () => [],
      getBoardItemById: async () => null, getPrimarySessionBoardItem: async () => null,
      getCatalogSnapshot: async () => ({ folders: [], boardItems: [] }),
    },
  });
  const preview = await app.inject({ method: "POST", url: "/api/access/move-preview",
    payload: { kind: "card", ids: [cardId], folderId: "target" } });
  expect(preview.statusCode).toBe(200);
  expect(preview.json()).toEqual({ people: [{ userId: user!.id, name: "Assignee", level: "use" }] });
  expect((await cards.getCard(cardId))?.card.folder_id).toBe("source");

  const move = (confirmAccessLoss?: boolean) => app.inject({
    method: "POST", url: `/api/cards/${cardId}/move`,
    payload: { folderId: "target", confirmAccessLoss, idempotencyKey: "move-assigned-card" },
  });
  const refused = await move();
  expect(refused.statusCode).toBe(409);
  expect(refused.json().detail.error).toMatchObject({
    code: "ACCESS_LOSS", people: [{ userId: user!.id, name: "Assignee", level: "use" }],
  });
  expect((await cards.getCard(cardId))?.card.folder_id).toBe("source");
  expect((await move(true)).statusCode).toBe(200);
  expect((await cards.getCard(cardId))?.card.folder_id).toBe("target");
  expect((await move(true)).statusCode).toBe(200);
  const operations = await sql`SELECT payload_json FROM folder_operations WHERE idempotency_key = 'move-assigned-card'`;
  expect(operations).toEqual([{ payload_json: { folder_id: "target", after_card_id: null } }]);
  const audits = await sql`SELECT reason FROM audit_entries WHERE action = 'card.move' AND item_id = ${cardId}`;
  expect(audits).toEqual([{ reason: expect.stringContaining(String(user!.id)) }]);
});

it.each(["shared access", "Admin only"])("moves without confirmation with %s", async scenario => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const { sql } = db;
  const cards = new CardControlPlaneService(createFolderContentSqlAdapter(sql as never), {
    appendEventTx: async () => { throw new Error("Human actions do not append session events"); },
  });
  await sql`INSERT INTO folders(id,name) VALUES ('source','Source'),('target','Target')`;
  if (scenario === "shared access") {
    await grantMoveFixtureAccess(sql, "source");
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
      SELECT id,'folder','target','view' FROM roles WHERE name = 'move fixture reader'`;
  } else {
    expect(await sql`SELECT id FROM users WHERE NOT is_admin`).toEqual([]);
  }

  const cardId = (await cards.createCard({ ...human, folderId: "source", title: "Card", request: "" })).operation.target_id;
  await expect(cards.moveCard({ ...human, cardId, folderId: "target" }))
    .resolves.toMatchObject({ snapshot: { folder: { id: "target" } } });
  const [audit] = await sql`SELECT reason FROM audit_entries WHERE item_id = ${cardId} AND action = 'card.move'`;
  expect(audit?.reason).toBeNull();
});
