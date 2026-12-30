import { automationSettingsSchema } from "../../src/automation/types.js";
import { test, expect } from "vitest";
import { openIsolatedPostgres } from "../isolated_postgres_harness.js";
import {
  emitAutomationEventTx,
  readSettings,
  updateSettings,
  buildThreeFailures,
} from "../../src/automation/wiring.js";
import {
  upsertCardHead,
  getCardHead,
  listCardHeads,
  recordReviewVerdict,
  listReviewVerdicts,
  countConsecutiveReviewFailsSincePass,
  resolveSessionTurnAutomationContext,
} from "../../src/automation/wiring.js";
import * as repo from "../../src/automation/repository.js";
test("transactional automation", async () => {
  const { sql, cleanup } = await openIsolatedPostgres({ max: 2 });
  try {
    const rule = { ruleId: "r", name: "test", scopeKind: "system", ownerKind: "system" } as const;
    await repo.createRule(sql, rule);
    await expect(sql`update automation_rules set scope_kind='folder'`).rejects.toMatchObject({
      code: "23514",
    });
    const rev = {
      ruleId: "r",
      revisionId: "v",
      revisionNo: 1,
      definition: buildThreeFailures(),
      status: "approved",
      authoredByKind: "system",
    } as const;
    await repo.createRevision(sql, rev);
    await expect(repo.createRevision(sql, { ...rev, revisionId: "w" })).rejects.toMatchObject({
      code: "23505",
    });
    await repo.updateRule(sql, "r", 1, { activeRevisionId: "v" });
    await expect(repo.updateRule(sql, "r", 1, { enabled: true })).rejects.toThrow(/version/);
    const trippedAt = new Date();
    const tripped = await repo.updateRule(sql, "r", 2, {
      healthState: "tripped",
      consecutiveFailures: 3,
      lastError: "failed",
      trippedAt,
    });
    expect(tripped).toMatchObject({
      health_state: "tripped",
      consecutive_failures: 3,
      last_error: "failed",
      tripped_at: trippedAt,
    });
    const kept = await repo.updateRule(sql, "r", tripped.version, { enabled: false });
    expect(kept).toMatchObject({ last_error: "failed", tripped_at: trippedAt });
    const reset = await repo.updateRule(sql, "r", kept.version, {
      healthState: "healthy",
      consecutiveFailures: 0,
      lastError: null,
      trippedAt: null,
    });
    expect(reset).toMatchObject({
      health_state: "healthy",
      consecutive_failures: 0,
      last_error: null,
      tripped_at: null,
    });
    const event = {
      sourceDedupeKey: "k",
      eventType: "card.completed",
      subjectKind: "card",
      subjectId: "c",
      actorKind: "system",
    } as const;
    await expect(
      sql.begin(async (tx) => {
        await emitAutomationEventTx(tx, event);
        throw Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await sql`select * from automation_events`).toHaveLength(0);
    await emitAutomationEventTx(sql, event);
    await emitAutomationEventTx(sql, event);
    await sql.begin(async (tx) => {
      expect(await repo.lockEvents(tx, 1)).toHaveLength(1);
      expect(await sql.begin((other) => repo.lockEvents(other, 1))).toHaveLength(0);
    });
    const run = {
      ruleId: "r",
      revisionId: "v",
      triggerId: "t",
      dedupeKey: "k",
      subjectKind: "card",
      subjectId: "c",
      subjectKey: "c",
      rootEventId: "e",
      state: "queued",
    } as const;
    await repo.createRun(sql, { ...run, runId: "a" });
    await expect(repo.createRun(sql, { ...run, runId: "b" })).rejects.toMatchObject({ code: "23505" });
    const settings = { killSwitch: { global: true, folders: [] }, maxHop: 3, globalMaxPerDay: 10 };
    await updateSettings(sql, 0, settings, "tester");
    expect(await readSettings(sql)).toMatchObject({ version: 1, value: settings });
    await expect(updateSettings(sql, 0, settings, "tester")).rejects.toThrow(/version/);
    const killSwitch = {
      ...settings.killSwitch,
      folderEntries: {
        sample: { stopped: true, updatedBy: "tester", updatedAt: new Date().toISOString(), reason: "pause" },
      },
    };
    await updateSettings(sql, 1, { ...settings, killSwitch }, "tester");
    expect(await readSettings(sql)).toMatchObject({ version: 2, value: { killSwitch } });
  } finally {
    await cleanup();
  }
});
test("card heads and review verdicts stay isolated per card unit", async () => {
  const { sql, cleanup } = await openIsolatedPostgres({ max: 2 });
  try {
    await sql`INSERT INTO folders(id,name) VALUES('f1','F')`;
    await sql`INSERT INTO sessions(session_id,node_id) VALUES('sess-1','node-1')`;
    await sql`INSERT INTO cards(id,folder_id,position_key,title) VALUES
      ('card-1','f1','a','Card 1'),('card-2','f1','b','Card 2'),('card-3','f1','c','Card 3')`;

    await upsertCardHead(sql, { cardId: "card-1", headSha: "head-base" });
    await upsertCardHead(sql, { cardId: "card-1", unitKey: " u1 ", headSha: "head-u1" });
    await upsertCardHead(sql, { cardId: "card-2", unitKey: "u1", headSha: "head-c2" });
    expect((await getCardHead(sql, "card-1"))?.head_sha).toBe("head-base");
    expect((await getCardHead(sql, "card-1", "u1"))?.head_sha).toBe("head-u1");
    expect((await getCardHead(sql, "card-1", "other"))).toBeNull();
    expect((await listCardHeads(sql, "card-1")).map((row) => row.unit_key)).toEqual(["", "u1"]);

    const updated = await upsertCardHead(sql, {
      cardId: "card-1",
      unitKey: "u1",
      headSha: "head-u1-next",
      pushedSha: "pushed-u1",
      worktreeId: "wt-1",
    });
    expect(updated).toMatchObject({
      card_id: "card-1",
      unit_key: "u1",
      head_sha: "head-u1-next",
      pushed_sha: "pushed-u1",
      worktree_id: "wt-1",
    });
    expect((await listCardHeads(sql, "card-1")).map((row) => row.head_sha)).toEqual(["head-base", "head-u1-next"]);
    expect((await getCardHead(sql, "card-2", "u1"))?.head_sha).toBe("head-c2");

    const t = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
    await recordReviewVerdict(sql, {
      cardId: "card-1", unitKey: "u1", headSha: "h-1", verdict: "fail", recordedAt: t(1),
    });
    await recordReviewVerdict(sql, {
      cardId: "card-1", unitKey: "u1", headSha: "h-2", verdict: "fail", recordedAt: t(2),
    });
    expect(await countConsecutiveReviewFailsSincePass(sql, "card-1", "u1")).toBe(2);
    const passed = await recordReviewVerdict(sql, {
      cardId: "card-1", unitKey: "u1", headSha: "h-3", verdict: "pass", recordedAt: t(3),
    });
    expect(await countConsecutiveReviewFailsSincePass(sql, "card-1", "u1")).toBe(0);
    await recordReviewVerdict(sql, {
      cardId: "card-1", unitKey: "u1", headSha: "h-4", verdict: "fail", recordedAt: t(4),
      reviewerCardId: "card-3", backend: "fable",
    });
    expect(await countConsecutiveReviewFailsSincePass(sql, "card-1", "u1")).toBe(1);
    expect(await countConsecutiveReviewFailsSincePass(sql, "card-1", "u1", t(3))).toBe(1);
    expect(await countConsecutiveReviewFailsSincePass(sql, "card-1", "u1", t(5))).toBe(0);

    await recordReviewVerdict(sql, {
      cardId: "card-1", unitKey: "u2", headSha: "h-1", verdict: "pass", recordedAt: t(2),
    });
    await recordReviewVerdict(sql, {
      cardId: "card-2", unitKey: "u1", headSha: "h-1", verdict: "fail", recordedAt: t(2),
    });
    expect(await countConsecutiveReviewFailsSincePass(sql, "card-1", "u1")).toBe(1);
    expect(await countConsecutiveReviewFailsSincePass(sql, "card-1", "u2")).toBe(0);
    expect(await countConsecutiveReviewFailsSincePass(sql, "card-2", "u1")).toBe(1);
    expect((await listReviewVerdicts(sql, "card-1", "u1")).map((row) => row.head_sha))
      .toEqual(["h-4", "h-3", "h-2", "h-1"]);

    const repeated = await recordReviewVerdict(sql, {
      cardId: "card-1", unitKey: "u1", headSha: "h-3", verdict: "pass", recordedAt: t(3),
      reviewerSessionId: "sess-1", reviewerCardId: null, backend: "opus",
    });
    expect(repeated.verdict_id).toBe(passed.verdict_id);
    expect((await listReviewVerdicts(sql, "card-1", "u1"))).toHaveLength(4);
  } finally {
    await cleanup();
  }
});

test("session turn automation context resolves only for the active matching registration", async () => {
  const { sql, cleanup } = await openIsolatedPostgres({ max: 2 });
  try {
    await sql`INSERT INTO sessions(session_id,node_id,execution_registration_id)
      VALUES('sess-1','node-1','reg-1')`;
    await repo.createRule(sql, { ruleId: "r-ctx", name: "ctx", scopeKind: "system", ownerKind: "system" });
    await repo.createRevision(sql, {
      ruleId: "r-ctx",
      revisionId: "rev-ctx",
      revisionNo: 1,
      status: "approved",
      authoredByKind: "system",
      definition: buildThreeFailures(),
    });
    const runBase = {
      ruleId: "r-ctx",
      revisionId: "rev-ctx",
      triggerId: "t",
      subjectKind: "card",
      subjectId: "card-1",
      subjectKey: "card-1",
      state: "completed",
    } as const;
    await repo.createRun(sql, {
      ...runBase,
      runId: "run-low",
      dedupeKey: "k-low",
      rootEventId: "root-low",
      hop: 1,
      inputSnapshot: {
        context: { rootEventId: "root-low", hop: 1, terminalReached: false, ruleLineage: [] },
      },
    });
    await repo.createRun(sql, {
      ...runBase,
      runId: "run-high",
      dedupeKey: "k-high",
      rootEventId: "root-high",
      hop: 3,
      inputSnapshot: {},
      ruleLineage: [{ ruleId: "r-ctx", subjectKey: "card-1", generation: 2 }],
    });
    await repo.createRun(sql, {
      ...runBase,
      runId: "run-other-delivery",
      dedupeKey: "k-other",
      rootEventId: "root-other",
      hop: 5,
      inputSnapshot: {},
    });
    await sql`UPDATE automation_runs SET result_ref=${sql.json({ deliveryId: "delivery-1" })} WHERE run_id='run-low'`;
    await sql`UPDATE automation_runs SET result_ref=${sql.json({ deliveryId: "delivery-2" })} WHERE run_id='run-high'`;
    await sql`UPDATE automation_runs SET result_ref=${sql.json({ deliveryId: "delivery-3" })} WHERE run_id='run-other-delivery'`;

    await sql`INSERT INTO steering_active_turns(session_id,registration_id,turn_id,delivery_ids,active)
      VALUES('sess-1','reg-1','turn-1',ARRAY['delivery-1','delivery-2'],TRUE)`;
    expect(await resolveSessionTurnAutomationContext(sql, "sess-1")).toEqual({
      rootEventId: "root-high",
      hop: 3,
      terminalReached: false,
      ruleLineage: [{ ruleId: "r-ctx", subjectKey: "card-1", generation: 2 }],
    });
    expect(await resolveSessionTurnAutomationContext(sql, "sess-missing")).toBeNull();

    await sql`UPDATE steering_active_turns SET active=FALSE WHERE session_id='sess-1'`;
    expect(await resolveSessionTurnAutomationContext(sql, "sess-1")).toBeNull();

    await sql`UPDATE steering_active_turns SET active=TRUE, delivery_ids=ARRAY[]::text[] WHERE session_id='sess-1'`;
    expect(await resolveSessionTurnAutomationContext(sql, "sess-1")).toBeNull();

    await sql`UPDATE steering_active_turns SET delivery_ids=ARRAY['delivery-1','delivery-2'], registration_id='reg-2'
      WHERE session_id='sess-1'`;
    expect(await resolveSessionTurnAutomationContext(sql, "sess-1")).toBeNull();

    await sql`UPDATE steering_active_turns SET registration_id='reg-1' WHERE session_id='sess-1'`;
    await sql`UPDATE sessions SET execution_registration_id=NULL WHERE session_id='sess-1'`;
    expect(await resolveSessionTurnAutomationContext(sql, "sess-1")).toBeNull();
  } finally {
    await cleanup();
  }
});
test("folder entries require a boolean stop flag", () => {
  const settings = {
    killSwitch: { global: false, folders: [], folderEntries: { sample: { stopped: true } } },
    maxHop: 3,
    globalMaxPerDay: 10,
  };
  expect(automationSettingsSchema.parse(settings)).toEqual(settings);
  expect(
    automationSettingsSchema.safeParse({
      ...settings,
      killSwitch: { ...settings.killSwitch, folderEntries: { sample: { stopped: "yes" } } },
    }).success,
  ).toBe(false);
});
