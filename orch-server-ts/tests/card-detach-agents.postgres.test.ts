import { CardExecutionService } from "../src/cards/card_execution_service.js";
import { CardWorkDispatchService } from "../src/cards/card_work_dispatch_service.js";
import { registerCardNoticesTx } from "../src/cards/card_notice_registration.js";
import { WorktreeRepository } from "../src/control_plane/repositories/worktree_repository.js";
import { readFile } from "node:fs/promises";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { SessionMutationRepository } from "../src/control_plane/repositories/session_mutation_repository.js";

let h: PagePostgresHarness;
let cards: CardControlPlaneService;
const actor = { actorKind: "user" as const, actorSessionId: null, actorUserId: "person" };
const stop = vi.fn(
  async ({ agentSessionId: id }: Parameters<import("../src/cards/detach_agents.js").StopAgent>[0]) => {
    if (id === "offline") throw new Error("offline");
    return id === "old" ? { type: "ack" } : { type: "ack", queueDiscarded: true };
  },
);
beforeAll(async () => {
  h = await createPagePostgresHarness({ currentSchema: true });
  const migration = await readFile(
    new URL("../../packages/db-schema/sql/migrations/061_card_detached_sessions.sql", import.meta.url),
    "utf8",
  );
  await h.sql.unsafe(migration);
  await h.sql.unsafe(migration);
  await h.sql`INSERT INTO folders(id,name) VALUES ('f','folder')`;
  cards = new CardControlPlaneService(
    createFolderContentSqlAdapter(h.liveSql),
    { appendEventTx: appendCardEventTx },
    undefined,
    undefined,
    undefined,
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    { stopAgent: stop },
  );
}, 90000);
afterAll(async () => h?.cleanup());
async function seed(id: string, status = "todo") {
  await h.sql`INSERT INTO sessions(session_id,status,last_event_id) VALUES (${id},'running',0)`;
  await h.sql`INSERT INTO cards(id,folder_id,title,position_key,status,assignee_kind,assignee_session_id,wake_at,waiting_for)
    VALUES (${id},'f',${id},${id},${status},'session',${id},${status === "awaiting_verification" ? new Date() : null},${status === "awaiting_verification" ? "later" : null})`;
  await h.sql`UPDATE sessions SET card_id=${id} WHERE session_id=${id}`;
}
function registrationFor(cardId: string, sessionId: string) {
  return {
    idempotencyKey: "register-" + sessionId,
    sessionId,
    nodeId: "node",
    agentId: "a",
    claudeSessionId: null,
    sessionType: "agent",
    prompt: "run",
    clientId: null,
    status: "running",
    createdAt: new Date(),
    updatedAt: new Date(),
    callerSessionId: null,
    predecessorSessionId: null,
    cardId,
  };
}
const detach = (id: string) => cards.detachAgents(id, "f", actor);
it("detaches a todo card whose assignee session is running", async () => {
  await seed("todo");
  expect(await detach("todo")).toMatchObject({
    card: { status: "todo", assignee_kind: null },
    detached: ["todo"],
    stopUnconfirmed: [],
  });
  expect(await cards.getCard("todo")).toMatchObject({ sessions: [], detachedSessions: [{ session_id: "todo" }] });
});
it.each([
  "running",
  "queued",
  "blocked",
  "awaiting_verification",
  "review",
  "supervisor_review",
  "on_hold",
  "done",
  "cancelled",
])("clears the assignment for %s", async (status) => {
  await seed(status, status);
  expect((await detach(status)).card).toMatchObject({
    assignee_kind: null,
    status: ["running", "queued", "blocked", "awaiting_verification"].includes(status) ? "todo" : status,
  });
});
it("retains a human assignment and detaches helpers", async () => {
  await seed("human", "running");
  const [person] = await h.sql`INSERT INTO users(email) VALUES('human@example.test') RETURNING id`;
  await h.sql`UPDATE cards SET assignee_kind='human',assignee_user_id=${person!.id},assignee_session_id=NULL WHERE id='human'`;
  expect(await detach("human")).toMatchObject({
    card: { assignee_kind: "human", status: "running" },
    detached: ["human"],
  });
});
it("retries only offline and old workers, suppresses helper completion and cancels timers", async () => {
  await seed("parent");
  await h.sql`INSERT INTO sessions(session_id,card_id,caller_session_id) VALUES ('helper','parent','parent'),('offline','parent','parent'),('old','parent',NULL)`;
  await h.sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
    VALUES ('pending','helper','pending','durable_next_turn','card','hash')`;
  await h.sql`INSERT INTO soulstream_schedules(schedule_id,session_id,kind,status,prompt,source_tool,tool_use_id)
    VALUES ('timer','helper','wakeup','active','wake','tool','id')`;
  expect((await detach("parent")).stopUnconfirmed).toEqual(["offline", "old"]);
  expect(stop).toHaveBeenCalledWith({
    type: "interrupt_session",
    agentSessionId: "helper",
    discardQueued: true,
    notifyCaller: false,
  });
  expect(await h.sql`SELECT status FROM soulstream_schedules`).toMatchObject([{ status: "cancelled" }]);
  expect(await h.sql`SELECT aggregate_state FROM session_deliveries WHERE delivery_id='pending'`).toMatchObject([
    { aggregate_state: "dead_letter" },
  ]);
  stop.mockClear();
  expect(await detach("parent")).toMatchObject({ detached: [], stopUnconfirmed: ["offline", "old"] });
  expect(stop.mock.calls.map(([command]) => command.agentSessionId)).toEqual(["offline", "old"]);
  expect(stop.mock.calls[0]![0].notifyCaller).toBe(false);
});
it("a late retry can't reattach or write", async () => {
  await seed("late");
  const [request] =
    await h.sql`INSERT INTO card_execution_requests(id,idempotency_key,keys,card_id,session_id,mode,target,previous_status) VALUES ('old','old','{"old":{"cardId":"late"}}','late','reserved','create','{}','todo') RETURNING attempt_id`;
  const { card } = await detach("late");
  const params = {
    actorKind: "agent" as const,
    actorSessionId: "late",
    cardId: "late",
    expectedVersion: card.version,
  };
  const refused = { code: "CARD_SESSION_DETACHED" };
  const sql = createFolderContentSqlAdapter(h.liveSql);
  const sessions = new SessionMutationRepository(h.sql as never);
  const registration = registrationFor("late", "reserved");
  await expect(sessions.registerSession(registration)).rejects.toMatchObject(refused);
  await expect(
    sessions.registerSessionWithWorktree({
      ...registration,
      idempotencyKey: "helper",
      sessionId: "child",
      callerSessionId: "late",
      worktreeId: "wt",
      worktreeActorSessionId: "late",
      ownerFolderId: "f",
    }),
  ).rejects.toMatchObject(refused);
  await expect(
    cards.patchCard({ ...actor, cardId: "late", assignee: { kind: "session", sessionId: "late" } }),
  ).rejects.toMatchObject(refused);
  await expect(
    cards.recordExecution({
      ...actor,
      cardId: "late",
      requestId: "old",
      sessionId: "reserved",
      attemptId: request!.attempt_id,
    }),
  ).rejects.toMatchObject(refused);
  await expect(cards.setCardStatus({ ...params, status: "on_hold" })).rejects.toMatchObject(refused);
  const authorize = async () => {};
  await expect(cards.addCardNote({ ...params, text: "note" })).rejects.toMatchObject(refused);
  await expect(
    cards.updateUnstartedCard({ ...params, title: "edited", idempotencyKey: "edit" }, authorize),
  ).rejects.toMatchObject(refused);
  await h.sql`INSERT INTO cards(id,folder_id,title,position_key) VALUES ('other','f','other','other')`;
  await expect(
    cards.mergeCards(
      { ...params, targetCardId: "other", sourceCardIds: ["late"], idempotencyKey: "merge" },
      authorize,
    ),
  ).rejects.toMatchObject(refused);
  const bulk = await cards.bulkSetCardStatus(
    { ...params, cardIds: ["late"], status: "on_hold", idempotencyKey: "bulk" },
    authorize,
  );
  expect(bulk.results[0]).toMatchObject({ ok: false });
  const run = new CardExecutionService({ sql, cards } as never);
  await expect(sql.begin((tx) => run.reserveTx(tx, { ...params, idempotencyKey: "new" }))).rejects.toMatchObject(
    refused,
  );
  await expect(
    sql.begin((tx) => run.reserveTx(tx, { ...actor, cardId: "late", idempotencyKey: "old" })),
  ).rejects.toMatchObject(refused);
  const dispatch = new CardWorkDispatchService({ sql, cards, authorizeFolder: authorize } as never);
  await expect(
    dispatch.accept({ kind: "followup", request: "again", cardId: "late", idempotencyKey: "work" }, params),
  ).rejects.toMatchObject(refused);
  expect((await cards.getCard("late"))!.card).toMatchObject({
    status: "todo",
    assignee_kind: null,
    version: card.version,
  });
});
it("drops fallback comments and replies and withdraws open questions", async () => {
  await seed("notice");
  await h.sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,payload_json)
    VALUES ('dispatch','f','card','notice','dispatch_card','{"session_id":"notice"}')`;
  await h.sql`INSERT INTO card_questions(id,card_id,session_id,text) VALUES ('q','notice','notice','ask')`;
  const { card } = await detach("notice");
  expect(await h.sql`SELECT withdrawal_reason FROM card_questions WHERE id='q'`).toMatchObject([
    { withdrawal_reason: "All agents were detached" },
  ]);
  await h.sql`INSERT INTO card_comments(id,card_id,author_kind,body) VALUES ('comment','notice','user','hello')`;
  await h.sql`INSERT INTO card_questions(id,card_id,session_id,text,answer) VALUES ('answered','notice','notice','ask','yes')`;
  for (const operation_type of ["add_card_comment", "answer_card_question"]) {
    const operation = {
      id: operation_type,
      operation_type,
      target_id: "notice",
      actor_kind: "user",
      created_at: new Date(),
      payload_json: { question_id: "answered", comment_id: "comment" },
    };
    const result = await registerCardNoticesTx(createFolderContentSqlAdapter(h.liveSql), {
      operation: operation as never,
      committedCard: card,
    });
    expect(result.deliveries).toEqual([]);
  }
});
it("lets the next agent use the detached creator's worktree", async () => {
  await seed("creator");
  await h.sql`INSERT INTO worktrees(id,node_id,repo_id,canonical_path,branch,created_from_sha,created_by_session_id,worktree_identity)
    VALUES('wt','node','repo','/tmp/branch','branch','sha','creator','identity')`;
  await detach("creator");
  await h.sql`INSERT INTO sessions(session_id,card_id) VALUES ('new','creator')`;
  const repo = new WorktreeRepository(h.sql as never);
  expect(await repo.list({ actorSessionId: "new", nodeId: "node" })).toMatchObject([{ mutableByCaller: true }]);
});
it("clears an agent reservation and protects persistent and shared sessions", async () => {
  await h.sql`INSERT INTO cards(id,folder_id,position_key,title,status,assignee_kind,assignee_agent_id)
    VALUES ('auto','f','auto','auto','running','agent','builder'),('empty','f','empty','empty','queued','agent','builder')`;
  await h.sql`INSERT INTO sessions(session_id,card_id,metadata) VALUES ('pas','auto','[{"type":"persistent_session","value":{"enabled":true}}]'),('shared','auto',NULL)`;
  await h.sql`INSERT INTO cards(id,folder_id,position_key,title,assignee_kind,assignee_session_id,review_session_id)
    VALUES ('second','f','second','second','session','shared','pas')`;
  await h.sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,payload_json)
    VALUES ('auto-start','f','card','auto','dispatch_card','{"session_id":"starting"}')`;
  stop.mockClear();
  expect(await detach("empty")).toMatchObject({ card: { assignee_kind: null, status: "todo" }, detached: [] });
  expect(await detach("auto")).toMatchObject({
    card: { assignee_kind: null, status: "todo" },
    detached: ["pas", "shared", "starting"],
  });
  expect(stop).not.toHaveBeenCalled();
  expect((await cards.getCard("second"))!.card).toMatchObject({
    assignee_session_id: "shared",
    review_session_id: "pas",
  });
});
it("prevents sign-in resume after detachment", async () => {
  await seed("auth", "blocked");
  await h.sql`UPDATE cards SET blocked_kind='no_report',now='{"system":{"code":"authWait"}}' WHERE id='auth'`;
  await detach("auth");
  await expect(cards.resumeAuthCard({ cardId: "auth", sessionId: "auth" })).rejects.toThrow("no longer waiting");
});
it("refuses a write waiting behind the detach transaction", async () => {
  await seed("race");
  const before = (await cards.getCard("race"))!.card;
  expect(await cards.detachSummary(before)).toEqual({ attached: 1, toStop: 1, stopUnconfirmed: 0 });
  const sql = createFolderContentSqlAdapter(h.peerSql as never);
  const writer = new CardControlPlaneService(sql, { appendEventTx: appendCardEventTx });
  let ready!: () => void;
  const locked = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const hold = h.lockSql.begin(async (tx) => {
    await tx`SELECT id FROM cards WHERE id='race' FOR UPDATE`;
    ready();
    await gate;
    await tx`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
      VALUES ('race-notice','race','race-notice','durable_next_turn','card','hash')`;
  });
  await locked;
  const action = detach("race");
  try {
    await vi.waitFor(
      async () => {
        const [row] = await h.concurrentSql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock'
        AND query LIKE 'SELECT * FROM cards WHERE id=%FOR UPDATE' AND datname=current_database()`;
        expect(row).toBeDefined();
      },
      { timeout: 3000 },
    );
    const write = writer.setCardStatus({
      actorKind: "agent",
      actorSessionId: "race",
      cardId: "race",
      status: "on_hold",
    });
    const refused = expect(write).rejects.toMatchObject({ code: "CARD_SESSION_DETACHED" });
    await vi.waitFor(
      async () => {
        const [row] = await h.concurrentSql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock'
      AND query LIKE 'SELECT session_id FROM sessions WHERE session_id = %FOR NO KEY UPDATE' AND datname=current_database()`;
        expect(row).toBeDefined();
      },
      { timeout: 3000 },
    );
    release();
    await Promise.all([hold, action, refused]);
    expect(await h.sql`SELECT aggregate_state FROM session_deliveries WHERE delivery_id='race-notice'`).toMatchObject(
      [{ aggregate_state: "dead_letter" }],
    );
  } finally {
    release();
  }
});

async function sentRequest(cardId: string, sessionId: string, state: "pending" | "failed") {
  await h.sql`INSERT INTO card_execution_requests(id,idempotency_key,keys,card_id,session_id,mode,target,previous_status,state,sent)
    VALUES (${cardId},${cardId},'{}',${cardId},${sessionId},'create','{}','todo',${state},true)`;
}
it.each(["pending", "failed"] as const)(
  "blocks a sent %s create without stopping a missing session",
  async (state) => {
    const id = "missing-" + state;
    await h.sql`INSERT INTO cards(id,folder_id,title,position_key) VALUES (${id},'f',${id},${id})`;
    await sentRequest(id, id, state);
    stop.mockClear();
    expect(await cards.detachSummary((await cards.getCard(id))!.card)).toMatchObject({ attached: 1, toStop: 0 });
    expect(await detach(id)).toMatchObject({ detached: [id], stopUnconfirmed: [] });
    expect(await h.sql`SELECT stop_confirmed_at FROM card_detached_sessions WHERE card_id=${id}`).toMatchObject([
      { stop_confirmed_at: expect.any(Date) },
    ]);
    expect(await detach(id)).toMatchObject({ detached: [], stopUnconfirmed: [] });
    expect(stop).not.toHaveBeenCalled();
    await expect(
      new SessionMutationRepository(h.sql as never).registerSession(registrationFor(id, id)),
    ).rejects.toMatchObject({ code: "CARD_SESSION_DETACHED" });
  },
);
it("keeps a failed stop for a registered pending start until its row disappears", async () => {
  await seed("pending-start");
  await sentRequest("pending-start", "pending-start", "pending");
  stop.mockClear();
  stop.mockRejectedValueOnce(new Error("unreachable"));
  expect(await detach("pending-start")).toMatchObject({ stopUnconfirmed: ["pending-start"] });
  await h.sql`DELETE FROM sessions WHERE session_id='pending-start'`;
  expect(await detach("pending-start")).toMatchObject({ stopUnconfirmed: [] });
  expect(stop).toHaveBeenCalledTimes(1);
});
it("keeps a linked supervisor and its previous rights, notices and timers", async () => {
  await seed("supervised");
  await h.sql`INSERT INTO sessions(session_id,card_id,last_event_id) VALUES ('supervisor','supervised',0)`;
  await h.sql`UPDATE cards SET review_session_id='supervisor' WHERE id='supervised'`;
  await sentRequest("supervised", "supervisor", "failed");
  await h.sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
    VALUES ('review','supervisor','review','durable_next_turn','card','hash')`;
  await h.sql`INSERT INTO soulstream_schedules(schedule_id,session_id,kind,status,prompt,source_tool,tool_use_id)
    VALUES ('review','supervisor','wakeup','active','wake','tool','review')`;
  const summary = async () => cards.detachSummary((await cards.getCard("supervised"))!.card);
  expect(await summary()).toMatchObject({ attached: 1, toStop: 1 });
  stop.mockClear();
  expect(await detach("supervised")).toMatchObject({
    detached: ["supervised"],
    card: { review_session_id: "supervisor" },
  });
  expect(await summary()).toMatchObject({ attached: 0, toStop: 0 });
  expect(stop.mock.calls.map(([cmd]) => cmd.agentSessionId)).toEqual(["supervised"]);
  expect(await h.sql`SELECT card_id FROM sessions WHERE session_id='supervisor'`).toMatchObject([
    { card_id: "supervised" },
  ]);
  expect(await h.sql`SELECT 1 FROM card_detached_sessions WHERE session_id='supervisor'`).toHaveLength(0);
  expect(await h.sql`SELECT status FROM soulstream_schedules WHERE schedule_id='review'`).toMatchObject([
    { status: "active" },
  ]);
  expect(await h.sql`SELECT state FROM session_deliveries WHERE delivery_id='review'`).toMatchObject([
    { state: "pending" },
  ]);
  const supervisor = { actorKind: "agent" as const, actorSessionId: "supervisor", cardId: "supervised" };
  expect(await cards.addComment({ ...supervisor, kind: "spoken", body: "Review received." })).toMatchObject({
    kind: "spoken",
  });
  expect((await cards.getCard("supervised"))!.card.assignee_kind).toBeNull();
  const error = await cards.addCardNote({ ...supervisor, text: "note" }).then(
    () => null,
    (e) => e,
  );
  expect(error.message).toContain("현재 담당 세션만");
  expect(error.code).not.toBe("CARD_SESSION_DETACHED");
});
it("detaches a persistent supervisor who is also assigned without stopping it", async () => {
  await seed("both");
  await h.sql`UPDATE cards SET review_session_id='both' WHERE id='both'`;
  await h.sql`UPDATE sessions SET metadata='[{"type":"persistent_session","value":{"enabled":true}}]' WHERE session_id='both'`;
  stop.mockClear();
  expect(await detach("both")).toMatchObject({
    card: { review_session_id: "both", assignee_kind: null },
    detached: ["both"],
    stopUnconfirmed: [],
  });
  expect(stop).not.toHaveBeenCalled();
  await expect(
    cards.addCardNote({ actorKind: "agent", actorSessionId: "both", cardId: "both", text: "note" }),
  ).rejects.toMatchObject({ code: "CARD_SESSION_DETACHED" });
});
