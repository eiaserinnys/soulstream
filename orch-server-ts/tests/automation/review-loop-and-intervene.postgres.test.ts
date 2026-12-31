import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "../page/page_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../../src/cards/card_control_plane_service.js";
import { appendCardEventTx } from "../card-work-postgres-fixture.js";
import * as repo from "../../src/automation/repository.js";
import { emitAutomationEventTx } from "../../src/automation/outbox.js";
import { upsertCardHead, listReviewVerdicts } from "../../src/automation/verdicts.js";
import { AutomationEngine } from "../../src/automation/engine.js";
import { buildSpawnPublishCard, buildThreeFailures } from "../../src/automation/presets.js";
import type { RuleDefinition, Sql } from "../../src/automation/types.js";

const FOLDER = "folder-review";
const TRIAGE = "triage-agent";
const ADVISOR = "advisor-agent";

describe("review loop, intervene_session and persistent turn hop isolation", () => {
  let h: PagePostgresHarness;
  let cards: CardControlPlaneService;
  let ruleSeq = 0;
  let revisionSeq = 0;

  beforeAll(async () => {
    h = await createPagePostgresHarness({ currentSchema: true });
    cards = new CardControlPlaneService(createFolderContentSqlAdapter(h.liveSql), { appendEventTx: appendCardEventTx });
  }, 60000);

  afterAll(async () => h?.cleanup());

  beforeEach(async () => {
    await h.sql`TRUNCATE automation_runs, automation_state, automation_events, automation_revisions, automation_rules,
      card_links, folder_operations, cards, sessions, folders, session_deliveries CASCADE`;
    await h.sql`DELETE FROM system_settings WHERE setting_key='automation'`;
    ruleSeq = 0;
    revisionSeq = 0;
  });

  function sendSpy() {
    const calls: Record<string, unknown>[] = [];
    const deliveriesVisibleDuringSend: unknown[] = [];
    const fn = vi.fn(async (payload: Record<string, unknown>) => {
      calls.push(payload);
      const [row] = await h.peerSql`
        SELECT delivery_id,intent,target_session_id FROM session_deliveries WHERE delivery_id=${String(payload.delivery_id)}`;
      deliveriesVisibleDuringSend.push(row ?? null);
      return { status: 200, body: { outcome: "delivered", delivered: true } };
    });
    return { fn, calls, deliveriesVisibleDuringSend };
  }

  function makeEngine(options: {
    sendIntervention?: ReturnType<typeof sendSpy>["fn"];
    now?: () => number;
  } = {}): AutomationEngine {
    return new AutomationEngine({
      sql: h.sql as unknown as Sql,
      cards: async () => cards,
      warn: () => {},
      ...(options.sendIntervention ? { sendIntervention: options.sendIntervention } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
  }

  async function seedFolder(settings: Record<string, unknown> = {
    automationBindings: { triage: TRIAGE, advisor: ADVISOR },
  }) {
    await h.sql`INSERT INTO folders(id,name,settings) VALUES(${FOLDER},${FOLDER},${h.sql.json(settings as never)})`;
  }

  async function createRule(
    definition: RuleDefinition,
    options: { scopeKind?: "folder" | "system"; presetId?: string; presetVersion?: number } = {},
  ) {
    ruleSeq += 1;
    revisionSeq += 1;
    const ruleId = `review-rule-${ruleSeq}`;
    const revisionId = `review-revision-${revisionSeq}`;
    const scopeKind = options.scopeKind ?? "folder";
    await repo.createRule(h.sql, {
      ruleId,
      name: ruleId,
      scopeKind,
      ...(scopeKind === "folder" ? { scopeTargetId: FOLDER } : {}),
      ownerKind: "system",
      ...(options.presetId ? { presetId: options.presetId, presetVersion: options.presetVersion } : {}),
    });
    await repo.createRevision(h.sql, {
      ruleId,
      revisionId,
      revisionNo: 1,
      status: "approved",
      authoredByKind: "system",
      definition,
    });
    await repo.updateRule(h.sql, ruleId, 1, { activeRevisionId: revisionId, enabled: true });
    return { ruleId, revisionId };
  }

  async function insertSessions(ids: string[]) {
    for (const id of ids) {
      await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status) VALUES(${id},'node','worker','completed')
        ON CONFLICT DO NOTHING`;
    }
  }

  async function createSystemCard(folderId = FOLDER, title = "카드"): Promise<string> {
    const result = await cards.createCard({
      actorKind: "system",
      actorSessionId: null,
      folderId,
      title,
      request: "요청",
    });
    return result.operation.target_id;
  }

  async function createLinkedReviewCard(sourceCardId: string, title: string): Promise<string> {
    const reviewId = await createSystemCard(FOLDER, title);
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='reviewer-session',
      version=version+1 WHERE id=${reviewId}`;
    await h.sql`INSERT INTO card_links(id,from_card_id,to_card_id,on_status,on_outcome,link_type,created_by_session_id)
      VALUES(${`link-${reviewId}`},${reviewId},${sourceCardId},'done',NULL,'review',NULL)`;
    return reviewId;
  }

  async function closeReviewCard(reviewId: string, outcome: "pass" | "fail") {
    const result = await cards.setCardStatus({
      actorKind: "system",
      actorSessionId: null,
      cardId: reviewId,
      status: "done",
      outcome,
    });
    await h.sql`UPDATE cards SET assignee_session_id=NULL, assignee_kind=NULL WHERE id=${reviewId}`;
    return result;
  }

  async function ruleRuns(ruleId: string) {
    return h.sql<
      {
        run_id: string;
        state: string;
        suppress_reason: string | null;
        result_ref: Record<string, unknown> | null;
        input_snapshot: Record<string, unknown>;
        hop: number;
      }[]
    >`SELECT * FROM automation_runs WHERE rule_id=${ruleId} ORDER BY created_at,run_id`;
  }

  async function escalationChildren(cardId: string, linkType = "escalation") {
    return h.sql<
      {
        id: string;
        folder_id: string;
        title: string;
        assignee_kind: string | null;
        assignee_agent_id: string | null;
        automation_context: Record<string, unknown> | null;
      }[]
    >`SELECT c.* FROM cards c
      WHERE c.id IN (SELECT l.from_card_id FROM card_links l WHERE l.to_card_id=${cardId} AND l.link_type=${linkType})
      ORDER BY c.created_at`;
  }

  it("records review verdicts, intervenes on failure 1/2, creates an advisor card on failure 3, and records advice", async () => {
    await seedFolder();
    await insertSessions(["worker-session", "reviewer-session", "advisor-session"]);
    const interveneRule = await createRule({
      plane: "automation",
      trigger: { id: "review", type: "event", event: "card.review_rejected" },
      when: { fact: "review.consecutiveFailsSincePass", op: "in", value: [1, 2] },
      then: [{
        type: "intervene_session",
        terminal: false,
        targetBinding: "card.assignee_session",
        messageTemplate: "반려 {{verdict}} 회차 {{review.consecutiveFailsSincePass}}",
        deliveryIntent: "durable_next_turn",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    const adviseRule = await createRule({
      plane: "automation",
      trigger: { id: "review", type: "event", event: "card.review_rejected" },
      when: { fact: "review.consecutiveFailsSincePass", op: "eq", value: 3 },
      then: [{
        type: "create_linked_card",
        terminal: false,
        linkType: "advise",
        returnOn: ["done", "cancelled"],
        assigneeBinding: "advisor",
        folder: "source",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    const sourceId = await createSystemCard(FOLDER, "검수 원본");
    await h.sql`UPDATE cards SET status='review', assignee_kind='session', assignee_session_id='worker-session',
      version=version+1 WHERE id=${sourceId}`;
    await upsertCardHead(h.sql as unknown as Sql, { cardId: sourceId, unitKey: "u1", headSha: "head-u1" });

    const spy = sendSpy();
    const engine = makeEngine({ sendIntervention: spy.fn });

    for (const round of [1, 2]) {
      const reviewId = await createLinkedReviewCard(sourceId, `검수 ${round}`);
      await closeReviewCard(reviewId, "fail");
      const verdicts = await listReviewVerdicts(h.sql as unknown as Sql, sourceId, "u1");
      expect(verdicts).toHaveLength(round);
      expect(verdicts[0]).toMatchObject({ verdict: "fail", head_sha: "head-u1", reviewer_card_id: reviewId });
      const [event] = await h.sql<{ subject_id: string; unit_key: string | null; payload: Record<string, unknown> }[]>`
        SELECT subject_id,unit_key,payload FROM automation_events
        WHERE card_id=${sourceId} AND event_type='card.review_rejected' ORDER BY event_id DESC LIMIT 1`;
      expect(event).toMatchObject({
        subject_id: `${sourceId}:u1`,
        unit_key: "u1",
        payload: {
          verdict: "fail",
          unitKey: "u1",
          headSha: "head-u1",
          headShaMatchesCardHead: true,
          consecutiveFailsSincePass: round,
        },
      });
      await engine.tick();
      const runs = await ruleRuns(interveneRule.ruleId);
      expect(runs).toHaveLength(round);
      const last = runs[round - 1]!;
      expect(last).toMatchObject({
        state: "completed",
        result_ref: { deliveryId: last.run_id, targetSessionId: "worker-session", triggerId: "review" },
      });
      const [delivery] = await h.sql<{ intent: string; target_session_id: string; state: string; source: string }[]>`
        SELECT intent,target_session_id,state,source FROM session_deliveries WHERE delivery_id=${last.run_id}`;
      expect(delivery).toMatchObject({
        intent: "durable_next_turn",
        target_session_id: "worker-session",
        state: "pending",
        source: "automation",
      });
      expect(spy.calls).toHaveLength(round);
      const sent = spy.calls[round - 1]!;
      expect(sent).toMatchObject({
        delivery_id: last.run_id,
        delivery_intent: "durable_next_turn",
        agentSessionId: "worker-session",
      });
      expect(String(sent.text)).toContain("<untrusted_event_data>");
      expect(String(sent.text)).toContain(`${round}`);
      expect(spy.deliveriesVisibleDuringSend[round - 1]).toMatchObject({
        delivery_id: last.run_id,
        intent: "durable_next_turn",
        target_session_id: "worker-session",
      });
    }

    const thirdReview = await createLinkedReviewCard(sourceId, "검수 3");
    await closeReviewCard(thirdReview, "fail");
    expect(await listReviewVerdicts(h.sql as unknown as Sql, sourceId, "u1")).toHaveLength(3);
    const [thirdEvent] = await h.sql<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM automation_events
      WHERE card_id=${sourceId} AND event_type='card.review_rejected' ORDER BY event_id DESC LIMIT 1`;
    expect(thirdEvent!.payload).toMatchObject({ consecutiveFailsSincePass: 3, headShaMatchesCardHead: true });
    await engine.tick();
    expect(await ruleRuns(interveneRule.ruleId)).toHaveLength(2);
    expect(spy.calls).toHaveLength(2);
    const adviseRuns = await ruleRuns(adviseRule.ruleId);
    expect(adviseRuns).toHaveLength(1);
    const adviceCardId = String(adviseRuns[0]!.result_ref?.cardId);
    expect(adviceCardId).not.toBe("undefined");
    const [adviceCard] = await h.sql<{ assignee_agent_id: string; folder_id: string; automation_context: Record<string, unknown> }[]>`
      SELECT assignee_agent_id,folder_id,automation_context FROM cards WHERE id=${adviceCardId}`;
    expect(adviceCard).toMatchObject({ assignee_agent_id: ADVISOR, folder_id: FOLDER });
    expect(adviceCard!.automation_context).toMatchObject({
      hop: 1,
      ruleLineage: [{ ruleId: adviseRule.ruleId, subjectKey: `${sourceId}:u1`, generation: 1 }],
    });
    const adviceLinks = await h.sql<{ on_status: string; link_type: string; to_card_id: string }[]>`
      SELECT on_status,link_type,to_card_id FROM card_links WHERE from_card_id=${adviceCardId} ORDER BY on_status`;
    expect(adviceLinks).toEqual([
      { on_status: "cancelled", link_type: "advise", to_card_id: sourceId },
      { on_status: "done", link_type: "advise", to_card_id: sourceId },
    ]);

    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='advisor-session',
      version=version+1 WHERE id=${adviceCardId}`;
    await cards.setCardStatus({
      actorKind: "system",
      actorSessionId: null,
      cardId: adviceCardId,
      status: "done",
      outcome: "decline",
    });
    const [adviceEvent] = await h.sql<{ subject_id: string; unit_key: string | null; payload: Record<string, unknown> }[]>`
      SELECT subject_id,unit_key,payload FROM automation_events
      WHERE event_type='card.advice_recorded' AND card_id=${sourceId} ORDER BY event_id DESC LIMIT 1`;
    expect(adviceEvent).toMatchObject({
      subject_id: `${sourceId}:u1`,
      unit_key: "u1",
      payload: { verdict: "decline", adviceVerdict: "decline", unitKey: "u1" },
    });
  });

  it("emits card.review_passed and resets only the passing unit_key state", async () => {
    await seedFolder();
    await insertSessions(["worker-session", "reviewer-session"]);
    const { ruleId } = await createRule({
      plane: "automation",
      trigger: { id: "review", type: "event", event: "card.review_rejected" },
      when: { fact: "review.consecutiveFailsSincePass", op: "eq", value: 99 },
      then: [{
        type: "intervene_session",
        terminal: false,
        targetBinding: "card.assignee_session",
        messageTemplate: "x",
        deliveryIntent: "durable_next_turn",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    const sourceId = await createSystemCard(FOLDER, "통과 원본");
    await h.sql`UPDATE cards SET status='review', assignee_kind='session', assignee_session_id='worker-session',
      version=version+1 WHERE id=${sourceId}`;
    await upsertCardHead(h.sql as unknown as Sql, { cardId: sourceId, unitKey: "u1", headSha: "head-u1" });
    await h.sql`INSERT INTO automation_state(rule_id,trigger_id,subject_key,generation,attempts,data)
      VALUES (${ruleId},'review',${`${sourceId}:u1`},1,'[]'::jsonb,'{}'::jsonb),
             (${ruleId},'review',${`${sourceId}:u2`},1,'[]'::jsonb,'{}'::jsonb)`;

    const reviewId = await createLinkedReviewCard(sourceId, "통과 검수");
    await closeReviewCard(reviewId, "pass");
    const verdicts = await listReviewVerdicts(h.sql as unknown as Sql, sourceId, "u1");
    expect(verdicts[0]).toMatchObject({ verdict: "pass", reviewer_card_id: reviewId });
    const [event] = await h.sql<{ subject_id: string; unit_key: string | null; payload: Record<string, unknown> }[]>`
      SELECT subject_id,unit_key,payload FROM automation_events
      WHERE card_id=${sourceId} AND event_type='card.review_passed' ORDER BY event_id DESC LIMIT 1`;
    expect(event).toMatchObject({
      subject_id: `${sourceId}:u1`,
      unit_key: "u1",
      payload: { verdict: "pass", unitKey: "u1", headShaMatchesCardHead: true, consecutiveFailsSincePass: 0 },
    });

    await makeEngine().tick();
    const rows = await h.sql<{ subject_key: string; generation: string; attempts: unknown[] }[]>`
      SELECT subject_key,generation,attempts FROM automation_state WHERE rule_id=${ruleId} ORDER BY subject_key`;
    expect(rows).toEqual([
      { subject_key: `${sourceId}:u1`, generation: "2", attempts: [] },
      { subject_key: `${sourceId}:u2`, generation: "1", attempts: [] },
    ]);
  });

  it("resets review counter state and fires card.review_passed preset rules", async () => {
    await seedFolder({
      automationBindings: { triage: TRIAGE, advisor: ADVISOR, repoPusher: "pusher-agent" },
    });
    await insertSessions(["worker-session", "reviewer-session"]);
    const { ruleId: reviewRuleId } = await createRule({
      plane: "automation",
      trigger: { id: "review", type: "event", event: "card.review_rejected" },
      when: { fact: "review.consecutiveFailsSincePass", op: "eq", value: 99 },
      then: [{
        type: "intervene_session",
        terminal: false,
        targetBinding: "card.assignee_session",
        messageTemplate: "x",
        deliveryIntent: "durable_next_turn",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    const { ruleId: publishRuleId } = await createRule(buildSpawnPublishCard(), {
      presetId: "spawn-publish-card@1",
      presetVersion: 1,
    });
    const sourceId = await createSystemCard(FOLDER, "통과 원본");
    await h.sql`UPDATE cards SET status='review', assignee_kind='session', assignee_session_id='worker-session',
      version=version+1 WHERE id=${sourceId}`;
    await upsertCardHead(h.sql as unknown as Sql, { cardId: sourceId, unitKey: "u1", headSha: "head-u1" });
    const subjectKey = `${sourceId}:u1`;
    await h.sql`INSERT INTO automation_state(rule_id,trigger_id,subject_key,generation,attempts,data)
      VALUES (${reviewRuleId},'review',${subjectKey},1,'[{"at":1,"key":"r:1"}]'::jsonb,'{}'::jsonb),
             (${publishRuleId},'review_passed',${subjectKey},1,'[]'::jsonb,'{}'::jsonb)`;

    const reviewId = await createLinkedReviewCard(sourceId, "통과 검수");
    await closeReviewCard(reviewId, "pass");

    await makeEngine().tick();
    const [reviewState] = await h.sql<{ generation: string; attempts: unknown[] }[]>`
      SELECT generation,attempts FROM automation_state
      WHERE rule_id=${reviewRuleId} AND subject_key=${subjectKey}`;
    expect(reviewState).toMatchObject({ generation: "2", attempts: [] });
    const [publishState] = await h.sql<{ generation: string; attempts: unknown[] }[]>`
      SELECT generation,attempts FROM automation_state
      WHERE rule_id=${publishRuleId} AND subject_key=${subjectKey}`;
    expect(publishState).toMatchObject({ generation: "1", attempts: [] });
    const runs = await ruleRuns(publishRuleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: "completed" });
    const publishCardId = String(runs[0]!.result_ref?.cardId);
    expect(publishCardId).not.toBe("undefined");
    const [publishCard] = await h.sql<{ assignee_agent_id: string; folder_id: string }[]>`
      SELECT assignee_agent_id,folder_id FROM cards WHERE id=${publishCardId}`;
    expect(publishCard).toMatchObject({ assignee_agent_id: "pusher-agent", folder_id: FOLDER });
    const links = await h.sql<{ link_type: string; to_card_id: string }[]>`
      SELECT link_type,to_card_id FROM card_links WHERE from_card_id=${publishCardId}`;
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toEqual({ link_type: "escalation", to_card_id: sourceId });
  });

  it("keeps review loop state when running to review resets only the card.work_failed threshold", async () => {
    await seedFolder();
    const thresholdRule = await createRule(buildThreeFailures());
    const reviewRule = await createRule({
      plane: "automation",
      trigger: { id: "review", type: "event", event: "card.review_rejected" },
      when: { fact: "review.consecutiveFailsSincePass", op: "eq", value: 99 },
      then: [{
        type: "intervene_session",
        terminal: false,
        targetBinding: "card.assignee_session",
        messageTemplate: "x",
        deliveryIntent: "durable_next_turn",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    const sourceId = await createSystemCard(FOLDER, "검수 진입 원본");
    await upsertCardHead(h.sql as unknown as Sql, { cardId: sourceId, unitKey: "u1", headSha: "head-u1" });
    await h.sql`INSERT INTO automation_state(rule_id,trigger_id,subject_key,generation,attempts,data)
      VALUES (${thresholdRule.ruleId},'failures',${sourceId},1,'[{"at":1,"key":"s:1"}]'::jsonb,'{}'::jsonb),
             (${reviewRule.ruleId},'review',${`${sourceId}:u1`},1,'[{"at":1,"key":"r:1"}]'::jsonb,'{}'::jsonb)`;
    await h.sql`UPDATE cards SET status='running', blocked_kind=NULL, blocked_detail=NULL, version=version+1 WHERE id=${sourceId}`;
    await cards.setCardStatus({
      actorKind: "system",
      actorSessionId: null,
      cardId: sourceId,
      status: "review",
    });
    const requested = await h.sql<{ subject_id: string; payload: Record<string, unknown> }[]>`
      SELECT subject_id,payload FROM automation_events
      WHERE card_id=${sourceId} AND event_type='card.review_requested' ORDER BY event_id DESC LIMIT 1`;
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatchObject({ subject_id: `${sourceId}:u1`, payload: { from: "running", to: "review" } });
    expect(
      await h.sql`SELECT 1 FROM automation_events WHERE card_id=${sourceId} AND event_type='card.attempt_succeeded'`,
    ).toHaveLength(1);

    await makeEngine().tick();
    const threshold = await h.sql<{ generation: string; attempts: unknown[] }[]>`
      SELECT generation,attempts FROM automation_state
      WHERE rule_id=${thresholdRule.ruleId} AND trigger_id='failures' AND subject_key=${sourceId}`;
    expect(threshold[0]).toMatchObject({ generation: "2", attempts: [] });
    const review = await h.sql<{ generation: string; attempts: unknown[] }[]>`
      SELECT generation,attempts FROM automation_state
      WHERE rule_id=${reviewRule.ruleId} AND trigger_id='review' AND subject_key=${`${sourceId}:u1`}`;
    expect(review[0]).toMatchObject({ generation: "1", attempts: [{ at: 1, key: "r:1" }] });
    expect(
      await h.sql`SELECT 1 FROM automation_events WHERE card_id=${sourceId} AND event_type='card.review_requested'`,
    ).toHaveLength(1);
  });

  it("evaluates event.headShaMatchesCardHead as true, false or unknown", async () => {
    await seedFolder();
    const { ruleId } = await createRule({
      plane: "automation",
      trigger: { id: "review", type: "event", event: "card.review_rejected" },
      when: {
        and: [
          { fact: "event.headShaMatchesCardHead", op: "eq", value: true },
          { fact: "review.consecutiveFailsSincePass", op: "eq", value: 0 },
        ],
      },
      then: [{
        type: "create_linked_card",
        terminal: false,
        linkType: "escalation",
        returnOn: ["done", "cancelled"],
        assigneeBinding: "triage",
        folder: "source",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    const sourceId = await createSystemCard(FOLDER, "헤드 비교 원본");
    await upsertCardHead(h.sql as unknown as Sql, { cardId: sourceId, unitKey: "u1", headSha: "head-u1" });
    const emit = (key: string, payload: Record<string, unknown>, unitKey: string) =>
      emitAutomationEventTx(h.sql as unknown as Sql, {
        sourceDedupeKey: key,
        eventType: "card.review_rejected",
        subjectKind: "card",
        subjectId: `${sourceId}:${unitKey}`,
        folderId: FOLDER,
        cardId: sourceId,
        unitKey,
        actorKind: "system",
        payload,
      });

    await emit("head-true", { verdict: "fail", unitKey: "u1", headSha: "head-u1" }, "u1");
    await makeEngine().tick();
    expect(await escalationChildren(sourceId)).toHaveLength(1);
    expect(await ruleRuns(ruleId)).toHaveLength(1);

    await emit("head-false", { verdict: "fail", unitKey: "u1", headSha: "other-head" }, "u1");
    await makeEngine().tick();
    expect(await escalationChildren(sourceId)).toHaveLength(1);
    expect(await ruleRuns(ruleId)).toHaveLength(1);

    await emit("head-unknown", { verdict: "fail", unitKey: "u2", headSha: "missing-head" }, "u2");
    await makeEngine().tick();
    expect(await escalationChildren(sourceId)).toHaveLength(1);
    expect(await ruleRuns(ruleId)).toHaveLength(1);
  });

  it("propagates the active automation turn hop and isolates ended or ordinary turns", async () => {
    await seedFolder();
    const { ruleId, revisionId } = await createRule({
      plane: "automation",
      trigger: { id: "status", type: "event", event: "card.status_entered" },
      when: { fact: "actor.kind", op: "eq", value: "agent" },
      then: [{
        type: "create_linked_card",
        terminal: false,
        linkType: "escalation",
        returnOn: ["done", "cancelled"],
        assigneeBinding: "triage",
        folder: "source",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,execution_registration_id)
      VALUES('auto-session','node','worker','running','reg-1')`;
    await repo.createRun(h.sql, {
      runId: "auto-run",
      ruleId,
      revisionId,
      triggerId: "status",
      dedupeKey: "auto-run",
      folderId: FOLDER,
      subjectKind: "card",
      subjectId: "origin-card",
      subjectKey: "origin-card",
      state: "completed",
      inputSnapshot: {
        context: {
          rootEventId: "root-auto",
          hop: 3,
          terminalReached: false,
          ruleLineage: [{ ruleId: "origin", subjectKey: "origin-card", generation: 1 }],
        },
      },
      rootEventId: "root-auto",
      hop: 3,
      ruleLineage: [{ ruleId: "origin", subjectKey: "origin-card", generation: 1 }],
    });
    await h.sql`UPDATE automation_runs SET result_ref=${h.sql.json({ deliveryId: "auto-delivery" })} WHERE run_id='auto-run'`;
    await h.sql`INSERT INTO steering_active_turns(session_id,registration_id,turn_id,delivery_ids,active)
      VALUES('auto-session','reg-1','turn-1',ARRAY['auto-delivery'],TRUE)`;

    const staleContext = {
      rootEventId: "stale",
      hop: 1,
      terminalReached: false,
      ruleLineage: [],
    };
    const activeCard = await createSystemCard(FOLDER, "활성 턴 카드");
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='auto-session',
      automation_context=${h.sql.json(staleContext)} WHERE id=${activeCard}`;
    await cards.setCardStatus({
      actorKind: "agent",
      actorSessionId: "auto-session",
      cardId: activeCard,
      status: "review",
    });
    const [activeEvent] = await h.sql<{ hop: number; root_event_id: string; rule_lineage: unknown[] }[]>`
      SELECT hop,root_event_id,rule_lineage FROM automation_events
      WHERE card_id=${activeCard} AND event_type='card.status_entered' ORDER BY event_id DESC LIMIT 1`;
    expect(activeEvent).toMatchObject({
      hop: 4,
      root_event_id: "root-auto",
      rule_lineage: [{ ruleId: "origin", subjectKey: "origin-card", generation: 1 }],
    });
    const activeCreated = await cards.createCard({
      actorKind: "agent",
      actorSessionId: "auto-session",
      folderId: FOLDER,
      title: "활성 턴 생성",
      request: "요청",
      assignee: null,
    });
    const [activeCreatedCard] = await h.sql<{ automation_context: Record<string, unknown> }[]>`
      SELECT automation_context FROM cards WHERE id=${activeCreated.operation.target_id}`;
    expect(activeCreatedCard!.automation_context).toMatchObject({
      rootEventId: "root-auto",
      hop: 4,
      ruleLineage: [{ ruleId: "origin", subjectKey: "origin-card", generation: 1 }],
    });
    await makeEngine().tick();
    const activeRuns = await h.sql<{ state: string; suppress_reason: string | null }[]>`
      SELECT state,suppress_reason FROM automation_runs WHERE card_id=${activeCard}`;
    expect(activeRuns).toHaveLength(1);
    expect(activeRuns[0]).toMatchObject({ state: "suppressed", suppress_reason: "hop_limit" });
    expect(await escalationChildren(activeCard)).toHaveLength(0);

    await h.sql`UPDATE steering_active_turns SET active=FALSE WHERE session_id='auto-session'`;
    await h.sql`UPDATE cards SET assignee_session_id=NULL, assignee_kind=NULL WHERE id=${activeCard}`;
    const endedCard = await createSystemCard(FOLDER, "종료 턴 카드");
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='auto-session',
      automation_context=${h.sql.json(staleContext)} WHERE id=${endedCard}`;
    await cards.setCardStatus({
      actorKind: "agent",
      actorSessionId: "auto-session",
      cardId: endedCard,
      status: "review",
    });
    const [endedEvent] = await h.sql<{ hop: number; root_event_id: string; rule_lineage: unknown[] }[]>`
      SELECT hop,root_event_id,rule_lineage FROM automation_events
      WHERE card_id=${endedCard} AND event_type='card.status_entered' ORDER BY event_id DESC LIMIT 1`;
    expect(endedEvent).toMatchObject({ hop: 0, rule_lineage: [] });
    expect(endedEvent!.root_event_id).not.toBe("root-auto");
    expect(endedEvent!.root_event_id).not.toBe("stale");
    const endedCreated = await cards.createCard({
      actorKind: "agent",
      actorSessionId: "auto-session",
      folderId: FOLDER,
      title: "종료 턴 생성",
      request: "요청",
      assignee: null,
    });
    const [endedCreatedCard] = await h.sql<{ automation_context: unknown }[]>`
      SELECT automation_context FROM cards WHERE id=${endedCreated.operation.target_id}`;
    expect(endedCreatedCard!.automation_context).toBeNull();
    await makeEngine().tick();
    expect(await escalationChildren(endedCard)).toHaveLength(1);
    const endedRuns = await h.sql<{ state: string; hop: number }[]>`
      SELECT state,hop FROM automation_runs WHERE card_id=${endedCard}`;
    expect(endedRuns).toEqual([{ state: "completed", hop: 1 }]);

    await h.sql`UPDATE steering_active_turns SET active=TRUE, delivery_ids=ARRAY[]::text[] WHERE session_id='auto-session'`;
    await h.sql`UPDATE cards SET assignee_session_id=NULL, assignee_kind=NULL WHERE id=${endedCard}`;
    const ordinaryCard = await createSystemCard(FOLDER, "일반 턴 카드");
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='auto-session',
      automation_context=${h.sql.json(staleContext)} WHERE id=${ordinaryCard}`;
    await cards.setCardStatus({
      actorKind: "agent",
      actorSessionId: "auto-session",
      cardId: ordinaryCard,
      status: "review",
    });
    const [ordinaryEvent] = await h.sql<{ hop: number; root_event_id: string; rule_lineage: unknown[] }[]>`
      SELECT hop,root_event_id,rule_lineage FROM automation_events
      WHERE card_id=${ordinaryCard} AND event_type='card.status_entered' ORDER BY event_id DESC LIMIT 1`;
    expect(ordinaryEvent).toMatchObject({ hop: 0, rule_lineage: [] });
    expect(ordinaryEvent!.root_event_id).not.toBe("root-auto");
    expect(ordinaryEvent!.root_event_id).not.toBe("stale");
    const ordinaryCreated = await cards.createCard({
      actorKind: "agent",
      actorSessionId: "auto-session",
      folderId: FOLDER,
      title: "일반 턴 생성",
      request: "요청",
      assignee: null,
    });
    const [ordinaryCreatedCard] = await h.sql<{ automation_context: unknown }[]>`
      SELECT automation_context FROM cards WHERE id=${ordinaryCreated.operation.target_id}`;
    expect(ordinaryCreatedCard!.automation_context).toBeNull();
  });

  it("counts consecutive fails for distinct reviewer cards when card_heads has no row", async () => {
    await seedFolder();
    await insertSessions(["worker-session", "reviewer-session"]);
    const sourceId = await createSystemCard(FOLDER, "헤드 미등록 원본");
    await h.sql`UPDATE cards SET status='review', assignee_kind='session', assignee_session_id='worker-session',
      version=version+1 WHERE id=${sourceId}`;

    const firstReview = await createLinkedReviewCard(sourceId, "헤드 없음 검수 1");
    await closeReviewCard(firstReview, "fail");
    const secondReview = await createLinkedReviewCard(sourceId, "헤드 없음 검수 2");
    await closeReviewCard(secondReview, "fail");

    const verdicts = await listReviewVerdicts(h.sql as unknown as Sql, sourceId, "");
    expect(verdicts).toHaveLength(2);
    expect(verdicts.map((row) => row.reviewer_card_id).sort()).toEqual([firstReview, secondReview].sort());
    const [event] = await h.sql<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM automation_events
      WHERE card_id=${sourceId} AND event_type='card.review_rejected' ORDER BY event_id DESC LIMIT 1`;
    expect(event!.payload).toMatchObject({
      verdict: "fail",
      unitKey: "",
      headSha: "",
      headShaMatchesCardHead: null,
      consecutiveFailsSincePass: 2,
      reviewerCardId: secondReview,
    });
  });

  it("preserves card automation context when a non-persistent session changes status", async () => {
    await seedFolder();
    await insertSessions(["ephemeral-session"]);
    const lineage = [{ ruleId: "origin", subjectKey: "origin-card", generation: 1 }];
    const cardContext = { rootEventId: "root-lineage", hop: 1, terminalReached: false, ruleLineage: lineage };
    const cardId = await createSystemCard(FOLDER, "비영속 세션 카드");
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='ephemeral-session',
      automation_context=${h.sql.json(cardContext)} WHERE id=${cardId}`;
    await cards.setCardStatus({
      actorKind: "agent",
      actorSessionId: "ephemeral-session",
      cardId,
      status: "review",
    });

    const [event] = await h.sql<{ hop: number; root_event_id: string; rule_lineage: unknown[] }[]>`
      SELECT hop,root_event_id,rule_lineage FROM automation_events
      WHERE card_id=${cardId} AND event_type='card.status_entered' ORDER BY event_id DESC LIMIT 1`;
    expect(event).toMatchObject({ hop: 1, root_event_id: "root-lineage", rule_lineage: lineage });
  });
});
