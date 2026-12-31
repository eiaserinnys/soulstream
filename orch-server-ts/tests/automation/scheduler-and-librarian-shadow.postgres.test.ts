import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "../page/page_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../../src/cards/card_control_plane_service.js";
import { appendCardEventTx } from "../card-work-postgres-fixture.js";
import * as repo from "../../src/automation/repository.js";
import { emitAutomationEventTx } from "../../src/automation/outbox.js";
import { AutomationEngine } from "../../src/automation/engine.js";
import { buildLibrarian } from "../../src/automation/presets.js";
import type { RuleDefinition, Sql } from "../../src/automation/types.js";
import { createMcpCentralService } from "../../src/mcp_central/service.js";
import {
  evaluateLibrarianSchedule,
  tickLibrarian,
  type LibrarianOptions,
} from "../../src/librarian/librarian.js";
import { listShadowComparisons } from "../../src/automation/run_service.js";

const FOLDER = "sched-folder";
const TRIAGE = "triage-agent";
const ADVISOR = "advisor-agent";
const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);

describe("automation scheduler, coalescing and librarian shadow", () => {
  let h: PagePostgresHarness;
  let cards: CardControlPlaneService;
  let ruleSeq = 0;
  let revisionSeq = 0;
  let currentNow = T0;
  let keys: object[];
  let grants: object[];
  const atomKeyId = "6780b7e2-5f6c-4d3f-9e26-3b4fba99c1a1";
  const atomSecretRef = `{{secret:atom-key-${atomKeyId}}}`;
  const atomKeyRecord = {
    id: atomKeyId,
    agent_id: "own",
    is_active: true,
    access_scope: "branches",
    api_managed: true,
    name: null,
  };
  const rootAtomNode = "b0e2b6c2-0e1c-4a6c-9f34-74a0e7e4f111";
  const childAtomNode = "b0e2b6c2-0e1c-4a6c-9f34-74a0e7e4f112";
  const projectAtomNode = "b0e2b6c2-0e1c-4a6c-9f34-74a0e7e4f113";
  const sendIntervention = vi.fn<
    (payload: Record<string, unknown>) => Promise<{ status: number; body: unknown }>
  >();
  const librarianSend = vi.fn<LibrarianOptions["send"]>();

  const librarianOptions: LibrarianOptions = {
    sql: async () => h.liveSql,
    hostSecrets: () => [],
    config: async () => ({ atom_enabled: true, atom_server_url: "https://atom.example.test" }),
    currentEmail: () => null,
    isAdminEmail: (email) => email === "admin@example.test",
    send: librarianSend,
  };
  const checks = () => ({
    config: librarianOptions.config,
    hostSecrets: librarianOptions.hostSecrets,
  });

  beforeAll(async () => {
    h = await createPagePostgresHarness({ currentSchema: true });
    cards = new CardControlPlaneService(createFolderContentSqlAdapter(h.liveSql), { appendEventTx: appendCardEventTx });
    const { sql } = h;
    await sql`INSERT INTO users(email,is_admin) VALUES ('admin@example.test',true),('reader@example.test',false)`;
    await sql`INSERT INTO folders(id,name,kind,parent_folder_id) VALUES
      ('private','Hidden title','normal',null),
      (${FOLDER},'Scheduled','normal',null),
      ('knowledge','Knowledge','knowledge',null),
      ('child','Child','normal','knowledge')`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) SELECT 'team','Secret name',id FROM users WHERE email='admin@example.test'`;
    await sql`INSERT INTO agent_profiles(agent_id,name) VALUES ('worker','Worker')`;
    await sql`INSERT INTO sessions(session_id,agent_id,node_id,pas_kind,status,folder_id,metadata) VALUES
      ('pas','team','one','team','completed','private',${sql.json([{ type: "persistent_session", value: { enabled: true } }])}),
      ('team-session','team','one','team','completed','private','[]'),
      ('worker-session','worker','one',NULL,'completed',NULL,'[]')`;
    await sql`INSERT INTO roles(name) VALUES ('limited')`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) SELECT id,'folder','private','view' FROM roles WHERE name='limited'`;
    const mcp = createMcpCentralService({ resolveSql: librarianOptions.sql });
    for (const node of ["one", "two"]) await mcp.addManagedNode(node);
    for (const server of ["atom", "own"]) {
      await mcp.putServer(server, {
        type: "streamable_http",
        node_scope: ["one", "two"],
        config: {
          url: "https://atom.example.test/mcp",
          headers: { "X-Api-Key": server === "own" ? atomSecretRef : "shared-value" },
        },
      });
    }
    await mcp.putProfile("profile", { mcp_servers: ["own"] });
    await mcp.setAgentBindings("team", { node_ids: ["one", "two"], mcp_profile_id: "profile" });
    await sql`INSERT INTO atom_profile_keys(profile_id,atom_key_id,mcp_server_id) VALUES ('profile',${atomKeyId},'own')`;
    await sql`INSERT INTO atom_branch_mappings(atom_node_id,atom_node_title,folder_id) VALUES
      (${rootAtomNode},'Knowledge','knowledge'),(${childAtomNode},'Child','child'),(${projectAtomNode},'Project','private')`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => Response.json(url.pathname.endsWith("/grants") ? grants : keys)),
    );
  }, 60000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await h?.cleanup();
  });

  beforeEach(async () => {
    const { sql } = h;
    ruleSeq = 0;
    revisionSeq = 0;
    currentNow = T0;
    keys = [atomKeyRecord];
    grants = [];
    sendIntervention.mockReset().mockResolvedValue({ status: 200, body: { outcome: "delivered", delivered: true } });
    librarianSend.mockReset().mockResolvedValue({ status: 200, body: { outcome: "delivered", delivered: true } });
    await sql`TRUNCATE automation_runs, automation_state, automation_events, automation_revisions, automation_rules,
      card_links, session_deliveries CASCADE`;
    await sql`DELETE FROM folder_operations`;
    await sql`DELETE FROM cards`;
    await sql`DELETE FROM system_settings WHERE setting_key IN ('automation','librarian','librarian_run','multi_user')`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','admin')`;
    await sql`UPDATE mcp_managed_nodes SET central_active=true, applied_mode='central',
      applied_revision=(SELECT current_revision FROM mcp_config_state WHERE id=1)`;
    await sql`DELETE FROM role_assignments WHERE principal_kind='agent_profile' OR role_id IN (SELECT id FROM roles WHERE name='limited')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT r.id,'agent_profile',p.principal_id FROM roles r,agent_profiles p WHERE r.name='limited' AND p.agent_id='team'`;
    await sql`UPDATE sessions SET pas_kind='team',status='completed',
      metadata='[{"type":"persistent_session","value":{"enabled":true}}]' WHERE session_id='pas'`;
    await sql`UPDATE sessions SET status='completed' WHERE session_id IN ('team-session','worker-session')`;
    await sql`DELETE FROM session_event_archives`;
    await sql`UPDATE folders SET archived=false WHERE id IN ('private','sched-folder')`;
    await sql`UPDATE folders SET settings=${sql.json({
      automationBindings: { triage: TRIAGE, advisor: ADVISOR },
    } as never)} WHERE id=${FOLDER}`;
    await sql`UPDATE mcp_profiles SET mcp_servers='["own"]' WHERE id='profile'`;
    await sql`UPDATE atom_profile_keys SET enabled=true,follow_kind='nobody',user_id=null`;
    await sql`UPDATE mcp_servers SET config=${sql.json({
      url: "https://atom.example.test/mcp",
      headers: { "X-Api-Key": atomSecretRef },
      allow_in_sandbox: true,
    })},node_overrides='{}' WHERE id='own'`;
    await sql`INSERT INTO mcp_secrets(name,value) VALUES (${`atom-key-${atomKeyId}`},'own-value')
      ON CONFLICT(name) DO UPDATE SET value=EXCLUDED.value`;
    await sql`INSERT INTO atom_connection(server_url,admin_key,import_decision,import_decided_at)
      VALUES ('https://atom.example.test','admin-value','skipped',now()) ON CONFLICT DO NOTHING`;
  });

  function makeEngine(): AutomationEngine {
    return new AutomationEngine({
      sql: h.sql as unknown as Sql,
      cards: async () => cards,
      warn: () => {},
      sendIntervention: sendIntervention as unknown as ConstructorParameters<typeof AutomationEngine>[0] extends infer O
        ? O extends { sendIntervention?: infer F } ? F : never
        : never,
      librarianChecks: checks,
      now: () => currentNow,
    });
  }

  async function createRule(
    definition: RuleDefinition,
    options: { scopeKind?: "folder" | "system"; presetId?: string; presetVersion?: number } = {},
  ) {
    ruleSeq += 1;
    revisionSeq += 1;
    const ruleId = `sched-rule-${ruleSeq}`;
    const revisionId = `sched-revision-${revisionSeq}`;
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

  async function ruleRuns(ruleId: string) {
    return h.sql<
      {
        run_id: string;
        state: string;
        suppress_reason: string | null;
        result_ref: Record<string, unknown> | null;
        input_snapshot: Record<string, unknown>;
      }[]
    >`SELECT * FROM automation_runs WHERE rule_id=${ruleId} ORDER BY created_at,run_id`;
  }

  async function intervalState(ruleId: string, triggerId = "regular") {
    const [row] = await h.sql<{
      next_run_at: Date | null;
      last_fired_at: Date | null;
      pending_since: Date | null;
      coalesced_fire_at: Date | null;
      data: Record<string, unknown>;
    }[]>`SELECT * FROM automation_state WHERE rule_id=${ruleId} AND trigger_id=${triggerId}`;
    return row;
  }

  it("fires interval triggers when due and coalesces missed periods into one run", async () => {
    await h.sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES ('librarian',${h.sql.json({ session_id: "team-session", interval_days: 30, card_limit: 50 })},'admin')`;
    const { ruleId } = await createRule({
      plane: "automation",
      trigger: {
        id: "regular",
        type: "interval",
        everySeconds: 60,
        first: "immediate",
        anchor: "last_fired",
        misfire: "coalesce",
      },
      when: { fact: "trigger.id", op: "eq", value: "regular" },
      then: [{
        type: "intervene_session",
        terminal: false,
        targetBinding: "librarian.team",
        messageTemplate: "주기 점검",
        deliveryIntent: "durable_next_turn",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    const engine = makeEngine();
    currentNow = T0;
    await engine.tick();
    const firstRuns = await ruleRuns(ruleId);
    expect(firstRuns).toHaveLength(1);
    const first = firstRuns[0]!;
    expect(first).toMatchObject({
      state: "completed",
      result_ref: { deliveryId: first.run_id, targetSessionId: "team-session", triggerId: "regular" },
    });
    const [firstDelivery] = await h.sql<{
      intent: string;
      target_session_id: string;
      source: string;
      payload: Record<string, unknown>;
    }[]>`SELECT intent,target_session_id,source,payload FROM session_deliveries WHERE delivery_id=${first.run_id}`;
    expect(firstDelivery).toMatchObject({
      intent: "durable_next_turn",
      target_session_id: "team-session",
      source: "automation",
    });
    expect(firstDelivery!.payload).toMatchObject({ text: "주기 점검", user: "system" });
    expect(sendIntervention).toHaveBeenCalledTimes(1);
    expect(sendIntervention.mock.calls[0]![0]).toMatchObject({
      agentSessionId: "team-session",
      delivery_id: first.run_id,
      delivery_intent: "durable_next_turn",
      text: "주기 점검",
    });
    let state = await intervalState(ruleId);
    expect(state?.last_fired_at?.getTime()).toBe(T0);
    expect(state?.next_run_at?.getTime()).toBe(T0 + 60000);

    currentNow = T0 + 30000;
    await engine.tick();
    expect(await ruleRuns(ruleId)).toHaveLength(1);

    currentNow = T0 + 360000;
    await engine.tick();
    const secondRuns = await ruleRuns(ruleId);
    expect(secondRuns).toHaveLength(2);
    const second = secondRuns[1]!;
    expect(second).toMatchObject({
      state: "completed",
      result_ref: { deliveryId: second.run_id, targetSessionId: "team-session" },
    });
    expect(sendIntervention).toHaveBeenCalledTimes(2);
    state = await intervalState(ruleId);
    expect(state?.last_fired_at?.getTime()).toBe(currentNow);
    expect(state?.next_run_at?.getTime()).toBe(currentNow + 60000);
    const deliveries = await h.sql<{ delivery_id: string }[]>`
      SELECT delivery_id FROM session_deliveries WHERE delivery_id IN (${first.run_id},${second.run_id})
      ORDER BY delivery_id`;
    expect(deliveries).toHaveLength(2);
  });

  it("applies event cooldown and coalesces pending events until the cooldown elapses", async () => {
    const { ruleId } = await createRule({
      plane: "automation",
      trigger: {
        id: "ev",
        type: "event",
        event: "card.status_entered",
        cooldownSeconds: 3600,
        onSuppressed: "coalesce",
      },
      when: { fact: "trigger.id", op: "eq", value: "ev" },
      then: [{
        type: "intervene_session",
        terminal: false,
        targetBinding: "card.assignee_session",
        messageTemplate: "상태 {{from}}->{{to}}",
        deliveryIntent: "durable_next_turn",
      }],
      cooldownSeconds: 0,
      maxPerDay: 100,
    });
    const sourceId = await createSystemCard();
    await h.sql`UPDATE cards SET status='running', assignee_kind='session', assignee_session_id='worker-session',
      version=version+1 WHERE id=${sourceId}`;
    const emit = (key: string, from: string, to: string) =>
      emitAutomationEventTx(h.sql as unknown as Sql, {
        sourceDedupeKey: key,
        eventType: "card.status_entered",
        subjectKind: "card",
        subjectId: sourceId,
        folderId: FOLDER,
        cardId: sourceId,
        actorKind: "system",
        payload: { from, to },
      });
    const engine = makeEngine();
    const T1 = T0 + 1_000_000;
    currentNow = T1;
    await emit("ev-1", "todo", "running");
    await engine.tick();
    expect(await ruleRuns(ruleId)).toHaveLength(1);
    expect(sendIntervention).toHaveBeenCalledTimes(1);
    let state = await intervalState(ruleId, "ev");
    expect(state?.last_fired_at?.getTime()).toBe(T1);
    expect(state?.pending_since).toBeNull();
    expect(state?.coalesced_fire_at).toBeNull();

    currentNow = T1 + 600000;
    await emit("ev-2", "running", "review");
    await engine.tick();
    expect(await ruleRuns(ruleId)).toHaveLength(1);
    expect(sendIntervention).toHaveBeenCalledTimes(1);
    state = await intervalState(ruleId, "ev");
    expect(state?.pending_since?.getTime()).toBe(T1 + 600000);
    expect(state?.coalesced_fire_at?.getTime()).toBe(T1 + 3_600_000);
    expect(state?.data).toMatchObject({ pending: { event: { payload: { from: "running", to: "review" } } } });

    currentNow = T1 + 900000;
    await emit("ev-3", "review", "done");
    await engine.tick();
    expect(await ruleRuns(ruleId)).toHaveLength(1);
    state = await intervalState(ruleId, "ev");
    expect(state?.pending_since?.getTime()).toBe(T1 + 600000);
    expect(state?.coalesced_fire_at?.getTime()).toBe(T1 + 3_600_000);

    currentNow = T1 + 3_700_000;
    await engine.tick();
    const runs = await ruleRuns(ruleId);
    expect(runs).toHaveLength(2);
    const merged = runs[1]!;
    expect(merged).toMatchObject({ state: "completed" });
    expect(merged.input_snapshot).toMatchObject({
      event: { payload: { from: "review", to: "done" }, folderId: FOLDER, cardId: sourceId },
    });
    expect(sendIntervention).toHaveBeenCalledTimes(2);
    expect(String(sendIntervention.mock.calls[1]![0].text)).toContain("done");
    expect(String(sendIntervention.mock.calls[1]![0].text)).toContain("review");
    state = await intervalState(ruleId, "ev");
    expect(state?.pending_since).toBeNull();
    expect(state?.coalesced_fire_at).toBeNull();
    expect(state?.last_fired_at?.getTime()).toBe(currentNow);
    expect((state?.data ?? {}).pending).toBeUndefined();
    const [delivery] = await h.sql<{ intent: string }[]>`
      SELECT intent FROM session_deliveries WHERE delivery_id=${merged.run_id}`;
    expect(delivery).toMatchObject({ intent: "durable_next_turn" });
  });

  it("emits librarian.reply_recorded for a direct person reply", async () => {
    const cardId = await createSystemCard();
    await h.sql`UPDATE cards SET external_refs=${h.sql.json([{ system: "atom", kind: "question", id: "q-1" }])}
      WHERE id=${cardId}`;
    await cards.addComment({
      actorKind: "user",
      actorSessionId: null,
      actorUserId: "admin@example.test",
      cardId,
      body: "사람 답변",
      idempotencyKey: "direct-reply-1",
    });
    const events = await h.sql<{ subject_id: string; payload: Record<string, unknown> }[]>`
      SELECT subject_id,payload FROM automation_events
      WHERE event_type='librarian.reply_recorded' AND card_id=${cardId}`;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ subject_id: cardId });
    expect(typeof events[0]!.payload.comment_id).toBe("string");
  });

  it("compares librarian@1 in shadow with zero side effects and leaves tickLibrarian unchanged", async () => {
    await h.sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES ('librarian',${h.sql.json({ session_id: "pas", interval_days: 30, card_limit: 50 })},'admin')`;
    const { ruleId } = await createRule(buildLibrarian({ mode: "shadow", intervalDays: 30, cardLimit: 50 }), {
      scopeKind: "system",
      presetId: "librarian@1",
      presetVersion: 1,
    });
    currentNow = T0;
    const beforeCards = await h.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM cards`;
    await makeEngine().tick();
    const runs = await ruleRuns(ruleId);
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    expect(run).toMatchObject({ state: "suppressed", suppress_reason: "shadow" });
    expect(run.result_ref).toEqual({
      mode: "shadow",
      presetId: "librarian@1",
      matched: true,
      mismatchFields: [],
      sideEffectsExecuted: false,
      evaluatedAt: new Date(T0).toISOString(),
      automationDecision: {
        triggerId: "regular",
        wouldFire: true,
        reason: null,
        targetSessionId: "pas",
        nextRunAt: new Date(T0 + 30 * 86400000).toISOString(),
      },
      legacyDecision: {
        wouldFire: true,
        triggerKind: "regular",
        reason: null,
        sessionId: "pas",
        nextRunAt: new Date(T0 + 30 * 86400000).toISOString(),
        regularAt: new Date(T0).toISOString(),
        extraAt: null,
        hasPendingReply: false,
      },
    });
    expect(sendIntervention).not.toHaveBeenCalled();
    expect(await h.sql`SELECT 1 FROM session_deliveries`).toHaveLength(0);
    expect(await h.sql`SELECT 1 FROM system_settings WHERE setting_key='librarian_run'`).toHaveLength(0);
    expect(await h.sql`SELECT 1 FROM automation_events WHERE event_type='automation.run_suppressed'`).toHaveLength(0);
    expect(await h.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM cards`).toEqual(beforeCards);

    const evaluation = await evaluateLibrarianSchedule(h.liveSql, checks(), T0);
    expect(evaluation).toMatchObject({
      wouldFire: true,
      triggerKind: "regular",
      reason: null,
      sessionId: "pas",
      nextRunAt: new Date(T0 + 30 * 86400000).toISOString(),
      regularAt: new Date(T0).toISOString(),
      extraAt: null,
      hasPendingReply: false,
    });

    await tickLibrarian(librarianOptions, T0);
    expect(librarianSend).toHaveBeenCalledTimes(1);
    const [librarianRun] = await h.sql<{ value: Record<string, unknown> }[]>`
      SELECT value FROM system_settings WHERE setting_key='librarian_run'`;
    expect(librarianRun?.value).toMatchObject({
      last_result: "started",
      last_run_at: new Date(T0).toISOString(),
      regular_at: new Date(T0).toISOString(),
    });
  });

  it("records librarian shadow mismatches when the legacy check refuses", async () => {
    await h.sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES ('librarian',${h.sql.json({ session_id: "pas", interval_days: 30, card_limit: 50 })},'admin')`;
    await h.sql`UPDATE sessions SET status='running' WHERE session_id='pas'`;
    const { ruleId } = await createRule(buildLibrarian({ mode: "shadow", intervalDays: 30, cardLimit: 50 }), {
      scopeKind: "system",
      presetId: "librarian@1",
      presetVersion: 1,
    });
    currentNow = T0;
    await makeEngine().tick();
    const runs = await ruleRuns(ruleId);
    expect(runs).toHaveLength(1);
    const resultRef = runs[0]!.result_ref!;
    expect(runs[0]).toMatchObject({ state: "suppressed", suppress_reason: "shadow" });
    expect(resultRef).toMatchObject({
      mode: "shadow",
      presetId: "librarian@1",
      matched: false,
      sideEffectsExecuted: false,
      evaluatedAt: new Date(T0).toISOString(),
      automationDecision: { triggerId: "regular", wouldFire: false, targetSessionId: "pas" },
      legacyDecision: {
        wouldFire: false,
        triggerKind: "regular",
        reason: "busy",
        sessionId: "pas",
        hasPendingReply: false,
      },
    });
    expect(resultRef.mismatchFields).toEqual(expect.arrayContaining(["reason"]));
    expect(sendIntervention).not.toHaveBeenCalled();
    expect(await h.sql`SELECT 1 FROM session_deliveries`).toHaveLength(0);
    expect(await h.sql`SELECT 1 FROM system_settings WHERE setting_key='librarian_run'`).toHaveLength(0);
  });

  it("suppresses tickLibrarian while a live librarian@1 rule is active and records librarian_run", async () => {
    await h.sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES ('librarian',${h.sql.json({ session_id: "pas", interval_days: 30, card_limit: 50 })},'admin')`;
    const { ruleId } = await createRule(buildLibrarian({ mode: "live", intervalDays: 30, cardLimit: 50 }), {
      scopeKind: "system",
      presetId: "librarian@1",
      presetVersion: 1,
    });
    currentNow = T0;
    await tickLibrarian(librarianOptions, T0);
    expect(librarianSend).not.toHaveBeenCalled();
    expect(await h.sql`SELECT 1 FROM system_settings WHERE setting_key='librarian_run'`).toHaveLength(0);

    await makeEngine().tick();
    const runs = await ruleRuns(ruleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: "completed" });
    expect(sendIntervention).toHaveBeenCalledTimes(1);
    expect(sendIntervention.mock.calls[0]![0]).toMatchObject({ agentSessionId: "pas" });
    const [librarianRun] = await h.sql<{ value: Record<string, unknown> }[]>`
      SELECT value FROM system_settings WHERE setting_key='librarian_run'`;
    expect(librarianRun?.value).toMatchObject({
      last_run_at: new Date(T0).toISOString(),
      regular_at: new Date(T0).toISOString(),
      last_result: "started",
      reason: null,
    });
  });

  it("matches librarian@1 shadow comparisons when the librarian is not configured", async () => {
    const { ruleId } = await createRule(buildLibrarian({ mode: "shadow", intervalDays: 30, cardLimit: 50 }), {
      scopeKind: "system",
      presetId: "librarian@1",
      presetVersion: 1,
    });
    currentNow = T0;
    await makeEngine().tick();
    await h.sql`INSERT INTO system_settings(setting_key,value,updated_by)
      VALUES ('librarian',${h.sql.json({ session_id: null, interval_days: 30, card_limit: 50 })},'admin')`;
    currentNow = T0 + 30 * 86400000;
    await makeEngine().tick();

    const runs = await ruleRuns(ruleId);
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      expect(run).toMatchObject({ state: "suppressed", suppress_reason: "shadow" });
      expect(run.result_ref).toMatchObject({
        mode: "shadow",
        presetId: "librarian@1",
        matched: true,
        mismatchFields: [],
      });
    }
    const summary = await listShadowComparisons(
      { sql: h.sql as never, identity: { email: "admin@example.test" }, channel: "system" },
      { ruleId },
    );
    expect(summary.summary).toMatchObject({ total: 2, matched: 2, mismatched: 0 });
  });

  it("records non-librarian shadow runs without executing side effects", async () => {
    const { ruleId } = await createRule({
      plane: "automation",
      trigger: { id: "ev", type: "event", event: "card.status_entered" },
      mode: "shadow",
      when: { fact: "trigger.id", op: "eq", value: "ev" },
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
    const sourceId = await createSystemCard();
    const beforeCards = await h.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM cards`;
    currentNow = T0;
    await emitAutomationEventTx(h.sql as unknown as Sql, {
      sourceDedupeKey: "shadow-event",
      eventType: "card.status_entered",
      subjectKind: "card",
      subjectId: sourceId,
      folderId: FOLDER,
      cardId: sourceId,
      actorKind: "system",
      payload: { from: "todo", to: "running" },
    });
    await makeEngine().tick();
    const runs = await ruleRuns(ruleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: "suppressed", suppress_reason: "shadow" });
    expect(runs[0]!.result_ref).toMatchObject({
      mode: "shadow",
      presetId: null,
      matched: null,
      mismatchFields: [],
      sideEffectsExecuted: false,
      evaluatedAt: new Date(T0).toISOString(),
      automationDecision: { triggerId: "ev", wouldFire: true, reason: null },
      legacyDecision: null,
    });
    expect(await h.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM cards`).toEqual(beforeCards);
    expect(await h.sql`SELECT 1 FROM automation_events WHERE event_type='automation.run_suppressed'`).toHaveLength(0);
    expect(sendIntervention).not.toHaveBeenCalled();
  });
});
