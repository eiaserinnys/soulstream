import { workerSessionFixture } from "../../../orch-server-ts/tests/mcp-cluster-unused-fixture.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import Fastify from "fastify";
import { vi } from "vitest";
import { FlatFolderContentHost } from "../../../orch-server-ts/src/board/flat_folder_content_host.js";
import { MarkdownDocumentService } from "../../../orch-server-ts/src/board/markdown_document_service.js";
import { createFolderContentSqlAdapter } from "../../../orch-server-ts/src/board/folder_content_sql.js";
import { registerFlatFolderContentRoutes } from "../../../orch-server-ts/src/board/flat_folder_content_routes.js";
import { SessionFolderMoveRepository } from "../../../orch-server-ts/src/session/session_folder_move_repository.js";
import { SessionFolderMoveService } from "../../../orch-server-ts/src/session/session_folder_move_service.js";
import { broadcastCatalogDelta } from "../../../orch-server-ts/src/runtime/catalog_delta_broadcaster.js";
import { CardControlPlaneService } from "../../../orch-server-ts/src/cards/card_control_plane_service.js";
import { registerPersistenceHostRoutes } from "../../../orch-server-ts/src/control_plane/persistence_host_routes.js";
import { SessionReadRepository } from "../../../orch-server-ts/src/control_plane/repositories/session_read_repository.js";
import { registerFolderControlPlaneHostRoute } from "../../../orch-server-ts/src/folders/folder_control_plane_host_route.js";
import { FolderControlPlaneService } from "../../../orch-server-ts/src/folders/folder_control_plane_service.js";
import { SqlFolderProjectIdentityRepository } from "../../../orch-server-ts/src/folders/folder_project_identity_repository.js";
import { FolderProjectIdentityService } from "../../../orch-server-ts/src/folders/folder_project_identity_service.js";
import { registerMcpHostRoutes } from "../../../orch-server-ts/src/mcp/mcp_host_routes.js";
import { createLiveDbSqlResolver } from "../../../orch-server-ts/src/runtime/live_db_sql.js";
import { createLiveDbCatalogRepository } from "../../../orch-server-ts/src/runtime/live_db_catalog_repository.js";
import { createLiveFolderProvider } from "../../../orch-server-ts/src/runtime/live_folder_route_provider.js";
import { withSessionCatalogMutationBroadcasts } from "../../../orch-server-ts/src/runtime/live_session_catalog_mutation_broadcaster.js";
import { registerSessionCatalogRoutes } from "../../../orch-server-ts/src/session/session_catalog_routes.js";
import { InMemorySseReplayBroadcaster, type SessionStreamEvent } from "../../../orch-server-ts/src/sse/replay_broadcaster.js";
import { createFullSchemaPostgresHarness } from "../../../orch-server-ts/tests/board_yjs_postgres_harness.js";
import { AgentRegistry } from "../../src/agent_registry.js";
import { CatalogService } from "../../src/catalog/catalog_service.js";
import { FlatFolderContentHostClient } from "../../src/catalog/flat_folder_content_host_client.js";
import { SessionDataHostClient } from "../../src/control_plane/session_data_host_client.js";
import { SessionDB } from "../../src/db/session_db.js";
import { FolderHostClient } from "../../src/folder/folder_host_client.js";
import { withMcpRequestContext, type McpRequestContext } from "../../src/mcp/request_context.js";
import type { McpRuntime } from "../../src/mcp/runtime.js";
import * as catalog from "../../src/mcp/tools/catalog.js";
import * as customView from "../../src/mcp/tools/custom_view.js";

// Same SDK/HTTP/isolated PG boundary as the preceding folder and card roundtrips.
export async function createBoardRoundtripHarness() {
  const h = await createFullSchemaPostgresHarness();
  const resolver = createLiveDbSqlResolver({ sql: h.sql as never });
  const folderProvider = createLiveFolderProvider(resolver);
  const events: unknown[] = [];
  const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>();
  vi.spyOn(broadcaster, "append").mockImplementation(event => {
    events.push(event);
    return { id: "test-event", payload: event } as never;
  });
  const sql = createFolderContentSqlAdapter(h.sql as never);
  const cards = new CardControlPlaneService(sql, { appendEventTx: async () => 1 }, {
    emitFolderUpdated: async () => {}, emitCardUpdated: async () => {},
  });
  const identityRepository = new SqlFolderProjectIdentityRepository(resolver);
  const identity = new FolderProjectIdentityService({ repository: identityRepository, hydratePage: async () => {} });
  const moves = new SessionFolderMoveRepository(resolver);
  const sessionMoveCommit = vi.spyOn(moves, "commitSessionMove");
  const mover = new SessionFolderMoveService({ repository: moves });
  const notify = async (mutation: import("../../../orch-server-ts/src/board/markdown_document_service.js").MarkdownMutation) => {
    await broadcastCatalogDelta(folderProvider, broadcaster, { boardItemsDelta: Object.fromEntries([
      ...(mutation.boardItems ?? []).map(item => [item.id, item]),
      ...(mutation.deletedBoardItemIds ?? []).map(id => [id, null]),
    ]) });
    for (const folderId of mutation.folderIds) broadcaster.append({ type: "folder_updated", folderId });
    broadcaster.append({ type: "page_updated", page_id: mutation.documentId, version: mutation.version });
  };
  const host = new FlatFolderContentHost(resolver, new MarkdownDocumentService(resolver, notify), mover,
    async (folderId, parentFolderId, idempotencyKey) => {
      const folder = await identityRepository.findByFolderId(folderId);
      if (!folder) throw new Error("folder not found");
      await identity.mutateFromFolder({ folderId, expectedVersion: folder.version, update: { parentFolderId },
        actor: { actorKind: "system" }, idempotencyKey });
    }, async (item) => { await broadcastCatalogDelta(folderProvider, broadcaster, { boardItemsDelta: { [item.id]: item } }); });
  const projectionHost = host.customViews;
  const folders = { serviceProvider: async () => new FolderControlPlaneService(sql),
    cardServiceProvider: async () => cards, identity, authBearerToken: "service-token", nodeCredentials: null };
  const sessionReads = new SessionReadRepository(h.sql);
  const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn() } as never;
  const app = Fastify();
  const catalogRepository = createLiveDbCatalogRepository({ sqlResolver: resolver,
    sessionMoves: { moveSessionsToFolder: (ids, folderId) => mover.moveSessionsToFolder(ids, folderId) },
  });
  registerSessionCatalogRoutes(app, { provider: withSessionCatalogMutationBroadcasts(
    catalogRepository.sessionCatalogProvider, folderProvider, broadcaster,
    // 이 하니스에는 노드 레지스트리가 없다. 직접 삭제 판정만 쓴다.
    { isNodeConnected: () => false, sendDeleteCommand: async () => ({ status: "ok" }) },
  ) });
  let distinguishRemote = false;
  const listAgentProfiles = vi.fn(async (nodeId: string) => ({ "agent-q": { name: distinguishRemote && nodeId === "other-node" ? "다른 노드 이름" : "라온빈" } }));
  const oldBroadcaster = {
    emitCatalogUpdated: async (folders: unknown, sessions: unknown, items: unknown) => {
      events.push({ type: "catalog_updated", folders, sessions_delta: sessions, board_items_delta: items, nodeId: "test-node" });
    },
    emitCustomViewUpdated: async (_actor: string, customViewId: string, boardItemId: string, revision: number) => {
      events.push({ type: "custom_view_updated", customViewId, boardItemId, revision, nodeId: "test-node" });
    },
  };
  registerFolderControlPlaneHostRoute(app, folders);
  registerFlatFolderContentRoutes(app, { nodeCredentials: null, host, authBearerToken: "service-token" });
  registerPersistenceHostRoutes(app, { nodeCredentials: null, authBearerToken: "service-token", repositoryProvider: async () => ({ sessionReads }) as never });
  const executionOptions = { ...workerSessionFixture("test-node"), authBearerToken: "service-token", folders,
    cards: { cardServiceProvider: folders.cardServiceProvider, provider: { listFolders: () => [], listSessionAssignments: () => ({}) },
      resolveAccess: () => ({ restricted: false, allowedFolderIds: [] }) },
    board: { host, getSession: (id: string) => sessionReads.getSession(id),
      listAgentProfiles,
      broadcaster,
      catalogFolderProvider: folderProvider,
    },
  } as never;

  registerMcpHostRoutes(app, executionOptions);
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const orch = { baseUrl, headers: { authorization: "Bearer service-token" } };
  const clientConfig = { orch, logger };
  const boardClient = new FlatFolderContentHostClient(clientConfig);
  const db = new SessionDB();
  db.configureFolderHost(new FolderHostClient(clientConfig));
  db.configureFolderContentHost(boardClient);
  // Actual old session HTTP read, used only by the generated-session enrollment branch.
  db.configureSessionDataHost(new SessionDataHostClient(clientConfig));
  const agentRegistry = new AgentRegistry([{ id: "agent-q", name: "라온빈" } as never]);
  const runtime = { nodeId: "test-node", orch, logger, db, agentRegistry,
    catalogService: new CatalogService(db, oldBroadcaster as never, boardClient),
  } as unknown as McpRuntime;
  async function seed() {
    events.length = 0;
    // Only the disposable harness-owned schema is cleared; no environment DATABASE_URL is used.
    const tables = await h.sql<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname=current_schema()`;
    await h.sql.unsafe(`TRUNCATE ${tables.map(t => '"' + t.tablename.replaceAll('"', '""') + '"').join(",")} RESTART IDENTITY CASCADE`);
    await h.sql`INSERT INTO users(email,is_admin) VALUES ('board@example.test',true)`;
    const actor = { actorKind: "system" as const, actorSessionId: null, actorUserId: null };
    for (const [id, name, parentFolderId] of [
      ["00000000-0000-4000-8000-000000000001", "A", null],
      ["00000000-0000-4000-8000-000000000002", "B", null],
      ["00000000-0000-4000-8000-000000000003", "하위", "00000000-0000-4000-8000-000000000001"],
    ] as const) await identity.create({ reservedId: id, name, parentFolderId, actor, idempotencyKey: `seed-${id}` });
    await h.sql`INSERT INTO folders(id,name) VALUES('claude','System')`;
    await h.sql`INSERT INTO sessions(session_id,node_id,status,agent_id,display_name,folder_id)
      VALUES('header-session','test-node','running','agent-q','세션','00000000-0000-4000-8000-000000000001'),
      ('argument-session','test-node','running','agent-q','다른 세션','00000000-0000-4000-8000-000000000001'),
      ('generated','test-node','running','agent-q','보드 없는 세션','00000000-0000-4000-8000-000000000001'),
      ('remote','other-node','running','agent-q','원격','00000000-0000-4000-8000-000000000001'),
      ('archived','test-node','completed','agent-q','보관 세션','00000000-0000-4000-8000-000000000001')`;
    await h.sql`INSERT INTO markdown_documents(id,title,body,version) VALUES('doc-1','문서','찾을 본문',1),('orphan','보드 없음','본문',1)`;
    await h.sql`INSERT INTO board_items(id,folder_id,membership_kind,item_type,item_id,x,y,metadata)
      VALUES('markdown:doc-1','00000000-0000-4000-8000-000000000001','primary','markdown','doc-1',0,0,'{}'),
      ('session:header-session','00000000-0000-4000-8000-000000000001','primary','session','header-session',280,0,'{}'),
      ('session:argument-session','00000000-0000-4000-8000-000000000001','primary','session','argument-session',560,0,'{}'),
      ('session:remote','00000000-0000-4000-8000-000000000001','primary','session','remote',0,160,'{}'),
      ('session:archived','00000000-0000-4000-8000-000000000001','primary','session','archived',280,160,'{}'),
      ('subfolder:child','00000000-0000-4000-8000-000000000001','primary','subfolder','00000000-0000-4000-8000-000000000003',840,0,'{}'),
      ('frame:frame-1','00000000-0000-4000-8000-000000000001','primary','frame','frame-1',840,160,'{}'),
      ('ref:doc-1','00000000-0000-4000-8000-000000000001','reference','markdown','ref-doc',560,160,'{}')`;
    await host.upsertCustomViewBoardItem({ folderId: "00000000-0000-4000-8000-000000000001", boardItemId: "custom_view:cv-1", customViewId: "cv-1",
      title: "뷰", html: "<p>before</p>", revision: 1, x: 0, y: 320 });
    await projectionHost.createCustomViewRecord({ id: "cv-1", boardItemId: "custom_view:cv-1", title: "뷰", html: "<p>before</p>",
      actorKind: "agent", actorSessionId: "header-session", idempotencyKey: "seed-view" });
    events.length = 0;
  }
  async function call(name: string, input: Record<string, unknown>, context: McpRequestContext) {
    const server = new McpServer({ name: "board-parity", version: "1" });
    catalog.registerCatalogTools(server, runtime); customView.registerCustomViewTools(server, runtime);
    const client = new Client({ name: "board-client", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport); await client.connect(clientTransport);
      return await withMcpRequestContext(context, () => client.callTool({ name, arguments: input }));
    } finally { await client.close(); await server.close(); }
  }
  return { executionOptions, seed, call, events, h, projectionHost, listAgentProfiles, sessionMoveCommit,
    async rest(url: string, payload: Record<string, unknown>) {
      const response = await fetch(new URL(url, baseUrl), { method: "PUT",
        headers: { "content-type": "application/json", authorization: "Bearer service-token" },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    },
    distinguishRemoteNames(value: boolean) { distinguishRemote = value; },
    async cleanup() { await app.close(); await h.cleanup(); } };
}
