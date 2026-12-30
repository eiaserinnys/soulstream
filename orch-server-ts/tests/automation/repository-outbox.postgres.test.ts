import { test, expect } from "vitest";
import { openIsolatedPostgres } from "../isolated_postgres_harness.js";
import {
  emitAutomationEventTx,
  readSettings,
  updateSettings,
  buildThreeFailures,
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
  } finally {
    await cleanup();
  }
});
