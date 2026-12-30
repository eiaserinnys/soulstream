import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "../page/page_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../../src/cards/card_control_plane_service.js";
import type { CardDispatcherOptions } from "../../src/cards/card_dispatcher.js";
import { blockAssigneeError } from "../../src/cards/card_assignee_error.js";
import { resumeInterruptedCards } from "../../src/cards/card_interruption_recovery.js";
import { appendCardEventTx } from "../card-work-postgres-fixture.js";
import * as repo from "../../src/automation/repository.js";
import { buildThreeFailures } from "../../src/automation/presets.js";
import { emitAutomationEventTx } from "../../src/automation/outbox.js";
import { updateSettings } from "../../src/automation/settings.js";
import { classifyWorkFailure } from "../../src/automation/work_failure.js";
import { AutomationEngine } from "../../src/automation/engine.js";
import type { Sql } from "../../src/automation/types.js";

const FOLDER = "folder-1";
const TRIAGE = "triage-agent";

describe("automation engine and card wiring", () => {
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
      card_links, folder_operations, cards, sessions, folders CASCADE`;
    await h.sql`DELETE FROM system_settings WHERE setting_key='automation'`;
    ruleSeq = 0;
    revisionSeq = 0;
  });

  function makeEngine(sqlArg: unknown = h.sql, service: unknown = cards): AutomationEngine {
    return new AutomationEngine({
      sql: sqlArg as Sql,
      cards: async () => service as unknown as CardControlPlaneService,
      warn: () => {},
    });
  }

  async function seedFolder(settings: Record<string, unknown> = { automationBindings: { triage: TRIAGE } }) {
    await h.sql`INSERT INTO folders(id,name,settings) VALUES(${FOLDER},${FOLDER},${h.sql.json(settings as never)})`;
  }

  async function createFolderRule(folderId = FOLDER) {
    ruleSeq += 1;
    revisionSeq += 1;
    const ruleId = `rule-${ruleSeq}`;
    const revisionId = `revision-${revisionSeq}`;
    await repo.createRule(h.sql, {
      ruleId,
      name: ruleId,
      scopeKind: "folder",
      scopeTargetId: folderId,
      ownerKind: "system",
    });
    await repo.createRevision(h.sql, {
      ruleId,
      revisionId,
      revisionNo: 1,
      status: "approved",
      authoredByKind: "system",
      definition: buildThreeFailures(),
    });
    await repo.updateRule(h.sql, ruleId, 1, { activeRevisionId: revisionId, enabled: true });
    return { ruleId, revisionId };
  }

  async function createSourceCard(folderId = FOLDER, title = "원인 카드"): Promise<string> {
    const result = await cards.createCard({
      actorKind: "system",
      actorSessionId: null,
      folderId,
      title,
      request: "원인 카드 요청",
    });
    return result.operation.target_id;
  }

  async function recordWorkFailure(
    cardId: string,
    sessionId: string,
    terminationEventId: number,
    opts: { reason?: string; detail?: string; status?: string } = {},
  ) {
    const reason = opts.reason ?? "error_aborted";
    const detail = opts.detail ?? "작업 실패";
    const status = opts.status ?? "error";
    await h.sql`INSERT INTO sessions(session_id,node_id,status,termination_reason,termination_detail,termination_event_id)
      VALUES(${sessionId},'node',${status},${reason},${detail},${terminationEventId})`;
    const [session] = await h.sql`SELECT * FROM sessions WHERE session_id=${sessionId}`;
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id=${sessionId},
      blocked_kind=NULL, blocked_detail=NULL, version=version+1 WHERE id=${cardId}`;
    const workFailure = classifyWorkFailure(session as Record<string, unknown>);
    const card = (await cards.getCard(cardId))!.card;
    await cards.setCardStatus({
      actorKind: "system",
      actorSessionId: null,
      cardId,
      status: "blocked",
      blockedKind: "no_report",
      blockedDetail: "담당 오류",
      expectedVersion: card.version,
      workFailure,
    });
    return workFailure;
  }

  async function escalationChildren(cardId: string) {
    return h.sql<
      {
        id: string;
        folder_id: string;
        title: string;
        request: string;
        assignee_kind: string | null;
        assignee_agent_id: string | null;
        created_by_user_id: string | null;
        automation_context: Record<string, unknown> | null;
      }[]
    >`SELECT c.* FROM cards c
      WHERE c.id IN (SELECT l.from_card_id FROM card_links l WHERE l.to_card_id=${cardId} AND l.link_type='escalation')
      ORDER BY c.created_at`;
  }

  async function ruleRuns(ruleId: string) {
    return h.sql<
      {
        run_id: string;
        revision_id: string;
        state: string;
        suppress_reason: string | null;
        error: string | null;
        result_ref: Record<string, unknown> | null;
        input_snapshot: Record<string, unknown>;
      }[]
    >`SELECT * FROM automation_runs WHERE rule_id=${ruleId} ORDER BY created_at,run_id`;
  }

  async function ruleRow(ruleId: string) {
    const [row] = await h.sql`SELECT * FROM automation_rules WHERE rule_id=${ruleId}`;
    return row;
  }

  async function stateRow(ruleId: string, triggerId = "failures", subjectKey: string) {
    const [row] = await h.sql`SELECT * FROM automation_state WHERE rule_id=${ruleId} AND trigger_id=${triggerId} AND subject_key=${subjectKey}`;
    return row;
  }

  async function queuedRun(input: {
    runId: string;
    ruleId: string;
    revisionId: string;
    dedupeKey: string;
    sourceCardId: string;
    context: Record<string, unknown>;
    payload?: Record<string, unknown>;
    replayOfRunId?: string;
    state?: string;
  }) {
    await repo.createRun(h.sql, {
      runId: input.runId,
      ruleId: input.ruleId,
      revisionId: input.revisionId,
      triggerId: "failures",
      dedupeKey: input.dedupeKey,
      folderId: FOLDER,
      cardId: input.sourceCardId,
      subjectKind: "card",
      subjectId: input.sourceCardId,
      subjectKey: input.sourceCardId,
      generation: 1,
      state: (input.state ?? "queued") as "queued" | "completed",
      replayOfRunId: input.replayOfRunId,
      rootEventId: String(input.context.rootEventId),
      hop: Number(input.context.hop ?? 0),
      ruleLineage: input.context.ruleLineage as never,
      inputSnapshot: {
        context: input.context,
        event: {
          payload: input.payload ?? {},
          folderId: FOLDER,
          cardId: input.sourceCardId,
          subjectKind: "card",
          subjectId: input.sourceCardId,
        },
      },
    });
  }

  it("escalates after three distinct assignee failures and dedupes the same termination event", async () => {
    await seedFolder();
    const { ruleId, revisionId } = await createFolderRule();
    const sourceId = await createSourceCard();
    await recordWorkFailure(sourceId, "s1", 101);
    await recordWorkFailure(sourceId, "s2", 102);
    await recordWorkFailure(sourceId, "s3", 103, { detail: "D".repeat(500) });
    await makeEngine().tick();

    const children = await escalationChildren(sourceId);
    expect(children).toHaveLength(1);
    const child = children[0]!;
    expect(child.folder_id).toBe(FOLDER);
    expect(child.assignee_kind).toBe("agent");
    expect(child.assignee_agent_id).toBe(TRIAGE);
    expect(child.title).toContain("<untrusted_event_data>");
    expect(child.request).toContain("<untrusted_event_data>");
    expect(child.automation_context).toMatchObject({
      hop: 1,
      terminalReached: false,
      ruleLineage: [{ ruleId, subjectKey: sourceId, generation: 1 }],
    });
    const [source] = await h.sql`SELECT created_by_user_id FROM cards WHERE id=${sourceId}`;
    expect(child.created_by_user_id).toBe(source?.created_by_user_id);

    const links = await h.sql<
      { from_card_id: string; to_card_id: string; on_status: string; link_type: string }[]
    >`SELECT from_card_id,to_card_id,on_status,link_type FROM card_links WHERE from_card_id=${child.id} ORDER BY on_status`;
    expect(links).toEqual([
      { from_card_id: child.id, to_card_id: sourceId, on_status: "cancelled", link_type: "escalation" },
      { from_card_id: child.id, to_card_id: sourceId, on_status: "done", link_type: "escalation" },
    ]);

    const runs = await ruleRuns(ruleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      revision_id: revisionId,
      state: "completed",
      result_ref: { cardId: child.id },
    } as never);

    const workFailed = await h.sql<
      { payload: Record<string, unknown> }[]
    >`SELECT payload FROM automation_events WHERE card_id=${sourceId} AND event_type='card.work_failed' ORDER BY event_id`;
    expect(workFailed).toHaveLength(3);
    expect(workFailed[2]!.payload).toMatchObject({ terminationKey: "s3:103" });
    expect(String(workFailed[2]!.payload.termination_detail)).toHaveLength(200);
    expect(String(workFailed[2]!.payload.termination_detail)).toBe("D".repeat(200));
    const state = await stateRow(ruleId, "failures", sourceId);
    expect(state).toMatchObject({ generation: "1" });
    expect((state?.attempts as unknown[]).length).toBe(3);

    await h.sql`UPDATE cards SET status='running', version=version+1 WHERE id=${sourceId}`;
    const [session3] = await h.sql`SELECT * FROM sessions WHERE session_id='s3'`;
    const duplicate = classifyWorkFailure(session3 as Record<string, unknown>);
    const current = (await cards.getCard(sourceId))!.card;
    await cards.setCardStatus({
      actorKind: "system",
      actorSessionId: null,
      cardId: sourceId,
      status: "blocked",
      blockedKind: "no_report",
      blockedDetail: "중복",
      expectedVersion: current.version,
      workFailure: duplicate,
    });
    expect(
      await h.sql`SELECT 1 FROM automation_events WHERE card_id=${sourceId} AND event_type='card.work_failed'`,
    ).toHaveLength(3);

    await recordWorkFailure(sourceId, "s4", 104);
    await makeEngine().tick();
    expect(await escalationChildren(sourceId)).toHaveLength(1);
    expect(await ruleRuns(ruleId)).toHaveLength(1);
    expect(((await stateRow(ruleId, "failures", sourceId))?.attempts as unknown[]).length).toBe(4);
  });

  it("excludes non-confirmed assignee failures from work_failed events", async () => {
    const base = {
      session_id: "x",
      status: "error",
      termination_reason: "error_aborted",
      termination_detail: "failed",
      termination_event_id: 11,
    };
    expect(classifyWorkFailure(base)).not.toBeNull();
    for (const session of [
      { ...base, termination_reason: "auth_required" },
      { ...base, termination_reason: "limit_hit" },
      { ...base, termination_reason: "killed" },
      { ...base, status: "interrupted" },
      { ...base, termination_event_id: 0 },
    ]) {
      expect(classifyWorkFailure(session)).toBeNull();
    }

    await seedFolder();
    const sourceId = await createSourceCard();
    await h.sql`INSERT INTO sessions(session_id,node_id,status,termination_reason,termination_detail,termination_event_id,metadata)
      VALUES('auth-s','node','error','auth_required','login',77,${h.sql.json({})})`;
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='auth-s', version=version+1 WHERE id=${sourceId}`;
    const authSession = (await h.sql`SELECT * FROM sessions WHERE session_id='auth-s'`)[0] as Record<string, unknown>;
    const card = (await cards.getCard(sourceId))!.card;
    await blockAssigneeError(cards, card, authSession, () => {});
    expect((await cards.getCard(sourceId))!.card.status).toBe("blocked");
    expect(
      await h.sql`SELECT 1 FROM automation_events WHERE card_id=${sourceId} AND event_type='card.work_failed'`,
    ).toHaveLength(0);
  });

  it("does not emit work_failed for exhausted killed recovery or blocked attachment delivery", async () => {
    await seedFolder();
    const killedCardId = await createSourceCard();
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,termination_reason,termination_detail,termination_event_id,metadata)
      VALUES('killed-s','node','agent-x','interrupted','killed','shutdown',88,${h.sql.json({})})`;
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='killed-s', version=version+1 WHERE id=${killedCardId}`;
    const killedSession = (await h.sql`SELECT * FROM sessions WHERE session_id='killed-s'`)[0] as Record<string, unknown>;
    const repository = {
      recoveryCandidates: async () => [{ id: killedCardId, assignee_session_id: "killed-s" }],
      hasPendingExecution: async () => false,
      ownerSession: async () => killedSession,
      recoveryDeliveryState: async () => "exhausted",
      session: async () => null,
    } as unknown as CardDispatcherOptions["repository"];
    await resumeInterruptedCards({
      repository,
      cards: async () => cards,
      resolveTarget: () => ({ available: true } as never),
      sendMessage: async () => {},
      warn: () => {},
    });
    expect((await cards.getCard(killedCardId))!.card.status).toBe("blocked");
    expect(
      await h.sql`SELECT 1 FROM automation_events WHERE card_id=${killedCardId} AND event_type='card.work_failed'`,
    ).toHaveLength(0);

    const attachmentCardId = await createSourceCard(FOLDER, "첨부 카드");
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,termination_reason,termination_detail,termination_event_id,metadata)
      VALUES('attach-s','node','agent-x','error','error_aborted','Cannot call write after a stream was destroyed',99,${h.sql.json({})})`;
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='attach-s',
      attachments=${h.sql.json([{ kind: "path", name: "a.txt", path: "a.txt" }])}, version=version+1 WHERE id=${attachmentCardId}`;
    const attachSession = (await h.sql`SELECT * FROM sessions WHERE session_id='attach-s'`)[0] as Record<string, unknown>;
    const attachRepository = {
      recoveryCandidates: async () => [{ id: attachmentCardId, assignee_session_id: "attach-s" }],
      hasPendingExecution: async () => false,
      ownerSession: async () => attachSession,
      recoveryDeliveryState: async () => "missing",
      session: async () => ({ card_id: "different-card" }),
    } as unknown as CardDispatcherOptions["repository"];
    let sent = 0;
    await resumeInterruptedCards({
      repository: attachRepository,
      cards: async () => cards,
      resolveTarget: () => ({ available: true } as never),
      sendMessage: async () => {
        sent += 1;
      },
      warn: () => {},
    });
    expect(sent).toBe(0);
    const blocked = (await cards.getCard(attachmentCardId))!.card;
    expect(blocked.status).toBe("blocked");
    expect(String(blocked.blocked_detail)).toContain("카드 첨부 파일을 보낼 수 없어");
    expect(
      await h.sql`SELECT 1 FROM automation_events WHERE card_id=${attachmentCardId} AND event_type='card.work_failed'`,
    ).toHaveLength(0);
  });

  it.each(["review", "done", "cancelled", "reopen", "manual_reset"])(
    "resets generation after %s and fires again on three new failures",
    async (resetKind) => {
      await seedFolder();
      const { ruleId } = await createFolderRule();
      const sourceId = await createSourceCard();
      await recordWorkFailure(sourceId, "a1", 111);
      await recordWorkFailure(sourceId, "a2", 112);
      await recordWorkFailure(sourceId, "a3", 113);
      await makeEngine().tick();
      expect(await escalationChildren(sourceId)).toHaveLength(1);
      expect(await stateRow(ruleId, "failures", sourceId)).toMatchObject({ generation: "1" });

      if (resetKind === "manual_reset") {
        await emitAutomationEventTx(h.sql as unknown as Sql, {
          sourceDedupeKey: `manual:${sourceId}`,
          eventType: "card.manual_reset",
          subjectKind: "card",
          subjectId: sourceId,
          folderId: FOLDER,
          cardId: sourceId,
          actorKind: "system",
        });
      } else if (resetKind === "reopen") {
        await h.sql`UPDATE cards SET status='done', version=version+1 WHERE id=${sourceId}`;
        const card = (await cards.getCard(sourceId))!.card;
        await cards.setCardStatus({
          actorKind: "system",
          actorSessionId: null,
          cardId: sourceId,
          status: "todo",
          expectedVersion: card.version,
        });
      } else {
        await h.sql`UPDATE cards SET status='running', blocked_kind=NULL, blocked_detail=NULL, version=version+1 WHERE id=${sourceId}`;
        const card = (await cards.getCard(sourceId))!.card;
        await cards.setCardStatus({
          actorKind: "system",
          actorSessionId: null,
          cardId: sourceId,
          status: resetKind as "review" | "done" | "cancelled",
          expectedVersion: card.version,
        });
      }
      await makeEngine().tick();
      const resetState = await stateRow(ruleId, "failures", sourceId);
      expect(resetState).toMatchObject({ generation: "2" });
      expect(resetState?.attempts).toEqual([]);

      await recordWorkFailure(sourceId, "b1", 121);
      await recordWorkFailure(sourceId, "b2", 122);
      await recordWorkFailure(sourceId, "b3", 123);
      await makeEngine().tick();
      expect(await escalationChildren(sourceId)).toHaveLength(2);
      expect(await ruleRuns(ruleId)).toHaveLength(2);
    },
  );

  it("expires failures older than thirty days from the sliding window", async () => {
    await seedFolder();
    const { ruleId } = await createFolderRule();
    const sourceId = await createSourceCard();
    await recordWorkFailure(sourceId, "old1", 131);
    await recordWorkFailure(sourceId, "old2", 132);
    await h.sql`UPDATE automation_events SET occurred_at = now() - interval '31 days'
      WHERE card_id=${sourceId} AND event_type='card.work_failed'`;
    await recordWorkFailure(sourceId, "cur1", 133);
    await makeEngine().tick();
    expect(await escalationChildren(sourceId)).toHaveLength(0);
    const state = await stateRow(ruleId, "failures", sourceId);
    expect((state?.attempts as unknown[]).length).toBe(1);

    await recordWorkFailure(sourceId, "cur2", 134);
    await makeEngine().tick();
    expect(await escalationChildren(sourceId)).toHaveLength(0);
    await recordWorkFailure(sourceId, "cur3", 135);
    await makeEngine().tick();
    expect(await escalationChildren(sourceId)).toHaveLength(1);
  });

  it("does not emit automation events when the transaction rolls back", async () => {
    await expect(
      h.sql.begin(async (tx) => {
        await emitAutomationEventTx(tx as unknown as Sql, {
          sourceDedupeKey: "rollback-key",
          eventType: "card.completed",
          subjectKind: "card",
          subjectId: "c",
          actorKind: "system",
        });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await h.sql`SELECT 1 FROM automation_events`).toHaveLength(0);
  });

  it("does not recurse on an escalation child and executes concurrent ticks once", async () => {
    await seedFolder();
    const { ruleId } = await createFolderRule();
    const sourceId = await createSourceCard();
    await recordWorkFailure(sourceId, "d1", 141);
    await recordWorkFailure(sourceId, "d2", 142);
    await recordWorkFailure(sourceId, "d3", 143);
    await makeEngine().tick();
    const children = await escalationChildren(sourceId);
    expect(children).toHaveLength(1);
    const childId = children[0]!.id;
    await recordWorkFailure(childId, "e1", 151);
    await recordWorkFailure(childId, "e2", 152);
    await recordWorkFailure(childId, "e3", 153);
    await makeEngine().tick();
    expect(await escalationChildren(childId)).toHaveLength(0);
    expect(await ruleRuns(ruleId)).toHaveLength(1);

    const source2 = await createSourceCard(FOLDER, "동시 카드");
    await recordWorkFailure(source2, "f1", 161);
    await recordWorkFailure(source2, "f2", 162);
    await recordWorkFailure(source2, "f3", 163);
    await Promise.all([makeEngine(h.sql).tick(), makeEngine(h.peerSql).tick()]);
    expect(await escalationChildren(source2)).toHaveLength(1);
    expect(await h.sql`SELECT 1 FROM automation_runs WHERE card_id=${source2}`).toHaveLength(1);
  });

  it("suppresses on kill switch, hop limit, and executes queued replays", async () => {
    await seedFolder();
    const { ruleId } = await createFolderRule();
    const sourceId = await createSourceCard();
    await updateSettings(
      h.sql as unknown as Sql,
      0,
      { killSwitch: { global: true, folders: [] }, maxHop: 3, globalMaxPerDay: 100 },
      "tester",
    );
    await recordWorkFailure(sourceId, "k1", 171);
    await recordWorkFailure(sourceId, "k2", 172);
    await recordWorkFailure(sourceId, "k3", 173);
    await makeEngine().tick();
    const suppressed = (await ruleRuns(ruleId)).filter((r) => r.state === "suppressed");
    expect(suppressed).toHaveLength(1);
    expect(suppressed[0]).toMatchObject({ suppress_reason: "kill_switch" });
    expect(
      await h.sql`SELECT 1 FROM automation_events WHERE card_id=${sourceId} AND event_type='automation.run_suppressed'`,
    ).not.toHaveLength(0);
    expect(await escalationChildren(sourceId)).toHaveLength(0);

    await h.sql`DELETE FROM automation_runs`;
    await h.sql`DELETE FROM automation_events`;
    await h.sql`DELETE FROM automation_state`;
    await h.sql`DELETE FROM system_settings WHERE setting_key='automation'`;
    await h.sql`UPDATE cards SET automation_context=${h.sql.json({
      rootEventId: "root-hop",
      hop: 3,
      terminalReached: false,
      ruleLineage: [],
    })} WHERE id=${sourceId}`;
    await recordWorkFailure(sourceId, "h1", 181);
    await recordWorkFailure(sourceId, "h2", 182);
    await recordWorkFailure(sourceId, "h3", 183);
    await makeEngine().tick();
    const hopRuns = await ruleRuns(ruleId);
    expect(hopRuns).toHaveLength(1);
    expect(hopRuns[0]).toMatchObject({ state: "suppressed", suppress_reason: "hop_limit" });
    expect(await escalationChildren(sourceId)).toHaveLength(0);

    await h.sql`DELETE FROM automation_runs`;
    await h.sql`DELETE FROM automation_events`;
    await h.sql`DELETE FROM automation_state`;
    await h.sql`UPDATE cards SET automation_context=NULL WHERE id=${sourceId}`;
    const source2 = await createSourceCard(FOLDER, "재실행 카드");
    const context = {
      rootEventId: "root-replay",
      hop: 1,
      terminalReached: false,
      ruleLineage: [{ ruleId, subjectKey: source2, generation: 1 }],
    };
    await queuedRun({
      runId: "base-run",
      ruleId,
      revisionId: "revision-1",
      dedupeKey: "base",
      sourceCardId: source2,
      context: { rootEventId: "root-replay", hop: 0, terminalReached: false, ruleLineage: [] },
      state: "completed",
    });
    await queuedRun({
      runId: "replay-run",
      ruleId,
      revisionId: "revision-1",
      dedupeKey: "replay",
      sourceCardId: source2,
      context,
      payload: { termination_reason: "error_aborted", termination_detail: "replay detail", terminationKey: "prev:1" },
      replayOfRunId: "base-run",
    });
    await makeEngine().tick();
    const replay = (await ruleRuns(ruleId)).find((r) => r.run_id === "replay-run");
    expect(replay).toMatchObject({ state: "completed" });
    const replayChildren = await escalationChildren(source2);
    expect(replayChildren).toHaveLength(1);
    expect(replay?.result_ref).toEqual({ cardId: replayChildren[0]!.id });
  });

  it("marks setup_required for missing bindings and trips after five execution failures", async () => {
    await seedFolder({});
    const missingRule = await createFolderRule();
    const sourceId = await createSourceCard();
    await recordWorkFailure(sourceId, "m1", 191);
    await recordWorkFailure(sourceId, "m2", 192);
    await recordWorkFailure(sourceId, "m3", 193);
    await makeEngine().tick();
    expect(await ruleRow(missingRule.ruleId)).toMatchObject({
      health_state: "setup_required",
      consecutive_failures: 0,
    });
    const setupRuns = await ruleRuns(missingRule.ruleId);
    expect(setupRuns).toHaveLength(1);
    expect(setupRuns[0]).toMatchObject({ state: "suppressed", suppress_reason: "setup_required" });
    expect(await escalationChildren(sourceId)).toHaveLength(0);

    await h.sql`DELETE FROM automation_runs`;
    await h.sql`DELETE FROM automation_events`;
    await h.sql`DELETE FROM automation_state`;
    await h.sql`DELETE FROM automation_rules`;
    await h.sql`UPDATE folders SET settings=${h.sql.json({ automationBindings: { triage: TRIAGE } })} WHERE id=${FOLDER}`;
    const failingRule = await createFolderRule();
    const failingSource = await createSourceCard();
    for (let index = 1; index <= 5; index += 1) {
      await queuedRun({
        runId: `fail-${index}`,
        ruleId: failingRule.ruleId,
        revisionId: failingRule.revisionId,
        dedupeKey: `fail-${index}`,
        sourceCardId: failingSource,
        context: { rootEventId: "root-fail", hop: 1, terminalReached: false, ruleLineage: [] },
        payload: { termination_reason: "error_aborted", termination_detail: "x", terminationKey: `k:${index}` },
      });
    }
    const failingService = {
      createAutomationLinkedCard: async () => {
        throw new Error("E".repeat(5000));
      },
    };
    await makeEngine(h.sql, failingService).tick();
    const failedRuns = await ruleRuns(failingRule.ruleId);
    expect(failedRuns).toHaveLength(5);
    for (const run of failedRuns) {
      expect(run.state).toBe("failed");
      expect(run.error).toBe("E".repeat(2000));
    }
    const tripped = await ruleRow(failingRule.ruleId);
    expect(tripped).toMatchObject({
      health_state: "tripped",
      consecutive_failures: 5,
      last_error: "E".repeat(2000),
    });
    expect(tripped?.tripped_at).not.toBeNull();
  });
});
