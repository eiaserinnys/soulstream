import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SessionDeliveryHostClient } from "../../soul-server-ts/src/control_plane/persistence_host_clients.js";
import { createLogger } from "../../soul-server-ts/src/logger.js";
import { sendMessageToSession } from "../../soul-server-ts/src/task/session_message_sender.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { registerPersistenceHostRoutes } from "../src/control_plane/persistence_host_routes.js";
import type { PersistenceHostRepositories } from "../src/control_plane/persistence_host_runtime.js";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { registerSessionActionCommandRoutes } from "../src/session/session_action_command_routes.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { createHarnessCore } from "./session-action-command-test-helpers.js";

let db: IsolatedPostgres;
const human = { actorKind: "user" as const, actorUserId: "person", actorSessionId: null };
const worker = { actorKind: "agent" as const, actorSessionId: "sender" };
const logger = createLogger("silent");

beforeAll(async () => {
  db = await openIsolatedPostgres();
  await db.sql`INSERT INTO users(email,is_admin) VALUES ('admin@example.test',true)`;
  await db.sql`INSERT INTO users(email) VALUES ('restricted@example.test')`;
  await db.sql`INSERT INTO folders(id,name) VALUES ('messaging','Messaging')`;
  await db.sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,status,metadata,caller_session_id)
    VALUES ('parent','messaging','node-a','worker','running','[]',NULL),
           ('sender','messaging','node-a','worker','running','[]','parent'),
           ('child','messaging','node-b','worker','running','[]','sender'),
           ('linked','messaging','node-b','worker','running','[]',NULL),
           ('unrelated','messaging','node-b','worker','running','[]',NULL),
           ('persistent','messaging','node-b','worker','running','[{"type":"persistent_session","value":{"enabled":true}}]',NULL),
           ('disabled','messaging','node-b','worker','running','[{"type":"persistent_session","value":{"enabled":false}}]',NULL),
           ('coordinator','messaging','node-b','worker','running','[{"type":"persistent_session","value":{"enabled":true}}]',NULL)`;
  await db.sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,status,metadata,caller_session_id,created_by_user_id)
    SELECT 'restricted-sender','messaging','node-a','worker','running','[]','parent',id FROM users WHERE email='restricted@example.test'`;
  await db.sql`UPDATE sessions SET caller_session_id='restricted-sender' WHERE session_id='sender'`;
}, 90_000);

afterAll(async () => db?.cleanup());

async function startOrchestrator(cards: CardControlPlaneService) {
  const app = Fastify();
  const deliveries = new SessionDeliveryRepository(db.sql as unknown as SqlClient);
  registerPersistenceHostRoutes(app, {
    authBearerToken: "test-token", environment: "production", nodeCredentials: null,
    repositoryProvider: async () => ({ deliveries }) as PersistenceHostRepositories,
  });
  const { router, bridge } = createHarnessCore();
  registerSessionActionCommandRoutes(app, { router, bridge, deliveryRepositoryProvider: async () => deliveries });
  registerCardRoutes(app, {
    cardServiceProvider: async () => cards,
    provider: { listFolders: () => [{ id: "messaging" }], listSessionAssignments: () => ({}) },
    accessProvider: { resolveAccess: () => ({ restricted: false }) },
    resolveDashboardUserId: () => "person",
    nodeCredentials: null,
  });
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  const connectNode = (worker = true) => new SessionDeliveryHostClient({
    orch: { baseUrl, headers: { authorization: "Bearer test-token", ...(worker ? { "x-soulstream-node-id": "node-a" } : {}) } },
    logger,
  });
  return { app, baseUrl, connectNode };
}

function send(node: SessionDeliveryHostClient, recipient: string, restricted = false, sender: string | null = "sender", source = "user_message") {
  const id = randomUUID();
  return node.register({
    deliveryId: id, targetSessionId: recipient, relationKey: `user_message:${recipient}:${id}`,
    completionId: `message:${id}`, intent: "human_live_steer", source, payloadHash: id,
    payload: { text: "hello", caller_info: { source: "agent", caller_session_id: sender, restricted_messaging: restricted } },
  });
}

it("keeps open sends, checks connected recipients and link editors, and persists policy across restarts", async () => {
  const cards = new CardControlPlaneService(createFolderContentSqlAdapter(db.sql as never), { appendEventTx: appendCardEventTx });
  const makeCard = async (title: string, sessionId: string) => (await cards.createCard({
    ...human, folderId: "messaging", title, request: "", assignee: { kind: "session", sessionId }, idempotencyKey: randomUUID(),
  })).operation.target_id;
  const source = await makeCard("Source", "sender");
  const target = await makeCard("Linked", "linked");
  const links = [{ to_card_id: target, on_status: "done" as const }];
  const request = { cardId: source, links, idempotencyKey: randomUUID() };
  await cards.setCardLinks({ ...request, ...worker });

  const first = await startOrchestrator(cards);
  try {
    const node = first.connectNode();
    await expect(send(node, "unrelated")).resolves.toMatchObject({ inserted: true });
    await expect(send(node, "unrelated", true)).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
    await expect(send(node, "unrelated", false, null, "external_mcp")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
    await expect(send(node, "unrelated", false, "restricted-sender")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
    await expect(send(node, "parent", false, "restricted-sender")).resolves.toMatchObject({ inserted: true });
    await expect(send(first.connectNode(false), "persistent", true)).resolves.toMatchObject({ inserted: true });
    await db.sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES ('messaging_policy','{"mode":"connected"}','test'),
             ('coordinator','{"session_id":"coordinator"}','test')`;
    await expect(cards.setCardLinks({ ...request, ...worker, idempotencyKey: randomUUID() }))
      .rejects.toMatchObject({ statusCode: 403 });
    await expect(cards.setCardLinks({ ...request, actorKind: "agent", actorSessionId: "coordinator",
      idempotencyKey: randomUUID() })).resolves.toMatchObject({ operation: { actor_session_id: "coordinator" } });
    const updated = await first.app.inject({
      method: "PUT", url: `/api/cards/${source}/links`, payload: { links, idempotencyKey: randomUUID() },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(await db.sql`SELECT card_id FROM sessions WHERE session_id='sender'`).toEqual([{ card_id: null }]);
    for (const recipient of ["parent", "child"]) {
      await expect(send(node, recipient, true)).resolves.toMatchObject({ inserted: true });
    }
    for (const recipient of ["linked", "coordinator", "persistent"]) {
      await expect(send(node, recipient)).resolves.toMatchObject({ inserted: true });
      await expect(send(node, recipient, true)).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
    }
    await expect(send(node, "disabled")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
    // A registered card member retains the same permission without an assignment.
    await db.sql`UPDATE sessions SET card_id=${source} WHERE session_id='sender'`;
    await db.sql`UPDATE cards SET assignee_kind=NULL,assignee_session_id=NULL WHERE id=${source}`;
    await expect(send(node, "linked")).resolves.toMatchObject({ inserted: true });
    await expect(send(node, "unrelated")).rejects.toMatchObject({ status: 403, code: "MCP_POLICY_DENIED" });
    await expect(sendMessageToSession({
      nodeId: "node-a", ownerLookup: { getSessionOwnerNode: async () => ({ node_id: "node-b" }) },
      taskManager: { addIntervention: async () => { throw new Error("Expected orchestrator relay"); } },
      onResume: async () => {}, logger, orch: { baseUrl: first.baseUrl, headers: {} },
    }, {
      targetSessionId: "unrelated", message: "remote",
      callerInfo: { source: "agent", caller_session_id: "sender" },
    })).resolves.toMatchObject({ ok: false, code: "MCP_POLICY_DENIED" });
    expect(await db.sql`SELECT delivery_id FROM session_deliveries WHERE target_session_id='unrelated'`).toHaveLength(1);
  } finally { await first.app.close(); }

  const restarted = await startOrchestrator(cards);
  try {
    await expect(send(restarted.connectNode(), "unrelated")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
    const restartedNode = restarted.connectNode();
    await expect(send(restartedNode, "linked")).resolves.toMatchObject({ inserted: true });
    await expect(send(restartedNode, "unrelated")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
  } finally { await restarted.app.close(); }
}, 60_000);
