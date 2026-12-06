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
  const ledger = (cardId: string) => sql<LedgerRow[]>`SELECT delivery_id,target_session_id,state,source,intent,producer_id,payload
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

    const sendMessage = vi.fn(async (sessionId: string, text: string, _admission?: unknown,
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

  it("stores a user comment without a ledger row when the dispatched session has no sessions row", async () => {
    const cardId = (await cards.createCard({ ...human, folderId: "notice-folder", title: "사라진 세션", request: "", idempotencyKey: key() })).operation.target_id;
    await sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,payload_json)
      VALUES ('dispatch-ghost','notice-folder','card',${cardId},'dispatch_card','system','{"session_id":"ghost-session"}')`;
    const added = await cards.addComment({ ...human, cardId, body: "보존할 지시", idempotencyKey: key() });

    expect((await cards.getCard(cardId))!.comments.map(comment => comment.id)).toEqual([added.id]);
    expect(await ledger(cardId)).toEqual([]);
  });
});
