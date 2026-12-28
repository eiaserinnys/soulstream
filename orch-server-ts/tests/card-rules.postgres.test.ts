import { applySessionCardReplacement } from "../src/control_plane/repositories/session_card_replacement.js";
import { cardHandlers } from "../src/mcp/card_handlers.js";
import { readCardRouteBody } from "../src/cards/card_route_body.js";
import { resolveRules, statuses } from "../src/cards/state/card_rules.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { replaceCardLinks } from "../src/cards/card_links.js";

let db: Awaited<ReturnType<typeof openIsolatedPostgres>>, cards: CardControlPlaneService;
let available = true;
let blockedReason: "quota_exhausted" | "limit_rejected" | undefined;
const agent = (actorSessionId: string) => ({ actorKind: "agent" as const, actorSessionId });
const writer = agent("writer");
const preset = { version: 1, ruleSet: "independent-review@1" };
const human = { actorKind: "user" as const, actorSessionId: null, actorUserId: "manager" };
beforeAll(async () => {
  db = await openIsolatedPostgres({ max: 4 });
  const { sql } = db;
  await sql`INSERT INTO agent_profiles(agent_id,name) VALUES ('reviewer','Reviewer'),('audit','Audit')`;
  await sql`INSERT INTO folders(id,name) VALUES('rules','Rules')`;
  await sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,status,model_preset,metadata) VALUES
    ('super','rules','node','manager','running','a',${sql.json([{ type: "persistent_session", value: { enabled: true } }])}),
    ('writer','rules','node','worker','running','a','[]'),('same','rules','node','worker','running','a','[]'),
    ('second','rules','node','reviewer','running','b','[]'),('unknown','rules','node','worker','running',null,'[]'),('reviewer','rules','node','reviewer','running','b','[]')`;
  cards = new CardControlPlaneService(
    createFolderContentSqlAdapter(sql as never),
    {
      appendEventTx: async (tx, p) => {
        const [row] =
          await tx`SELECT event_append(${p.sessionId},${p.eventType},${p.payload},${p.searchableText},${p.createdAt},${p.dedupeKey ?? null}) AS id`;
        return Number(row!.id);
      },
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      presets: () => [
        { id: "a", backend: "first", available: true },
        ...(blockedReason ? [{ id: "blocked", backend: "third", available: true, reason: blockedReason }] : []),
        { id: "b", backend: "second", available },
      ],
    },
  );
}, 60000);
afterAll(async () => db?.cleanup());
async function policy(value?: object) {
  await db.sql`UPDATE folders SET settings=${db.sql.json(value ? { cardRules: value as never } : {})}::jsonb WHERE id='rules'`;
}
beforeEach(async () => {
  available = true;
  blockedReason = undefined;
  await db.sql`DELETE FROM folder_operations`;
  await db.sql`DELETE FROM cards`;
  await policy(preset);
  await db.sql`INSERT INTO cards(id,folder_id,position_key,title,request,status,assignee_kind,assignee_session_id,created_session_id)
    VALUES ('work','rules','a','Work','Work','running','session','writer','super')`;
});
const routes = {
  provider: { listFolders: () => [{ id: "rules" }], listSessionAssignments: () => ({}) },
  cardServiceProvider: async () => cards,
  resolveAccess: () => ({ restricted: false }),
};
const context = { principal: "internal" as const, callerSessionId: "writer", nodeId: "node" };
async function read(since?: string) {
  const result = await cardHandlers.get_card(
    { cards: routes } as Parameters<typeof cardHandlers.get_card>[0],
    { card_id: "work", since },
    context,
  );
  expect(result.isError).not.toBe(true);
  return JSON.parse((result.content[0] as { text: string }).text);
}
const close = () => cards.setCardStatus({ ...writer, cardId: "work", status: "done" });
describe("policy evaluation", () => {
  it("preserves empty policies across statuses and only narrows base decisions", async () => {
    for (const status of statuses) {
      const card = { ...(await cards.getCard("work"))!.card, status };
      await policy();
      const base = await cards.allowedTransitions(card, writer);
      await policy({ version: 1, rules: [] });
      expect(await cards.allowedTransitions(card, writer)).toEqual(base);
      await policy(preset);
      const narrowed = await cards.allowedTransitions(card, writer);
      base.forEach((entry, i) => {
        if (!entry.allowed) expect(narrowed[i]).toEqual(entry);
      });
    }
  });
  it("returns the same projection at rejection and on read, changes token on toggle", async () => {
    const current = await read();
    const allowedTransitions = await cards.allowedTransitions((await cards.getCard("work"))!.card, writer);
    expect(current).toMatchObject({ allowedTransitions });
    expect(await readCardRouteBody(routes, "work", routes.resolveAccess, false, writer)).toMatchObject({
      allowedTransitions,
    });
    const denied = await cardHandlers.set_card_status(
      { cards: routes } as Parameters<typeof cardHandlers.set_card_status>[0],
      { card_id: "work", status: "done", expected_version: current.card.version, idempotency_key: "blocked" },
      context,
    );
    expect(denied.isError).toBe(true);
    expect(JSON.parse((denied.content[0] as { text: string }).text)).toMatchObject({
      ruleId: "require-pass",
      allowedTransitions,
    });
    await expect(close()).rejects.toMatchObject({ ruleId: "require-pass", allowedTransitions });
    await policy({ ...preset, disabled: ["require-pass"] });
    expect(await read(current.changeToken)).toMatchObject({ unchanged: false });
    await close();
  });
});
async function open() {
  await cards.requestCardReview({ ...writer, cardId: "work", reviewer: "supervisor", ask: "Please review" });
  const [child] = await db.sql`SELECT * FROM cards WHERE id<>'work' ORDER BY number DESC LIMIT 1`;
  expect(child!.review_session_id).toBeNull();
  expect(child).toMatchObject({ status: "queued", model_preset: "b", assignee_agent_id: "reviewer" });
  return String(child!.id);
}
async function verdict(cardId: string, outcome: string, session = "reviewer", cancel = false) {
  await db.sql`UPDATE cards SET status='running',assignee_kind='session',assignee_session_id=${session},assignee_agent_id=NULL WHERE id=${cardId}`;
  return cards.setCardStatus({ ...agent(session), cardId, status: cancel ? "cancelled" : "done", outcome });
}
describe("independent review", () => {
  it.each(["pass", "fail", "cancel"])("handles %s and protects return links", async (result) => {
    const id = await open();
    const current = await read();
    await expect(cards.setCardStatus({ ...writer, cardId: "work", status: "running" })).rejects.toMatchObject({
      ruleId: "freeze-during-review",
    });
    await verdict(id, result === "fail" ? "fail" : "pass", "reviewer", result === "cancel");
    const replaced = await cardHandlers.set_card_links(
      { cards: routes } as Parameters<typeof cardHandlers.set_card_links>[0],
      { card_id: id, links: [] },
      { ...context, callerSessionId: "reviewer" },
    );
    expect(replaced.isError, JSON.stringify(replaced.content)).not.toBe(true);
    expect(await db.sql`SELECT * FROM card_links WHERE from_card_id=${id}`).toHaveLength(2);
    expect(await read(current.changeToken)).toMatchObject({ unchanged: false });
    await cards.setCardStatus({ ...writer, cardId: "work", status: "running" });
    if (result === "pass") await close();
    else await expect(close()).rejects.toMatchObject({ ruleId: "require-pass" });
  });
  it("requires a fresh pass after reopening a completed card", async () => {
    await verdict(await open(), "pass");
    await cards.setCardStatus({ ...writer, cardId: "work", status: "running" });
    await close();
    await cards.setCardStatus({ ...human, cardId: "work", status: "running" });
    await expect(close()).rejects.toMatchObject({ ruleId: "require-pass" });
    await verdict(await open(), "pass", "second");
    await cards.setCardStatus({ ...writer, cardId: "work", status: "running" });
    await close();
    expect((await cards.getCard("work"))?.card.status).toBe("done");
  });
  async function finishReviewedWork(status: "done" | "cancelled") {
    await verdict(await open(), "pass");
    await cards.setCardStatus({ ...writer, cardId: "work", status: "running" });
    await cards.setCardStatus({ ...writer, cardId: "work", status });
  }
  it("keeps a fresh review created in the reopening transaction", async () => {
    await finishReviewedWork("done");
    await verdict(await open(), "pass", "second");
    await cards.setCardStatus({ ...writer, cardId: "work", status: "running" });
    await close();
    expect((await cards.getCard("work"))!.card.status).toBe("done");
  });
  it.each(["open", "answered", "withdrawn"])(
    "invalidates a pass when a question reopens work (%s)",
    async (phase) => {
      await finishReviewedWork("done");
      const ask = { ...writer, cardId: "work", text: "Continue?", options: ["Yes"], idempotencyKey: "ask-again" };
      await cards.askQuestion(ask);
      const detail = (await cards.getCard("work"))!;
      expect(detail.card.status).toBe("blocked");
      const questionId = String(detail.questions[0]!.id);
      if (phase === "answered") await cards.answerQuestion({ ...human, cardId: "work", questionId, answer: "Yes" });
      if (phase === "withdrawn")
        await cards.withdrawQuestion({ ...writer, cardId: "work", questionId, reason: "Resolved" });
      if (phase !== "open") expect((await cards.getCard("work"))!.card.status).toBe("running");
      await expect(close()).rejects.toMatchObject({ ruleId: "require-pass" });
      expect((await cards.askQuestion(ask)).idempotent).toBe(true);
    },
  );
  it.each(["done", "cancelled"] as const)(
    "invalidates a pass when replacement execution reopens %s",
    async (status) => {
      await finishReviewedWork(status);
      await db.sql`UPDATE sessions SET card_id='work' WHERE session_id='same'`;
      const [request] = await db.sql`INSERT INTO card_execution_requests
      (id,idempotency_key,keys,card_id,session_id,mode,target,previous_status)
      VALUES ('replace','dispatch-work-replace:work','{}','work','same','create','{}',${status}) RETURNING attempt_id`;
      await db.sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_session_id,payload_json)
      VALUES ('work','rules','card','work','execute_card','super',
        '{"dispatch_kind":"replace_assignee","new_session_id":"same","previous_assignee":{"session_id":"writer"},"target":{"nodeId":"node","modelPreset":"a"}}')`;
      await db.sql.begin((tx) => applySessionCardReplacement(tx as never, "same"));
      expect((await cards.getCard("work"))!.card).toMatchObject({ status, assignee_session_id: "same" });
      await cards.recordExecution({
        actorKind: "system",
        actorSessionId: null,
        cardId: "work",
        requestId: "replace",
        attemptId: String(request!.attempt_id),
        sessionId: "same",
        execution: { registrationId: "registration", executionCommandId: "command" },
      });
      expect((await cards.getCard("work"))!.card).toMatchObject({ status: "running", assignee_session_id: "same" });
      await expect(cards.setCardStatus({ ...agent("same"), cardId: "work", status: "done" })).rejects.toMatchObject(
        { ruleId: "require-pass" },
      );
    },
  );
  it("uses the newest round", async () => {
    await verdict(await open(), "pass");
    await cards.setCardStatus({ ...writer, cardId: "work", status: "running" });
    await verdict(await open(), "fail", "second");
    await cards.setCardStatus({ ...writer, cardId: "work", status: "running" });
    await expect(close()).rejects.toMatchObject({ ruleId: "require-pass" });
  });
  it.each(["writer", "same", "unknown"])("fails closed for %s", async (session) => {
    const id = await open();
    if (session === "writer") await db.sql`UPDATE cards SET assignee_session_id='second' WHERE id='work'`;
    await expect(verdict(id, "pass", session)).rejects.toMatchObject({ ruleId: "independent-verdict" });
  });
  it.each(["quota_exhausted", "limit_rejected"] as const)("skips an available preset marked %s", async (reason) => {
    blockedReason = reason;
    await open();
  });
  it("rolls back when the only available alternative is out of quota", async () => {
    blockedReason = "quota_exhausted";
    available = false;
    await expect(open()).rejects.toMatchObject({ statusCode: 409 });
    expect(await db.sql`SELECT status FROM cards`).toEqual([{ status: "running" }]);
    expect(await db.sql`SELECT * FROM card_links`).toHaveLength(0);
  });
  it("rolls back if no different backend is available", async () => {
    available = false;
    await expect(open()).rejects.toThrow(/different backend/);
    expect(await db.sql`SELECT status FROM cards`).toMatchObject([{ status: "running" }]);
    expect(await db.sql`SELECT * FROM card_links`).toHaveLength(0);
  });
  it("suppresses creation on a link return but still enforces deny rules", async () => {
    const create = resolveRules(preset)[0]!;
    const queued = { ...create, when: [], trigger: { event: "status_entered", to: ["queued"] } };
    await policy({ version: 1, rules: [queued] });
    await db.sql`INSERT INTO cards(id,folder_id,position_key,title,status) VALUES ('target','rules','b','Target','todo')`;
    await replaceCardLinks(
      createFolderContentSqlAdapter(db.sql as never),
      "work",
      [{ to_card_id: "target", on_status: "done" }],
      null,
    );
    await close();
    expect((await cards.getCard("target"))?.card.status).toBe("queued");
    expect(await db.sql`SELECT * FROM cards`).toHaveLength(2);
    await policy({
      version: 1,
      rules: [
        queued,
        {
          id: "no-queue",
          when: [],
          trigger: { event: "transition_attempted", to: ["queued"] },
          effect: { type: "deny", guidance: "No queue" },
        },
      ],
    });
    await db.sql`UPDATE cards SET status=CASE WHEN id='target' THEN 'todo' ELSE 'running' END`;
    await close();
    expect((await cards.getCard("target"))?.card.status).toBe("todo");
  });
  it("exempts human closure", async () => {
    await cards.setCardStatus({ ...human, cardId: "work", status: "done" });
  });
});

it("queues the configured reviewer under the source owner", async () => {
  const [owner] = await db.sql`INSERT INTO users(email) VALUES ('other@example.test') RETURNING id,email`;
  await db.sql`UPDATE cards SET created_by_user_id=${owner!.id} WHERE id='work'`;
  await policy({ ...preset, reviewerAgentId: "audit" });
  await cards.requestCardReview({ ...writer, cardId: "work", reviewer: "supervisor", ask: "Review" });
  const [child] = await db.sql`SELECT c.*,o.actor_user_id FROM cards c JOIN folder_operations o
    ON o.target_id=c.id AND o.operation_type='create_card' WHERE c.id<>'work'`;
  expect(child).toMatchObject({ assignee_agent_id: "audit", created_by_user_id: owner!.id, actor_user_id: owner!.email });
  await db.sql`SELECT session_register_with_model_preset(
    'audit-session','node','audit',NULL,'worker',NULL,NULL,'initializing',
    NOW(),NOW(),NULL,TRUE,FALSE,'not_required',NULL,'b',NULL,NULL,${child!.actor_user_id})`;
  const [session] = await db.sql`SELECT created_by_user_id AS owner FROM sessions WHERE session_id='audit-session'`;
  expect(session!.owner).toBe(owner!.id);
});

it("rejects an unavailable reviewer without creating a card", async () => {
  await policy({ ...preset, reviewerAgentId: "missing" });
  await expect(open()).rejects.toThrow(/missing.*unavailable/);
  expect(await db.sql`SELECT status FROM cards`).toEqual([{ status: "running" }]);
});

it("fails closed if the source preset cannot be resolved", async () => {
  const id = await open();
  await db.sql`UPDATE card_links SET created_by_session_id='unknown' WHERE from_card_id=${id}`;
  await expect(verdict(id, "pass")).rejects.toMatchObject({ ruleId: "independent-verdict" });
});

it("queues a linked review when a dashboard user moves work to supervisor review", async () => {
  await cards.setCardStatus({ ...human, cardId: "work", status: "supervisor_review" });
  const reviews = await db.sql`SELECT DISTINCT c.id,c.status,c.assignee_agent_id
    FROM card_links l JOIN cards c ON c.id=l.from_card_id
    WHERE l.to_card_id='work' AND l.link_type='review'`;
  expect(reviews).toEqual([{ id: expect.any(String), status: "queued", assignee_agent_id: "reviewer" }]);
});
