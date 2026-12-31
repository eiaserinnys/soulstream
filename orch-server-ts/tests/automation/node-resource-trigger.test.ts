import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";

import { createPagePostgresHarness, type PagePostgresHarness } from "../page/page_postgres_harness.js";
import * as repo from "../../src/automation/repository.js";
import { emitAutomationEventTx } from "../../src/automation/outbox.js";
import { AutomationEngine } from "../../src/automation/engine.js";
import {
  invalidateNodeResourceTriggerCache,
  NodeResourceAutomationEvaluator,
} from "../../src/automation/node_resource_evaluator.js";
import { allPresets, validateRuleDefinition } from "../../src/automation/catalog.js";
import { parsePreset, presetDefinition } from "../../src/automation/proposal_service.js";
import { catalogResponse } from "../../src/automation/service.js";
import type { RuleDefinition, Sql } from "../../src/automation/types.js";
import type { ResumableCardsSummary } from "../../src/node/resumable_cards_lookup.js";

const BASE = Date.parse("2026-12-31T00:00:00.000Z");
const GIB = 1024 ** 3;
const EPS = "agent-default";

describe("node resource automation trigger", () => {
  let h: PagePostgresHarness;
  let now = BASE;
  let ruleSeq = 0;
  let revisionSeq = 0;

  beforeAll(async () => {
    h = await createPagePostgresHarness({ currentSchema: true });
  }, 60000);

  afterAll(async () => h?.cleanup());

  beforeEach(async () => {
    await h.sql`TRUNCATE automation_runs, automation_state, automation_events, automation_revisions, automation_rules,
      card_links, folder_operations, cards, sessions, folders, session_deliveries CASCADE`;
    await h.sql`DELETE FROM system_settings WHERE setting_key='automation'`;
    now = BASE;
    ruleSeq = 0;
    revisionSeq = 0;
    invalidateNodeResourceTriggerCache();
  });

  function resources(options: {
    cpu?: number;
    cores?: number;
    loadAvg1m?: number | null;
    memory?: number;
    availableGib?: number;
    disk?: number;
    diskAvailableGib?: number;
  } = {}): NodeResourceSnapshot {
    const cpu = options.cpu ?? 20;
    const memory = options.memory ?? 30;
    const disk = options.disk ?? 40;
    const availableGib = options.availableGib ?? 8;
    const diskAvailableGib = options.diskAvailableGib ?? 20;
    return {
      collectedAt: new Date(now).toISOString(),
      cpu: {
        usagePercent: cpu,
        cores: options.cores ?? 4,
        loadAvg1m: options.loadAvg1m === undefined ? 0.5 : options.loadAvg1m,
      },
      memory: {
        usagePercent: memory,
        usedBytes: 1,
        availableBytes: availableGib * GIB,
        totalBytes: 16 * GIB,
      },
      disk: {
        path: "/",
        usagePercent: disk,
        usedBytes: 1,
        availableBytes: diskAvailableGib * GIB,
        totalBytes: 100 * GIB,
      },
      diskQueue: null,
    };
  }

  function alertDefinition(input: {
    trigger: Record<string, unknown>;
    when?: RuleDefinition["when"];
    messageTemplate?: string;
    cooldownSeconds?: number;
    maxPerDay?: number;
  }): RuleDefinition {
    return {
      plane: "automation",
      trigger: { id: "alert", ...input.trigger } as never,
      when: input.when ?? { fact: "node.id", op: "exists", value: true },
      then: [{
        type: "intervene_session",
        terminal: false,
        targetBinding: "pas.node_alerts",
        messageTemplate: input.messageTemplate ?? "경고 {{nodeLabel}} {{currentValue}}",
      }],
      cooldownSeconds: input.cooldownSeconds ?? 0,
      maxPerDay: input.maxPerDay ?? 100,
    };
  }

  async function createRule(definition: RuleDefinition) {
    ruleSeq += 1;
    revisionSeq += 1;
    const ruleId = `node-resource-rule-${ruleSeq}`;
    const revisionId = `node-resource-revision-${revisionSeq}`;
    await repo.createRule(h.sql, {
      ruleId,
      name: ruleId,
      scopeKind: "system",
      ownerKind: "system",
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

  async function seedPersistentSession(
    sessionId: string,
    agentId: string,
    settings?: Record<string, unknown>,
    enabled = true,
  ) {
    const metadata = [
      { type: "persistent_session", value: { enabled } },
      ...(settings === undefined ? [] : [{ type: "persistent_settings", value: settings }]),
    ];
    await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,metadata)
      VALUES(${sessionId},'node-a',${agentId},'idle',${h.sql.json(metadata as never)})`;
  }

  function sendSpy() {
    const calls: Record<string, unknown>[] = [];
    const fn = vi.fn(async (payload: Record<string, unknown>) => {
      calls.push(payload);
      return { status: 200, body: { outcome: "delivered", delivered: true } };
    });
    return { fn, calls };
  }

  function makeEngine(options: {
    sendIntervention?: ReturnType<typeof sendSpy>["fn"];
    defaultPasAgentId?: string | null;
  } = {}): AutomationEngine {
    return new AutomationEngine({
      sql: h.sql as unknown as Sql,
      cards: async () => ({ createAutomationLinkedCard: async () => ({ cardId: "unused" }) }),
      warn: () => {},
      now: () => now,
      defaultPasAgentId: options.defaultPasAgentId === undefined ? EPS : options.defaultPasAgentId,
      ...(options.sendIntervention ? { sendIntervention: options.sendIntervention } : {}),
    });
  }

  function makeEvaluator(options: {
    listResumableCards?: (nodeId: string) => Promise<ResumableCardsSummary> | ResumableCardsSummary;
    wake?: () => void;
  } = {}): NodeResourceAutomationEvaluator {
    return new NodeResourceAutomationEvaluator({
      sql: h.sql as unknown as Sql,
      nowMs: () => now,
      wake: options.wake ?? (() => {}),
      ...(options.listResumableCards ? { listResumableCards: options.listResumableCards } : {}),
      warn: () => {},
    });
  }

  async function eventsOfType(eventType: string) {
    return h.sql<{ event_id: string; subject_id: string; payload: Record<string, unknown> }[]>`
      SELECT event_id, subject_id, payload FROM automation_events
      WHERE event_type=${eventType} ORDER BY event_id`;
  }

  async function ruleRuns(ruleId: string) {
    return h.sql<
      { run_id: string; state: string; suppress_reason: string | null; subject_id: string; subject_key: string; result_ref: Record<string, unknown> | null }[]
    >`SELECT run_id, state, suppress_reason, subject_id, subject_key, result_ref FROM automation_runs
      WHERE rule_id=${ruleId} ORDER BY created_at, run_id`;
  }

  it("fires sustained CPU alerts, suppresses duplicates for 30 minutes, re-fires, and emits recovery after the margin", async () => {
    await seedPersistentSession("pas-1", EPS);
    const rule = await createRule(alertDefinition({
      trigger: {
        id: "cpu",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 90,
        loadPerCoreThreshold: 2,
        sustainedSeconds: 180,
        recoveryMarginPercent: 5,
        cooldownSeconds: 1800,
      },
      cooldownSeconds: 1800,
      maxPerDay: 48,
      messageTemplate: "CPU {{nodeLabel}} {{reasonSummary}} {{currentValue}} {{thresholdValue}} {{sustainedText}}",
    }));
    const sends = sendSpy();
    const engine = makeEngine({ sendIntervention: sends.fn });
    const evaluator = makeEvaluator();

    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95, loadAvg1m: 1 }), "node-a");
    expect(await eventsOfType("node.resource_threshold_exceeded")).toHaveLength(0);

    now += 60_000;
    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95, loadAvg1m: 1 }), "node-a");
    expect(await eventsOfType("node.resource_threshold_exceeded")).toHaveLength(0);

    now += 60_000;
    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95, loadAvg1m: 1 }), "node-a");
    expect(await eventsOfType("node.resource_threshold_exceeded")).toHaveLength(0);

    now += 60_000;
    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95, loadAvg1m: 1 }), "node-a");
    const alerts = await eventsOfType("node.resource_threshold_exceeded");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      subject_id: "node-a",
      payload: {
        targetRuleId: rule.ruleId,
        targetTriggerId: "cpu",
        nodeId: "node-a",
        nodeLabel: "node-a",
        metric: "cpu",
        triggerReason: "usage_percent",
        currentValue: "95%",
        thresholdValue: "90%",
        sustainedText: "3분",
      },
    });

    await engine.tick();
    let runs = await ruleRuns(rule.ruleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: "completed", subject_id: "node-a", subject_key: "node-a:cpu" });
    expect(sends.calls).toHaveLength(1);
    expect(String(sends.calls[0]!.text)).toContain("95%");

    await emitAutomationEventTx(h.sql as unknown as Sql, {
      sourceDedupeKey: `manual-duplicate-${rule.ruleId}`,
      eventType: "node.resource_threshold_exceeded",
      subjectKind: "node",
      subjectId: "node-a",
      actorKind: "system",
      payload: alerts[0]!.payload,
    });
    await engine.tick();
    runs = await ruleRuns(rule.ruleId);
    expect(runs.filter((run) => run.state === "suppressed" && run.suppress_reason === "rate_limited")).toHaveLength(1);
    expect(sends.calls).toHaveLength(1);

    now += 60_000;
    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95, loadAvg1m: 1 }), "node-a");
    expect(await eventsOfType("node.resource_threshold_exceeded")).toHaveLength(1);

    now += 1_740_000;
    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95, loadAvg1m: 1 }), "node-a");
    expect(await eventsOfType("node.resource_threshold_exceeded")).toHaveLength(2);
    await engine.tick();
    expect(sends.calls).toHaveLength(2);

    now += 10_000;
    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 85, loadAvg1m: 1 }), "node-a");
    const recovered = await eventsOfType("node.resource_recovered");
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({
      subject_id: "node-a",
      payload: {
        targetRuleId: rule.ruleId,
        targetTriggerId: "cpu",
        metric: "cpu",
      },
    });
  });

  it("fires memory and disk alerts from their own thresholds", async () => {
    const memoryRule = await createRule(alertDefinition({
      trigger: {
        id: "memory",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "memory",
        usagePercentThreshold: 90,
        minAvailableGib: 1,
        sustainedSeconds: 120,
        recoveryMarginPercent: 5,
        cooldownSeconds: 1800,
      },
      cooldownSeconds: 1800,
      maxPerDay: 48,
    }));
    const diskRule = await createRule(alertDefinition({
      trigger: {
        id: "disk",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "disk",
        usagePercentThreshold: 90,
        minAvailableGib: 5,
        sustainedSeconds: 60,
        recoveryMarginPercent: 5,
        cooldownSeconds: 1800,
      },
      cooldownSeconds: 1800,
      maxPerDay: 48,
    }));
    const evaluator = makeEvaluator();
    const overloaded = resources({ cpu: 10, memory: 95, availableGib: 0.5, disk: 95, diskAvailableGib: 2 });

    await evaluator.evaluateHeartbeat("node-a", overloaded, "node-a");
    now += 60_000;
    await evaluator.evaluateHeartbeat("node-a", overloaded, "node-a");
    expect((await eventsOfType("node.resource_threshold_exceeded")).map((event) => event.payload.metric)).toEqual(["disk"]);

    now += 60_000;
    await evaluator.evaluateHeartbeat("node-a", overloaded, "node-a");
    const events = await eventsOfType("node.resource_threshold_exceeded");
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.payload.targetRuleId).sort()).toEqual([diskRule.ruleId, memoryRule.ruleId].sort());
    expect(events.map((event) => event.payload.metric).sort()).toEqual(["disk", "memory"]);
  });

  it("keeps alerting at the exact threshold when recoveryMarginPercent is 0", async () => {
    await createRule(alertDefinition({
      trigger: {
        id: "cpu",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 90,
        loadPerCoreThreshold: null,
        sustainedSeconds: 0,
        recoveryMarginPercent: 0,
        cooldownSeconds: 0,
      },
      cooldownSeconds: 0,
    }));
    const evaluator = makeEvaluator();

    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 90 }), "node-a");
    expect(await eventsOfType("node.resource_threshold_exceeded")).toHaveLength(1);

    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 90 }), "node-a");
    expect(await eventsOfType("node.resource_recovered")).toHaveLength(0);

    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 89 }), "node-a");
    expect(await eventsOfType("node.resource_recovered")).toHaveLength(1);
  });

  it("publishes low-load events only when resumable cards exist and includes their summary", async () => {
    await seedPersistentSession("pas-1", EPS);
    let summary: ResumableCardsSummary = { onHoldCount: 0, queuedCount: 0, candidates: [] };
    const rule = await createRule(alertDefinition({
      trigger: {
        id: "low_load",
        type: "node_resource",
        condition: "low_load",
        cpuMaxUsagePercent: 30,
        memoryMaxUsagePercent: 50,
        diskMaxUsagePercent: 80,
        sustainedSeconds: 600,
        cooldownSeconds: 3600,
      },
      cooldownSeconds: 3600,
      maxPerDay: 24,
      messageTemplate: "여유 {{nodeLabel}} {{sustainedText}} {{resourcesSummary}}{{resumableSummaryBlock}}",
    }));
    const sends = sendSpy();
    const engine = makeEngine({ sendIntervention: sends.fn });
    const evaluator = makeEvaluator({ listResumableCards: async () => summary });
    const idle = resources({ cpu: 10, memory: 20, disk: 30 });

    await evaluator.evaluateHeartbeat("node-a", idle, "node-a");
    for (let step = 1; step <= 10; step += 1) {
      now += 60_000;
      await evaluator.evaluateHeartbeat("node-a", idle, "node-a");
    }
    expect(await eventsOfType("node.resource_low_load")).toHaveLength(0);

    summary = {
      onHoldCount: 0,
      queuedCount: 1,
      candidates: [{ id: "card-42", number: 42, title: "대기 작업", status: "queued", folderName: "업무" }],
    };
    now += 1_000;
    await evaluator.evaluateHeartbeat("node-a", idle, "node-a");
    const low = await eventsOfType("node.resource_low_load");
    expect(low).toHaveLength(1);
    expect(low[0]!.payload).toMatchObject({
      targetRuleId: rule.ruleId,
      targetTriggerId: "low_load",
      nodeId: "node-a",
      nodeLabel: "node-a",
      sustainedText: "10분 1초",
      resourcesSummary: "CPU 10%, RAM 20%, DISK 30%",
    });
    expect(String(low[0]!.payload.resumableSummaryBlock)).toContain("재개 후보 카드: 보류 0건, 대기 1건");
    expect(String(low[0]!.payload.resumableSummaryBlock)).toContain("#42 [대기] 대기 작업 (업무)");

    await engine.tick();
    expect(sends.calls).toHaveLength(1);
    expect(String(sends.calls[0]!.text)).toContain("재개 후보 카드: 보류 0건, 대기 1건");
  });

  it("fans out pas.node_alerts interventions to every enabled persistent session", async () => {
    await seedPersistentSession("pas-a", EPS);
    await seedPersistentSession("pas-b", "agent-other", { notify_node_connected: true });
    await seedPersistentSession("pas-off", "agent-other", { notify_node_connected: false });
    await seedPersistentSession("pas-disabled", EPS, undefined, false);
    const rule = await createRule(alertDefinition({
      trigger: {
        id: "cpu",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 90,
        sustainedSeconds: 0,
        cooldownSeconds: 0,
      },
      cooldownSeconds: 0,
      messageTemplate: "알림 {{nodeLabel}}",
    }));
    const sends = sendSpy();
    const engine = makeEngine({ sendIntervention: sends.fn });
    const evaluator = makeEvaluator();

    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95 }), "node-a");
    await engine.tick();

    const runs = await ruleRuns(rule.ruleId);
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    expect(run.state).toBe("completed");
    expect(sends.calls.map((call) => call.agentSessionId).sort()).toEqual(["pas-a", "pas-b"]);
    for (const sessionId of ["pas-a", "pas-b"]) {
      const sent = sends.calls.find((call) => call.agentSessionId === sessionId)!;
      const deliveryId = `${run.run_id}:${sessionId}`;
      expect(sent.delivery_id).toBe(deliveryId);
      const [delivery] = await h.sql<
        { target_session_id: string; relation_key: string; completion_id: string }[]
      >`SELECT target_session_id, relation_key, completion_id FROM session_deliveries WHERE delivery_id=${deliveryId}`;
      expect(delivery).toMatchObject({
        target_session_id: sessionId,
        relation_key: deliveryId,
        completion_id: deliveryId,
      });
    }
    expect(run.result_ref).toMatchObject({ targetSessionIds: ["pas-a", "pas-b"] });
  });

  it("keeps the rule healthy when pas.node_alerts has no target session", async () => {
    const rule = await createRule(alertDefinition({
      trigger: {
        id: "cpu",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 90,
        sustainedSeconds: 0,
        cooldownSeconds: 0,
      },
      cooldownSeconds: 0,
    }));
    const engine = makeEngine({ sendIntervention: sendSpy().fn });
    const evaluator = makeEvaluator();

    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95 }), "node-a");
    await engine.tick();

    const runs = await ruleRuns(rule.ruleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: "suppressed", suppress_reason: "setup_required" });
    const [row] = await h.sql<{ health_state: string }[]>`
      SELECT health_state FROM automation_rules WHERE rule_id=${rule.ruleId}`;
    expect(row?.health_state).toBe("healthy");
  });

  it("filters node_resource events with node facts", async () => {
    await seedPersistentSession("pas-a", EPS);
    const rule = await createRule(alertDefinition({
      trigger: {
        id: "cpu",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 90,
        sustainedSeconds: 0,
        cooldownSeconds: 0,
      },
      cooldownSeconds: 0,
      when: {
        and: [
          { fact: "node.id", op: "eq", value: "node-a" },
          { fact: "node.metric", op: "eq", value: "cpu" },
          { fact: "node.triggerReason", op: "eq", value: "usage_percent" },
        ],
      },
    }));
    const sends = sendSpy();
    const engine = makeEngine({ sendIntervention: sends.fn });
    const evaluator = makeEvaluator();

    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 95 }), "node-a");
    await evaluator.evaluateHeartbeat("node-b", resources({ cpu: 95 }), "node-b");
    await engine.tick();

    expect(sends.calls.map((call) => call.agentSessionId)).toEqual(["pas-a"]);
    const runs = await ruleRuns(rule.ruleId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: "completed", subject_id: "node-a", subject_key: "node-a:cpu" });
  });

  it("matches each node_resource rule only to its own trigger events", async () => {
    await seedPersistentSession("pas-a", EPS);
    const ruleA = await createRule(alertDefinition({
      trigger: {
        id: "cpu",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 90,
        sustainedSeconds: 0,
        cooldownSeconds: 0,
      },
      cooldownSeconds: 0,
      messageTemplate: "A {{currentValue}}",
    }));
    const ruleB = await createRule(alertDefinition({
      trigger: {
        id: "cpu_high",
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 95,
        sustainedSeconds: 0,
        cooldownSeconds: 0,
      },
      cooldownSeconds: 0,
      messageTemplate: "B {{currentValue}}",
    }));
    const sends = sendSpy();
    const engine = makeEngine({ sendIntervention: sends.fn });
    const evaluator = makeEvaluator();

    await evaluator.evaluateHeartbeat("node-a", resources({ cpu: 96 }), "node-a");
    const events = await eventsOfType("node.resource_threshold_exceeded");
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.payload.targetRuleId).sort()).toEqual([ruleA.ruleId, ruleB.ruleId].sort());

    await engine.tick();
    expect(await ruleRuns(ruleA.ruleId)).toHaveLength(1);
    expect(await ruleRuns(ruleB.ruleId)).toHaveLength(1);
    expect(sends.calls).toHaveLength(2);
    expect(sends.calls.map((call) => String(call.text).slice(0, 2)).sort()).toEqual(["A ", "B "]);
  });

  it("defines the five node resource presets and rejects invalid node_resource triggers", () => {
    const presetIds = [
      "node-resource-cpu-alert@1",
      "node-resource-memory-alert@1",
      "node-resource-disk-alert@1",
      "node-resource-recovered@1",
      "node-resource-low-load@1",
    ];
    for (const id of presetIds) expect(allPresets).toContain(id);
    const catalog = catalogResponse();
    expect(catalog.triggers).toContain("node_resource");
    for (const id of presetIds) expect(catalog.presets).toContain(id);

    const cpu = presetDefinition(parsePreset("node-resource-cpu-alert@1"));
    expect(validateRuleDefinition(cpu).success).toBe(true);
    expect(cpu).toMatchObject({
      plane: "automation",
      cooldownSeconds: 1800,
      maxPerDay: 48,
      trigger: {
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 90,
        loadPerCoreThreshold: 2,
        sustainedSeconds: 180,
        recoveryMarginPercent: 5,
        cooldownSeconds: 1800,
      },
      when: { fact: "node.id", op: "exists", value: true },
      then: [{ type: "intervene_session", targetBinding: "pas.node_alerts" }],
    });
    expect((cpu.then[0] as { messageTemplate: string }).messageTemplate).toContain("[노드 자원 경고]");

    const memory = presetDefinition(parsePreset("node-resource-memory-alert@1"));
    expect(validateRuleDefinition(memory).success).toBe(true);
    expect(memory).toMatchObject({
      cooldownSeconds: 1800,
      maxPerDay: 48,
      trigger: { condition: "threshold_exceeded", metric: "memory", usagePercentThreshold: 90, minAvailableGib: 1, sustainedSeconds: 120 },
    });

    const disk = presetDefinition(parsePreset("node-resource-disk-alert@1"));
    expect(validateRuleDefinition(disk).success).toBe(true);
    expect(disk).toMatchObject({
      cooldownSeconds: 1800,
      maxPerDay: 48,
      trigger: { condition: "threshold_exceeded", metric: "disk", usagePercentThreshold: 90, minAvailableGib: 5, sustainedSeconds: 60 },
    });

    const recovered = presetDefinition(parsePreset("node-resource-recovered@1"));
    expect(validateRuleDefinition(recovered).success).toBe(true);
    expect(recovered).toMatchObject({
      cooldownSeconds: 0,
      maxPerDay: 96,
      trigger: { condition: "recovered", metric: "any", sustainedSeconds: 0, cooldownSeconds: 0 },
    });

    const lowLoad = presetDefinition(parsePreset("node-resource-low-load@1"));
    expect(validateRuleDefinition(lowLoad).success).toBe(true);
    expect(lowLoad).toMatchObject({
      cooldownSeconds: 3600,
      maxPerDay: 24,
      trigger: {
        condition: "low_load",
        cpuMaxUsagePercent: 30,
        memoryMaxUsagePercent: 50,
        diskMaxUsagePercent: 80,
        sustainedSeconds: 600,
      },
    });

    expect(validateRuleDefinition({
      ...cpu,
      trigger: { ...(cpu.trigger as Record<string, unknown>), metric: "any" },
    }).success).toBe(false);
    expect(validateRuleDefinition({
      ...lowLoad,
      trigger: { ...(lowLoad.trigger as Record<string, unknown>), metric: "cpu" },
    }).success).toBe(false);
    expect(validateRuleDefinition({
      ...recovered,
      trigger: { ...(recovered.trigger as Record<string, unknown>), metric: "cpu" },
    }).success).toBe(false);
  });
});
