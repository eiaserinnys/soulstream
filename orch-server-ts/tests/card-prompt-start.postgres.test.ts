import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { appendCardEventTx, prepareCardWorkSchema, recordWorkReceipt } from "./card-work-postgres-fixture.js";
import { prepareCardReminderSchema } from "./card-reminder-postgres-fixture.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { CardDispatcher } from "../src/cards/card_dispatcher.js";
import { createCardDispatchRuntime } from "../src/cards/card_dispatch_runtime.js";
import { createSessionOwnerResolver } from "../src/session/session_owner.js";
import { CardOrchestrationRepository } from "../src/cards/card_orchestration_repository.js";
import { CardOrchestrationCoordinator } from "../src/cards/card_orchestration_coordinator.js";
import { readCardOrchestrationSettings } from "../src/cards/card_orchestration_settings.js";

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
    h = await createPagePostgresHarness();
    await prepareCardWorkSchema(h); await prepareCardReminderSchema(h);
    await h.sql.unsafe(await readFile(new URL("../../packages/db-schema/sql/migrations/116_card_execution_requests.sql", import.meta.url), "utf8"));
    await h.sql`CREATE TABLE system_settings(setting_key TEXT PRIMARY KEY,value JSONB NOT NULL,version INTEGER NOT NULL DEFAULT 1,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_by TEXT NOT NULL)`;
    await h.sql`INSERT INTO system_settings VALUES('card_dispatch','{"nodeConcurrency":{"default":4}}',1,NOW(),'test')`;
    await h.sql.unsafe(await readFile(new URL("../../packages/db-schema/sql/migrations/113_card_orchestration.sql", import.meta.url), "utf8"));
    await h.sql`UPDATE system_settings SET value=jsonb_set(value,'{enabled}','true') WHERE setting_key='card_orchestration'`;
    await h.sql`INSERT INTO folders(id,name) VALUES('prompt-start','작업')`;
    const sql = createFolderContentSqlAdapter(h.liveSql);
    cards = new CardControlPlaneService(sql, { appendEventTx: appendCardEventTx }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { defaultExecutionNodeId: ()=>"node" });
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
    await h.sql`UPDATE system_settings SET value=jsonb_set(value,'{enabled}','false') WHERE setting_key='card_orchestration'`;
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
    const runtime = await createCardDispatchRuntime({ defaultExecutionNodeId: ()=>"node", sqlResolver: { resolveSql: async () => h.liveSql, close: async () => {} },
      router: { selectNodeForCreate: () => ({ nodeId: "node", profileId: "worker", modelPresetId: "model" }), createSession, waitForCreatedSession: async () => true } as any,
      bridge: { sendPendingCommand: async (routed: any) => { const p = routed.command.payload; await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${p.agentSessionId},'node','worker','initializing',${id},'model')`; await recordWorkReceipt(h,p.agentSessionId,"running",proof); return { type: "session_created", agentSessionId: p.agentSessionId, status: "ok" }; } } as any,
      availability: { resolveForNode: () => ({ available: true }), requireAvailable: () => undefined } as any,
      notifier: {} as any, admin: {} as any, broadcaster: { append: () => {} } as any, warn: vi.fn(), onFolderHeaderUpdated: async () => {}, usageSnapshot: () => ({}) as any,
      ensureSystemFolder: async () => {}, validateFolder: async () => true, resolveSessionOwner: owner, findUserByEmail: async () => null });
    const result = await (await runtime.executionServiceProvider()).execute({ ...human, cardId: id, expectedVersion: 1, idempotencyKey: `execute-${id}` });
    const payload = createSession.mock.calls[0]![0];
    expect((await cards.getCard(id))!.card.version).toBeGreaterThan(version(payload.prompt));
    await start(id, result.execution.sessionId, payload.prompt);
    await runtime.dispatcher.drain();
    await h.sql`UPDATE cards SET archived=TRUE WHERE id=${id}`;
  });
  it("coordinator sends the admitted version to an assignee that can start work", async () => {
    await h.sql`UPDATE system_settings SET value=jsonb_set(value,'{enabled}','true') WHERE setting_key='card_orchestration'`;
    const id = await make(true);
    const repo = new CardOrchestrationRepository(async () => createFolderContentSqlAdapter(h.liveSql));
    const target = { agentId: "judge", nodeId: "node", modelPreset: "model", minimumRemainingPercent: 15 };
    const card = (await cards.getCard(id))!.card;
    const run = (await repo.claim({ inputHash: id, policyVersion: 1, snapshot: [{ cardId: id, cardVersion: card.version, folderName: "작업" }], target }))!;
    await repo.prepareLaunch(run);
    await repo.decide(run, { decisions: [{ cardId: id, cardVersion: card.version, action: "run", reason: "준비" }] }, 1, "revision");
    await h.sql`UPDATE card_orchestration_runs SET lease_expires_at=NOW()-INTERVAL '1 second' WHERE id=${run.id}`;
    let sent: { sessionId: string; prompt: string } | undefined;
    const coordinator = new CardOrchestrationCoordinator({ repository: repo, cards: async () => cards, dispatch,
      settings: async () => readCardOrchestrationSettings(createFolderContentSqlAdapter(h.liveSql)),
      resolveTarget: () => ({ nodeId: "node", agentId: "worker", modelPreset: "model", available: true, reason: null }),
      selectOrchestrator: async () => ({ candidate: target, reason: null, instructionsRevision: "revision" }), ensureFolder: async () => "prompt-start",
      launchDecision: async () => {}, launchWorker: async input => { sent = input; expect(await repo.authorizeWorker({ ...input.orchestrationAdmission!, sessionId: input.sessionId, nodeId: "node" })).toBe(true); await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset) VALUES(${input.sessionId},'node','worker','running',${id},'model')`; await recordWorkReceipt(h,input.sessionId,"running",proof); },
      sendMessage: async () => {}, warn: vi.fn() });
    await coordinator.kick();
    expect(sent).toBeDefined();
    expect(version(sent!.prompt)).toBe((await cards.getCard(id))!.card.version);
    await start(id, sent!.sessionId, sent!.prompt);
  });
});
