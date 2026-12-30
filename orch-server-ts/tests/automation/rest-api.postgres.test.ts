import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerAutomationSettingsRoutes } from "../../src/automation/routes.js";
import { buildThreeFailures } from "../../src/automation/presets.js";
import type { SqlClient } from "../../src/control_plane/control_plane_types.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "../board_yjs_postgres_harness.js";

const base = "/api/settings/automation";
const adminEmail = "automation-admin@example.test";
const memberEmail = "automation-member@example.test";
const agentSession = "11111111-1111-4111-8111-111111111111";
const restrictedSession = "22222222-2222-4222-8222-222222222222";
const targetSession = "33333333-3333-4333-8333-333333333333";
const sameLineageSession = "44444444-4444-4444-8444-444444444444";
const otherSession = "55555555-5555-4555-8555-555555555555";

describe("automation settings REST API", () => {
  let database: FullSchemaPostgresHarness;
  let sql: SqlClient;
  let app: ReturnType<typeof Fastify>;
  let wakeCount = 0;

  const browser = { "x-test-email": adminEmail };
  const member = { "x-test-email": memberEmail };
  const agent = { "x-soulstream-agent-session-id": agentSession };
  const restricted = { "x-soulstream-agent-session-id": restrictedSession };

  beforeAll(async () => {
    database = await createFullSchemaPostgresHarness();
    sql = database.sql as unknown as SqlClient;
    await database.sql`
      INSERT INTO users (email, is_admin) VALUES (${adminEmail}, true), (${memberEmail}, false)
      ON CONFLICT (email) DO UPDATE SET is_admin = EXCLUDED.is_admin
    `;
    await database.sql`
      INSERT INTO folders (id, name) VALUES ('auto-folder-a', 'Automation A'), ('auto-folder-b', 'Automation B')
    `;
    await database.sql`
      INSERT INTO sessions (session_id, node_id, metadata) VALUES
        (${agentSession}, 'auto-node', '[]'),
        (${restrictedSession}, 'auto-node', '[]'),
        (${targetSession}, 'auto-node', '[]'),
        (${sameLineageSession}, 'auto-node', '[]'),
        (${otherSession}, 'auto-node', '[]')
    `;
    await database.sql`
      INSERT INTO agent_profiles (agent_id, name) VALUES ('triage-agent', 'Triage Agent')
    `;
    app = Fastify();
    registerAutomationSettingsRoutes(app, {
      resolveSql: async () => sql,
      currentEmail: request => {
        const email = request.headers["x-test-email"];
        return typeof email === "string" ? email : null;
      },
      isAdminEmail: email => email === adminEmail,
      agentActor: async request => {
        const session = request.headers["x-soulstream-agent-session-id"];
        if (typeof session !== "string") return null;
        return session === restrictedSession ? null : adminEmail;
      },
      onWake: () => {
        wakeCount += 1;
      },
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await database?.cleanup();
  });

  it("enforces admin authorization for browser and internal agent sessions", async () => {
    expect((await app.inject({ method: "GET", url: `${base}/catalog` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `${base}/catalog`, headers: member })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: `${base}/catalog`, headers: restricted })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: `${base}/catalog`, headers: browser })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `${base}/catalog`, headers: agent })).statusCode).toBe(200);
  });

  it("serves the catalog and runs the rule lifecycle with immutable revisions and audit entries", async () => {
    const adminRows = await database.sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${adminEmail}`;
    const adminId = adminRows[0]!.id;

    const catalog = await app.inject({ method: "GET", url: `${base}/catalog`, headers: browser });
    expect(catalog.statusCode).toBe(200);
    const catalogBody = catalog.json();
    expect(catalogBody).toMatchObject({
      schemaVersion: 1,
      roles: ["triage", "advisor"],
      presets: ["three-failures@1", "librarian@1"],
      capabilities: { shadowMode: false, requireApproval: false, folderMaxHop: false },
    });
    expect(catalogBody.events).toEqual(expect.arrayContaining([{ type: "card.work_failed", lineage: "inherit" }]));
    expect(catalogBody.facts).toEqual(expect.arrayContaining(["card.linkedAs", "card.folderId"]));
    expect(catalogBody.actions).toEqual(expect.arrayContaining([expect.objectContaining({ type: "create_linked_card" })]));

    const badPreset = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Bad preset", preset: { id: "three-failures@1", parameters: { threshold: 0 } } },
    });
    expect(badPreset.statusCode).toBe(422);
    expect(badPreset.json().errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: expect.stringContaining("preset.parameters.threshold") }),
    ]));

    const badDefinition = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: {
        name: "Bad definition",
        definition: {
          plane: "automation",
          trigger: { id: "submit", type: "event", event: "card.work_failed" },
          when: { fact: "card.linkedAs", op: "in", value: [null] },
          then: [{
            type: "create_linked_card",
            linkType: "escalation",
            returnOn: ["done"],
            assigneeBinding: "unknown",
            folder: "source",
          }],
          cooldownSeconds: 0,
          maxPerDay: 1,
        },
      },
    });
    expect(badDefinition.statusCode).toBe(422);
    expect(badDefinition.json().errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: expect.stringContaining("definition.then.0.assigneeBinding") }),
    ]));

    const createdResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: agent,
      payload: { name: "Three failures", preset: "three-failures@1" },
    });
    expect(createdResponse.statusCode).toBe(201);
    const rule = createdResponse.json().rule;
    expect(rule).toMatchObject({
      name: "Three failures",
      enabled: false,
      healthState: "healthy",
      consecutiveFailures: 0,
      lastError: null,
      trippedAt: null,
      lastFailedRun: null,
      version: 1,
      presetId: "three-failures@1",
      presetVersion: 1,
      revision: {
        revisionNo: 1,
        status: "approved",
        authoredByKind: "agent",
        authoredBySessionId: agentSession,
      },
    });
    expect(rule.revision.definition.trigger).toMatchObject({ type: "threshold", threshold: 3, windowDays: 30 });

    const [storedRule] = await database.sql`SELECT enabled, active_revision_id FROM automation_rules WHERE rule_id = ${rule.id}`;
    expect(storedRule).toEqual({ enabled: false, active_revision_id: rule.revision.revisionId });
    const [storedRevision] = await database.sql`SELECT status, authored_by_kind, authored_by_session_id FROM automation_revisions WHERE revision_id = ${rule.revision.revisionId}`;
    expect(storedRevision).toEqual({ status: "approved", authored_by_kind: "agent", authored_by_session_id: agentSession });

    const folderRuleResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: {
        name: "Folder custom",
        scopeKind: "folder",
        folderId: "auto-folder-a",
        definition: buildThreeFailures({ threshold: 2 }),
      },
    });
    expect(folderRuleResponse.statusCode).toBe(201);
    const folderRule = folderRuleResponse.json().rule;
    expect(folderRule).toMatchObject({
      scopeKind: "folder",
      scopeTargetId: "auto-folder-a",
      folderId: "auto-folder-a",
      enabled: false,
    });
    const filteredRules = await app.inject({ method: "GET", url: `${base}/rules?folderId=auto-folder-a`, headers: browser });
    expect(filteredRules.statusCode).toBe(200);
    expect(filteredRules.json().rules.map((item: { id: string }) => item.id)).toEqual([folderRule.id]);

    const listed = await app.inject({ method: "GET", url: `${base}/rules`, headers: browser });
    expect(listed.json().rules.map((item: { id: string }) => item.id)).toContain(rule.id);
    const single = await app.inject({ method: "GET", url: `${base}/rules/${rule.id}`, headers: browser });
    expect(single.statusCode).toBe(200);
    expect(single.json().rule.id).toBe(rule.id);

    const update = await app.inject({
      method: "PUT",
      url: `${base}/rules/${rule.id}`,
      headers: browser,
      payload: {
        expectedVersion: 1,
        name: "Three failures v2",
        definition: buildThreeFailures({ cooldownSeconds: 120 }),
        reason: "tune cooldown",
      },
    });
    expect(update.statusCode).toBe(200);
    const updated = update.json().rule;
    expect(updated).toMatchObject({
      name: "Three failures v2",
      version: 2,
      revision: {
        revisionNo: 2,
        baseRevisionId: rule.revision.revisionId,
        status: "approved",
        authoredByKind: "user",
        authoredByUserId: adminId,
        reason: "tune cooldown",
      },
    });
    expect(updated.revision.definition.cooldownSeconds).toBe(120);

    const conflict = await app.inject({
      method: "PUT",
      url: `${base}/rules/${rule.id}`,
      headers: browser,
      payload: { expectedVersion: 1, name: "Stale write" },
    });
    expect(conflict.statusCode).toBe(409);

    const revisions = await app.inject({ method: "GET", url: `${base}/rules/${rule.id}/revisions`, headers: browser });
    expect(revisions.statusCode).toBe(200);
    expect(revisions.json().activeRevisionId).toBe(updated.revision.revisionId);
    expect(revisions.json().revisions.map((item: { revisionNo: number }) => item.revisionNo)).toEqual([2, 1]);
    expect(revisions.json().revisions[1].definition.cooldownSeconds).toBe(3600);

    const activate = await app.inject({
      method: "POST",
      url: `${base}/rules/${rule.id}/revisions/${rule.revision.revisionId}/activate`,
      headers: browser,
      payload: { expectedVersion: 2 },
    });
    expect(activate.statusCode).toBe(200);
    expect(activate.json().rule).toMatchObject({
      version: 3,
      activeRevisionId: rule.revision.revisionId,
      revision: { revisionId: rule.revision.revisionId, revisionNo: 1 },
    });

    const enable = await app.inject({
      method: "POST",
      url: `${base}/rules/${rule.id}/state`,
      headers: browser,
      payload: { expectedVersion: 3, enabled: true },
    });
    expect(enable.statusCode).toBe(200);
    expect(enable.json().rule).toMatchObject({ version: 4, enabled: true, healthState: "healthy" });

    await database.sql`
      UPDATE automation_rules
      SET health_state = 'tripped', consecutive_failures = 4, last_error = 'engine boom', tripped_at = NOW()
      WHERE rule_id = ${rule.id}
    `;
    const resetHealth = await app.inject({
      method: "POST",
      url: `${base}/rules/${rule.id}/state`,
      headers: agent,
      payload: { expectedVersion: 4, resetHealth: true },
    });
    expect(resetHealth.statusCode).toBe(200);
    expect(resetHealth.json().rule).toMatchObject({
      version: 5,
      healthState: "healthy",
      consecutiveFailures: 0,
      lastError: null,
      trippedAt: null,
      enabled: true,
    });

    const failedRunId = "failed-run-for-last-failed";
    await database.sql`
      INSERT INTO automation_runs
        (run_id, rule_id, revision_id, trigger_id, dedupe_key, folder_id, subject_kind, subject_id, subject_key,
         root_event_id, state, error, finished_at)
      VALUES
        (${failedRunId}, ${rule.id}, ${rule.revision.revisionId}, 'failures', ${`failed:${rule.id}`},
         'auto-folder-a', 'card', 'card-last-failed', 'card-last-failed', 'root-last-failed', 'failed', 'boom failure', NOW())
    `;
    const withFailedRun = await app.inject({ method: "GET", url: `${base}/rules/${rule.id}`, headers: browser });
    expect(withFailedRun.json().rule.lastFailedRun).toEqual({
      runId: failedRunId,
      finishedAt: expect.any(String),
      error: "boom failure",
    });
    const listedWithFailedRun = await app.inject({ method: "GET", url: `${base}/rules`, headers: browser });
    expect(listedWithFailedRun.json().rules.find((item: { id: string }) => item.id === rule.id).lastFailedRun.runId).toBe(failedRunId);

    const badValidate = await app.inject({
      method: "POST",
      url: `${base}/rules/validate`,
      headers: browser,
      payload: {
        definition: {
          plane: "automation",
          trigger: { id: "submit", type: "event", event: "card.work_failed" },
          when: { fact: "card.linkedAs", op: "eq", value: null },
          then: [],
          cooldownSeconds: 0,
          maxPerDay: 1,
        },
      },
    });
    expect(badValidate.statusCode).toBe(200);
    expect(badValidate.json().valid).toBe(false);
    expect(badValidate.json().errors.length).toBeGreaterThan(0);
    const goodValidate = await app.inject({
      method: "POST",
      url: `${base}/rules/validate`,
      headers: browser,
      payload: { definition: buildThreeFailures() },
    });
    expect(goodValidate.json()).toEqual({ valid: true, errors: [] });

    const archive = await app.inject({
      method: "DELETE",
      url: `${base}/rules/${rule.id}`,
      headers: browser,
      payload: { expectedVersion: 5 },
    });
    expect(archive.statusCode).toBe(200);
    expect(archive.json().rule).toMatchObject({ archived: true, enabled: false, version: 6 });
    expect((await app.inject({
      method: "DELETE",
      url: `${base}/rules/${rule.id}`,
      headers: browser,
      payload: { expectedVersion: 5 },
    })).statusCode).toBe(409);
    expect((await app.inject({
      method: "DELETE",
      url: `${base}/rules/${rule.id}`,
      headers: browser,
      payload: {},
    })).statusCode).toBe(422);

    const activeRules = await app.inject({ method: "GET", url: `${base}/rules`, headers: browser });
    expect(activeRules.json().rules.map((item: { id: string }) => item.id)).not.toContain(rule.id);
    const allRules = await app.inject({ method: "GET", url: `${base}/rules?includeArchived=true`, headers: browser });
    expect(allRules.json().rules.map((item: { id: string }) => item.id)).toContain(rule.id);

    const auditRows = await database.sql<{
      action: string; item_kind: string; item_id: string; item_version: number | null;
      channel: string; user_id: string | null; agent_session_id: string | null; reason: string | null;
    }[]>`
      SELECT action, item_kind, item_id, item_version, channel, user_id, agent_session_id, reason
      FROM audit_entries WHERE item_kind = 'automation_rule' AND item_id = ${rule.id} ORDER BY id
    `;
    expect(auditRows.map((row: { action: string }) => row.action)).toEqual(expect.arrayContaining([
      "automation.rule.create",
      "automation.rule.update",
      "automation.rule.revision.activate",
      "automation.rule.state",
      "automation.rule.reset_health",
      "automation.rule.archive",
    ]));
    expect(auditRows.find((row: { action: string }) => row.action === "automation.rule.create")).toMatchObject({
      channel: "mcp",
      agent_session_id: agentSession,
    });
    expect(auditRows.find((row: { action: string }) => row.action === "automation.rule.update")).toMatchObject({
      channel: "web",
      user_id: adminId,
      item_version: 2,
      reason: "tune cooldown",
    });
    expect(auditRows.find((row: { action: string }) => row.action === "automation.rule.reset_health")).toMatchObject({
      channel: "mcp",
      agent_session_id: agentSession,
    });
  });

  it("paginates runs and records guarded replays", async () => {
    const ruleResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Runs rule", definition: buildThreeFailures({ threshold: 2 }) },
    });
    expect(ruleResponse.statusCode).toBe(201);
    const runsRule = ruleResponse.json().rule;
    const adminRows = await database.sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${adminEmail}`;
    const adminId = adminRows[0]!.id;

    await database.sql`
      INSERT INTO cards (id, folder_id, position_key, title, assignee_session_id, automation_context) VALUES
        ('card-target', 'auto-folder-a', 'p1', 'Target', ${targetSession}, ${database.sql.json({
          rootEventId: "replay-root", hop: 0, ruleLineage: [],
        })}),
        ('card-same-lineage', 'auto-folder-a', 'p2', 'Same lineage', ${sameLineageSession}, ${database.sql.json({
          rootEventId: "replay-root", hop: 0, ruleLineage: [],
        })}),
        ('card-other-lineage', 'auto-folder-a', 'p3', 'Other lineage', ${otherSession}, ${database.sql.json({
          rootEventId: "other-root", hop: 0, ruleLineage: [],
        })})
    `;
    await database.sql`
      INSERT INTO automation_runs
        (run_id, rule_id, revision_id, trigger_id, dedupe_key, folder_id, card_id, subject_kind, subject_id, subject_key,
         root_event_id, state, suppress_reason, error, created_at, finished_at)
      VALUES
        ('run-1', ${runsRule.id}, ${runsRule.revision.revisionId}, 'failures', 'run-1-key', 'auto-folder-a', NULL,
         'card', 'card-x', 'card-x', 'root-1', 'failed', NULL, 'boom one', NOW() - interval '3 minutes', NOW() - interval '3 minutes'),
        ('run-2', ${runsRule.id}, ${runsRule.revision.revisionId}, 'failures', 'run-2-key', 'auto-folder-a', NULL,
         'card', 'card-x', 'card-x', 'root-2', 'suppressed', 'hop_limit', NULL, NOW() - interval '2 minutes', NULL),
        ('run-3', ${runsRule.id}, ${runsRule.revision.revisionId}, 'failures', 'run-3-key', 'auto-folder-a', 'card-target',
         'card', 'card-target', 'card-target', 'replay-root', 'failed', NULL, 'execution failed', NOW() - interval '1 minute', NOW() - interval '1 minute')
    `;

    const firstPage = await app.inject({ method: "GET", url: `${base}/runs?ruleId=${runsRule.id}&limit=2`, headers: browser });
    expect(firstPage.statusCode).toBe(200);
    expect(firstPage.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["run-3", "run-2"]);
    expect(firstPage.json().nextCursor).toBe("run-2");
    const secondPage = await app.inject({
      method: "GET",
      url: `${base}/runs?ruleId=${runsRule.id}&limit=2&cursor=run-2`,
      headers: browser,
    });
    expect(secondPage.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["run-1"]);
    expect(secondPage.json().nextCursor).toBeNull();

    const suppressed = await app.inject({ method: "GET", url: `${base}/runs?ruleId=${runsRule.id}&state=suppressed`, headers: browser });
    expect(suppressed.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["run-2"]);
    const byCard = await app.inject({ method: "GET", url: `${base}/runs?cardId=card-target`, headers: browser });
    expect(byCard.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["run-3"]);

    const detail = await app.inject({ method: "GET", url: `${base}/runs/run-2`, headers: browser });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().run).toMatchObject({
      runId: "run-2",
      state: "suppressed",
      suppressReason: "hop_limit",
      error: null,
      rootEventId: "root-2",
      hop: 0,
    });
    expect((await app.inject({ method: "GET", url: `${base}/runs/missing-run`, headers: browser })).statusCode).toBe(404);

    wakeCount = 0;
    const sameLineage = await app.inject({
      method: "POST",
      url: `${base}/runs/run-3/replay`,
      headers: { "x-soulstream-agent-session-id": sameLineageSession },
    });
    expect(sameLineage.statusCode).toBe(403);
    const targetCardSession = await app.inject({
      method: "POST",
      url: `${base}/runs/run-3/replay`,
      headers: { "x-soulstream-agent-session-id": targetSession },
    });
    expect(targetCardSession.statusCode).toBe(403);
    expect(wakeCount).toBe(0);
    expect((await app.inject({
      method: "POST",
      url: `${base}/runs/missing-run/replay`,
      headers: browser,
    })).statusCode).toBe(404);

    const byOther = await app.inject({
      method: "POST",
      url: `${base}/runs/run-3/replay`,
      headers: { "x-soulstream-agent-session-id": otherSession },
    });
    expect(byOther.statusCode).toBe(202);
    const byOtherBody = byOther.json();
    expect(byOtherBody).toMatchObject({ replayOfRunId: "run-3" });
    expect(typeof byOtherBody.runId).toBe("string");

    const byHuman = await app.inject({ method: "POST", url: `${base}/runs/run-3/replay`, headers: browser });
    expect(byHuman.statusCode).toBe(202);
    const byHumanBody = byHuman.json();
    expect(byHumanBody).toMatchObject({ replayOfRunId: "run-3" });
    expect(wakeCount).toBe(2);

    const newRuns = await database.sql`
      SELECT * FROM automation_runs WHERE run_id IN (${byOtherBody.runId}, ${byHumanBody.runId}) ORDER BY created_at
    `;
    expect(newRuns).toHaveLength(2);
    for (const newRun of newRuns) {
      expect(newRun).toMatchObject({
        rule_id: runsRule.id,
        revision_id: runsRule.revision.revisionId,
        trigger_id: "failures",
        state: "queued",
        hop: 0,
        replay_of_run_id: "run-3",
        folder_id: "auto-folder-a",
        card_id: "card-target",
        subject_key: "card-target",
      });
      expect(newRun.root_event_id).not.toBe("replay-root");
    }
    expect(newRuns[0]!.root_event_id).not.toBe(newRuns[1]!.root_event_id);

    const replayAudit = await database.sql`
      SELECT action, item_kind, item_id, channel, agent_session_id, user_id
      FROM audit_entries
      WHERE action = 'automation.run.replay' AND item_id IN (${byOtherBody.runId}, ${byHumanBody.runId})
    `;
    expect(replayAudit).toEqual(expect.arrayContaining([
      expect.objectContaining({
        item_kind: "automation_run",
        item_id: byOtherBody.runId,
        channel: "mcp",
        agent_session_id: otherSession,
        user_id: adminId,
      }),
      expect.objectContaining({
        item_kind: "automation_run",
        item_id: byHumanBody.runId,
        channel: "web",
        agent_session_id: null,
        user_id: adminId,
      }),
    ]));
  });

  it("updates the global and folder kill switch with version checks", async () => {
    const adminRows = await database.sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${adminEmail}`;
    const adminId = adminRows[0]!.id;

    const initial = await app.inject({ method: "GET", url: `${base}/kill-switch`, headers: browser });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({ global: false, folders: [], folderEntries: {}, version: 0 });

    const globalStop = await app.inject({
      method: "PUT",
      url: `${base}/kill-switch`,
      headers: browser,
      payload: { expectedVersion: 0, stopped: true, reason: "maintenance" },
    });
    expect(globalStop.statusCode).toBe(200);
    expect(globalStop.json()).toMatchObject({ version: 1, global: true, folders: [] });

    const folderStop = await app.inject({
      method: "PUT",
      url: `${base}/kill-switch`,
      headers: browser,
      payload: { expectedVersion: 1, folderId: "auto-folder-a", stopped: true, reason: "pause triage" },
    });
    expect(folderStop.statusCode).toBe(200);
    expect(folderStop.json()).toMatchObject({ version: 2, global: true, folders: ["auto-folder-a"] });

    const folderA = await app.inject({ method: "GET", url: `${base}/kill-switch?folderId=auto-folder-a`, headers: browser });
    expect(folderA.statusCode).toBe(200);
    expect(folderA.json()).toMatchObject({
      stopped: true,
      global: true,
      version: 2,
      folderEntry: {
        stopped: true,
        updatedBy: adminEmail,
        updatedAt: expect.any(String),
        reason: "pause triage",
      },
    });
    const storedRows = await database.sql`SELECT value FROM system_settings WHERE setting_key = 'automation'`;
    expect(storedRows[0]!.value).toMatchObject({
      killSwitch: {
        global: true,
        folders: ["auto-folder-a"],
        folderEntries: { "auto-folder-a": { stopped: true, updatedBy: adminEmail, reason: "pause triage" } },
      },
    });

    const globalResume = await app.inject({
      method: "PUT",
      url: `${base}/kill-switch`,
      headers: browser,
      payload: { expectedVersion: 2, stopped: false },
    });
    expect(globalResume.statusCode).toBe(200);
    expect(globalResume.json()).toMatchObject({ version: 3, global: false });

    const folderB = await app.inject({ method: "GET", url: `${base}/kill-switch?folderId=auto-folder-b`, headers: browser });
    expect(folderB.json()).toMatchObject({ stopped: false, global: false, folderEntry: null, version: 3 });
    const folderAStillStopped = await app.inject({ method: "GET", url: `${base}/kill-switch?folderId=auto-folder-a`, headers: browser });
    expect(folderAStillStopped.json()).toMatchObject({
      stopped: true,
      global: false,
      version: 3,
      folderEntry: { stopped: true, reason: "pause triage" },
    });

    const folderResume = await app.inject({
      method: "PUT",
      url: `${base}/kill-switch`,
      headers: browser,
      payload: { expectedVersion: 3, folderId: "auto-folder-a", stopped: false },
    });
    expect(folderResume.statusCode).toBe(200);
    expect(folderResume.json()).toMatchObject({ version: 4, folders: [] });
    const folderAAfterReset = await app.inject({ method: "GET", url: `${base}/kill-switch?folderId=auto-folder-a`, headers: browser });
    expect(folderAAfterReset.json()).toMatchObject({
      stopped: false,
      folderEntry: { stopped: false, updatedBy: adminEmail },
      version: 4,
    });

    const conflict = await app.inject({
      method: "PUT",
      url: `${base}/kill-switch`,
      headers: browser,
      payload: { expectedVersion: 0, stopped: true },
    });
    expect(conflict.statusCode).toBe(409);
    expect((await app.inject({
      method: "PUT",
      url: `${base}/kill-switch`,
      headers: browser,
      payload: { stopped: true },
    })).statusCode).toBe(422);

    const auditRows = await database.sql`
      SELECT action, item_kind, item_id, item_version, reason, user_id
      FROM audit_entries WHERE action = 'automation.kill_switch.update' ORDER BY id
    `;
    expect(auditRows).toHaveLength(4);
    expect(auditRows[1]).toMatchObject({
      item_kind: "automation_kill_switch",
      item_id: "auto-folder-a",
      item_version: 2,
      reason: "pause triage",
      user_id: adminId,
    });
  });

  it("stores folder bindings with folder version CAS and resets card automation state", async () => {
    const bindingsInitial = await app.inject({ method: "GET", url: `${base}/folders/auto-folder-a/bindings`, headers: browser });
    expect(bindingsInitial.statusCode).toBe(200);
    expect(bindingsInitial.json()).toEqual({ folderId: "auto-folder-a", bindings: {}, version: 1 });

    const badAgent = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-a/bindings`,
      headers: browser,
      payload: { expectedVersion: 1, bindings: { triage: "missing-agent" } },
    });
    expect(badAgent.statusCode).toBe(422);
    expect(badAgent.json().errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "bindings.triage" }),
    ]));
    const badRole = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-a/bindings`,
      headers: browser,
      payload: { expectedVersion: 1, bindings: { triage: "triage-agent", resolver: "triage-agent" } },
    });
    expect(badRole.statusCode).toBe(422);
    expect(badRole.json().errors.length).toBeGreaterThan(0);

    const saved = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-a/bindings`,
      headers: agent,
      payload: { expectedVersion: 1, bindings: { triage: "triage-agent" } },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      folderId: "auto-folder-a",
      bindings: { triage: "triage-agent" },
      version: 2,
    });
    const [storedFolder] = await database.sql`SELECT settings, version FROM folders WHERE id = 'auto-folder-a'`;
    expect(storedFolder).toMatchObject({
      version: 2,
      settings: { automationBindings: { triage: "triage-agent" } },
    });
    const bindingsRead = await app.inject({ method: "GET", url: `${base}/folders/auto-folder-a/bindings`, headers: browser });
    expect(bindingsRead.json()).toEqual({
      folderId: "auto-folder-a",
      bindings: { triage: "triage-agent" },
      version: 2,
    });
    const staleSave = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-a/bindings`,
      headers: browser,
      payload: { expectedVersion: 1, bindings: { triage: "triage-agent" } },
    });
    expect(staleSave.statusCode).toBe(409);

    const cleared = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-a/bindings`,
      headers: browser,
      payload: { expectedVersion: 2, bindings: {} },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toEqual({ folderId: "auto-folder-a", bindings: {}, version: 3 });
    expect((await app.inject({ method: "GET", url: `${base}/folders/missing-folder/bindings`, headers: browser })).statusCode).toBe(404);

    const bindAudit = await database.sql`
      SELECT action, item_kind, item_id, item_version, channel, agent_session_id
      FROM audit_entries WHERE action = 'automation.bindings.update' AND item_id = 'auto-folder-a' ORDER BY id
    `;
    expect(bindAudit).toHaveLength(2);
    expect(bindAudit[0]).toMatchObject({
      item_kind: "folder",
      item_version: 2,
      channel: "mcp",
      agent_session_id: agentSession,
    });

    const stateRuleResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Card state rule", definition: buildThreeFailures({ threshold: 2 }) },
    });
    expect(stateRuleResponse.statusCode).toBe(201);
    const stateRule = stateRuleResponse.json().rule;
    await database.sql`
      INSERT INTO cards (id, folder_id, position_key, title) VALUES ('card-state', 'auto-folder-b', 'p1', 'State card')
    `;
    await database.sql`
      INSERT INTO automation_state (rule_id, trigger_id, subject_key, generation, attempts, data, version)
      VALUES (${stateRule.id}, 'failures', 'card-state', 2,
        ${database.sql.json([{ distinctBy: "s:1", at: 1700000000000 }])},
        ${database.sql.json({ note: "x" })}, 1)
    `;
    await database.sql`
      INSERT INTO automation_runs
        (run_id, rule_id, revision_id, trigger_id, dedupe_key, folder_id, card_id, subject_kind, subject_id, subject_key,
         root_event_id, state, suppress_reason, created_at)
      VALUES
        ('suppressed-old', ${stateRule.id}, ${stateRule.revision.revisionId}, 'failures', 'sup-old-key',
         'auto-folder-b', 'card-state', 'card', 'card-state', 'card-state', 'root-s1', 'suppressed', 'hop_limit',
         NOW() - interval '2 minutes'),
        ('suppressed-new', ${stateRule.id}, ${stateRule.revision.revisionId}, 'failures', 'sup-new-key',
         'auto-folder-b', 'card-state', 'card', 'card-state', 'card-state', 'root-s2', 'suppressed', 'kill_switch',
         NOW() - interval '1 minute')
    `;

    const stateResponse = await app.inject({ method: "GET", url: `${base}/cards/card-state/state`, headers: browser });
    expect(stateResponse.statusCode).toBe(200);
    const stateBody = stateResponse.json();
    expect(stateBody.cardId).toBe("card-state");
    expect(stateBody.states).toEqual([expect.objectContaining({
      ruleId: stateRule.id,
      triggerId: "failures",
      subjectKey: "card-state",
      generation: "2",
      attempts: [{ distinctBy: "s:1", at: 1700000000000 }],
      data: { note: "x" },
      version: 1,
    })]);
    expect(stateBody.suppressedRuns).toMatchObject({
      count: 2,
      latest: {
        runId: "suppressed-new",
        ruleId: stateRule.id,
        suppressReason: "kill_switch",
        createdAt: expect.any(String),
      },
    });
    expect((await app.inject({ method: "GET", url: `${base}/cards/missing-card/state`, headers: browser })).statusCode).toBe(404);

    const resetResponse = await app.inject({
      method: "POST",
      url: `${base}/cards/card-state/reset`,
      headers: agent,
    });
    expect(resetResponse.statusCode).toBe(200);
    const resetBody = resetResponse.json();
    expect(resetBody).toMatchObject({
      cardId: "card-state",
      resetCount: 1,
      eventUuid: expect.any(String),
      states: [expect.objectContaining({ generation: "3", attempts: [], data: {}, version: 2 })],
    });
    const [eventRow] = await database.sql`
      SELECT event_type, card_id, subject_id, actor_kind, actor_session_id, folder_id
      FROM automation_events WHERE event_uuid = ${resetBody.eventUuid}
    `;
    expect(eventRow).toEqual({
      event_type: "card.manual_reset",
      card_id: "card-state",
      subject_id: "card-state",
      actor_kind: "agent",
      actor_session_id: agentSession,
      folder_id: "auto-folder-b",
    });
    const [stateRow] = await database.sql`SELECT generation, attempts FROM automation_state WHERE subject_key = 'card-state'`;
    expect(stateRow).toEqual({ generation: "3", attempts: [] });
    const cardAudit = await database.sql`
      SELECT action, item_kind, item_id, channel, agent_session_id
      FROM audit_entries WHERE action = 'automation.card.reset' AND item_id = 'card-state'
    `;
    expect(cardAudit).toEqual([expect.objectContaining({
      item_kind: "card",
      channel: "mcp",
      agent_session_id: agentSession,
    })]);
    expect((await app.inject({ method: "POST", url: `${base}/cards/missing-card/reset`, headers: agent })).statusCode).toBe(404);
  });
});
