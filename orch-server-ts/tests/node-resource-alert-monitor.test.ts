import { describe, expect, it } from "vitest";

import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";

import type { NodeRegistryEvent } from "../src/node/registry_types.js";
import {
  NodeResourceAlertMonitor,
  type NodeResourceAlertEvent,
  type NodeResourceRecoveredEvent,
} from "../src/node/resource_alert_monitor.js";
import {
  DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
  type NodeResourceAlertConfig,
} from "../src/settings/node_resource_alert_settings.js";

const GIB = 1024 ** 3;
const START_MS = Date.parse("2026-12-30T00:00:00.000Z");

type SnapshotOverrides = {
  cpuUsage?: number;
  cores?: number;
  loadAvg1m?: number | null;
  memoryUsage?: number;
  availableMemoryGib?: number;
  diskUsage?: number | null;
  availableDiskGib?: number;
};

function resourceSnapshot(overrides: SnapshotOverrides = {}): NodeResourceSnapshot {
  const memoryUsage = overrides.memoryUsage ?? 20;
  const diskUsage = overrides.diskUsage === undefined ? 20 : overrides.diskUsage;
  return {
    collectedAt: new Date(START_MS).toISOString(),
    cpu: {
      usagePercent: overrides.cpuUsage ?? 10,
      cores: overrides.cores ?? 4,
      loadAvg1m: overrides.loadAvg1m === undefined ? 0.5 : overrides.loadAvg1m,
    },
    memory: {
      usagePercent: memoryUsage,
      usedBytes: (memoryUsage / 100) * 16 * GIB,
      availableBytes: (overrides.availableMemoryGib ?? 12) * GIB,
      totalBytes: 16 * GIB,
    },
    disk: diskUsage === null ? null : {
      path: "/",
      usagePercent: diskUsage,
      usedBytes: (diskUsage / 100) * 100 * GIB,
      availableBytes: (overrides.availableDiskGib ?? 80) * GIB,
      totalBytes: 100 * GIB,
    },
    diskQueue: null,
  };
}

type ConfigOverrides = {
  enabled?: boolean;
  cooldownSeconds?: number;
  cpu?: Partial<NodeResourceAlertConfig["cpu"]>;
  memory?: Partial<NodeResourceAlertConfig["memory"]>;
  disk?: Partial<NodeResourceAlertConfig["disk"]>;
  recovery?: Partial<NodeResourceAlertConfig["recovery"]>;
  lowLoad?: Partial<NodeResourceAlertConfig["lowLoad"]>;
};

function configWith(overrides: ConfigOverrides = {}): NodeResourceAlertConfig {
  return {
    ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
    ...(overrides.enabled === undefined ? {} : { enabled: overrides.enabled }),
    ...(overrides.cooldownSeconds === undefined ? {} : { cooldownSeconds: overrides.cooldownSeconds }),
    cpu: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.cpu, ...overrides.cpu },
    memory: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.memory, ...overrides.memory },
    disk: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.disk, ...overrides.disk },
    recovery: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.recovery, ...overrides.recovery },
    lowLoad: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.lowLoad, ...overrides.lowLoad },
  };
}

function harness(overrides: ConfigOverrides = {}) {
  let now = START_MS;
  let eventSequence = 0;
  let config = configWith(overrides);
  const alerts: NodeResourceAlertEvent[] = [];
  const recovered: NodeResourceRecoveredEvent[] = [];
  const warnings: string[] = [];
  const nodes = new Map<string, { resources?: NodeResourceSnapshot }>();
  const monitor = new NodeResourceAlertMonitor({
    config: () => config,
    onAlert: (event) => { alerts.push(event); },
    onRecovered: (event) => { recovered.push(event); },
    nowMs: () => now,
    generateEventId: () => `event-${++eventSequence}`,
    warn: (message) => warnings.push(message),
  });
  const ping = async (nodeId: string, resources?: NodeResourceSnapshot) => {
    nodes.set(nodeId, { resources });
    await monitor.acceptNodeEvents([{ type: "node_heartbeat_ping", nodeId }], (id) => nodes.get(id));
  };
  const unregister = async (nodeId: string) => {
    nodes.delete(nodeId);
    const event: NodeRegistryEvent = {
      type: "node_unregistered", nodeId, connectionId: `${nodeId}:1`, reason: "connection_closed",
    };
    await monitor.acceptNodeEvents([event], (id) => nodes.get(id));
  };
  const advance = (seconds: number) => { now += seconds * 1000; };
  const setConfig = (next: NodeResourceAlertConfig) => { config = next; };
  return { monitor, ping, unregister, advance, setConfig, alerts, recovered, warnings };
}

async function pingAfter(
  h: ReturnType<typeof harness>,
  nodeId: string,
  snapshot: NodeResourceSnapshot,
  seconds: number,
): Promise<void> {
  h.advance(seconds);
  await h.ping(nodeId, snapshot);
}

describe("NodeResourceAlertMonitor", () => {
  it("fires CPU alerts on usage percent and on load per core after the sustained time", async () => {
    const h = harness();
    const high = resourceSnapshot({ cpuUsage: 95 });
    await h.ping("node-a", high);
    await pingAfter(h, "node-a", high, 50);
    await pingAfter(h, "node-a", high, 50);
    await pingAfter(h, "node-a", high, 50);
    expect(h.alerts).toEqual([]);
    await pingAfter(h, "node-a", high, 30);

    expect(h.alerts).toEqual([{
      eventType: "node.resource_threshold_exceeded",
      eventId: "event-1",
      occurredAt: new Date(START_MS + 180_000).toISOString(),
      nodeId: "node-a",
      metric: "cpu",
      triggerReason: "usage_percent",
      current: 95,
      threshold: 90,
      sustainedSeconds: 180,
      actualSustainedSeconds: 180,
      cooldownSeconds: 1800,
    }]);

    const load = harness();
    const highLoad = resourceSnapshot({ cpuUsage: 20, cores: 4, loadAvg1m: 8 });
    await load.ping("node-a", highLoad);
    await pingAfter(load, "node-a", highLoad, 50);
    await pingAfter(load, "node-a", highLoad, 50);
    await pingAfter(load, "node-a", highLoad, 50);
    await pingAfter(load, "node-a", highLoad, 30);
    expect(load.alerts).toHaveLength(1);
    expect(load.alerts[0]).toMatchObject({
      metric: "cpu",
      triggerReason: "load_per_core",
      current: 2,
      threshold: 2,
      sustainedSeconds: 180,
    });
  });

  it("fires memory and disk alerts by percentage and by minimum available space", async () => {
    const memoryPercent = harness();
    const highMemory = resourceSnapshot({ memoryUsage: 95 });
    await memoryPercent.ping("node-a", highMemory);
    await pingAfter(memoryPercent, "node-a", highMemory, 50);
    await pingAfter(memoryPercent, "node-a", highMemory, 50);
    await pingAfter(memoryPercent, "node-a", highMemory, 20);
    expect(memoryPercent.alerts).toEqual([expect.objectContaining({
      metric: "memory",
      triggerReason: "usage_percent",
      current: 95,
      threshold: 90,
      sustainedSeconds: 120,
      actualSustainedSeconds: 120,
    })]);

    const memoryAvailable = harness();
    const lowMemory = resourceSnapshot({ memoryUsage: 50, availableMemoryGib: 0.5 });
    await memoryAvailable.ping("node-a", lowMemory);
    await pingAfter(memoryAvailable, "node-a", lowMemory, 50);
    await pingAfter(memoryAvailable, "node-a", lowMemory, 50);
    await pingAfter(memoryAvailable, "node-a", lowMemory, 20);
    expect(memoryAvailable.alerts).toEqual([expect.objectContaining({
      metric: "memory",
      triggerReason: "min_available_gib",
      current: 0.5,
      threshold: 1,
      sustainedSeconds: 120,
    })]);

    const diskPercent = harness();
    const highDisk = resourceSnapshot({ diskUsage: 95 });
    await diskPercent.ping("node-a", highDisk);
    await pingAfter(diskPercent, "node-a", highDisk, 50);
    await pingAfter(diskPercent, "node-a", highDisk, 10);
    expect(diskPercent.alerts).toEqual([expect.objectContaining({
      metric: "disk",
      triggerReason: "usage_percent",
      current: 95,
      threshold: 90,
      sustainedSeconds: 60,
      actualSustainedSeconds: 60,
    })]);

    const diskAvailable = harness();
    const lowDisk = resourceSnapshot({ diskUsage: 50, availableDiskGib: 2 });
    await diskAvailable.ping("node-a", lowDisk);
    await pingAfter(diskAvailable, "node-a", lowDisk, 50);
    await pingAfter(diskAvailable, "node-a", lowDisk, 10);
    expect(diskAvailable.alerts).toEqual([expect.objectContaining({
      metric: "disk",
      triggerReason: "min_available_gib",
      current: 2,
      threshold: 5,
      sustainedSeconds: 60,
    })]);

    const noDisk = harness();
    const missingDisk = resourceSnapshot({ diskUsage: null });
    await noDisk.ping("node-a", missingDisk);
    await pingAfter(noDisk, "node-a", missingDisk, 50);
    await pingAfter(noDisk, "node-a", missingDisk, 50);
    expect(noDisk.alerts).toEqual([]);
  });

  it("resets a pending alert on recovery or a sample gap and fires at once when sustainedSeconds is zero", async () => {
    const h = harness();
    const high = resourceSnapshot({ cpuUsage: 95 });
    const normal = resourceSnapshot({ cpuUsage: 50 });
    await h.ping("node-a", high);
    await pingAfter(h, "node-a", normal, 50);
    await pingAfter(h, "node-a", high, 50);
    await pingAfter(h, "node-a", high, 50);
    expect(h.alerts).toEqual([]);
    await pingAfter(h, "node-a", high, 30);
    expect(h.alerts).toEqual([]);
    await pingAfter(h, "node-a", high, 50);
    await pingAfter(h, "node-a", high, 50);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({
      occurredAt: new Date(START_MS + 280_000).toISOString(),
      actualSustainedSeconds: 180,
    });

    const gap = harness();
    await gap.ping("node-a", high);
    await pingAfter(gap, "node-a", high, 61);
    await pingAfter(gap, "node-a", high, 50);
    await pingAfter(gap, "node-a", high, 50);
    await pingAfter(gap, "node-a", high, 50);
    expect(gap.alerts).toEqual([]);
    await pingAfter(gap, "node-a", high, 30);
    expect(gap.alerts).toHaveLength(1);
    expect(gap.alerts[0]).toMatchObject({
      occurredAt: new Date(START_MS + 241_000).toISOString(),
      actualSustainedSeconds: 180,
    });

    const immediate = harness({ cpu: { sustainedSeconds: 0 } });
    await immediate.ping("node-a", high);
    expect(immediate.alerts).toHaveLength(1);
    expect(immediate.alerts[0]).toMatchObject({
      metric: "cpu",
      actualSustainedSeconds: 0,
    });
  });

  it("suppresses repeats for the cooldown per node and metric and re-fires after it expires", async () => {
    const h = harness({
      cooldownSeconds: 1800,
      cpu: { sustainedSeconds: 0 },
      memory: { sustainedSeconds: 0 },
      disk: { sustainedSeconds: 0 },
    });
    const highCpu = resourceSnapshot({ cpuUsage: 95 });
    await h.ping("node-a", highCpu);
    expect(h.alerts.map((alert) => `${alert.nodeId}:${alert.metric}`)).toEqual(["node-a:cpu"]);

    await pingAfter(h, "node-a", highCpu, 60);
    expect(h.alerts).toHaveLength(1);

    await h.ping("node-b", highCpu);
    expect(h.alerts.map((alert) => `${alert.nodeId}:${alert.metric}`)).toEqual(["node-a:cpu", "node-b:cpu"]);

    await h.ping("node-a", resourceSnapshot({ cpuUsage: 10, memoryUsage: 95 }));
    expect(h.alerts.map((alert) => `${alert.nodeId}:${alert.metric}`)).toEqual([
      "node-a:cpu",
      "node-b:cpu",
      "node-a:memory",
    ]);

    await pingAfter(h, "node-a", highCpu, 1739);
    expect(h.alerts).toHaveLength(3);
    await pingAfter(h, "node-a", highCpu, 1);
    expect(h.alerts).toHaveLength(4);
    expect(h.alerts[3]).toMatchObject({
      nodeId: "node-a",
      metric: "cpu",
      cooldownSeconds: 1800,
      occurredAt: new Date(START_MS + 1_800_000).toISOString(),
    });
  });

  it("stays alerting in the hysteresis deadband, recovers past the margin, and keeps the cooldown after recovery", async () => {
    const h = harness({ cpu: { sustainedSeconds: 0 } });
    await h.ping("node-a", resourceSnapshot({ cpuUsage: 95 }));
    expect(h.alerts).toHaveLength(1);

    await pingAfter(h, "node-a", resourceSnapshot({ cpuUsage: 87 }), 10);
    expect(h.recovered).toEqual([]);
    expect(h.alerts).toHaveLength(1);

    await pingAfter(h, "node-a", resourceSnapshot({ cpuUsage: 85 }), 10);
    expect(h.recovered).toHaveLength(1);
    expect(h.recovered[0]).toMatchObject({
      eventType: "node.resource_recovered",
      nodeId: "node-a",
      metric: "cpu",
      current: 85,
    });

    await pingAfter(h, "node-a", resourceSnapshot({ cpuUsage: 95 }), 10);
    expect(h.alerts).toHaveLength(1);

    await h.advance(1770);
    await h.ping("node-a", resourceSnapshot({ cpuUsage: 95 }));
    expect(h.alerts).toHaveLength(2);

    const deadband = harness({ cpu: { sustainedSeconds: 0 } });
    await deadband.ping("node-a", resourceSnapshot({ cpuUsage: 95 }));
    await pingAfter(deadband, "node-a", resourceSnapshot({ cpuUsage: 87 }), 2000);
    expect(deadband.alerts).toHaveLength(1);
    expect(deadband.recovered).toEqual([]);
    await pingAfter(deadband, "node-a", resourceSnapshot({ cpuUsage: 95 }), 10);
    expect(deadband.alerts).toHaveLength(2);
  });

  it("does not emit a false recovery at the threshold when recoveryMarginPercent is zero", async () => {
    const h = harness({
      cpu: { sustainedSeconds: 0, recoveryMarginPercent: 0 },
      memory: { sustainedSeconds: 0, recoveryMarginPercent: 0 },
    });
    const atThreshold = resourceSnapshot({ cpuUsage: 90, memoryUsage: 90 });
    await h.ping("node-a", atThreshold);
    expect(h.alerts.map((alert) => alert.metric)).toEqual(["cpu", "memory"]);

    await pingAfter(h, "node-a", atThreshold, 10);
    expect(h.recovered).toEqual([]);
    expect(h.alerts).toHaveLength(2);

    await pingAfter(h, "node-a", resourceSnapshot({ cpuUsage: 89.9, memoryUsage: 89.9 }), 10);
    expect(h.recovered.map((event) => event.metric)).toEqual(["cpu", "memory"]);
    expect(h.recovered[0]).toMatchObject({ nodeId: "node-a", metric: "cpu", current: 89.9 });

    const load = harness({ cpu: { sustainedSeconds: 0, recoveryMarginPercent: 0 } });
    const atLoadThreshold = resourceSnapshot({ cpuUsage: 20, cores: 4, loadAvg1m: 8 });
    await load.ping("node-a", atLoadThreshold);
    expect(load.alerts).toHaveLength(1);
    await pingAfter(load, "node-a", atLoadThreshold, 10);
    expect(load.recovered).toEqual([]);
    await pingAfter(load, "node-a", resourceSnapshot({ cpuUsage: 20, cores: 4, loadAvg1m: 7.9 }), 10);
    expect(load.recovered).toHaveLength(1);
    expect(load.recovered[0]).toMatchObject({ metric: "cpu", current: 20 });
  });

  it("clears pending and alerting state on node_unregistered and when disabled while keeping the cooldown", async () => {
    const h = harness({ cpu: { sustainedSeconds: 0 } });
    const high = resourceSnapshot({ cpuUsage: 95 });
    await h.ping("node-a", high);
    expect(h.alerts).toHaveLength(1);

    await h.unregister("node-a");
    await pingAfter(h, "node-a", high, 10);
    expect(h.alerts).toHaveLength(1);

    await h.advance(1790);
    await h.ping("node-a", high);
    expect(h.alerts).toHaveLength(2);

    const pending = harness();
    await pending.ping("node-a", high);
    pending.setConfig(configWith({ cpu: { enabled: false } }));
    await pingAfter(pending, "node-a", high, 180);
    expect(pending.alerts).toEqual([]);
    pending.setConfig(configWith());
    await pending.ping("node-a", high);
    await pingAfter(pending, "node-a", high, 50);
    await pingAfter(pending, "node-a", high, 50);
    await pingAfter(pending, "node-a", high, 50);
    await pingAfter(pending, "node-a", high, 30);
    expect(pending.alerts).toHaveLength(1);

    const disabled = harness({ cpu: { sustainedSeconds: 0 } });
    await disabled.ping("node-a", high);
    expect(disabled.alerts).toHaveLength(1);
    disabled.setConfig(configWith({ enabled: false, cpu: { sustainedSeconds: 0 } }));
    await pingAfter(disabled, "node-a", high, 10);
    disabled.setConfig(configWith({ cpu: { sustainedSeconds: 0 } }));
    await disabled.ping("node-a", high);
    expect(disabled.alerts).toHaveLength(1);
  });

  it("emits recovery with the current resource summary once per fired episode", async () => {
    const h = harness({ cpu: { sustainedSeconds: 0 } });
    await h.ping("node-a", resourceSnapshot({ cpuUsage: 95, memoryUsage: 20, diskUsage: 30 }));
    expect(h.alerts).toHaveLength(1);
    await pingAfter(h, "node-a", resourceSnapshot({ cpuUsage: 85, memoryUsage: 22, diskUsage: 31 }), 10);
    expect(h.recovered).toEqual([{
      eventType: "node.resource_recovered",
      eventId: "event-2",
      occurredAt: new Date(START_MS + 10_000).toISOString(),
      nodeId: "node-a",
      metric: "cpu",
      current: 85,
      resources: { cpuUsagePercent: 85, memoryUsagePercent: 22, diskUsagePercent: 31 },
    }]);
    await pingAfter(h, "node-a", resourceSnapshot({ cpuUsage: 80, memoryUsage: 22, diskUsage: 31 }), 10);
    expect(h.recovered).toHaveLength(1);

    const noDisk = harness({ memory: { sustainedSeconds: 0 } });
    await noDisk.ping("node-a", resourceSnapshot({ memoryUsage: 95, diskUsage: null }));
    expect(noDisk.alerts).toHaveLength(1);
    await pingAfter(noDisk, "node-a", resourceSnapshot({ memoryUsage: 80, diskUsage: null }), 10);
    expect(noDisk.recovered).toHaveLength(1);
    expect(noDisk.recovered[0]?.resources).toEqual({
      cpuUsagePercent: 10,
      memoryUsagePercent: 80,
      diskUsagePercent: null,
    });
  });

  it("clears the alerting state without emitting recovery when recovery is disabled", async () => {
    const h = harness({ cooldownSeconds: 60, cpu: { sustainedSeconds: 60 }, recovery: { enabled: false } });
    const high = resourceSnapshot({ cpuUsage: 95 });
    await h.ping("node-a", high);
    await pingAfter(h, "node-a", high, 60);
    expect(h.alerts).toHaveLength(1);
    await pingAfter(h, "node-a", resourceSnapshot({ cpuUsage: 85 }), 10);
    expect(h.recovered).toEqual([]);
    await pingAfter(h, "node-a", high, 50);
    await pingAfter(h, "node-a", high, 10);
    expect(h.alerts).toHaveLength(1);
    await pingAfter(h, "node-a", high, 50);
    expect(h.alerts).toHaveLength(2);
  });
});
