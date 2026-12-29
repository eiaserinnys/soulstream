import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { detachAgents } from "../src/cards/detach_agents.js";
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
    new URL("../../packages/db-schema/sql/migrations/063_card_detached_sessions.sql", import.meta.url),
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
it("retries only offline and old workers without overriding completion and cancels timers", async () => {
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
  });
  expect(await h.sql`SELECT status FROM soulstream_schedules`).toMatchObject([{ status: "cancelled" }]);
  expect(await h.sql`SELECT aggregate_state FROM session_deliveries WHERE delivery_id='pending'`).toMatchObject([
    { aggregate_state: "dead_letter" },
  ]);
  stop.mockClear();
  expect(await detach("parent")).toMatchObject({ detached: [], stopUnconfirmed: ["offline", "old"] });
  expect(stop.mock.calls.map(([command]) => command.agentSessionId)).toEqual(["offline", "old"]);
  for (const [command] of stop.mock.calls) expect(command).not.toHaveProperty("notifyCaller");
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
    cards.patchCard({ ...params, assignee: { kind: "session", sessionId: "late" } }),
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
  await h.sql`INSERT INTO sessions(session_id,card_id,pas_kind,metadata)
    VALUES ('pas','auto','team','[{"type":"persistent_session","value":{"enabled":true}}]'),('shared','auto',NULL,'[]')`;
  await h.sql`INSERT INTO cards(id,folder_id,position_key,title,assignee_kind,assignee_session_id,review_session_id)
    VALUES ('second','f','second','second','session','shared','pas')`;
  await h.sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,payload_json)
    VALUES ('auto-start','f','card','auto','dispatch_card','{"session_id":"starting"}')`;
  stop.mockClear();
  expect(await detach("empty")).toMatchObject({ card: { assignee_kind: null, status: "todo" }, detached: [] });
  expect(await detach("auto")).toMatchObject({
    card: { assignee_kind: null, status: "todo" },
    detached: ["shared", "starting"],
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
it("clears a persistent supervisor's assignment while preserving supervision and unrelated children", async () => {
  await seed("both");
  await h.sql`UPDATE cards SET review_session_id='both' WHERE id='both'`;
  await h.sql`UPDATE sessions SET metadata='[{"type":"persistent_session","value":{"enabled":true}}]' WHERE session_id='both'`;
  await h.sql`INSERT INTO sessions(session_id,caller_session_id) VALUES ('unrelated-child','both')`;
  stop.mockClear();
  expect(await detach("both")).toMatchObject({
    card: { review_session_id: "both", assignee_kind: null },
    detached: [],
    stopUnconfirmed: [],
  });
  expect(stop).not.toHaveBeenCalled();
  expect(await h.sql`SELECT session_id FROM card_detached_sessions WHERE card_id='both'`).toEqual([]);
  expect(await h.sql`SELECT card_id FROM sessions WHERE session_id='both'`).toEqual([{ card_id: "both" }]);
  expect(await cards.addComment({
    actorKind: "agent", actorSessionId: "both", cardId: "both", kind: "spoken", body: "Review received.",
  })).toMatchObject({ kind: "spoken" });
});

it("detaches a classified PAS whose last persistent entry disables it", async () => {
  await seed("disabled-persistent");
  stop.mockClear();
  const [owner] = await h.sql<{ id: string }[]>`INSERT INTO users(email) VALUES ('disabled-persistent@test.local') RETURNING id`;
  await h.sql`UPDATE sessions SET pas_kind='extra', agent_owner_user_id=${owner!.id}, metadata='[
    {"type":"persistent_session","value":{"enabled":true}},
    {"type":"persistent_session","value":{"enabled":false}}
  ]' WHERE session_id='disabled-persistent'`;
  expect(await detach("disabled-persistent")).toMatchObject({
    detached: ["disabled-persistent"], stopUnconfirmed: [],
  });
  expect(stop).toHaveBeenCalledWith({
    type: "interrupt_session", agentSessionId: "disabled-persistent", discardQueued: true,
  });
});

it("allows reassignment while the stop response is pending", async () => {
  await seed("pending-stop");
  let signalEntered!: () => void;
  const entered = new Promise<void>((resolve) => { signalEntered = resolve; });
  let finishStop!: (reply: { type: string; queueDiscarded: boolean }) => void;
  const stopReply = new Promise<{ type: string; queueDiscarded: boolean }>((resolve) => { finishStop = resolve; });
  stop.mockImplementationOnce(() => {
    signalEntered();
    return stopReply;
  });
  const detaching = detach("pending-stop");
  await Promise.race([entered, detaching]);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      cards.patchCard({
        ...actor, cardId: "pending-stop", assignee: { kind: "session", sessionId: "pending-stop" },
      }),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Reassignment blocked on stop RPC")), 2000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    finishStop({ type: "ack", queueDiscarded: true });
    await detaching;
  }
  expect(await detaching).toMatchObject({ stopUnconfirmed: [] });
});

it("clears only the reassigned session's block after explicit human reassignment", async () => {
  await seed("reassign");
  await h.sql`INSERT INTO sessions(session_id,card_id) VALUES ('other-detached','reassign')`;
  await h.sql`INSERT INTO worktrees(id,node_id,repo_id,canonical_path,branch,created_from_sha,created_by_session_id,worktree_identity)
    VALUES ('reassigned-worktree','reassign-node','repo','/tmp/reassign','reassign','sha','reassign','reassign-identity')`;
  await detach("reassign");
  const patch = { ...actor, cardId: "reassign", assignee: { kind: "session" as const, sessionId: "reassign" } };
  await expect(cards.patchCard({ ...patch, auditChannel: "mcp" })).rejects.toMatchObject({
    code: "CARD_SESSION_DETACHED",
  });
  await cards.patchCard(patch);
  expect((await cards.getCard("reassign"))!.card.assignee_session_id).toBe("reassign");
  expect(await h.sql`SELECT session_id FROM card_detached_sessions WHERE card_id='reassign'`).toEqual([
    { session_id: "other-detached" },
  ]);
  await cards.addCardNote({ actorKind: "agent", actorSessionId: "reassign", cardId: "reassign", text: "Reassigned." });
  await h.sql`INSERT INTO sessions(session_id,card_id) VALUES ('replacement','reassign')`;
  await cards.patchCard({ ...patch, assignee: { kind: "session", sessionId: "replacement" } });
  const worktrees = new WorktreeRepository(h.sql as never);
  const list = () => worktrees.list({ actorSessionId: "replacement", nodeId: "reassign-node" });
  expect(await list()).toMatchObject([{ mutableByCaller: true }]);
  await detach("reassign");
  await cards.patchCard({ ...patch, assignee: { kind: "session", sessionId: "replacement" } });
  expect(await list()).toMatchObject([{ mutableByCaller: true }]);
});

function notice(source: string, target: string, revision: number) {
  const relationKey = `child_session:${source}:${revision}`;
  return {
    deliveryId: relationKey,
    relationKey,
    sourceSessionId: source,
    targetSessionId: target,
    producerKind: "child_session",
    producerId: source,
    producerTerminalRevision: String(revision),
    intent: "completion_notification" as const,
    source: "completion_notifier",
    completionId: relationKey,
    payloadHash: relationKey,
    payload: { text: "completed" },
  };
}
async function pair(id: string) {
  await seed(id);
  await h.sql`INSERT INTO sessions(session_id,card_id,caller_session_id,last_event_id)
    VALUES (${id + "-child"},${id},${id},42)`;
  return (revision: number) => notice(id + "-child", id, revision);
}
const deliveries = () => new SessionDeliveryRepository(h.peerSql as never);
const closed = {
  state: "consumed",
  aggregate_state: "consumed",
  consumed_at: expect.any(Date),
  consumed_reason: expect.any(String),
  attempt_token: null,
  attempt_expires_at: null,
};

it("settles a child before and after confirmation, then delivers a later run", async () => {
  const make = await pair("settle");
  const repo = deliveries();
  let early;
  await detachAgents(
    createFolderContentSqlAdapter(h.liveSql),
    "settle",
    "f",
    actor,
    async () => false,
    async (command) => {
      if (command.agentSessionId === "settle-child") early = await repo.register(make(40));
      return { type: "ack", queueDiscarded: true };
    },
  );
  expect(early).toMatchObject({ row: closed });
  expect(
    await h.sql`SELECT stopped_event_id FROM card_detached_sessions WHERE session_id='settle-child'`,
  ).toMatchObject([{ stopped_event_id: 42 }]);
  for (const rev of [41, 42]) {
    const first = await repo.register(make(rev));
    expect(first).toMatchObject({ inserted: true, row: closed });
    expect(await repo.get(make(rev).deliveryId)).toEqual(first.row);
    expect(await repo.register(make(rev))).toMatchObject({ inserted: false, conflict: false, row: first.row });
  }
  expect((await repo.register(make(43))).row.state).toBe("pending");
});
it.each(["untouched", "separate", "persistent"] as const)("keeps completion for a %s caller", async (kind) => {
  const make = await pair(kind);
  if (kind === "persistent") {
    await h.sql`UPDATE sessions SET metadata='[{"type":"persistent_session","value":{"enabled":true}}]' WHERE session_id=${kind}`;
  } else {
    await h.sql`UPDATE cards SET assignee_kind=NULL,assignee_session_id=NULL WHERE id=${kind}`;
    await h.sql`UPDATE sessions SET card_id=NULL WHERE session_id=${kind}`;
  }
  await detach(kind);
  if (kind === "separate") {
    await h.sql`UPDATE sessions SET card_id=${kind} WHERE session_id=${kind}`;
    await detach(kind);
  }
  expect((await deliveries().register(make(42))).row.state).toBe("pending");
});
it("settles a dead child notice before a deletion can revive it and discards queued projections", async () => {
  const make = await pair("revive");
  const repo = deliveries();
  const completion = make(42);
  await repo.register(completion);
  await repo.register({
    deliveryId: "agent-pending",
    relationKey: "agent-pending",
    intent: "durable_next_turn",
    targetSessionId: "revive",
    sourceSessionId: "revive-child",
    source: "user_message",
    payloadHash: "agent",
    payload: { user: "agent" },
  });
  await h.sql`UPDATE session_deliveries SET state='queued',attempt_token='old',attempt_expires_at=now() WHERE delivery_id=${completion.deliveryId}`;
  await h.sql`INSERT INTO session_delivery_notification_outbox(delivery_id,target_session_id,payload,disposition,attempt_token)
    VALUES (${completion.deliveryId},'revive','{}','auto_resume','old')`;
  await detach("revive");
  expect(await h.sql`SELECT state,aggregate_state FROM session_deliveries WHERE target_session_id='revive'`).toEqual(
    Array(2).fill({ state: "uncertain", aggregate_state: "dead_letter" }),
  );
  expect(
    await h.sql`SELECT state,projection_state,attempt_token FROM session_delivery_notification_outbox WHERE delivery_id=${completion.deliveryId}`,
  ).toMatchObject([{ state: "dead_letter", projection_state: "discarded", attempt_token: null }]);
  expect(await repo.register({ ...completion, reviveDeadLetter: true })).toMatchObject({
    inserted: false,
    conflict: false,
    row: closed,
  });
  expect((await repo.get("agent-pending"))!.aggregate_state).toBe("dead_letter");
});
it("rechecks the committed detach after registration waits for session locks", async () => {
  const make = await pair("wait");
  const repo = deliveries();
  let registration: ReturnType<typeof repo.register> | undefined;
  const [{ pid }] = (await h.peerSql`SELECT pg_backend_pid() AS pid`) as [{ pid: number }];
  await detachAgents(
    createFolderContentSqlAdapter(h.liveSql),
    "wait",
    "f",
    actor,
    async () => {
      registration = repo.register(make(42));
      await vi.waitFor(
        async () => {
          const [row] =
            await h.concurrentSql`SELECT 1 FROM pg_stat_activity WHERE pid=${pid} AND wait_event_type='Lock' AND query LIKE '%FOR SHARE%'`;
          expect(row).toBeDefined();
        },
        { timeout: 3000 },
      );
      return false;
    },
    stop,
  );
  expect(await registration).toMatchObject({ row: closed });
});

it("rejects the delivery of a sent resume whose session was detached", async () => {
  await seed("late-resume", "running");
  await h.sql`INSERT INTO card_execution_requests(id,idempotency_key,keys,card_id,session_id,mode,target,previous_status,sent)
    VALUES ('resume-request','resume-request','{}','late-resume','late-resume','resume','{}','todo',true)`;
  expect(await detach("late-resume")).toMatchObject({ stopUnconfirmed: [] });

  const deliveryId = "card-execution:resume-request";
  await expect(deliveries().register({
    deliveryId,
    relationKey: deliveryId,
    completionId: deliveryId,
    targetSessionId: "late-resume",
    intent: "durable_next_turn",
    source: "card_execution",
    payloadHash: deliveryId,
    payload: { text: "resume" },
  }, true)).rejects.toMatchObject({ code: "CARD_SESSION_DETACHED" });
  expect(await h.sql`SELECT delivery_id FROM session_deliveries WHERE delivery_id=${deliveryId}`).toEqual([]);
});

it("cancels descendant schedules and preserves independent worktree ownership", async () => {
  await seed("tree");
  await h.sql`INSERT INTO sessions(session_id,caller_session_id,status)
    VALUES ('tree-child','tree','running'),('tree-grandchild','tree-child','running')`;
  await h.sql`INSERT INTO worktrees(id,node_id,repo_id,canonical_path,branch,created_from_sha,created_by_session_id,worktree_identity)
    VALUES ('tree-worktree','tree-node','repo','/tmp/tree','tree','sha','tree-child','tree-identity')`;
  await h.sql`INSERT INTO soulstream_schedules(schedule_id,session_id,kind,status,prompt,source_tool,tool_use_id,claim_token,claimed_until)
    VALUES ('tree-orphan','tree-child','wakeup','orphaned','wake','tool','orphan',NULL,NULL),
           ('tree-firing','tree-grandchild','wakeup','firing','wake','tool','firing','claim',now())`;

  expect(await detach("tree")).toMatchObject({ detached: ["tree", "tree-child", "tree-grandchild"], stopUnconfirmed: [] });
  expect(await h.sql`SELECT status,claim_token,claimed_until FROM soulstream_schedules WHERE schedule_id IN ('tree-orphan','tree-firing')`)
    .toEqual(Array.from({ length: 2 }, () => ({ status: "cancelled", claim_token: null, claimed_until: null })));
  const worktrees = new WorktreeRepository(h.sql as never);
  expect(await worktrees.list({ actorSessionId: "tree-child", nodeId: "tree-node" }))
    .toMatchObject([{ mutableByCaller: true }]);
});

it("syncs card reports and dependents after a detach changes status", async () => {
  await seed("report-detach", "running");
  const sync = vi.spyOn(cards, "syncReportsAfterCommit");
  try {
    await detach("report-detach");
    expect(sync).toHaveBeenCalledWith("report-detach", expect.objectContaining({
      previousStatus: "running",
      committedCard: expect.objectContaining({ status: "todo", assignee_kind: null }),
    }));
  } finally {
    sync.mockRestore();
  }
});

it("filters cross-folder dependencies and links from the detach response", async () => {
  await seed("filter-detach");
  await h.sql`INSERT INTO folders(id,name) VALUES ('filter-private','private folder')`;
  await h.sql`INSERT INTO cards(id,folder_id,title,position_key)
    VALUES ('filter-hidden','filter-private','hidden summary','filter-hidden')`;
  await h.sql`INSERT INTO card_dependencies(card_id,depends_on_card_id) VALUES ('filter-detach','filter-hidden')`;
  await h.sql`INSERT INTO card_links(id,from_card_id,to_card_id,on_status)
    VALUES ('filter-link','filter-detach','filter-hidden','done')`;
  expect((await cards.getCard("filter-detach"))!.card).toMatchObject({
    dependsOn: [expect.objectContaining({ id: "filter-hidden" })],
    links: { outgoing: [expect.objectContaining({ to_card_id: "filter-hidden" })] },
  });
  const { card } = await cards.detachAgents("filter-detach", "f", actor, ["f"]);
  expect(card).toMatchObject({
    links: { outgoing: [], incoming: [] },
  });
  expect(card.dependsOn ?? []).toEqual([]);
});
