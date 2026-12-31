import { describe, expect, it } from "vitest";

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
      maxPerDay: 48,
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
    expect((cpu.then[0] as { messageTemplate: string }).messageTemplate).toContain("[노드 자원 경고]");

    const memory = presetDefinition(parsePreset("node-resource-memory-alert@1"));
    expect(validateRuleDefinition(memory).success).toBe(true);
    expect(memory).toMatchObject({
      cooldownSeconds: 1800,
      maxPerDay: 48,
      trigger: { condition: "threshold_exceeded", metric: "memory", usagePercentThreshold: 90, minAvailableGib: 1, sustainedSeconds: 120 },
    });
    expect((memory.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();

    const disk = presetDefinition(parsePreset("node-resource-disk-alert@1"));
    expect(validateRuleDefinition(disk).success).toBe(true);
    expect(disk).toMatchObject({
      cooldownSeconds: 1800,
      maxPerDay: 48,
      trigger: { condition: "threshold_exceeded", metric: "disk", usagePercentThreshold: 90, minAvailableGib: 5, sustainedSeconds: 60 },
    });
    expect((disk.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();

    const recovered = presetDefinition(parsePreset("node-resource-recovered@1"));
    expect(validateRuleDefinition(recovered).success).toBe(true);
    expect(recovered).toMatchObject({
      cooldownSeconds: 0,
      maxPerDay: 96,
      trigger: { condition: "recovered", metric: "any", sustainedSeconds: 0 },
    });
    expect((recovered.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();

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
    expect((lowLoad.trigger as Record<string, unknown>).cooldownSeconds).toBeUndefined();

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
