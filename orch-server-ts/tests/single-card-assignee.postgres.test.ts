import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { cardHandlers } from "../src/mcp/card_handlers.js";
import { cardTools } from "@soulstream/mcp-contract";
import { z } from "zod";
import type { McpHostOptions, McpCallContext } from "../src/mcp/types.js";

const human = { actorKind: "user" as const, actorSessionId: null };
describe("single card ownership", () => {
  let h: PagePostgresHarness, cards: CardControlPlaneService;
  beforeAll(async () => {
    h = await createPagePostgresHarness({ currentSchema: true });
    await h.sql`INSERT INTO folders(id,name) VALUES ('f','폴더'),('g','다른 폴더')`;
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,model_preset,status,execution_registration_id,execution_command_id)
      VALUES ('owner','node','agent-q','sol','running','reg','cmd'),('peer','node','agent-q','sol','running','reg2','cmd2'),('wrong','node','other','luna','running','reg3','cmd3')`;
    cards = new CardControlPlaneService(createFolderContentSqlAdapter(h.liveSql), { appendEventTx: appendCardEventTx });
  }, 60000);
  beforeEach(async () => { await h.sql`DELETE FROM folder_operations`; await h.sql`DELETE FROM cards`; await h.sql`DELETE FROM events`; await h.sql`UPDATE sessions SET card_id=NULL,caller_session_id=NULL`; });
  afterAll(async () => h?.cleanup());
  const actor = (id = "owner") => ({ actorKind: "agent" as const, actorSessionId: id });
  async function make(assignee: Parameters<typeof cards.createCard>[0]["assignee"] = { kind: "agent", agentId: "agent-q" }) {
    return (await cards.createCard({ ...human, folderId: "f", title: "요청", request: "원문", assignee })).operation.target_id;
  }
  it.each(["status", "work", "reply"])("claims an agent-owned card atomically during %s", async method => {
    const id = await make(); await h.sql`UPDATE sessions SET card_id=${id} WHERE session_id='owner'`;
    if (method === "status") await cards.setCardStatus({ ...actor(), cardId: id, status: "running", idempotencyKey: "claim" });
    if (method === "work") await cards.startCardWork({ ...actor(), cardId: id, execution: { registrationId: "reg", executionCommandId: "cmd" }, idempotencyKey: "claim" });
    if (method === "reply") await cards.addComment({ ...actor(), cardId: id, mode: "reply", body: "답변", idempotencyKey: "claim" });
    expect((await cards.getCard(id))!.card).toMatchObject({ assignee_kind: "session", assignee_session_id: "owner", assignee_agent_id: null });
    expect((await h.sql`SELECT payload_json FROM folder_operations WHERE idempotency_key='claim'`)[0]!.payload_json).toMatchObject({ claimed_assignee: true });
    if (method === "status") expect((await cards.setCardStatus({ ...actor(), cardId: id, status: "running", idempotencyKey: "claim" })).idempotent).toBe(true);
    if (method === "work") expect((await cards.startCardWork({ ...actor(), cardId: id, execution: { registrationId: "reg", executionCommandId: "cmd" }, idempotencyKey: "claim" })).idempotent).toBe(true);
    if (method === "reply") await cards.addComment({ ...actor(), cardId: id, mode: "reply", body: "답변", idempotencyKey: "claim" });
    await h.sql`UPDATE sessions SET card_id=${id} WHERE session_id='peer'`;
    await expect(cards.setCardStatus({ ...actor("peer"), cardId: id, status: "running" })).rejects.toThrow("assignee");
  });
  it.each(["wrong", "child"])("rejects the %s session", async kind => {
    const id = await make();
    const sid = kind === "child" ? "peer" : "wrong";
    await h.sql`UPDATE sessions SET card_id=${id} WHERE session_id IN ('owner',${sid})`;
    if (kind === "child") await h.sql`UPDATE sessions SET caller_session_id='owner' WHERE session_id='peer'`;
    await expect(cards.setCardStatus({ ...actor(sid), cardId: id, status: "running" })).rejects.toThrow("assignee");
  });
  it("rejects second ownership across creation, patch, claim and unarchive, counting completed cards", async () => {
    const first = await make({ kind: "session", sessionId: "owner" });
    await cards.setCardStatus({ ...human, cardId: first, status: "done" });
    const error = { statusCode: 422, code: "INVALID_CARD_REQUEST", message: expect.stringContaining(`이미 카드 ${first}의 담당입니다.`) };
    await expect(make({ kind: "session", sessionId: "owner" })).rejects.toMatchObject(error);
    await expect(make({ kind: "session", sessionId: "owner" })).rejects.toMatchObject({ message: expect.stringContaining("바로 시작은 run=true, 대기는 queue=true") });
    const second = await make(); await h.sql`UPDATE sessions SET card_id=${second} WHERE session_id='owner'`;
    await expect(cards.setCardStatus({ ...actor(), cardId: second, status: "running" })).rejects.toMatchObject(error);
    await expect(cards.patchCard({ ...human, cardId: second, assignee: { kind: "session", sessionId: "owner" } })).rejects.toMatchObject(error);
    await h.sql`INSERT INTO cards(id,folder_id,position_key,title,archived,assignee_kind,assignee_session_id) VALUES ('archive','f','z','보관',TRUE,'session','owner')`;
    await expect(cards.patchCard({ ...human, cardId: "archive", archived: false })).rejects.toMatchObject(error);
    await cards.patchCard({ ...human, cardId: first, archived: true });
    await cards.setCardStatus({ ...actor(), cardId: second, status: "running" });
    expect((await cards.getCard(second))!.card.assignee_session_id).toBe("owner");
  });
  it("serializes concurrent ownership of different cards into one success and one readable 422", async () => {
    const a = await make(null), b = await make(null);
    const peer = new CardControlPlaneService(createFolderContentSqlAdapter(h.peerLiveSql), { appendEventTx: appendCardEventTx });
    const results = await Promise.allSettled([cards.patchCard({ ...human, cardId: a, assignee: { kind: "session", sessionId: "owner" } }), peer.patchCard({ ...human, cardId: b, assignee: { kind: "session", sessionId: "owner" } })]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const failure = results.find(r => r.status === "rejected") as PromiseRejectedResult;
    expect(failure.reason).toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST", message: expect.stringMatching(new RegExp(`${a}|${b}`)) });
  });
  it("inherits creator defaults and persists brief through the MCP contract with retry identity", async () => {
    const args = { folder_id: "f", title: "다음 일", request: "원문", queue: true, brief: "인계 내용", idempotency_key: "new-work" };
    const parsed = z.object(cardTools.create_card.config.inputSchema).strict().parse(args);
    const options = { cards: { cardServiceProvider: async () => cards, provider: { listFolders: async () => [{ id: "f" }] }, resolveAccess: async () => ({ restricted: false }) } } as unknown as McpHostOptions;
    const context = { principal: "internal", callerSessionId: "owner" } as McpCallContext;
    for (let i = 0; i < 2; i++) expect((await cardHandlers.create_card(options, parsed, context)).isError).not.toBe(true);
    const rows = await h.sql`SELECT * FROM cards`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ assignee_kind: "agent", assignee_agent_id: "agent-q", assignee_session_id: null, node_id: "node", model_preset: "sol", brief: "인계 내용", status: "queued" });
    const explicit = await cards.createCard({ ...actor(), folderId: "f", title: "명시", request: "", assignee: null });
    expect((await cards.getCard(explicit.operation.target_id))!.card).toMatchObject({ assignee_kind: null, node_id: null, model_preset: null });
  });
  it("changes status_changed_at only for a real status transition", async () => {
    const id = await make(null);
    await h.sql`UPDATE cards SET status_changed_at='2026-01-01' WHERE id=${id}`;
    await cards.patchCard({ ...human, cardId: id, brief: "경과" });
    await cards.setCardStatus({ ...human, cardId: id, status: "todo" });
    expect((await h.sql`SELECT status_changed_at FROM cards WHERE id=${id}`)[0]!.status_changed_at.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    await cards.setCardStatus({ ...human, cardId: id, status: "running" });
    expect((await h.sql`SELECT status_changed_at FROM cards WHERE id=${id}`)[0]!.status_changed_at.toISOString()).not.toBe("2026-01-01T00:00:00.000Z");
  });
});

it("the schema keeps one active card per assignee session and releases the slot on archive", async () => {
  const h = await createPagePostgresHarness({ currentSchema: true });
  try {
    const [index] = await h.sql<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'cards' AND indexname = 'uq_cards_assignee_session'`;
    expect(index?.indexdef).toContain("UNIQUE INDEX");
    expect(index?.indexdef).toContain("(assignee_session_id)");
    expect(index?.indexdef).toMatch(/assignee_session_id IS NOT NULL\) AND \(?NOT archived/);
    await h.sql`INSERT INTO folders(id,name) VALUES ('f','폴더')`;
    await h.sql`INSERT INTO sessions(session_id) VALUES ('owner')`;
    await h.sql`INSERT INTO cards(id,folder_id,position_key,title,status,assignee_kind,assignee_session_id,archived)
      VALUES ('a','f','a','이전','running','session','owner',FALSE),
      ('z','f','z','보관','todo','session','owner',TRUE)`;
    await expect(h.sql`INSERT INTO cards(id,folder_id,position_key,title,assignee_kind,assignee_session_id)
      VALUES ('b','f','b','중복','session','owner')`).rejects.toMatchObject({ code: "23505", constraint_name: "uq_cards_assignee_session" });
    await expect(h.sql`UPDATE cards SET archived=FALSE WHERE id='z'`).rejects.toMatchObject({ code: "23505", constraint_name: "uq_cards_assignee_session" });
    await h.sql`UPDATE cards SET archived=TRUE WHERE id='a'`;
    await h.sql`UPDATE cards SET archived=FALSE WHERE id='z'`;
    expect(await h.sql`SELECT id FROM cards WHERE assignee_session_id='owner' AND NOT archived`).toEqual([{ id: "z" }]);
  } finally { await h.cleanup(); }
}, 60000);
