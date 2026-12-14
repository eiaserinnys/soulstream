import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService, type CardMutationChange } from "../src/cards/card_control_plane_service.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { CardDispatcher } from "../src/cards/card_dispatcher.js";
import { cardChangeIntervenePayload, sendCardChangeOnce } from "../src/cards/card_change_delivery.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { replayPendingImmediateDeliveriesForNode } from "../src/production.js";

import { selectCardBoardNotice } from "../src/cards/card_board_notice.js";
import type { CardRow } from "../src/cards/control_plane/card_types.js";

it.each([
  ["agent", "running", "blocked", null, false, "blocked"],
  ["agent", "blocked", "blocked", null, false, null],
  ["agent", "running", "on_hold", null, false, null],
  ["agent", "running", "blocked", null, true, null],
  ["system", "running", "blocked", "limit", false, "blocked"],
  ["system", "running", "blocked", "no_report", false, "blocked"],
  ["system", "running", "blocked", null, false, null],
  ["user", "running", "blocked", null, false, null],
] as const)("selects a notice for %s changing %s to %s (%s, archived: %s)", (actorKind, previousStatus, status, blocked_kind, archived, expected) => {
  expect(selectCardBoardNotice({
    operationType: "set_card_status", actorKind, previousStatus,
    committed: { status, blocked_kind, archived } as CardRow,
  })).toBe(expected);
});

type LedgerRow = { delivery_id: string; target_session_id: string | null; state: string; source: string; intent: string; producer_id: string | null; payload: { text: string } };

describe("card notices are written to the delivery ledger in the card transaction", () => {
  let sql: ReturnType<typeof postgres>, stop: () => Promise<void>;
  let cards: CardControlPlaneService, deliveries: SessionDeliveryRepository;
  let changes: CardMutationChange[];
  const human = { actorKind: "user" as const, actorSessionId: null, actorUserId: "director" };
  let sequence = 0;
  const key = () => `notice-outbox:${++sequence}`;
  const nodeSend = vi.fn(async (payload: { delivery_id?: string; delivery_attempt_token?: string }) => {
    await sql`UPDATE session_deliveries SET state='queued' WHERE delivery_id=${payload.delivery_id!} AND attempt_token=${payload.delivery_attempt_token!}`;
    return { status: "ok", outcome: "queued" };
  });
  const ledger = (cardId: string) => sql<LedgerRow[]>`SELECT delivery_id,target_session_id,state,source,intent,producer_id,payload,payload->'caller_info' AS caller_info
    FROM session_deliveries WHERE delivery_id LIKE ${`card:${cardId}:%`} ORDER BY delivery_id`;

  beforeAll(async () => {
    const db = await openIsolatedPostgres({ max: 4 });
    sql = db.sql;
    stop = db.cleanup;
    expect(Number((await sql`SELECT COUNT(*) AS n FROM sessions`)[0]!.n)).toBe(0);
    await sql`INSERT INTO folders(id,name) VALUES('notice-folder','카드 알림 장부')`;
    deliveries = new SessionDeliveryRepository(sql as never);
    cards = new CardControlPlaneService(createFolderContentSqlAdapter(sql as never), { appendEventTx: async (tx, p) => {
      const rows = await tx<{ id: number }[]>`SELECT event_append(${p.sessionId},${p.eventType},${p.payload},${p.searchableText},${p.createdAt},${p.dedupeKey ?? null}) AS id`;
      return rows[0]!.id;
    } }, undefined, change => changes.push(change));
  }, 90_000);

  beforeEach(async () => {
    changes = [];
    nodeSend.mockClear();
    await sql`DELETE FROM system_settings WHERE setting_key='coordinator'`;
    await sql`DELETE FROM session_deliveries`;
    await sql`DELETE FROM folder_operations`;
    await sql`DELETE FROM cards`;
    await sql`DELETE FROM sessions`;
    await sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,status,metadata) VALUES
      ('owner','notice-folder','node-a','worker','running','[]')`;
  });

  afterAll(async () => { await stop?.(); });

  async function ownedCard(title: string) {
    const cardId = (await cards.createCard({ ...human, folderId: "notice-folder", title, request: "", idempotencyKey: key() })).operation.target_id;
    await sql`UPDATE cards SET assignee_session_id='owner',assignee_kind='session' WHERE id=${cardId}`;
    return cardId;
  }

  async function configureCoordinator() {
    await sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,status,metadata) VALUES
      ('coordinator','notice-folder','node-a','worker','running','[{"type":"persistent_session","value":{"enabled":true}}]')`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES('coordinator','{"session_id":"coordinator"}','test')`;
  }

  const createInput = () => ({ ...human, folderId: "notice-folder", title: "새 카드", request: "", idempotencyKey: key() });

  it("stores manual block and hold reasons once and notifies only the supervisor", async () => {
    await configureCoordinator();
    const owner = { actorKind: "agent" as const, actorSessionId: "owner" };
    const created = await cards.createCard({
      ...createInput(), ...owner, actorUserId: null, assignee: { kind: "session", sessionId: "owner" },
    });
    const cardId = created.operation.target_id;
    // Both the assignee and supervisor are connected persistent sessions.
    await sql`UPDATE sessions SET metadata=(SELECT metadata FROM sessions WHERE session_id='coordinator') WHERE session_id='owner'`;
    await sql`UPDATE cards SET created_session_id='coordinator',created_event_id=NULL WHERE id=${cardId}`;
    const block = { ...owner, cardId, status: "blocked" as const, reason: "  Waiting for input  ", idempotencyKey: key() };
    await cards.setCardStatus(block);
    expect((await cards.setCardStatus(block)).idempotent).toBe(true);
    expect((await cards.mcpRead.getCard(cardId, {}, null)).card).toMatchObject({
      status: "blocked", blockedKind: null, blockedDetail: "Waiting for input",
    });
    const notices = await sql<LedgerRow[]>`SELECT * FROM session_deliveries
      WHERE delivery_id LIKE ${`card-blocked:${cardId}:%`}`;
    expect(notices.map(notice => notice.target_session_id)).toEqual(["coordinator"]);
    expect(notices[0]!.payload.text).toContain("사유: Waiting for input.");
    expect(notices[0]!.payload.text).not.toContain("(null)");

    const hold = { ...owner, cardId, status: "on_hold" as const, reason: "  Paused this week  ", idempotencyKey: key() };
    await cards.setCardStatus(hold);
    expect((await cards.setCardStatus(hold)).idempotent).toBe(true);
    expect((await cards.getCard(cardId))!.notes.map(note => note.body).sort())
      .toEqual(["Paused this week", "Waiting for input"]);
    expect(changes.at(-1)?.deliveries).toEqual([]);
  });

  it("stores one card-created notice with the card and rolls both back together", async () => {
    await configureCoordinator();
    const input = createInput();
    const created = await cards.createCard(input);
    await cards.createCard(input);
    const notices = await ledger(created.operation.target_id);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ source: "card_created", target_session_id: "coordinator", state: "pending", caller_info: { source: "system" },
      producer_id: created.operation.target_id, payload: { text: expect.stringContaining(input.title) } });

    const cardId = "rolled-back-card";
    const rollback = new Error("rollback");
    await expect(createFolderContentSqlAdapter(sql as never).begin(async tx => {
      await cards.createCardTx(tx, { ...createInput(), cardId });
      expect(await tx`SELECT 1 FROM session_deliveries WHERE delivery_id=${`card:${cardId}:created`}`).toHaveLength(1);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await sql`SELECT 1 FROM cards WHERE id=${cardId}`).toHaveLength(0);
    expect(await ledger(cardId)).toEqual([]);
  });

  it("skips coordinator-created cards and creators with incoming or outgoing links", async () => {
    const own = await ownedCard("담당 카드");
    const peer = (await cards.createCard(createInput())).operation.target_id;
    await configureCoordinator();
    const createAs = async (actorSessionId: string) =>
      (await cards.createCard({ ...createInput(), actorKind: "agent", actorSessionId, actorUserId: null })).operation.target_id;

    expect(await ledger(await createAs("coordinator"))).toEqual([]);
    expect(await ledger(await createAs("owner"))).toHaveLength(1);
    for (const [from, to] of [[own, peer], [peer, own]] as const) {
      await sql`INSERT INTO card_links(id,from_card_id,to_card_id,on_status) VALUES('test-link',${from},${to},'done')`;
      expect(await ledger(await createAs("owner"))).toEqual([]);
      await sql`DELETE FROM card_links WHERE id='test-link'`;
    }
  });

  it("creates a card without a notice when the coordinator is unset", async () => {
    expect(await ledger((await cards.createCard(createInput())).operation.target_id)).toEqual([]);
  });

  it("omits new card notices after the coordinator disables persistent mode", async () => {
    await configureCoordinator();
    await sql`UPDATE sessions SET metadata='[{"type":"persistent_session","value":{"enabled":false}}]' WHERE session_id='coordinator'`;
    expect(await ledger((await cards.createCard(createInput())).operation.target_id)).toEqual([]);
  });

  it("replays pending card-created notices after orchestrator and node restarts", async () => {
    await configureCoordinator();
    const warn = vi.fn();
    const moveToPersistentRunNode = vi.fn(async (sessionId: string) => {
      expect(sessionId).toBe("coordinator");
    });
    const route = vi.fn(async (payload: unknown) => payload);
    const replay = (connectionId: string, attemptTokenPrefix?: "maintenance") => replayPendingImmediateDeliveriesForNode({
      nodeId: "node-a", connectionId, deliveries: new SessionDeliveryRepository(sql as never), warn,
      ...(attemptTokenPrefix ? { attemptTokenPrefix } : {}),
      moveToPersistentRunNode,
      sessionRouter: { routeExistingSessionPendingCommand: route } as never,
      sessionBridge: { sendPendingCommand: nodeSend } as never,
    });
    const first = (await cards.createCard(createInput())).operation.target_id;
    await replay("connection-1", "maintenance");
    const second = (await cards.createCard(createInput())).operation.target_id;
    await replay("connection-2");

    expect(moveToPersistentRunNode).toHaveBeenCalledTimes(2);
    expect(moveToPersistentRunNode.mock.invocationCallOrder[0]).toBeLessThan(route.mock.invocationCallOrder[0]!);
    expect(nodeSend.mock.calls.map(([sent]) => sent.delivery_id)).toEqual([`card:${first}:created`, `card:${second}:created`]);
    expect((await ledger(first))[0]).toMatchObject({ state: "queued" });
    expect((await ledger(second))[0]).toMatchObject({ state: "queued" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("registers a user comment notice as pending before the hook and the hook sends that row once", async () => {
    const cardId = await ownedCard("커멘트 알림");
    changes = [];
    const added = await cards.addComment({ ...human, cardId, body: "이어 가세요", idempotencyKey: key() });
    const operationId = changes[0]!.result.operation.id;
    const deliveryId = `card:${cardId}:comment:${operationId}:owner`;

    const before = await ledger(cardId);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ delivery_id: deliveryId, target_session_id: "owner", state: "pending",
      source: "card_change", intent: "durable_next_turn", producer_id: null });
    expect(before[0]!.payload.text).toContain("[카드 커멘트] 사용자가 카드 「커멘트 알림」");

    const sendMessage = vi.fn(async (sessionId: string, text: string,
      delivery?: Parameters<typeof cardChangeIntervenePayload>[2]) => {
      const parsed = cardChangeIntervenePayload(sessionId, text, delivery!);
      if (!parsed.ok) throw new Error(parsed.message);
      await sendCardChangeOnce(deliveries, parsed.value, nodeSend as never, delivery!.registeredRow);
    });
    const dispatcher = new CardDispatcher({ defaultNodeId: () => "node-a", repository: new CardDispatchRepository(async () => createFolderContentSqlAdapter(sql as never)),
      cards: async () => cards, resolveTarget: () => ({ nodeId: "node-a", agentId: "worker", modelPreset: null, available: false, reason: "test" }),
      launch: async () => {}, sendMessage, notify: async () => {}, deliveryExists: async () => false, abandonDelivery: async () => {}, warn: message => { throw new Error(message); } });
    dispatcher.acceptMutation(changes[0]!);
    await dispatcher.drain();

    expect(nodeSend).toHaveBeenCalledOnce();
    expect(nodeSend.mock.calls[0]![0]).toMatchObject({ delivery_id: deliveryId, agentSessionId: "owner" });
    expect((await ledger(cardId)).map(row => [row.delivery_id, row.state])).toEqual([[deliveryId, "queued"]]);
    const stored = await sql<{ delivered_at: Date | null }[]>`SELECT delivered_at FROM card_comments WHERE id=${String(added.id)}`;
    expect(stored[0]!.delivered_at).toBeInstanceOf(Date);
  });

  it("lets replay send a committed status notice once when the hook never ran, and not again after a node restart", async () => {
    const cardId = await ownedCard("재시작");
    changes = [];
    await cards.setCardStatus({ ...human, cardId, status: "running", idempotencyKey: key() });
    const deliveryId = `card:${cardId}:state:${changes[0]!.result.operation.id}:owner`;
    expect((await ledger(cardId)).map(row => [row.delivery_id, row.state])).toEqual([[deliveryId, "pending"]]);

    const warn = vi.fn();
    const replay = (connectionId: string, attemptTokenPrefix?: "maintenance") => replayPendingImmediateDeliveriesForNode({
      nodeId: "node-a", connectionId, deliveries, warn, ...(attemptTokenPrefix ? { attemptTokenPrefix } : {}),
      sessionRouter: { routeExistingSessionPendingCommand: async (payload: unknown) => payload } as never,
      sessionBridge: { sendPendingCommand: nodeSend } as never,
    });
    await replay("connection-1", "maintenance");
    expect(nodeSend).toHaveBeenCalledOnce();
    expect(nodeSend.mock.calls[0]![0]).toMatchObject({ delivery_id: deliveryId, agentSessionId: "owner" });
    expect(String((nodeSend.mock.calls[0]![0] as { text: string }).text)).toContain("할 일→실행 중");

    await replay("connection-2");
    expect(nodeSend).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it("fires matching links once in the status transaction and replays them after restarts", async () => {
    const source = await ownedCard("출발");
    const target = (await cards.createCard({ ...human, folderId: "notice-folder", title: "다음", request: "", idempotencyKey: key() })).operation.target_id;
    const unstarted = (await cards.createCard({ ...human, folderId: "notice-folder", title: "대기", request: "", idempotencyKey: key() })).operation.target_id;
    const ended = (await cards.createCard({ ...human, folderId: "notice-folder", title: "종료", request: "", idempotencyKey: key() })).operation.target_id;
    await sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,status,metadata) VALUES
      ('target-session','notice-folder','node-a','worker','running','[]'),
      ('coordinator','notice-folder','node-a','worker','running','[{"type":"persistent_session","value":{"enabled":true}}]')`;
    await sql`UPDATE cards SET assignee_kind='session',assignee_session_id='target-session',status='running' WHERE id=${target}`;
    await sql`UPDATE cards SET status='done' WHERE id=${ended}`;
    const owner = { actorKind: "agent" as const, actorSessionId: "owner" };
    await cards.setCardLinks({ ...owner, cardId: source, idempotencyKey: key(),
      links: [target, unstarted, ended].map(to_card_id => ({ to_card_id, on_status: "done", on_outcome: "pass" })) });
    const before = await cards.mcpRead.getCard(target, {}, null);
    const complete = { ...human, cardId: source, status: "done" as const, idempotencyKey: key() };
    await cards.requestCardReview({ ...owner, cardId: source, outcome: "pass", idempotencyKey: key() });
    await cards.setCardStatus(complete);
    await cards.setCardStatus(complete);

    const rows = () => sql<LedgerRow[]>`SELECT delivery_id,target_session_id,state,source,intent,producer_id,payload,payload->'caller_info' AS caller_info
      FROM session_deliveries WHERE source IN ('card_link','card_link_unbound') ORDER BY created_at,delivery_id`;
    const [delivery] = await rows();
    expect(await rows()).toHaveLength(1);
    expect(delivery).toMatchObject({ source: "card_link", state: "pending", caller_info: { source: "system" }, target_session_id: "target-session" });
    expect(delivery!.payload.text).toContain("출발 · done · pass");
    expect((await cards.getCard(target))!.card.links.incoming).toMatchObject([{ from_status: "done", from_outcome: "pass" }]);
    const changed = await cards.mcpRead.getCard(target, { since: String(before.changeToken) }, null);
    expect(changed.card).toMatchObject({ links: { incoming: [{ from_status: "done", from_outcome: "pass" }] } });
    expect((await cards.getCard(unstarted))!.card).toMatchObject({ status: "queued", queue_position_key: expect.any(String) });
    expect((await cards.getCard(unstarted))!.comments).toMatchObject([{ author_kind: "agent", author_id: "card-link" }]);
    expect(changes.find(change => change.committedCard?.id === unstarted && change.previousStatus === "todo")?.committedCard?.status).toBe("queued");

    const warn = vi.fn();
    const moveToPersistentRunNode = vi.fn(async (_sessionId: string) => {});
    const replay = (connectionId: string) => replayPendingImmediateDeliveriesForNode({
      nodeId: "node-a", connectionId, deliveries: new SessionDeliveryRepository(sql as never), warn,
      moveToPersistentRunNode,
      sessionRouter: { routeExistingSessionPendingCommand: async (payload: unknown) => payload } as never,
      sessionBridge: { sendPendingCommand: nodeSend } as never,
    });
    await replay("orchestrator-restart");
    expect(moveToPersistentRunNode).not.toHaveBeenCalled();
    expect(nodeSend.mock.calls.filter(([sent]) => sent.delivery_id === delivery!.delivery_id)).toHaveLength(1);

    await sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES('coordinator','{"session_id":"coordinator"}','test')`;
    await cards.setCardStatus({ ...human, cardId: source, status: "running", idempotencyKey: key() });
    expect((await cards.getCard(source))!.card.outcome).toBeNull();
    await cards.setCardStatus({ ...complete, outcome: "fail", idempotencyKey: key() });
    expect(await rows()).toHaveLength(1);
    await cards.setCardStatus({ ...human, cardId: source, status: "running", idempotencyKey: key() });
    await cards.requestCardReview({ ...owner, cardId: source, outcome: "pass", idempotencyKey: key() });
    await cards.setCardStatus({ ...complete, idempotencyKey: key() });
    const after = await rows();
    expect(after).toHaveLength(3);
    const request = after.find(row => row.source === "card_link_unbound")!;
    expect(request).toMatchObject({ target_session_id: "coordinator", state: "pending", caller_info: { source: "system" } });
    expect(request.payload.text).toContain("종료 · done · 보관 아니오");
    await replay("node-restart");
    expect(moveToPersistentRunNode.mock.calls).toEqual([["coordinator"]]);
    expect(nodeSend.mock.calls.filter(([sent]) => sent.delivery_id === request.delivery_id)).toEqual([[
      expect.objectContaining({ extra_context_items: [{
        key: "coordinator_request",
        content: { delivery_id: request.delivery_id, card_id: source, sender: "system",
          target_card_id: ended, target_card_number: (await cards.getCard(ended))!.card.number,
          target_card_title: "종료", target_card_status: "done", target_card_archived: false },
      }] }),
    ]]);
    expect(nodeSend.mock.calls.filter(([sent]) => sent.delivery_id === delivery!.delivery_id)).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
    await sql`DELETE FROM system_settings WHERE setting_key='coordinator'`;
  });

  it("stores a user comment without a ledger row when the dispatched session has no sessions row", async () => {
    const cardId = (await cards.createCard({ ...human, folderId: "notice-folder", title: "사라진 세션", request: "", idempotencyKey: key() })).operation.target_id;
    await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,payload_json)
      VALUES ('dispatch-ghost','notice-folder','card',${cardId},'dispatch_card','system','{"session_id":"ghost-session"}')`;
    const added = await cards.addComment({ ...human, cardId, body: "보존할 지시", idempotencyKey: key() });

    expect((await cards.getCard(cardId))!.comments.map(comment => comment.id)).toEqual([added.id]);
    expect(await ledger(cardId)).toEqual([]);
  });
});
