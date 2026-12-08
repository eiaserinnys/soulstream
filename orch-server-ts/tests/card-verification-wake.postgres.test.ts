import Fastify from "fastify";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { appendCardEventTx } from "./card-work-postgres-fixture.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService, type CardMutationChange } from "../src/cards/card_control_plane_service.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { CardDispatcher } from "../src/cards/card_dispatcher.js";
import { prepareCardDeliverySchema } from "./card-reminder-postgres-fixture.js";

// Disposable DB with the real dispatcher and card mutations. Only message transport is mocked.
const HOUR = 60 * 60 * 1000;
const BASE = Date.parse("2026-11-07T05:00:00.000Z");
const WAKE_TEXT = "[검증 대기 시각] 기다리던 것: 배포 확인. 확인해 결과를 항목에 남기고, 아직이면 다시 검증 대기로 둔다.";

let h: PagePostgresHarness, cards: CardControlPlaneService;
let dispatcher: CardDispatcher, repo: CardDispatchRepository;
let clock = BASE, orchestrationEnabled = false;
let sequence = 0;
const human = { actorKind: "user" as const, actorSessionId: null, actorUserId: "director" };
const key = () => `verification-wake-${++sequence}`;
const messages = vi.fn(async (_sessionId: string, _text: string, _admission?: unknown,
  _changeDelivery?: { deliveryId: string }) => {});
const delivered = new Set<string>();
const abandoned: { deliveryId: string; reason: string }[] = [];
const changes: CardMutationChange[] = [];
const warn = vi.fn();

beforeAll(async () => {
  h = await createPagePostgresHarness(); await prepareCardDeliverySchema(h);
  await h.sql`ALTER TABLE sessions ADD COLUMN model_preset TEXT, ADD COLUMN metadata JSONB,
    ADD COLUMN termination_reason TEXT, ADD COLUMN termination_detail TEXT, ADD COLUMN termination_event_id INTEGER`;
  await h.sql`INSERT INTO folders(id,name) VALUES('wake','검증 대기')`;
  await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,model_preset,status) VALUES('owner','node','worker','model','running')`;
  await h.sql`CREATE TABLE system_settings(setting_key TEXT PRIMARY KEY,value JSONB NOT NULL,version INTEGER NOT NULL DEFAULT 1,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_by TEXT NOT NULL)`;
  await h.sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES
    ('card_dispatch','{"nodeConcurrency":{"default":2}}','test'),('card_orchestration','{"enabled":false}','test')`;
  const sql = createFolderContentSqlAdapter(h.liveSql);
  repo = new CardDispatchRepository(async () => sql);
  cards = new CardControlPlaneService(sql, { appendEventTx: appendCardEventTx }, undefined, change => { changes.push(change); });
  dispatcher = new CardDispatcher({ defaultNodeId:()=>"node-a",
    repository: repo, cards: async () => cards,
    resolveTarget: () => ({ nodeId: "node", agentId: "worker", modelPreset: "model", available: true, reason: null }),
    launch: async () => {}, sendMessage: messages, notify: async () => {},
    deliveryExists: async deliveryId => delivered.has(deliveryId),
    abandonDelivery: async (deliveryId, reason) => { abandoned.push({ deliveryId, reason }); },
    warn, now: () => clock,
    orchestration: { enabled: async () => orchestrationEnabled, kick: async () => {}, ownsSession: async () => false },
  });
}, 60000);
afterAll(async () => { await dispatcher?.drain(); await h?.cleanup(); });
beforeEach(async () => {
  await dispatcher.drain();
  await h.sql`DELETE FROM folder_operations`;
  await h.sql`DELETE FROM cards`;
  clock = BASE;
  orchestrationEnabled = false;
  messages.mockClear(); warn.mockClear(); delivered.clear(); abandoned.length = 0; changes.length = 0;
});

const owners = new Map<string, string>();
async function makeWaitCard({ verificationCondition, dependsOn }: { verificationCondition?: import("@soulstream/mcp-contract").CardVerificationCondition; dependsOn?: string[] } = {}) {
  const sessionId = `wake-owner-${++sequence}`;
  await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,model_preset,status) VALUES(${sessionId},'node','worker','model','running')`;
  const made = await cards.createCard({ ...human, folderId: "wake", title: "기다리는 카드", request: "",
    assignee: { kind: "session", sessionId }, dependsOn });
  const id = made.operation.target_id;
  owners.set(id, sessionId);
  await cards.setCardStatus({ actorKind: "agent", actorSessionId: sessionId, cardId: id, status: "awaiting_verification", expectedVersion: 1,
    idempotencyKey: key(), wakeAt: new Date(Date.now() + HOUR).toISOString(), waitingFor: "배포 확인", verificationCondition });
  return id;
}
/** 시각이 지난 것으로 DB를 직접 옮긴다. 서비스는 설정 시점에 미래 시각만 받는다. */
async function due(id: string) {
  const wakeAt = new Date(BASE - HOUR).toISOString();
  await h.sql`UPDATE cards SET wake_at=${wakeAt} WHERE id=${id}`;
  return String((await stored(id)).verification_generation);
}
async function stored(id: string) {
  return (await h.sql<Record<string, unknown>[]>`SELECT * FROM cards WHERE id=${id}`)[0]!;
}

it.each([true, false])("wakes the assignee at the deadline with a deterministic delivery (orchestration %s)", async enabled => {
  orchestrationEnabled = enabled;
  const id = await makeWaitCard();
  const generation = await due(id);
  clock = BASE;
  await dispatcher.checkLimits();
  expect(messages).toHaveBeenCalledTimes(1);
  expect(messages.mock.calls[0]![1].startsWith(`${WAKE_TEXT}\n\n## 카드 현황`)).toBe(true);
  expect(messages.mock.calls[0]).toEqual([owners.get(id)!, expect.any(String), undefined,
    expect.objectContaining({ deliveryId: `card-verify-wake:${id}:${generation}`, actorKind: "system", actorSessionId: null })]);
  const row = await stored(id);
  expect(row).toMatchObject({ status: "running", wake_at: null, waiting_for: null });
  expect(row.now).toMatchObject({ text: "담당이 기다리던 것을 확인합니다", turn: "agent", sessionId: owners.get(id)!, system: { code: "verificationResumed" } });
  await dispatcher.checkLimits();
  expect(messages).toHaveBeenCalledTimes(1);
});

it("ignores a future deadline and an archived card", async () => {
  const future = await makeWaitCard();
  await h.sql`UPDATE cards SET wake_at=${new Date(BASE + HOUR).toISOString()} WHERE id=${future}`;
  const archived = await makeWaitCard();
  await h.sql`UPDATE cards SET wake_at=${new Date(BASE - HOUR).toISOString()},archived=TRUE WHERE id=${archived}`;
  clock = BASE;
  await dispatcher.checkLimits();
  expect(messages).not.toHaveBeenCalled();
  expect(await stored(future)).toMatchObject({ status: "awaiting_verification", waiting_for: "배포 확인" });
  expect(await stored(archived)).toMatchObject({ status: "awaiting_verification", waiting_for: "배포 확인" });
});

it("does not deliver twice when the delivery id is already recorded but still resumes the card", async () => {
  const id = await makeWaitCard();
  const generation = await due(id);
  delivered.add(`card-verify-wake:${id}:${generation}`);
  clock = BASE;
  await dispatcher.checkLimits();
  expect(messages).not.toHaveBeenCalled();
  expect((await stored(id)).status).toBe("running");
});

it("blocks with no_report when the assignee session is gone", async () => {
  const id = await makeWaitCard();
  await due(id);
  await h.sql`DELETE FROM sessions WHERE session_id=${owners.get(id)!}`;
  clock = BASE;
  await dispatcher.checkLimits();
  expect(messages).not.toHaveBeenCalled();
  expect(await stored(id)).toMatchObject({ status: "blocked", blocked_kind: "no_report",
    blocked_detail: "검증 대기 시각에 담당을 깨우지 못함: 담당 세션이 없습니다", wake_at: null, waiting_for: null });
  expect(changes.at(-1)?.committedCard).toMatchObject({ status: "blocked", blocked_kind: "no_report" });
});

it("blocks with no_report and abandons the delivery when the message fails", async () => {
  const id = await makeWaitCard();
  const generation = await due(id);
  messages.mockRejectedValueOnce(new Error("전송 실패"));
  clock = BASE;
  await dispatcher.checkLimits();
  expect(abandoned).toEqual([{ deliveryId: `card-verify-wake:${id}:${generation}`, reason: "Error: 전송 실패" }]);
  expect(await stored(id)).toMatchObject({ status: "blocked", blocked_kind: "no_report",
    blocked_detail: "검증 대기 시각에 담당을 깨우지 못함: Error: 전송 실패", wake_at: null, waiting_for: null });
});

it.each([true, false])("wakes when all predecessors are met (already met: %s)", async alreadyMet => {
  const predecessors = await Promise.all(["first", "last"].map(async title =>
    (await cards.createCard({ ...human, folderId: "wake", title, request: "" })).operation.target_id));
  const finish = async (cardId: string) => cards.setCardStatus({ ...human, cardId,
    status: "done", expectedVersion: 1, idempotencyKey: key() });
  await finish(predecessors[0]!);
  if (alreadyMet) await finish(predecessors[1]!);
  const id = await makeWaitCard({ verificationCondition: { kind: "dependencies" }, dependsOn: predecessors });
  dispatcher.acceptMutation(changes.at(-1)!);
  await dispatcher.drain();
  if (!alreadyMet) {
    expect(messages).not.toHaveBeenCalled();
    await finish(predecessors[1]!);
    dispatcher.acceptMutation(changes.at(-1)!);
    await dispatcher.drain();
  }
  await dispatcher.checkLimits();
  expect(messages).toHaveBeenCalledOnce();
  expect(messages).toHaveBeenCalledWith(owners.get(id), expect.stringContaining("선행 카드 완료"), undefined, expect.any(Object));
  expect((await stored(id)).status).toBe("running");
});

const pull = { repo: "example/project", number: 2787, base: "main" };
const merged = { ...pull, mergedAt: "2026-11-07T04:30:00Z", mergeSha: "a".repeat(40) };
const subscribe = (base = pull.base) => makeWaitCard({ verificationCondition: { kind: "github_pr", ...pull, base } });

it("fans out a verified merge once with replay and the fallback timer", async () => {
  const first = await subscribe(), second = await subscribe(), otherBase = await subscribe("next");
  expect(await repo.githubVerificationWaits()).toEqual([{ repo: pull.repo, number: pull.number }]);
  expect(await repo.reportGithubVerification(merged, new Date(clock))).toBe(2);
  await due(first);
  await Promise.all([dispatcher.checkLimits(), dispatcher.checkVerificationWaits(),
    repo.reportGithubVerification(merged, new Date(clock))]);
  expect(messages).toHaveBeenCalledTimes(2);
  expect(messages.mock.calls.map(call => call[0]).sort()).toEqual([owners.get(first), owners.get(second)].sort());
  expect(messages.mock.calls.every(call => call[1].includes(merged.mergeSha))).toBe(true);
  expect((await stored(otherBase)).status).toBe("awaiting_verification");
});

it("records a closed-unmerged exception and leaves a manually resumed card alone", async () => {
  const closed = await subscribe(), resumed = await subscribe();
  await cards.setCardStatus({ ...human, cardId: resumed, status: "running", expectedVersion: 2, idempotencyKey: key() });
  expect(await repo.reportGithubVerification({ ...pull, mergedAt: null, mergeSha: null }, new Date(clock))).toBe(1);
  await dispatcher.checkVerificationWaits();
  expect(messages).not.toHaveBeenCalled();
  expect(await stored(closed)).toMatchObject({ status: "blocked", blocked_detail: expect.stringContaining("병합 없이") });
  expect(await stored(resumed)).toMatchObject({ status: "running", verification_exception: null });
});

it("requires the intake token and validates a reported merge", async () => {
  vi.stubEnv("VERIFICATION_GITHUB_BEARER_TOKEN", "test-verification-token");
  const app = Fastify();
  try {
    registerCardRoutes(app, {
      nodeCredentials: null,
      provider: { listFolders: () => [], listSessionAssignments: () => ({}) },
      accessProvider: { resolveAccess: () => ({ restricted: false, allowedFolderIds: [] }) },
      githubVerificationWaits: () => repo.githubVerificationWaits(),
      reportGithubVerification: async pr => {
        const matched = await repo.reportGithubVerification(pr, new Date(clock));
        await dispatcher.checkVerificationWaits();
        return matched;
      },
    });
    await subscribe();
    const url = "/api/cards/verification/github";
    const headers = { authorization: "Bearer test-verification-token" };
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url, payload: merged })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url, headers, payload: { ...merged, mergeSha: null } })).statusCode).toBe(422);
    expect((await app.inject({ method: "GET", url, headers })).json()).toEqual({ waits: [{ repo: pull.repo, number: pull.number }] });
    expect((await app.inject({ method: "POST", url, headers, payload: merged })).json()).toEqual({ matched: 1 });
    expect(messages).toHaveBeenCalledOnce();
  } finally {
    await app.close();
    vi.unstubAllEnvs();
  }
});

it("checks GitHub immediately when a new waiter registers", async () => {
  const id = await subscribe();
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
    number: pull.number, state: "closed", base: { ref: pull.base, repo: { full_name: pull.repo } },
    merged_at: merged.mergedAt, merge_commit_sha: merged.mergeSha,
  }));
  try {
    clock = Date.now() + 60_000;
    dispatcher.acceptMutation(changes.at(-1)!);
    await dispatcher.drain();
    expect(fetch).toHaveBeenCalledWith("https://api.github.com/repos/example/project/pulls/2787", expect.any(Object));
    expect(messages).toHaveBeenCalledOnce();
    expect((await stored(id)).status).toBe("running");
  } finally {
    fetch.mockRestore();
  }
});
