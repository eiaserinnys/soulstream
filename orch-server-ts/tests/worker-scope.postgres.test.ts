import { expect, it } from "vitest";
import Fastify from "fastify";
import { createAuthAudit } from "../src/audit/auth_audit.js";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import { evaluateFolders } from "../src/board/folder_policy.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createSessionCommandAudit } from "../src/audit/session_command_audit.js";
import { registerSessionActionCommandRoutes, type SessionActionCommandRouteOptions } from "../src/session/session_action_command_routes.js";
import { createLiveDbCatalogRepository } from "../src/runtime/live_db_catalog_repository.js";
import { SessionFolderMoveService } from "../src/session/session_folder_move_service.js";
import { SessionFolderMoveRepository } from "../src/session/session_folder_move_repository.js";
import { SessionDeletionService } from "../src/session/session_deletion_service.js";
import { SessionDeletionRepository } from "../src/session/session_deletion_repository.js";
import { registerSessionCatalogRoutes } from "../src/session/session_catalog_routes.js";
import { withSessionCatalogMutationBroadcasts } from "../src/runtime/live_session_catalog_mutation_broadcaster.js";
import { SessionMutationRepository } from "../src/control_plane/repositories/session_mutation_repository.js";
import { FlatFolderContentHost } from "../src/board/flat_folder_content_host.js";
import { MarkdownDocumentService } from "../src/board/markdown_document_service.js";
import { registerFlatFolderContentRoutes } from "../src/board/flat_folder_content_routes.js";
import { InMemorySseReplayBroadcaster } from "../src/sse/replay_broadcaster.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import { PendingNodeCommandTimeoutError } from "../src/node/pending_commands.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import {
  SessionReadCompositeRepository,
  createSessionStartSources,
} from "../src/control_plane/repositories/session_read_composite.js";

it("excludes hidden folders, running sessions and assigned cards before sending the bundle", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    for (const id of ["A", "B"]) {
      await sql`INSERT INTO folders(id,name) VALUES (${id},${id})`;
      await sql`INSERT INTO sessions(session_id,folder_id,status) VALUES (${id},${id},'running')`;
    }
    await sql`INSERT INTO sessions(session_id,folder_id,status) VALUES ('caller','A','running')`;
    await sql`INSERT INTO cards(id,title,position_key,folder_id,assignee_kind,assignee_session_id)
      VALUES ('hidden','Hidden','a','B','session','caller')`;
    const reads = new SessionReadCompositeRepository(
      new SessionReadRepository(sql as never),
      {} as never,
      {} as never,
      createSessionStartSources(sql as never),
    );
    const member = await reads.getSessionStartBundle("caller", 15, ["A"]);
    expect(member.folders.map((f) => f.id)).toEqual(["A"]);
    expect(member.resumeContext.runningSessions).toMatchObject({
      total: 1,
      sessions: [{ session_id: "A" }],
    });
    expect(member.assignedCardContext).toMatchObject({ total: 0, cards: [] });
    const admin = await reads.getSessionStartBundle("caller", 15);
    expect(admin.resumeContext.runningSessions.total).toBe(2);
    expect(admin.assignedCardContext.cards[0]?.id).toBe("hidden");
  } finally {
    await db.cleanup();
  }
}, 60000);

it("attributes HTTP deletes, admin moves and flat board mutations to the authenticated user", async () => {
  const db = await openIsolatedPostgres({ max: 4 });
  const app = Fastify();
  const { sql } = db;
  const resolver = { resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} };
  const deletion = new SessionDeletionService({ repository: new SessionDeletionRepository(resolver) });
  const moves = new SessionFolderMoveService({ repository: new SessionFolderMoveRepository(resolver) });
  const runtime = new SessionMutationRepository(sql, deletion);
  const repository = createLiveDbCatalogRepository({ sqlResolver: resolver, sessionDeletion: deletion, sessionMoves: moves });
  const provider = withSessionCatalogMutationBroadcasts(repository.sessionCatalogProvider, repository.folderRouteProvider,
    new InMemorySseReplayBroadcaster(), {
      isNodeConnected: () => true,
      sendDeleteCommand: async payload => {
        await runtime.deleteSession({ sessionId: payload.agentSessionId, idempotencyKey: `worker-delete:${payload.agentSessionId}`, auditContextId: payload.auditContextId });
        return { status: "ok", deleted: true };
      },
    });
  const resolveUser = () => "admin@example.test";
  const documents = new MarkdownDocumentService(resolver, async () => {});
  const host = new FlatFolderContentHost(resolver, documents, moves, async () => {}, async () => {});
  registerSessionCatalogRoutes(app, { provider, resolveUser });
  registerFlatFolderContentRoutes(app, { host, resolveUser, authBearerToken: "fixture", nodeCredentials: null });
  try {
    const [user] = await sql`INSERT INTO users(email,is_admin) VALUES ('admin@example.test',true) RETURNING id`;
    await sql`INSERT INTO folders(id,name) VALUES ('source','Source'),('target','Target')`;
    await sql`INSERT INTO sessions(session_id,folder_id,node_id,status) VALUES
      ('delete-me','source','node','done'),('move-me','source','node','done'),
      ('flat-move','source','node','done'),('background','source','node','done'),
      ('agent-delete','source','node','done')`;
    const callerId = "47315a42-8b1a-495a-9900-9c11fa8f40f5";
    await sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,created_by_user_id)
      VALUES (${callerId},'source','node','agent-profile',${user!.id})`;
    await documents.create({ documentId: "doc", folderId: "source", title: "Document", body: "" });
    await sql`INSERT INTO board_items(id,folder_id,item_type,item_id,membership_kind,metadata)
      VALUES ('asset','source','asset','asset-id','primary','{"title":"Asset"}'),
      ('view','source','custom_view','view-id','primary','{"title":"View"}')`;
    const flat = (operation: string, payload: Record<string, unknown>) => app.inject({
      method: "POST", url: `/internal/folder-content/${operation}`,
      headers: { authorization: "Bearer fixture" }, payload,
    });
    expect((await app.inject({ method: "DELETE", url: "/api/sessions/delete-me" })).statusCode).toBe(200);
    expect((await app.inject({ method: "PUT", url: "/api/sessions/folder", payload: {
      sessionIds: ["move-me"], folderId: "target",
    } })).statusCode).toBe(200);
    expect((await flat("move-session-to-folder", { sessionId: "flat-move", folderId: "target" })).statusCode).toBe(200);
    for (const boardItemId of ["markdown:doc", "asset", "view"]) {
      expect((await flat("move-board-item-to-folder", { boardItemId, folderId: "target", idempotencyKey: boardItemId })).statusCode).toBe(200);
    }
    expect((await flat("remove-board-item", { boardItemId: "view", folderId: "target" })).statusCode).toBe(200);
    const mcp = await executeMcpTool({
      sessions: {
        catalogProvider: provider,
        resolveAccess: () => ({ restricted: false }),
        repositoryProvider: async () => ({ sessionReads: { getSession: async () => ({ folder_id: "source" }) } }),
      },
    } as unknown as McpHostOptions, "delete_session", { session_id: "agent-delete" },
    { principal: "internal", nodeId: "node", callerSessionId: callerId });
    expect(mcp.structuredContent).toMatchObject({ ok: true });
    await deletion.deleteSession("background");
    const rows = await sql`SELECT action, item_id, user_id, channel FROM audit_entries ORDER BY id`;
    expect(rows.filter(row => row.channel === "web").map(row => [row.action, row.item_id, row.user_id])).toEqual([
      ["session.delete", "delete-me", user!.id],
      ["session.move", "move-me", user!.id],
      ["session.move", "flat-move", user!.id],
      ["document.move", "doc", user!.id],
      ["board_item.move", "asset", user!.id],
      ["board_item.move", "view", user!.id],
      ["board_item.delete", "view", user!.id],
    ]);
    expect(rows.find(row => row.item_id === "background")).toMatchObject({ channel: "system", user_id: null });
    const [agent] = await sql`SELECT user_id, agent_profile_id, agent_session_id, invoker_chain
      FROM audit_entries WHERE action = 'session.delete' AND item_id = 'agent-delete'`;
    expect(agent).toMatchObject({
      user_id: user!.id, agent_profile_id: "agent-profile", agent_session_id: callerId,
      invoker_chain: [{ sessionId: callerId, userId: user!.id }],
    });
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60000);

it("commits session stop acceptance before dispatch and records the acknowledged result", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  const { sql } = db;
  try {
    await sql`INSERT INTO sessions(session_id, display_name) VALUES ('target', 'Working session')`;
    let timeout = false;
    registerSessionActionCommandRoutes(app, {
      commandAudit: createSessionCommandAudit(async () => sql, () => null),
      router: { routeExistingSessionPendingCommand: async () => ({}) },
      bridge: { sendPendingCommand: async () => {
        const entries = await sql`SELECT action FROM audit_entries WHERE item_id = 'target' ORDER BY id`;
        expect(entries.at(-1)).toEqual({ action: "session.stop.accepted" });
        if (timeout) throw new PendingNodeCommandTimeoutError({ commandType: "interrupt_session", requestId: "worker", timeoutMs: 20 });
        return { type: "interrupt_session_ack", status: "ok", interrupted: true };
      } },
    } as unknown as SessionActionCommandRouteOptions);
    expect((await app.inject({ method: "POST", url: "/api/sessions/target/interrupt" })).statusCode).toBe(200);
    const entries = await sql`SELECT action, result, item_title, request_id FROM audit_entries WHERE item_id = 'target' ORDER BY id`;
    expect(entries.map(row => [row.action, row.result, row.item_title])).toEqual([
      ["session.stop.accepted", "allowed", "Working session"],
      ["session.stop.outcome", "allowed", "Working session"],
    ]);
    expect(entries[0]!.request_id).toBe(entries[1]!.request_id);
    timeout = true;
    expect((await app.inject({ method: "POST", url: "/api/sessions/target/interrupt" })).statusCode).toBe(503);
    const unknown = await sql`SELECT action, reason, request_id FROM audit_entries WHERE item_id = 'target' ORDER BY id`;
    expect(unknown.at(-1)).toMatchObject({
      action: "session.stop.ack_unknown", reason: "worker_acknowledgment_unknown", request_id: unknown[2]!.request_id,
    });
    expect(unknown[2]!.request_id).not.toBe(entries[0]!.request_id);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60000);

it("records a refused worker scope request and an authenticated worker audit report", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  const { sql } = db;
  const audit = createAuthAudit({ resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} });
  try {
    const [user] = await sql`INSERT INTO users(email) VALUES ('worker-owner@example.test') RETURNING id`;
    const caller = "c566d771-41d6-4a48-a85a-fb8c5ad31762";
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
    await sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,created_by_user_id)
      VALUES (${caller},'private','node','profile',${user!.id})`;
    const policy = evaluateFolders(user!.id, [{ id: "private", kind: "normal" as const, home_user_id: null, parent_folder_id: null }], []);
    registerMcpHostRoutes(app, {
      audit, authBearerToken: "fixture", nodeCredentials: null,
      cluster: { readSession: async () => ({ node_id: "node", folder_id: "private", agent_id: "profile" }) },
      resolveSessionOwner: async () => ({ ownerEmail: "worker-owner@example.test" }),
      resolveOwnerAccess: async () => ({ restricted: true, policy, allowedFolderIds: [] }),
    } as unknown as McpHostOptions);
    const call = (route: string, args: Record<string, unknown>) => app.inject({
      method: "POST", url: `/api/mcp/host/${route}`,
      headers: { authorization: "Bearer fixture", "x-soulstream-node-id": "node" },
      payload: { args, context: { principal: "internal", caller_session_id: caller, node_id: "node" } },
    });
    expect((await call("worker_scope", { startup: true })).statusCode).toBe(403);
    expect((await call("worker_audit_refusal", { tool: "delete_session", check: "isolation_policy" })).statusCode).toBe(204);
    await audit.close();
    const rows = await sql`SELECT user_id, action, reason FROM audit_entries WHERE entry_type = 'refused' ORDER BY action`;
    expect([...rows]).toEqual([
      { user_id: user!.id, action: "mcp.delete_session", reason: "isolation_policy" },
      { user_id: user!.id, action: "mcp.worker_scope", reason: "WORKER_ACCESS_DENIED" },
    ]);
  } finally {
    await app.close();
    await audit.close();
    await db.cleanup();
  }
}, 60000);
