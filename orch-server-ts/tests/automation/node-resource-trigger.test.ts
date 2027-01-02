import { describe, expect, it, vi } from "vitest";
import { NodeResourceAutomationEvaluator } from "../../src/automation/node_resource_evaluator.js";
import type { Sql } from "../../src/automation/types.js";

import { allPresets, validateRuleDefinition } from "../../src/automation/catalog.js";
import { parsePreset, presetDefinition } from "../../src/automation/proposal_service.js";
import { catalogResponse } from "../../src/automation/service.js";

const presetIds = [
  "node-resource-cpu-alert@1",
  "node-resource-memory-alert@1",
  "node-resource-disk-alert@1",
  "node-resource-recovered@1",
  "node-resource-low-load@1",
] as const;

describe("node resource presets", () => {
  it("defines the five node resource presets and keeps cooldowns in the rule definition", () => {
    for (const id of presetIds) expect(allPresets).toContain(id);
    const catalog = catalogResponse();
    expect(catalog.triggers).toContain("node_resource");
    for (const id of presetIds) expect(catalog.presets).toContain(id);

    const cpu = presetDefinition(parsePreset("node-resource-cpu-alert@1"));
    expect(validateRuleDefinition(cpu).success).toBe(true);
    expect(cpu).toMatchObject({
      plane: "automation",
      cooldownSeconds: 1800,
      maxPerDay: 480,
      trigger: {
        type: "node_resource",
        condition: "threshold_exceeded",
        metric: "cpu",
        usagePercentThreshold: 90,
        loadPerCoreThreshold: 2,
        sustainedSeconds: 180,
        recoveryMarginPercent: 5,
      },
      when: { fact: "node.id", op: "exists", value: true },
      then: [{ type: "intervene_session", targetBinding: "pas.node_alerts" }],
    });
    expect((cpu.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();
    expect((cpu.then[0] as { messageTemplate: string }).messageTemplate).toBe(
      "[노드 자원 경고] {{nodeLabel}} 노드의 CPU {{reasonSummary}} (현재 {{currentValue}}, 임계치 {{thresholdValue}}, 지속 {{sustainedText}})\n할 일이 없으면 [SILENT]만 답하세요.",
    );

    const memory = presetDefinition(parsePreset("node-resource-memory-alert@1"));
    expect(validateRuleDefinition(memory).success).toBe(true);
    expect(memory).toMatchObject({
      cooldownSeconds: 1800,
      maxPerDay: 480,
      trigger: { condition: "threshold_exceeded", metric: "memory", usagePercentThreshold: 90, minAvailableGib: 1, sustainedSeconds: 120 },
    });
    expect((memory.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();

    const disk = presetDefinition(parsePreset("node-resource-disk-alert@1"));
    expect(validateRuleDefinition(disk).success).toBe(true);
    expect(disk).toMatchObject({
      cooldownSeconds: 1800,
      maxPerDay: 480,
      trigger: { condition: "threshold_exceeded", metric: "disk", usagePercentThreshold: 90, minAvailableGib: 5, sustainedSeconds: 60 },
    });
    expect((disk.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();

    const recovered = presetDefinition(parsePreset("node-resource-recovered@1"));
    expect(validateRuleDefinition(recovered).success).toBe(true);
    expect(recovered).toMatchObject({
      cooldownSeconds: 0,
      maxPerDay: 480,
      trigger: { condition: "recovered", metric: "any", sustainedSeconds: 0 },
    });
    expect((recovered.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();

    const lowLoad = presetDefinition(parsePreset("node-resource-low-load@1"));
    expect(validateRuleDefinition(lowLoad).success).toBe(true);
    expect(lowLoad).toMatchObject({
      cooldownSeconds: 1800,
      maxPerDay: 480,
      trigger: {
        condition: "low_load",
        cpuMaxUsagePercent: 35,
        memoryMaxUsagePercent: 70,
        diskMaxUsagePercent: 80,
        sustainedSeconds: 300,
      },
    });
    expect((lowLoad.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();
    expect((memory.then[0] as { messageTemplate: string }).messageTemplate).toBe(
      "[노드 자원 경고] {{nodeLabel}} 노드의 RAM {{reasonSummary}} (현재 {{currentValue}}, 임계치 {{thresholdValue}}, 지속 {{sustainedText}})\n할 일이 없으면 [SILENT]만 답하세요.",
    );
    expect((disk.then[0] as { messageTemplate: string }).messageTemplate).toBe(
      "[노드 자원 경고] {{nodeLabel}} 노드의 DISK {{reasonSummary}} (현재 {{currentValue}}, 임계치 {{thresholdValue}}, 지속 {{sustainedText}})\n할 일이 없으면 [SILENT]만 답하세요.",
    );
    expect((recovered.then[0] as { messageTemplate: string }).messageTemplate).toBe(
      "[노드 자원 회복] {{nodeLabel}} 노드의 {{metricLabel}} 자원이 정상 범위로 회복했습니다 ({{resourcesSummary}})\n보류 또는 대기 작업 재개를 검토할 수 있습니다. 할 일이 없으면 [SILENT]만 답하세요.",
    );
    expect((lowLoad.then[0] as { messageTemplate: string }).messageTemplate).toBe(
      "[노드 자원 여유] {{nodeLabel}} 노드가 {{sustainedText}} 이상 저부하 상태입니다 ({{resourcesSummary}}).{{resumableSummaryBlock}}\n보류 또는 대기 작업의 자동 재개 여부를 검토해 주세요. 할 일이 없으면 [SILENT]만 답하세요.",
    );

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

describe("low-load candidate notifications", () => {
  async function sampledNode(previous?: string) {
    let now = 0;
    const definition = presetDefinition(parsePreset("node-resource-low-load@1"));
    const payloads: unknown[] = [];
    const sql = Object.assign(async (query: TemplateStringsArray, ...values: unknown[]) => {
      if (query[0]?.includes("INSERT INTO automation_events")) {
        payloads.push(JSON.parse(String(values.at(-1))));
        return [{ event_id: payloads.length }];
      }
      if (query.join("").includes("FROM automation_events")) return previous ? [{ sig: previous }] : [];
      return [{ rule_id: "rule-a", definition }];
    }, { json: JSON.stringify }) as unknown as Sql;
    const wake = vi.fn();
    let cards = [1];
    const evaluator = new NodeResourceAutomationEvaluator({
      sql,
      wake,
      nowMs: () => now,
      listResumableCards: () => ({
        onHoldCount: 0,
        queuedCount: cards.length,
        candidates: cards.map(number => ({
          id: `card-${number}`, number, title: "작업", status: "queued" as const, folderName: "예제",
        })),
      }),
    });
    async function sample(cpu = 10, seconds = 60) {
      now += seconds * 1000;
      await evaluator.evaluateHeartbeat("node-a", {
        collectedAt: new Date(now).toISOString(),
        cpu: { usagePercent: cpu, cores: 4, loadAvg1m: 0.5 },
        memory: { usagePercent: 20, usedBytes: 2, availableBytes: 8, totalBytes: 10 },
        disk: { path: "/", usagePercent: 30, usedBytes: 3, availableBytes: 7, totalBytes: 10 },
        diskQueue: null,
      });
    }
    async function cooldown() {
      for (let i = 0; i < 30; i++) await sample();
    }
    for (let i = 0; i <= 5; i++) await sample();
    return { sample, cooldown, wake, payloads, setCards: (next: number[]) => { cards = next; } };
  }

  async function notifiedNode() {
    const node = await sampledNode();
    expect(node.wake).toHaveBeenCalledTimes(1);
    node.wake.mockClear();
    return node;
  }

  it("suppresses unchanged candidates after restart", async () => {
    const node = await sampledNode("0:1:card-1:queued");
    expect(node.payloads).toHaveLength(0);
  });

  it("emits changed candidates after restart", async () => {
    const node = await sampledNode("0:1:card-2:queued");
    expect(node.wake).toHaveBeenCalledTimes(1);
  });

  it("stores the candidate signature in the event payload", async () => {
    const node = await sampledNode();
    expect(node.payloads[0]).toMatchObject({ resumableSignature: "0:1:card-1:queued" });
  });

  it("only sends changed candidates after a busy sample", async () => {
    const node = await notifiedNode();
    await node.sample(95);
    await node.cooldown();
    expect(node.wake).not.toHaveBeenCalled();
    node.setCards([2]);
    await node.sample();
    expect(node.wake).toHaveBeenCalledTimes(1);
  });

  it("remembers candidates across a heartbeat gap", async () => {
    const node = await notifiedNode();
    await node.sample(10, 61);
    await node.cooldown();
    expect(node.wake).not.toHaveBeenCalled();
  });

  it("sends returning candidates after an empty lookup", async () => {
    const node = await notifiedNode();
    node.setCards([]);
    await node.cooldown();
    expect(node.wake).not.toHaveBeenCalled();
    node.setCards([1]);
    await node.sample();
    expect(node.wake).toHaveBeenCalledTimes(1);
  });
});
