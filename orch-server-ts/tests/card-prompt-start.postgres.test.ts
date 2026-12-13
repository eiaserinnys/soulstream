import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { appendCardEventTx, recordWorkReceipt } from "./card-work-postgres-fixture.js";
import { upsertSystemSetting } from "./helpers/schema_test_setup.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { CardDispatcher } from "../src/cards/card_dispatcher.js";
import { createCardDispatchRuntime } from "../src/cards/card_dispatch_runtime.js";
import { createSessionOwnerResolver } from "../src/session/session_owner.js";

const human = { actorKind: "user" as const, actorSessionId: null };
const proof = { registrationId: "registration", executionCommandId: "command" };
function version(prompt: string) {
  const match = prompt.match(/판 번호: (\d+)/);
  expect(match, "start prompt must carry a card version").not.toBeNull();
  return Number(match![1]);
}

describe("start prompt version at the three launch boundaries", () => {
  let h: PagePostgresHarness, cards: CardControlPlaneService, dispatch: CardDispatchRepository;
  beforeAll(async () => {
    h = await createPagePostgresHarness({ currentSchema: true });
    await upsertSystemSetting(h.sql, "card_dispatch", { nodeConcurrency: { default: 4 } });
    await h.sql`INSERT INTO folders(id,name) VALUES('prompt-start','작업')`;
    const sql = createFolderContentSqlAdapter(h.liveSql);
    cards = new CardControlPlaneService(sql, { appendEventTx: appendCardEventTx }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined);
    dispatch = new CardDispatchRepository(async () => sql);
  }, 60000);
  beforeEach(async () => { await h.sql`UPDATE cards SET archived=TRUE`; });
  afterAll(async () => h?.cleanup());
  async function make(queue = false) {
    return (await cards.createCard({ ...human, folderId: "prompt-start", title: "작업", request: "요청", queue,
      assignee: { kind: "agent", agentId: "worker" }, nodeId: "node", modelPreset: "model" })).operation.target_id;
  }
  async function start(id: string, sessionId: string, prompt: string) {
    await cards.startCardWork({ actorKind: "agent", actorSessionId: sessionId, cardId: id,
      expectedVersion: version(prompt), idempotencyKey: `start-${id}`, execution: proof });
    expect((await cards.getCard(id))!.card.status).toBe("running");
  }
  it("dispatchCard sends the version after dispatch", async () => {
    const id = await make(true);
    let sent: { sessionId: string; prompt: string } | undefined;
    const dispatcher = new CardDispatcher({ defaultNodeId: ()=>"node", repository: dispatch, cards: async () => cards,
      resolveTarget: () => ({ nodeId: "node", agentId: "worker", modelPreset: "model", available: true, reason: null }),
      launch: async input => { sent = input; await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${input.sessionId},'node','worker','running',${id},'model')`; await recordWorkReceipt(h, input.sessionId, "running", proof); },
      sendMessage: async () => {}, notify: async () => {}, deliveryExists: async () => false, abandonDelivery: async () => {}, warn: vi.fn() });
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(sent).toBeDefined();
    expect(version(sent!.prompt)).toBe((await cards.getCard(id))!.card.version);
    await start(id, sent!.sessionId, sent!.prompt);
    await h.sql`UPDATE cards SET archived=TRUE WHERE id=${id}`;
  });
  it("execution launch permits the supplied version after recordExecution", async () => {
    const id = await make();
    const createSession = vi.fn((payload: any) => ({ node: { nodeId: "node" }, command: { payload }, modelPresetId: "model" }));
    const owner = createSessionOwnerResolver({ getSession: async sid => (await h.sql`SELECT * FROM sessions WHERE session_id=${sid}`)[0] ?? null,
      findUserByEmail: async () => null, findExternalAgent: async () => null });
    const runtime = await createCardDispatchRuntime({ resolveAccountLanguage: async () => undefined, defaultExecutionNodeId: ()=>"node", sqlResolver: { resolveSql: async () => h.liveSql, close: async () => {} },
      router: { selectNodeForCreate: () => ({ nodeId: "node", profileId: "worker", modelPresetId: "model" }), createSession, waitForCreatedSession: async () => true } as any,
      bridge: { sendPendingCommand: async (routed: any) => { const p = routed.command.payload; await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${p.agentSessionId},'node','worker','initializing',${id},'model')`; await recordWorkReceipt(h,p.agentSessionId,"running",proof); return { type: "session_created", agentSessionId: p.agentSessionId, status: "ok" }; } } as any,
      availability: { resolveForNode: () => ({ available: true }), requireAvailable: () => undefined } as any,
      notifier: {} as any, admin: {} as any, broadcaster: { append: () => {} } as any, warn: vi.fn(), onFolderHeaderUpdated: async () => {},
      resolveSessionOwner: owner, findUserByEmail: async () => null });
    const result = await (await runtime.executionServiceProvider()).execute({ ...human, cardId: id, expectedVersion: 1, idempotencyKey: `execute-${id}` });
    const payload = createSession.mock.calls[0]![0];
    expect((await cards.getCard(id))!.card.version).toBeGreaterThan(version(payload.prompt));
    await start(id, result.execution.sessionId, payload.prompt);
    await runtime.dispatcher.drain();
    await h.sql`UPDATE cards SET archived=TRUE WHERE id=${id}`;
  });
});
