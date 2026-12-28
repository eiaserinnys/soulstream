import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createClaudeAuthHarness } from "./node-claude-auth-test-helpers.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { upsertSystemSetting } from "./helpers/schema_test_setup.js";
import { appendCardEventTx, consumeCardDelivery, recordWorkReceipt } from "./card-work-postgres-fixture.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { CardDispatcher } from "../src/cards/card_dispatcher.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";

// Disposable DB, real card mutations, real dispatcher and real control plane.
// Only message transport, model availability and notifications are mocked.
describe("short quota windows resume the card assignee automatically", () => {
  const HOUR = 60 * 60 * 1000;
  const BASE = Date.parse("2026-11-07T05:00:00.000Z"); // 14:00 Asia/Seoul
  let h: PagePostgresHarness, cards: CardControlPlaneService, repo: CardDispatchRepository;
  let dispatcher!: CardDispatcher, deliveries: SessionDeliveryRepository;
  let clock = BASE, available = true;
  const human = { actorKind: "user" as const, actorSessionId: null };
  const execution = { registrationId: "owner-registration", executionCommandId: "owner-command" };
  const messages = vi.fn(async (_sessionId: string, _text: string,
    _changeDelivery?: { deliveryId: string }) => {});
  const launch = vi.fn(async () => {}), warn = vi.fn();
  const target = () => ({ nodeId: "node", agentId: "worker", modelPreset: "model",
    available, reason: available ? null : "quota" });

  beforeAll(async () => {
    h = await createPagePostgresHarness({ currentSchema: true });
    await h.sql`INSERT INTO folders(id,name) VALUES('limit-folder','한도')`;
    await upsertSystemSetting(h.sql, "card_dispatch", { nodeConcurrency: { default: 2 } });
    const sql = createFolderContentSqlAdapter(h.liveSql);
    deliveries = new SessionDeliveryRepository(h.liveSql as never);
    cards = new CardControlPlaneService(sql, { appendEventTx: appendCardEventTx }, undefined,
      change => dispatcher.acceptMutation(change), undefined, undefined, undefined, undefined, undefined, undefined,
      { systemTimezone: () => "Asia/Seoul" });
    repo = new CardDispatchRepository(async () => sql);
    dispatcher = new CardDispatcher({ defaultNodeId:()=>"node-a", repository: repo, cards: async () => cards, resolveTarget: target,
      launch, sendMessage: messages, notify: async () => {}, deliveryExists: async () => false, warn,
      abandonDelivery: async (deliveryId, reason) => { await deliveries.markUncertain(deliveryId, undefined, reason); },
      now: () => clock, systemTimezone: () => "Asia/Seoul" });
  }, 60000);
  beforeEach(async () => {
    await dispatcher.drain();
    await h.sql`DELETE FROM card_questions`;
    await h.sql`DELETE FROM card_reports`;
    await h.sql`DELETE FROM card_execution_requests`;
    await h.sql`DELETE FROM session_deliveries`;
    await h.sql`DELETE FROM folder_operations`;
    await h.sql`DELETE FROM cards`;
    await h.sql`DELETE FROM sessions`;
    await h.sql`UPDATE system_settings SET value='{"nodeConcurrency":{"default":2}}' WHERE setting_key='card_dispatch'`;
    clock = BASE;
    available = true;
    messages.mockClear(); launch.mockClear(); warn.mockClear();
  });
  afterAll(async () => { await dispatcher?.drain(); await h?.cleanup(); });

  async function appendEvent(sessionId: string, eventType: string, payload: unknown, createdAt: Date) {
    const rows = await h.sql<{ id: number }[]>`SELECT event_append(${sessionId},${eventType},
      ${JSON.stringify(payload)},'fixture',${createdAt.toISOString()},NULL) AS id`;
    return rows[0]!.id;
  }
  async function makeCard() {
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,model_preset,status) VALUES
      ('pas','pas-node','supervisor','pas-model','running'),
      ('owner','node','worker','model','running')`;
    await h.sql`UPDATE sessions SET metadata=${h.sql.json([{ type: "persistent_session", value: { enabled: true } }])}
      WHERE session_id='pas'`;
    await recordWorkReceipt(h, "owner", "running", execution);
    const id = (await cards.createCard({ actorKind: "agent", actorSessionId: "pas", folderId: "limit-folder",
      title: "요청", request: "실행", assignee: { kind: "session", sessionId: "owner" },
      nodeId: "node", modelPreset: "model" })).operation.target_id;
    await h.sql`UPDATE sessions SET card_id=${id} WHERE session_id='owner'`;
    await cards.startCardWork({ actorKind: "agent", actorSessionId: "owner", cardId: id, expectedVersion: 1, execution });
    await dispatcher.drain();
    return id;
  }
  it("resumes once per sign-in failure and waits for fresh usage, credentials and room", async () => {
    const id = await makeCard();
    let freshUsage = false, credential = 0, full = true;
    let observedAt = 0;
    const sent: string[] = [];
    const check = new CardDispatcher({
      defaultNodeId: () => "node", repository: repo, cards: async () => cards, launch, warn,
      resolveTarget: () => ({ ...target(), freshUsage, claudePool: true }),
      lastCredentialChange: () => credential, isNodeSaturated: () => full,
      notify: async () => {}, abandonDelivery: async () => {},
      deliveryExists: async key => (await deliveries.get(key))?.aggregate_state === "consumed",
      sendMessage: async (session, text, delivery) => {
        expect(text).toContain("Provider sign-in was restored.");
        sent.push(delivery!.deliveryId);
        await consumeCardDelivery(h, delivery!.deliveryId, session);
        await cards.updateCardNow({ actorKind: "system", actorSessionId: null, cardId: id,
          now: "Waiting for sign-in", turn: "outside", system: { code: "authWait" } });
      },
    });
    async function fail() {
      const event = await recordWorkReceipt(h, "owner", "error", null, "auth_required");
      await dispatcher.sessionEnded("owner");
      await dispatcher.drain();
      expect((await cards.getCard(id))?.card.now?.system?.code).toBe("authWait");
      return event;
    }
    const auth = createClaudeAuthHarness({
      claudeAccountPoolEnabled: true,
      onPoolLogin: () => { credential = observedAt; },
      ackFor: message => ({ success: true, data: { state: "done", login_id: message.login_id } }),
    });
    async function readCompletedLogin(loginId: string) {
      observedAt = (await repo.authWaiting())[0]!.failed_at.getTime() + 1;
      const response = await auth.app.inject({ method: "GET", url: `/api/nodes/fake-node/claude-auth/logins/${loginId}` });
      expect(response.statusCode).toBe(200);
    }
    try {
      const first = await fail();
      await h.sql`UPDATE cards SET assignee_session_id='pas' WHERE id=${id}`;
      expect(await repo.authWaiting()).toEqual([]);
      await h.sql`UPDATE cards SET assignee_session_id='owner', now=NULL WHERE id=${id}`;
      expect(await repo.authWaiting()).toEqual([]);
      await cards.updateCardNow({ actorKind: "system", actorSessionId: null, cardId: id, now: "Waiting", turn: "outside", system: { code: "authWait" } });
      await check.checkLimits();
      freshUsage = true;
      await check.checkLimits();
      full = false;
      await check.checkLimits();
      await readCompletedLogin("login-first");
      available = false;
      await check.checkLimits();
      available = true;
      freshUsage = false;
      await check.checkLimits();
      freshUsage = true;
      full = true;
      await check.checkLimits();
      expect(sent).toEqual([]);
      full = false;
      await check.checkLimits();
      await check.checkLimits();
      expect(sent, JSON.stringify(warn.mock.calls)).toEqual([`card-auth-resume:${id}:owner:${first}`]);
      expect((await cards.getCard(id))?.card).toMatchObject({ status: "running", now: { system: { code: "authResumed" } } });
      const second = await fail();
      await h.sql`UPDATE sessions SET termination_event_id=${first} WHERE session_id='owner'`;
      await check.checkLimits();
      expect(sent).toHaveLength(1);
      await h.sql`UPDATE sessions SET termination_event_id=${second} WHERE session_id='owner'`;
      await check.checkLimits();
      await readCompletedLogin("login-first");
      await check.checkLimits();
      expect(sent).toHaveLength(1);
      expect((await cards.getCard(id))?.card.status).toBe("blocked");
      await readCompletedLogin("login-second");
      await check.checkLimits();
      expect(sent).toEqual([first, second].map(event => `card-auth-resume:${id}:owner:${event}`));
    } finally {
      await auth.app.close();
    }
  });

  it("reserves the slot while the resumed session is still in error", async () => {
    const first = await makeCard();
    await upsertSystemSetting(h.sql, "card_dispatch", { nodeConcurrency: { default: 1 } });
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,model_preset,status)
      VALUES('owner-2','node','worker','model','running')`;
    const second = (await cards.createCard({ ...human, folderId: "limit-folder", title: "Second card", request: "Run",
      assignee: { kind: "session", sessionId: "owner-2" }, nodeId: "node", modelPreset: "model" })).operation.target_id;
    await h.sql`UPDATE cards SET status='running' WHERE id=${second}`;
    await h.sql`UPDATE sessions SET card_id=${second} WHERE session_id='owner-2'`;
    for (const [cardId, sessionId] of [[first, "owner"], [second, "owner-2"]] as const) {
      await h.sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,payload_json)
        VALUES(${"dispatch-" + cardId},'limit-folder','card',${cardId},'dispatch_card',
          ${h.sql.json({ node_id: "node", session_id: sessionId })})`;
      await recordWorkReceipt(h, sessionId, "error", null, "auth_required");
      await dispatcher.sessionEnded(sessionId);
    }
    await dispatcher.drain();
    expect(await repo.authWaiting()).toHaveLength(2);
    messages.mockClear();
    const check = new CardDispatcher({
      defaultNodeId: () => "node", repository: repo, cards: async () => cards, launch, warn,
      resolveTarget: () => ({ ...target(), freshUsage: true }),
      notify: async () => {}, abandonDelivery: async () => {}, deliveryExists: async () => false,
      sendMessage: messages,
    });
    await check.checkLimits();
    expect(messages.mock.calls.filter(([, text]) => text.includes("Provider sign-in was restored."))).toHaveLength(1);
    expect(await repo.authWaiting()).toHaveLength(1);
    expect(await repo.occupancy()).toEqual({ node: 1 });
  });

  async function limitHit(endedAt: number, resetsAt: number | null) {
    await recordWorkReceipt(h, "owner", "error", null, "limit_hit");
    if (resetsAt !== null)
      await appendEvent("owner", "credential_alert", { status: "rejected", resets_at: new Date(resetsAt).toISOString() },
        new Date(endedAt - 60_000));
    const terminalId = await appendEvent("owner", "session_ended", { termination_reason: "limit_hit" }, new Date(endedAt));
    await h.sql`UPDATE sessions SET termination_event_id=${terminalId} WHERE session_id='owner'`;
    dispatcher.accept([{ type: "node_session_session_updated", nodeId: "node", committedIngress: true,
      data: { agentSessionId: "owner" } }]);
    await dispatcher.drain();
    return terminalId;
  }
  const resumeDeliveries = () => messages.mock.calls.filter(call =>
    String(call[2]?.deliveryId ?? "").startsWith("card-limit-resume:"));

  it("A: records the reset clock, the board now and no PAS block notice", async () => {
    const id = await makeCard();
    const before = (await cards.getCard(id))!.card;
    await limitHit(BASE, BASE + 3 * HOUR);
    const card = (await cards.getCard(id))!.card;
    expect(card).toMatchObject({ status: "blocked", blocked_kind: "limit",
      blocked_detail: "사용량 한도, 17:00 자동 재개" });
    expect(card.now).toMatchObject({ text: "사용량 한도로 멈춤, 17:00에 저절로 이어집니다", turn: "outside", system: { code: "limitWait", params: { resumeAt: expect.stringMatching(/T08:00:00.000Z$/) } } });
    expect(card).toMatchObject({limit_resume_session_id:"owner",limit_resume_at:new Date(BASE + 3 * HOUR),version:before.version + 1});
    expect(messages).not.toHaveBeenCalled();
  });

  it("B: does nothing before the reset", async () => {
    const id = await makeCard();
    await limitHit(BASE, BASE + 3 * HOUR);
    messages.mockClear();
    const before = (await cards.getCard(id))!.card;
    clock = BASE + HOUR;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages).not.toHaveBeenCalled();
    expect((await cards.getCard(id))!.card).toMatchObject({ status: "blocked", blocked_kind: "limit",
      version: before.version });
  });

  it("C: delivers exactly once after the reset and resumes the card", async () => {
    const id = await makeCard();
    const other = (await cards.createCard({ ...human, folderId: "limit-folder", title: "다른 카드", request: "" })).operation.target_id;
    for (let i = 0; i < 6; i++) await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,caller_session_id,created_at,updated_at)
      VALUES(${`child-${i}`},'node','child-agent','completed',${id},'owner',${new Date(BASE + i * 1000)},${new Date(BASE + i * 1000)})`;
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,caller_session_id) VALUES
      ('other-card-child','node','child-agent','completed',${other},'owner'),
      ('other-parent-child','node','child-agent','completed',${id},'pas')`;
    await limitHit(BASE, BASE + 3 * HOUR);
    const beforeWake = (await cards.getCard(id))!.card;
    messages.mockClear();
    clock = BASE + 3 * HOUR + 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages).toHaveBeenCalledTimes(1);
    const wakes = resumeDeliveries();
    expect(wakes).toHaveLength(1);
    expect(wakes[0]![0]).toBe("owner");
    expect(wakes[0]![1].startsWith("한도가 풀려 재개한다. 첫 행동은 WIP 커밋이다.\n\n")).toBe(true);
    expect(wakes[0]![1]).toContain(`## 카드 현황\n판 번호: ${beforeWake.version}`);
    expect(wakes[0]![1]).toContain("## 이 카드로 띄운 하위 세션");
    expect(wakes[0]![1]).toContain("child-5 / child-agent / completed / 2026-11-07T05:00:05.000Z");
    expect(wakes[0]![1]).not.toContain("child-0");
    expect(wakes[0]![1]).not.toContain("other-card-child");
    expect(wakes[0]![1]).not.toContain("other-parent-child");
    expect((await cards.getCard(id))!.card).toMatchObject({ status: "running", blocked_kind: null,
      blocked_detail: null, queue_position_key: null });
    expect((await cards.getCard(id))!.card.now).toMatchObject({ text: "담당이 이어서 진행합니다", turn: "agent", system: { code: "limitResumed" } });
    const sent = messages.mock.calls.length;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages.mock.calls.length).toBe(sent);
  });

  it("includes fresh card values in the verification wake", async () => {
    const id = await makeCard();
    await cards.setCardStatus({ ...human, cardId: id, status: "awaiting_verification",
      wakeAt: new Date(Date.now() + HOUR).toISOString(), waitingFor: "배포 확인" });
    await h.sql`UPDATE cards SET wake_at=${new Date(BASE - HOUR)} WHERE id=${id}`;
    const beforeWake = (await cards.getCard(id))!.card;
    messages.mockClear();
    await dispatcher.checkLimits(); await dispatcher.drain();
    const wake = messages.mock.calls.find(call => call[1].startsWith("[검증 대기 시각]"));
    expect(wake?.[1]).toContain(`## 카드 현황\n판 번호: ${beforeWake.version}`);
    expect(wake?.[1]).toContain("확인 항목: 없음");
  });

  it("D: never wakes the former owner after a transfer", async () => {
    const id = await makeCard();
    await limitHit(BASE, BASE + 3 * HOUR);
    await h.sql`INSERT INTO sessions(session_id,card_id,node_id,agent_id,model_preset,status)
      VALUES('replacement',${id},'node','worker','model','running')`;
    await cards.patchCard({ ...human, cardId: id, assignee: { kind: "session", sessionId: "replacement" } });
    await dispatcher.drain();
    messages.mockClear();
    clock = BASE + 3 * HOUR + 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages.mock.calls.filter(call => call[0] === "owner")).toHaveLength(0);
    expect(resumeDeliveries()).toHaveLength(0);
    expect((await cards.getCard(id))!.card.assignee_session_id).toBe("replacement");
  });

  it("D: skips a card whose replacement is waiting for an execution result", async () => {
    const id = await makeCard();
    await limitHit(BASE, BASE + 3 * HOUR);
    await h.sql`INSERT INTO card_execution_requests(id,idempotency_key,keys,card_id,session_id,mode,target,previous_status)
      VALUES('pending-replacement','pending-replacement',${h.sql.json([])},${id},'replacement','resume',
        ${h.sql.json({})},'blocked')`;
    messages.mockClear();
    const before = (await cards.getCard(id))!.card;
    clock = BASE + 3 * HOUR + 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages).not.toHaveBeenCalled();
    expect((await cards.getCard(id))!.card).toMatchObject({ status: "blocked", blocked_kind: "limit",
      version: before.version });
  });

  it.each(["done", "cancelled", "on_hold"] as const)("E: never wakes the owner after the card is %s", async status => {
    const id = await makeCard();
    await limitHit(BASE, BASE + 3 * HOUR);
    await cards.setCardStatus({ ...human, cardId: id, status,
      expectedVersion: (await cards.getCard(id))!.card.version });
    await dispatcher.drain();
    messages.mockClear();
    clock = BASE + 3 * HOUR + 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages).not.toHaveBeenCalled();
    expect((await cards.getCard(id))!.card.status).toBe(status);
  });

  it("G: waits again after a second limit and resumes at the new reset", async () => {
    const id = await makeCard();
    await limitHit(BASE, BASE + 3 * HOUR);
    clock = BASE + 3 * HOUR + 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(resumeDeliveries()).toHaveLength(1);
    const endedAt = BASE + 4 * HOUR, resetsAt = endedAt + 2 * HOUR;
    await limitHit(endedAt, resetsAt);
    expect((await cards.getCard(id))!.card).toMatchObject({ status: "blocked", blocked_kind: "limit",
      blocked_detail: "사용량 한도, 20:00 자동 재개" });
    clock = resetsAt - 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages).toHaveBeenCalledTimes(1);
    expect(resumeDeliveries()).toHaveLength(1);
    clock = resetsAt + 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages).toHaveBeenCalledTimes(2);
    expect(resumeDeliveries()).toHaveLength(2);
    expect((await cards.getCard(id))!.card.status).toBe("running");
  });

  it("H: abandons the failed delivery and retries with a new id", async () => {
    const id = await makeCard();
    await limitHit(BASE, BASE + 3 * HOUR);
    messages.mockClear();
    messages.mockRejectedValueOnce(new Error("bridge down"));
    clock = BASE + 3 * HOUR + 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(warn).toHaveBeenCalled();
    expect((await cards.getCard(id))!.card).toMatchObject({ status: "blocked", blocked_kind: "limit" });
    await dispatcher.checkLimits(); await dispatcher.drain();
    const wakes = resumeDeliveries();
    expect(wakes).toHaveLength(2);
    expect(wakes[0]![2]?.deliveryId).not.toBe(wakes[1]![2]?.deliveryId);
    expect((await cards.getCard(id))!.card.status).toBe("running");
  });

  it("I: leaves the card untouched while the model is unavailable", async () => {
    const id = await makeCard();
    await limitHit(BASE, BASE + 3 * HOUR);
    messages.mockClear();
    const before = (await cards.getCard(id))!.card;
    available = false;
    clock = BASE + 3 * HOUR + 1000;
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(messages).not.toHaveBeenCalled();
    expect((await cards.getCard(id))!.card).toMatchObject({ status: "blocked", blocked_kind: "limit",
      version: before.version });
  });

  it("J: leaves an already awake owner blocked until the recorded reset", async () => {
    const id = await makeCard();
    await limitHit(BASE, BASE + 3 * HOUR);
    await h.sql`UPDATE sessions SET status='running' WHERE session_id='owner'`;
    messages.mockClear();
    await dispatcher.checkLimits(); await dispatcher.drain();
    expect(resumeDeliveries()).toHaveLength(0);
    expect((await cards.getCard(id))!.card).toMatchObject({ status: "blocked", blocked_kind: "limit" });
  });

  it("L: an abandoned resume delivery is never replayed on reconnect", async () => {
    const id = await makeCard();
    const deliveryId = `card-limit-resume:${id}:424242:${Date.now()}`;
    await deliveries.register({ deliveryId, targetSessionId: "owner", relationKey: deliveryId,
      completionId: deliveryId, intent: "durable_next_turn", source: "card_change",
      payloadHash: "a".repeat(64), payload: { text: "한도가 풀려 재개한다." } });
    expect(await deliveries.claim(deliveryId, "card-change:token", 0)).not.toBeNull();
    await deliveries.markUncertain(deliveryId, undefined, "sendMessage failed: bridge down");
    expect((await deliveries.get(deliveryId))?.aggregate_state).toBe("dead_letter");
    await deliveries.expireStaleDeliveryAttempts();
    const claimed = await deliveries.recovery.claimPendingImmediateIntentsForNode("node", "recovery-token");
    expect(claimed.map(row => row.delivery_id)).not.toContain(deliveryId);
  });
  it("keeps the stored deadline when the owner becomes live before reset",async()=>{
    const id=await makeCard();
    await limitHit(BASE,BASE+3*HOUR);
    await recordWorkReceipt(h,"owner","running",execution);
    messages.mockClear();
    clock=BASE+HOUR;
    await dispatcher.checkLimits();await dispatcher.drain();
    expect((await cards.getCard(id))!.card).toMatchObject({status:"blocked",limit_resume_session_id:"owner",limit_resume_at:new Date(BASE+3*HOUR)});
    expect(messages).not.toHaveBeenCalled();
    clock=BASE+3*HOUR+1000;
    await dispatcher.checkLimits();await dispatcher.drain();
    expect((await cards.getCard(id))!.card).toMatchObject({status:"running",limit_resume_session_id:null,limit_resume_at:null});
    expect(resumeDeliveries()).toHaveLength(1);
  });
  it("rechecks deadline and current assignee at the final write",async()=>{
    const id=await makeCard();
    await limitHit(BASE,BASE+3*HOUR);
    const input={cardId:id,sessionId:"owner",resumeAt:new Date(BASE+3*HOUR).toISOString(),now:BASE+HOUR};
    await expect(cards.resumeLimitedCard(input)).rejects.toThrow();
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id) VALUES('replacement','node','worker','error',${id})`;
    await cards.patchCard({...human,cardId:id,assignee:{kind:"session",sessionId:"replacement"}});
    await expect(cards.resumeLimitedCard({...input,now:BASE+4*HOUR})).rejects.toThrow();
    expect((await cards.getCard(id))!.card).toMatchObject({status:"blocked",limit_resume_session_id:null,limit_resume_at:null});
  });
  it("cancels the deadline when transferring even to another quota-ended session",async()=>{
    const id=await makeCard();
    await limitHit(BASE,BASE+3*HOUR);
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,model_preset,status,termination_reason,card_id) VALUES('replacement','node','worker','model','error','limit_hit',${id})`;
    await recordWorkReceipt(h,"replacement","error",null,"limit_hit");
    await cards.patchCard({...human,cardId:id,assignee:{kind:"session",sessionId:"replacement"}});
    await dispatcher.drain();messages.mockClear();
    clock=BASE+4*HOUR;
    await dispatcher.checkLimits();await dispatcher.drain();
    expect((await cards.getCard(id))!.card).toMatchObject({status:"blocked",limit_resume_session_id:null,limit_resume_at:null});
    expect((await cards.getCard(id))!.card.now?.text).not.toContain("저절로 이어집니다");
    expect(resumeDeliveries()).toHaveLength(0);
  });
});
