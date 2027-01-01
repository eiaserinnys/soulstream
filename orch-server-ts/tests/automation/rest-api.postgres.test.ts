import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerAutomationSettingsRoutes } from "../../src/automation/routes.js";
import { buildLibrarian, buildThreeFailures } from "../../src/automation/presets.js";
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
      INSERT INTO folders (id, name) VALUES
        ('auto-folder-a', 'Automation A'),
        ('auto-folder-b', 'Automation B'),
        ('auto-folder-phase1b', 'Automation Phase 1B')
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
      INSERT INTO agent_profiles (agent_id, name) VALUES
        ('triage-agent', 'Triage Agent'),
        ('advisor-agent', 'Advisor Agent')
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
      roles: ["triage", "advisor", "implementer", "repoPusher"],
      presets: [
        "three-failures@1",
        "librarian@1",
        "require-review-pass@1",
        "publish-gate@1",
        "spawn-publish-card@1",
        "node-resource-cpu-alert@1",
        "node-resource-memory-alert@1",
        "node-resource-disk-alert@1",
        "node-resource-recovered@1",
        "node-resource-low-load@1",
      ],
      triggers: ["event", "threshold", "interval", "node_resource"],
      modes: ["live", "shadow"],
      planes: ["guard", "automation"],
      processStages: [
        "failure_response",
        "review",
        "publish",
        "closing",
        "recurring_report",
        "session_assignment",
        "deploy",
      ],
      bindingRoles: ["triage", "advisor", "implementer", "repoPusher"],
      capabilities: {
        presetParameters: true,
        revisions: true,
        replay: true,
        killSwitch: true,
        folderBindings: true,
        cardReset: true,
        shadowMode: true,
        requireApproval: true,
        folderMaxHop: false,
        guardPlane: true,
        processView: true,
        simulation: true,
        publishGate: true,
        recurringFacade: true,
      },
    });
    expect(catalogBody.events).toEqual(expect.arrayContaining([
      { type: "card.work_failed", lineage: "inherit" },
      { type: "card.review_rejected", lineage: "inherit" },
    ]));
    expect(catalogBody.facts).toEqual(expect.arrayContaining([
      "card.linkedAs",
      "card.folderId",
      "review.consecutiveFailsSincePass",
      "capability.librarian.eligible",
    ]));
    expect(catalogBody.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "create_linked_card" }),
      expect.objectContaining({ type: "intervene_session", terminal: false }),
    ]));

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

  it("stores advisor folder bindings while keeping existing triage bindings compatible", async () => {
    const initial = await app.inject({ method: "GET", url: `${base}/folders/auto-folder-phase1b/bindings`, headers: browser });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ folderId: "auto-folder-phase1b", bindings: {}, version: 1 });

    const missingAdvisor = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-phase1b/bindings`,
      headers: browser,
      payload: { expectedVersion: 1, bindings: { advisor: "missing-advisor" } },
    });
    expect(missingAdvisor.statusCode).toBe(422);
    expect(missingAdvisor.json().errors).toEqual(expect.arrayContaining([expect.objectContaining({ path: "bindings.advisor" })]));

    const saved = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-phase1b/bindings`,
      headers: agent,
      payload: { expectedVersion: 1, bindings: { triage: "triage-agent", advisor: "advisor-agent" } },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      folderId: "auto-folder-phase1b",
      bindings: { triage: "triage-agent", advisor: "advisor-agent" },
      version: 2,
    });
    const read = await app.inject({ method: "GET", url: `${base}/folders/auto-folder-phase1b/bindings`, headers: browser });
    expect(read.json()).toEqual({
      folderId: "auto-folder-phase1b",
      bindings: { triage: "triage-agent", advisor: "advisor-agent" },
      version: 2,
    });

    const stale = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-phase1b/bindings`,
      headers: browser,
      payload: { expectedVersion: 1, bindings: { advisor: "advisor-agent" } },
    });
    expect(stale.statusCode).toBe(409);

    const triageOnly = await app.inject({
      method: "PUT",
      url: `${base}/folders/auto-folder-phase1b/bindings`,
      headers: browser,
      payload: { expectedVersion: 2, bindings: { triage: "triage-agent" } },
    });
    expect(triageOnly.statusCode).toBe(200);
    expect(triageOnly.json()).toEqual({
      folderId: "auto-folder-phase1b",
      bindings: { triage: "triage-agent" },
      version: 3,
    });

    const auditRows = await database.sql`
      SELECT action, item_kind, item_id, item_version, channel, agent_session_id, reason
      FROM audit_entries WHERE action = 'automation.bindings.update' AND item_id = 'auto-folder-phase1b'
      ORDER BY id
    `;
    expect(auditRows).toHaveLength(2);
    expect(auditRows[0]).toMatchObject({
      item_kind: "folder",
      item_version: 2,
      channel: "mcp",
      agent_session_id: agentSession,
    });
    expect(auditRows[0]!.reason).toContain("advisor:advisor-agent");
  });

  it("manages librarian@1 preset rules and Phase 1B definitions", async () => {
    const created = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: agent,
      payload: {
        name: "Librarian shadow",
        preset: {
          id: "librarian@1",
          parameters: { intervalDays: 14, extraCooldownSeconds: 7200, cardLimit: 25, mode: "shadow" },
        },
      },
    });
    expect(created.statusCode).toBe(201);
    const librarianRule = created.json().rule;
    expect(librarianRule).toMatchObject({
      name: "Librarian shadow",
      enabled: false,
      presetId: "librarian@1",
      presetVersion: 1,
      presetMode: "managed",
      version: 1,
      revision: { revisionNo: 1, status: "approved", authoredByKind: "agent", authoredBySessionId: agentSession },
    });
    expect(librarianRule.revision.definition).toMatchObject({
      plane: "automation",
      mode: "shadow",
      trigger: {
        id: "regular",
        type: "interval",
        everyDays: 14,
        first: "immediate",
        anchor: "last_regular_claim",
        misfire: "coalesce",
      },
      additionalTriggers: [
        {
          id: "extra",
          type: "event",
          event: "librarian.reply_recorded",
          cooldownSeconds: 7200,
          onSuppressed: "coalesce",
        },
      ],
      then: [
        {
          type: "intervene_session",
          terminal: false,
          targetBinding: "librarian.team",
          messageTemplate: "librarian.run@1",
          deliveryIntent: "durable_next_turn",
          cardLimit: 25,
        },
      ],
    });

    const badInterval = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Bad interval", preset: { id: "librarian@1", parameters: { intervalDays: 0 } } },
    });
    expect(badInterval.statusCode).toBe(422);
    expect(badInterval.json().errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "preset.parameters.intervalDays" })]),
    );
    const badMode = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Bad mode", preset: { id: "librarian@1", parameters: { mode: "turbo" } } },
    });
    expect(badMode.statusCode).toBe(422);
    expect(badMode.json().errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "preset.parameters.mode" })]),
    );

    const updated = await app.inject({
      method: "PUT",
      url: `${base}/rules/${librarianRule.id}`,
      headers: browser,
      payload: {
        expectedVersion: 1,
        preset: { id: "librarian@1", parameters: { intervalDays: 7, mode: "live" } },
        reason: "go live",
      },
    });
    expect(updated.statusCode).toBe(200);
    const updatedRule = updated.json().rule;
    expect(updatedRule).toMatchObject({
      version: 2,
      revision: { revisionNo: 2, reason: "go live", authoredByKind: "user" },
    });
    expect(updatedRule.revision.definition).toMatchObject({
      mode: "live",
      trigger: { everyDays: 7 },
      additionalTriggers: [{ cooldownSeconds: 86400 }],
      then: [{ cardLimit: 50 }],
    });

    const barePreset = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: {
        name: "Librarian defaults",
        scopeKind: "folder",
        folderId: "auto-folder-phase1b",
        preset: "librarian@1",
      },
    });
    expect(barePreset.statusCode).toBe(201);
    expect(barePreset.json().rule.revision.definition).toMatchObject({
      mode: "shadow",
      trigger: { everyDays: 30 },
      additionalTriggers: [{ cooldownSeconds: 86400 }],
      then: [{ cardLimit: 50 }],
    });

    const customDefinition = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Custom shadow definition", definition: buildLibrarian({ intervalDays: 5, mode: "shadow" }) },
    });
    expect(customDefinition.statusCode).toBe(201);
    const customRule = customDefinition.json().rule;
    expect(customRule).toMatchObject({ presetId: null, presetMode: "customized" });
    const readCustom = await app.inject({ method: "GET", url: `${base}/rules/${customRule.id}`, headers: browser });
    expect(readCustom.statusCode).toBe(200);
    expect(readCustom.json().rule.revision.definition).toMatchObject({
      mode: "shadow",
      trigger: { type: "interval", everyDays: 5 },
    });
  });

  it("stores card unit heads and lists review verdicts with consecutive fails", async () => {
    await database.sql`
      INSERT INTO cards (id, folder_id, position_key, title)
      VALUES ('card-unit', 'auto-folder-phase1b', 'p1', 'Unit card')
    `;

    const badHead = await app.inject({
      method: "PUT",
      url: `${base}/cards/card-unit/head`,
      headers: browser,
      payload: { pushedSha: "abc" },
    });
    expect(badHead.statusCode).toBe(422);
    const blankHead = await app.inject({
      method: "PUT",
      url: `${base}/cards/card-unit/head`,
      headers: browser,
      payload: { headSha: "   " },
    });
    expect(blankHead.statusCode).toBe(422);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/cards/missing-card/head`,
          headers: browser,
          payload: { headSha: "abc1234" },
        })
      ).statusCode,
    ).toBe(404);

    const baseHead = await app.inject({
      method: "PUT",
      url: `${base}/cards/card-unit/head`,
      headers: agent,
      payload: { headSha: "abc1234", pushedSha: "def5678", worktreeId: "wt-unit" },
    });
    expect(baseHead.statusCode).toBe(200);
    expect(baseHead.json()).toMatchObject({
      cardId: "card-unit",
      head: {
        cardId: "card-unit",
        unitKey: "",
        headSha: "abc1234",
        pushedSha: "def5678",
        worktreeId: "wt-unit",
        observedAt: expect.any(String),
        updatedAt: expect.any(String),
      },
    });
    const unitHead = await app.inject({
      method: "PUT",
      url: `${base}/cards/card-unit/head`,
      headers: browser,
      payload: { unitKey: "unit-a", headSha: "sha-a1" },
    });
    expect(unitHead.statusCode).toBe(200);
    expect(unitHead.json().head).toMatchObject({
      cardId: "card-unit",
      unitKey: "unit-a",
      headSha: "sha-a1",
      pushedSha: null,
      worktreeId: null,
    });
    const updatedUnitHead = await app.inject({
      method: "PUT",
      url: `${base}/cards/card-unit/head`,
      headers: agent,
      payload: { unitKey: "unit-a", headSha: "sha-a2", pushedSha: "push-a2" },
    });
    expect(updatedUnitHead.statusCode).toBe(200);
    expect(updatedUnitHead.json().head).toMatchObject({
      unitKey: "unit-a",
      headSha: "sha-a2",
      pushedSha: "push-a2",
    });

    const headRows = await database.sql`
      SELECT card_id, unit_key, head_sha, pushed_sha, worktree_id FROM card_heads
      WHERE card_id = 'card-unit' ORDER BY unit_key ASC
    `;
    expect(headRows).toEqual([
      { card_id: "card-unit", unit_key: "", head_sha: "abc1234", pushed_sha: "def5678", worktree_id: "wt-unit" },
      { card_id: "card-unit", unit_key: "unit-a", head_sha: "sha-a2", pushed_sha: "push-a2", worktree_id: null },
    ]);
    const headAudit = await database.sql`
      SELECT action, item_kind, item_id, channel, agent_session_id
      FROM audit_entries WHERE action = 'automation.card.head.update' AND item_id = 'card-unit' ORDER BY id
    `;
    expect(headAudit).toHaveLength(3);
    expect(headAudit[0]).toMatchObject({ item_kind: "card", channel: "mcp", agent_session_id: agentSession });
    expect(headAudit[1]).toMatchObject({ item_kind: "card", channel: "web", agent_session_id: null });

    await database.sql`
      INSERT INTO card_review_verdicts
        (verdict_id, card_id, unit_key, head_sha, kind, verdict, reviewer_card_id, reviewer_session_id,
         backend, findings, recorded_at)
      VALUES
        ('v-base-pass', 'card-unit', '', 'base-pass', 'code', 'pass', NULL, NULL, 'fable',
         ${database.sql.json([])}::jsonb, NOW() - interval '3 minutes'),
        ('v-base-fail', 'card-unit', '', 'base-fail', 'code', 'fail', NULL, NULL, 'fable',
         ${database.sql.json([{ path: "a.ts", line: 1, message: "bad" }])}::jsonb, NOW() - interval '2 minutes'),
        ('v-unit-pass', 'card-unit', 'unit-a', 'sha-a0', 'code', 'pass', NULL, NULL, 'fable',
         ${database.sql.json([])}::jsonb, NOW() - interval '4 minutes'),
        ('v-unit-fail-1', 'card-unit', 'unit-a', 'sha-a1', 'code', 'fail', NULL, NULL, 'fable',
         ${database.sql.json([])}::jsonb, NOW() - interval '3 minutes'),
        ('v-unit-fail-2', 'card-unit', 'unit-a', 'sha-a2', 'code', 'fail', NULL, NULL, 'fable',
         ${database.sql.json([])}::jsonb, NOW() - interval '1 minute')
    `;

    const unitVerdicts = await app.inject({
      method: "GET",
      url: `${base}/cards/card-unit/verdicts?unitKey=unit-a`,
      headers: browser,
    });
    expect(unitVerdicts.statusCode).toBe(200);
    expect(unitVerdicts.json()).toMatchObject({
      cardId: "card-unit",
      unitKey: "unit-a",
      consecutiveFailsSincePass: 2,
    });
    expect(unitVerdicts.json().verdicts.map((v: { verdictId: string }) => v.verdictId)).toEqual([
      "v-unit-fail-2",
      "v-unit-fail-1",
      "v-unit-pass",
    ]);
    expect(unitVerdicts.json().verdicts[0]).toMatchObject({
      cardId: "card-unit",
      unitKey: "unit-a",
      headSha: "sha-a2",
      kind: "code",
      verdict: "fail",
      reviewerCardId: null,
      reviewerSessionId: null,
      backend: "fable",
      findings: [],
      recordedAt: expect.any(String),
    });

    const baseVerdicts = await app.inject({ method: "GET", url: `${base}/cards/card-unit/verdicts`, headers: agent });
    expect(baseVerdicts.statusCode).toBe(200);
    expect(baseVerdicts.json()).toMatchObject({
      cardId: "card-unit",
      unitKey: "",
      consecutiveFailsSincePass: 1,
    });
    expect(baseVerdicts.json().verdicts.map((v: { verdictId: string }) => v.verdictId)).toEqual([
      "v-base-fail",
      "v-base-pass",
    ]);
    expect(baseVerdicts.json().verdicts[0].findings).toEqual([{ path: "a.ts", line: 1, message: "bad" }]);

    const emptyVerdicts = await app.inject({
      method: "GET",
      url: `${base}/cards/card-unit/verdicts?unitKey=unit-missing`,
      headers: browser,
    });
    expect(emptyVerdicts.json()).toEqual({
      cardId: "card-unit",
      unitKey: "unit-missing",
      verdicts: [],
      consecutiveFailsSincePass: 0,
    });
    expect(
      (await app.inject({ method: "GET", url: `${base}/cards/missing-card/verdicts`, headers: browser })).statusCode,
    ).toBe(404);
  });

  it("returns unit-scoped card state with heads and verdicts and resets units independently", async () => {
    const ruleResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Unit state rule", definition: buildThreeFailures() },
    });
    expect(ruleResponse.statusCode).toBe(201);
    const unitRule = ruleResponse.json().rule;
    await database.sql`
      INSERT INTO cards (id, folder_id, position_key, title)
      VALUES ('card-unit-state', 'auto-folder-phase1b', 'p2', 'Unit state card')
    `;
    await database.sql`
      INSERT INTO automation_state (rule_id, trigger_id, subject_key, generation, attempts, data, version)
      VALUES
        (${unitRule.id}, 'failures', 'card-unit-state', 1, '[]'::jsonb, '{}'::jsonb, 1),
        (${unitRule.id}, 'failures', 'card-unit-state:unit-a', 2,
          ${database.sql.json([{ distinctBy: "u:1", at: 1700000000000 }])}::jsonb, '{}'::jsonb, 1),
        (${unitRule.id}, 'failures', 'card-unit-state:unit-b', 3, '[]'::jsonb, '{}'::jsonb, 1)
    `;
    await database.sql`
      INSERT INTO card_review_verdicts
        (verdict_id, card_id, unit_key, head_sha, kind, verdict, findings, recorded_at)
      VALUES
        ('v-ustate-base-pass', 'card-unit-state', '', 'base-pass', 'code', 'pass', '[]'::jsonb, NOW() - interval '3 minutes'),
        ('v-ustate-base-fail', 'card-unit-state', '', 'base-fail', 'code', 'fail', '[]'::jsonb, NOW() - interval '2 minutes'),
        ('v-ustate-a-pass', 'card-unit-state', 'unit-a', 'sha-a0', 'code', 'pass', '[]'::jsonb, NOW() - interval '4 minutes'),
        ('v-ustate-a-fail-1', 'card-unit-state', 'unit-a', 'sha-a1', 'code', 'fail', '[]'::jsonb, NOW() - interval '3 minutes'),
        ('v-ustate-a-fail-2', 'card-unit-state', 'unit-a', 'sha-a2', 'code', 'fail', '[]'::jsonb, NOW() - interval '2 minutes')
    `;
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/cards/card-unit-state/head`,
          headers: browser,
          payload: { headSha: "base-sha" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/cards/card-unit-state/head`,
          headers: browser,
          payload: { unitKey: "unit-a", headSha: "unit-sha" },
        })
      ).statusCode,
    ).toBe(200);

    const baseState = await app.inject({ method: "GET", url: `${base}/cards/card-unit-state/state`, headers: browser });
    expect(baseState.statusCode).toBe(200);
    expect(baseState.json()).toMatchObject({
      cardId: "card-unit-state",
      states: [
        expect.objectContaining({
          ruleId: unitRule.id,
          triggerId: "failures",
          subjectKey: "card-unit-state",
          generation: "1",
          version: 1,
        }),
      ],
      suppressedRuns: { count: 0, latest: null },
      consecutiveFailsSincePass: 1,
    });
    expect(baseState.json().heads.map((h: { unitKey: string }) => h.unitKey)).toEqual(["", "unit-a"]);
    expect(baseState.json().reviewVerdicts.map((v: { verdictId: string }) => v.verdictId)).toEqual([
      "v-ustate-base-fail",
      "v-ustate-base-pass",
    ]);

    const unitState = await app.inject({
      method: "GET",
      url: `${base}/cards/card-unit-state/state?unitKey=unit-a`,
      headers: browser,
    });
    expect(unitState.statusCode).toBe(200);
    expect(unitState.json()).toMatchObject({
      cardId: "card-unit-state",
      states: [
        expect.objectContaining({
          ruleId: unitRule.id,
          triggerId: "failures",
          subjectKey: "card-unit-state:unit-a",
          generation: "2",
          attempts: [{ distinctBy: "u:1", at: 1700000000000 }],
        }),
      ],
      consecutiveFailsSincePass: 2,
    });
    expect(unitState.json().heads).toEqual([expect.objectContaining({ unitKey: "unit-a", headSha: "unit-sha" })]);
    expect(unitState.json().reviewVerdicts.map((v: { verdictId: string }) => v.verdictId)).toEqual([
      "v-ustate-a-fail-2",
      "v-ustate-a-fail-1",
      "v-ustate-a-pass",
    ]);

    const resetUnit = await app.inject({
      method: "POST",
      url: `${base}/cards/card-unit-state/reset?unitKey=unit-a`,
      headers: agent,
    });
    expect(resetUnit.statusCode).toBe(200);
    expect(resetUnit.json()).toMatchObject({
      cardId: "card-unit-state",
      resetCount: 1,
      eventUuid: expect.any(String),
      states: [expect.objectContaining({ subjectKey: "card-unit-state:unit-a", generation: "3", attempts: [], data: {}, version: 2 })],
    });
    const [unitResetEvent] = await database.sql`
      SELECT event_type, card_id, subject_id, unit_key, actor_kind, actor_session_id
      FROM automation_events WHERE event_uuid = ${resetUnit.json().eventUuid}
    `;
    expect(unitResetEvent).toEqual({
      event_type: "card.manual_reset",
      card_id: "card-unit-state",
      subject_id: "card-unit-state",
      unit_key: "unit-a",
      actor_kind: "agent",
      actor_session_id: agentSession,
    });
    const stateRows = await database.sql`
      SELECT subject_key, generation FROM automation_state
      WHERE rule_id = ${unitRule.id} ORDER BY subject_key
    `;
    expect(stateRows).toEqual([
      { subject_key: "card-unit-state", generation: "1" },
      { subject_key: "card-unit-state:unit-a", generation: "3" },
      { subject_key: "card-unit-state:unit-b", generation: "3" },
    ]);

    const resetBase = await app.inject({ method: "POST", url: `${base}/cards/card-unit-state/reset`, headers: browser });
    expect(resetBase.statusCode).toBe(200);
    expect(resetBase.json()).toMatchObject({
      cardId: "card-unit-state",
      resetCount: 1,
      states: [expect.objectContaining({ subjectKey: "card-unit-state", generation: "2", version: 2 })],
    });
    const [baseResetEvent] = await database.sql`
      SELECT unit_key, actor_kind FROM automation_events WHERE event_uuid = ${resetBase.json().eventUuid}
    `;
    expect(baseResetEvent).toEqual({ unit_key: null, actor_kind: "user" });
    const auditRows = await database.sql`
      SELECT action, item_kind, item_id, channel, agent_session_id, reason
      FROM audit_entries WHERE action = 'automation.card.reset' AND item_id = 'card-unit-state' ORDER BY id
    `;
    expect(auditRows).toHaveLength(2);
    expect(auditRows[0]).toMatchObject({
      item_kind: "card",
      channel: "mcp",
      agent_session_id: agentSession,
      reason: "manual reset:unit-a",
    });
    expect(auditRows[1]).toMatchObject({ channel: "web", agent_session_id: null });
  });

  it("filters automation runs by unitKey and suppressReason", async () => {
    const ruleResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Unit runs rule", definition: buildThreeFailures() },
    });
    expect(ruleResponse.statusCode).toBe(201);
    const runsRule = ruleResponse.json().rule;
    await database.sql`
      INSERT INTO automation_runs
        (run_id, rule_id, revision_id, trigger_id, dedupe_key, folder_id, card_id, unit_key,
         subject_kind, subject_id, subject_key, root_event_id, state, suppress_reason, created_at)
      VALUES
        ('unit-run-1', ${runsRule.id}, ${runsRule.revision.revisionId}, 'failures', 'unit-run-key-1',
         NULL, NULL, 'unit-a', 'card', 'card-u', 'card-u:unit-a', 'root-u1', 'failed', NULL,
         NOW() - interval '4 minutes'),
        ('unit-run-2', ${runsRule.id}, ${runsRule.revision.revisionId}, 'failures', 'unit-run-key-2',
         NULL, NULL, 'unit-a', 'card', 'card-u', 'card-u:unit-a', 'root-u2', 'suppressed', 'hop_limit',
         NOW() - interval '3 minutes'),
        ('unit-run-3', ${runsRule.id}, ${runsRule.revision.revisionId}, 'failures', 'unit-run-key-3',
         NULL, NULL, 'unit-b', 'card', 'card-u', 'card-u:unit-b', 'root-u3', 'suppressed', 'shadow',
         NOW() - interval '2 minutes'),
        ('unit-run-4', ${runsRule.id}, ${runsRule.revision.revisionId}, 'failures', 'unit-run-key-4',
         NULL, NULL, NULL, 'card', 'card-u', 'card-u', 'root-u4', 'failed', NULL,
         NOW() - interval '1 minute')
    `;
    const byUnit = await app.inject({
      method: "GET",
      url: `${base}/runs?ruleId=${runsRule.id}&unitKey=unit-a`,
      headers: browser,
    });
    expect(byUnit.statusCode).toBe(200);
    expect(byUnit.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["unit-run-2", "unit-run-1"]);
    const byReason = await app.inject({
      method: "GET",
      url: `${base}/runs?ruleId=${runsRule.id}&suppressReason=hop_limit`,
      headers: browser,
    });
    expect(byReason.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["unit-run-2"]);
    const combined = await app.inject({
      method: "GET",
      url: `${base}/runs?ruleId=${runsRule.id}&unitKey=unit-a&suppressReason=hop_limit`,
      headers: browser,
    });
    expect(combined.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["unit-run-2"]);
    const otherUnit = await app.inject({
      method: "GET",
      url: `${base}/runs?ruleId=${runsRule.id}&unitKey=unit-b&suppressReason=shadow`,
      headers: browser,
    });
    expect(otherUnit.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["unit-run-3"]);
    const paged = await app.inject({
      method: "GET",
      url: `${base}/runs?ruleId=${runsRule.id}&unitKey=unit-a&limit=1`,
      headers: browser,
    });
    expect(paged.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["unit-run-2"]);
    expect(paged.json().nextCursor).toBe("unit-run-2");
    const pagedNext = await app.inject({
      method: "GET",
      url: `${base}/runs?ruleId=${runsRule.id}&unitKey=unit-a&limit=1&cursor=unit-run-2`,
      headers: browser,
    });
    expect(pagedNext.json().runs.map((run: { runId: string }) => run.runId)).toEqual(["unit-run-1"]);
    expect(pagedNext.json().nextCursor).toBeNull();
    const all = await app.inject({ method: "GET", url: `${base}/runs?ruleId=${runsRule.id}`, headers: browser });
    expect(all.json().runs.map((run: { runId: string }) => run.runId)).toEqual([
      "unit-run-4",
      "unit-run-3",
      "unit-run-2",
      "unit-run-1",
    ]);
  });

  it("lists shadow comparisons with summary counts and cursor pagination", async () => {
    const ruleResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Shadow compare rule", definition: buildLibrarian() },
    });
    expect(ruleResponse.statusCode).toBe(201);
    const compareRule = ruleResponse.json().rule;
    const otherResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Other shadow rule", definition: buildLibrarian() },
    });
    expect(otherResponse.statusCode).toBe(201);
    const otherRule = otherResponse.json().rule;

    const ref = (matched: boolean | null, mismatchFields: string[] = []) =>
      database.sql.json({
        mode: "shadow",
        presetId: "librarian@1",
        matched,
        mismatchFields,
        sideEffectsExecuted: false,
        evaluatedAt: "2026-12-30T00:00:00.000Z",
        automationDecision: {
          triggerId: "regular",
          wouldFire: true,
          reason: null,
          targetSessionId: "sess-librarian",
          nextRunAt: "2026-12-31T00:00:00.000Z",
        },
        legacyDecision: {
          wouldFire: true,
          triggerKind: "regular",
          reason: null,
          sessionId: "sess-librarian",
          nextRunAt: "2026-12-31T00:00:00.000Z",
          regularAt: "2026-12-30T00:00:00.000Z",
          extraAt: null,
          hasPendingReply: false,
        },
      });
    await database.sql`
      INSERT INTO automation_runs
        (run_id, rule_id, revision_id, trigger_id, dedupe_key, subject_kind, subject_id, subject_key,
         root_event_id, state, suppress_reason, result_ref, created_at)
      VALUES
        ('shadow-comp-1', ${compareRule.id}, ${compareRule.revision.revisionId}, 'regular', 'shadow-key-1',
         'card', 'card-sc1', 'card-sc1', 'root-sc1', 'suppressed', 'shadow', ${ref(true)}::jsonb,
         NOW() - interval '5 minutes'),
        ('shadow-comp-2', ${compareRule.id}, ${compareRule.revision.revisionId}, 'regular', 'shadow-key-2',
         'card', 'card-sc2', 'card-sc2', 'root-sc2', 'suppressed', 'shadow', ${ref(true)}::jsonb,
         NOW() - interval '4 minutes'),
        ('shadow-comp-3', ${compareRule.id}, ${compareRule.revision.revisionId}, 'extra', 'shadow-key-3',
         'card', 'card-sc3', 'card-sc3', 'root-sc3', 'suppressed', 'shadow', ${ref(false, ["nextRunAt"])}::jsonb,
         NOW() - interval '3 minutes'),
        ('shadow-comp-4', ${compareRule.id}, ${compareRule.revision.revisionId}, 'regular', 'shadow-key-4',
         'card', 'card-sc4', 'card-sc4', 'root-sc4', 'suppressed', 'shadow', ${ref(null)}::jsonb,
         NOW() - interval '2 minutes'),
        ('shadow-comp-other', ${otherRule.id}, ${otherRule.revision.revisionId}, 'regular', 'shadow-key-other',
         'card', 'card-sc5', 'card-sc5', 'root-sc5', 'suppressed', 'shadow', ${ref(true)}::jsonb,
         NOW() - interval '1 minute')
    `;

    const first = await app.inject({
      method: "GET",
      url: `${base}/shadow/comparisons?ruleId=${compareRule.id}`,
      headers: browser,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      summary: { total: 4, matched: 2, mismatched: 1, uncompared: 1 },
      nextCursor: null,
    });
    expect(first.json().comparisons.map((c: { runId: string }) => c.runId)).toEqual([
      "shadow-comp-4",
      "shadow-comp-3",
      "shadow-comp-2",
      "shadow-comp-1",
    ]);
    expect(first.json().comparisons[3]).toMatchObject({
      runId: "shadow-comp-1",
      ruleId: compareRule.id,
      triggerId: "regular",
      mode: "shadow",
      presetId: "librarian@1",
      matched: true,
      mismatchFields: [],
      sideEffectsExecuted: false,
      evaluatedAt: "2026-12-30T00:00:00.000Z",
      automationDecision: {
        triggerId: "regular",
        wouldFire: true,
        reason: null,
        targetSessionId: "sess-librarian",
        nextRunAt: "2026-12-31T00:00:00.000Z",
      },
      legacyDecision: {
        wouldFire: true,
        triggerKind: "regular",
        reason: null,
        sessionId: "sess-librarian",
        nextRunAt: "2026-12-31T00:00:00.000Z",
        regularAt: "2026-12-30T00:00:00.000Z",
        extraAt: null,
        hasPendingReply: false,
      },
      createdAt: expect.any(String),
    });
    expect(first.json().comparisons[0]).toMatchObject({ matched: null });

    const matchedOnly = await app.inject({
      method: "GET",
      url: `${base}/shadow/comparisons?ruleId=${compareRule.id}&matched=true`,
      headers: browser,
    });
    expect(matchedOnly.json()).toMatchObject({ summary: { total: 2, matched: 2, mismatched: 0, uncompared: 0 } });
    expect(matchedOnly.json().comparisons.map((c: { runId: string }) => c.runId)).toEqual([
      "shadow-comp-2",
      "shadow-comp-1",
    ]);
    const mismatchedOnly = await app.inject({
      method: "GET",
      url: `${base}/shadow/comparisons?ruleId=${compareRule.id}&matched=false`,
      headers: browser,
    });
    expect(mismatchedOnly.json()).toMatchObject({ summary: { total: 1, matched: 0, mismatched: 1, uncompared: 0 } });
    expect(mismatchedOnly.json().comparisons[0]).toMatchObject({
      runId: "shadow-comp-3",
      triggerId: "extra",
      matched: false,
      mismatchFields: ["nextRunAt"],
    });
    const uncomparedOnly = await app.inject({
      method: "GET",
      url: `${base}/shadow/comparisons?ruleId=${compareRule.id}&matched=null`,
      headers: browser,
    });
    expect(uncomparedOnly.json()).toMatchObject({ summary: { total: 1, matched: 0, mismatched: 0, uncompared: 1 } });
    expect(uncomparedOnly.json().comparisons.map((c: { runId: string }) => c.runId)).toEqual(["shadow-comp-4"]);

    const page1 = await app.inject({
      method: "GET",
      url: `${base}/shadow/comparisons?ruleId=${compareRule.id}&limit=2`,
      headers: browser,
    });
    expect(page1.json().comparisons.map((c: { runId: string }) => c.runId)).toEqual(["shadow-comp-4", "shadow-comp-3"]);
    expect(page1.json().nextCursor).toBe("shadow-comp-3");
    expect(page1.json().summary).toEqual({ total: 4, matched: 2, mismatched: 1, uncompared: 1 });
    const page2 = await app.inject({
      method: "GET",
      url: `${base}/shadow/comparisons?ruleId=${compareRule.id}&limit=2&cursor=shadow-comp-3`,
      headers: browser,
    });
    expect(page2.json().comparisons.map((c: { runId: string }) => c.runId)).toEqual(["shadow-comp-2", "shadow-comp-1"]);
    expect(page2.json().nextCursor).toBeNull();
    expect(page2.json().summary).toEqual({ total: 4, matched: 2, mismatched: 1, uncompared: 1 });

    expect(
      (
        await app.inject({
          method: "GET",
          url: `${base}/shadow/comparisons?ruleId=missing-rule`,
          headers: browser,
        })
      ).json(),
    ).toEqual({
      summary: { total: 0, matched: 0, mismatched: 0, uncompared: 0 },
      comparisons: [],
      nextCursor: null,
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${base}/shadow/comparisons?cursor=missing-cursor`,
          headers: browser,
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${base}/shadow/comparisons?matched=maybe`,
          headers: browser,
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${base}/shadow/comparisons?limit=0`,
          headers: browser,
        })
      ).statusCode,
    ).toBe(422);
  });

  it("blocks replays from active automation turns and shadow runs", async () => {
    const ruleResponse = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Replay guard rule", definition: buildThreeFailures() },
    });
    expect(ruleResponse.statusCode).toBe(201);
    const guardRule = ruleResponse.json().rule;
    const activeTurnSession = "66666666-6666-4666-8666-666666666666";
    await database.sql`
      INSERT INTO sessions (session_id, node_id, metadata, execution_registration_id)
      VALUES (${activeTurnSession}, 'auto-node', '[]', 'reg-active-turn-1')
    `;
    await database.sql`
      INSERT INTO steering_active_turns (session_id, registration_id, turn_id, delivery_ids, active)
      VALUES (${activeTurnSession}, 'reg-active-turn-1', 'turn-1', ARRAY['delivery-active-1'], TRUE)
    `;
    await database.sql`
      INSERT INTO automation_runs
        (run_id, rule_id, revision_id, trigger_id, dedupe_key, subject_kind, subject_id, subject_key,
         root_event_id, state, suppress_reason, result_ref, created_at)
      VALUES
        ('run-active-delivery', ${guardRule.id}, ${guardRule.revision.revisionId}, 'regular', 'active-delivery-key',
         'card', 'card-delivery', 'card-delivery', 'root-delivery', 'completed', NULL,
         ${database.sql.json({ deliveryId: "delivery-active-1" })}::jsonb, NOW() - interval '30 seconds'),
        ('replay-guard-target', ${guardRule.id}, ${guardRule.revision.revisionId}, 'failures', 'replay-guard-key',
         'card', 'card-replay', 'card-replay', 'root-replay', 'failed', NULL, NULL,
         NOW() - interval '55 seconds'),
        ('replay-shadow-1', ${guardRule.id}, ${guardRule.revision.revisionId}, 'regular', 'replay-shadow-key-1',
         'card', 'card-replay-shadow', 'card-replay-shadow', 'root-shadow-1', 'suppressed', 'shadow', NULL,
         NOW() - interval '50 seconds'),
        ('replay-shadow-2', ${guardRule.id}, ${guardRule.revision.revisionId}, 'regular', 'replay-shadow-key-2',
         'card', 'card-replay-shadow', 'card-replay-shadow', 'root-shadow-2', 'suppressed', 'coalesced',
         ${database.sql.json({ mode: "shadow", matched: true })}::jsonb, NOW() - interval '45 seconds')
    `;
    wakeCount = 0;
    const activeTurnReplay = await app.inject({
      method: "POST",
      url: `${base}/runs/replay-guard-target/replay`,
      headers: { "x-soulstream-agent-session-id": activeTurnSession },
    });
    expect(activeTurnReplay.statusCode).toBe(403);
    expect(wakeCount).toBe(0);

    for (const runId of ["replay-shadow-1", "replay-shadow-2"]) {
      const denied = await app.inject({ method: "POST", url: `${base}/runs/${runId}/replay`, headers: browser });
      expect(denied.statusCode).toBe(422);
    }
    expect(wakeCount).toBe(0);

    await database.sql`UPDATE steering_active_turns SET active = FALSE WHERE session_id = ${activeTurnSession}`;
    const allowed = await app.inject({
      method: "POST",
      url: `${base}/runs/replay-guard-target/replay`,
      headers: { "x-soulstream-agent-session-id": activeTurnSession },
    });
    expect(allowed.statusCode).toBe(202);
    expect(allowed.json()).toMatchObject({ replayOfRunId: "replay-guard-target" });
    expect(wakeCount).toBe(1);
  });

  it("guards the Phase 1B automation routes with admin and agent authorization", async () => {
    await database.sql`
      INSERT INTO cards (id, folder_id, position_key, title)
      VALUES ('card-auth-phase1b', 'auto-folder-phase1b', 'p3', 'Auth card')
    `;
    const requests = [
      { method: "GET" as const, url: `${base}/shadow/comparisons` },
      { method: "GET" as const, url: `${base}/cards/card-auth-phase1b/verdicts` },
      { method: "PUT" as const, url: `${base}/cards/card-auth-phase1b/head`, payload: { headSha: "auth-sha" } },
    ];
    for (const request of requests) {
      expect((await app.inject(request)).statusCode).toBe(401);
      expect((await app.inject({ ...request, headers: member })).statusCode).toBe(403);
      expect((await app.inject({ ...request, headers: restricted })).statusCode).toBe(403);
    }
    for (const request of requests) {
      expect((await app.inject({ ...request, headers: browser })).statusCode).toBe(200);
      expect((await app.inject({ ...request, headers: agent })).statusCode).toBe(200);
    }
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${base}/cards/card-auth-phase1b/state?unitKey=unit-a`,
          headers: restricted,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${base}/runs?unitKey=unit-a&suppressReason=shadow`,
          headers: member,
        })
      ).statusCode,
    ).toBe(403);
  });
});
