import { describe, expect, it } from "vitest";

import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";

import type { NodeRegistryEvent } from "../src/node/registry_types.js";
import {
  NodeResourceAlertMonitor,
  type NodeResourceAlertEvent,
  type NodeResourceRecoveredEvent,
} from "../src/node/resource_alert_monitor.js";
import type {
  NodeResourceLowLoadEvent,
  ResumableCardsSummary,
} from "../src/node/resource_low_load_tracker.js";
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
  diskUsage?: number | null;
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
      availableBytes: 12 * GIB,
      totalBytes: 16 * GIB,
    },
    disk: diskUsage === null ? null : {
      path: "/",
      usagePercent: diskUsage,
      usedBytes: (diskUsage / 100) * 100 * GIB,
      availableBytes: 80 * GIB,
      totalBytes: 100 * GIB,
    },
    diskQueue: null,
  };
}

const low = (overrides: SnapshotOverrides = {}) => resourceSnapshot(overrides);

type ConfigOverrides = {
  enabled?: boolean;
  cpu?: Partial<NodeResourceAlertConfig["cpu"]>;
  recovery?: Partial<NodeResourceAlertConfig["recovery"]>;
  lowLoad?: Partial<NodeResourceAlertConfig["lowLoad"]>;
};

function configWith(overrides: ConfigOverrides = {}): NodeResourceAlertConfig {
  return {
    ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG,
    ...(overrides.enabled === undefined ? {} : { enabled: overrides.enabled }),
    cpu: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.cpu, ...overrides.cpu },
    recovery: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.recovery, ...overrides.recovery },
    lowLoad: { ...DEFAULT_NODE_RESOURCE_ALERT_CONFIG.lowLoad, ...overrides.lowLoad },
  };
}

function summary(overrides: Partial<ResumableCardsSummary> = {}): ResumableCardsSummary {
  return {
    onHoldCount: 1,
    queuedCount: 0,
    candidates: [{
      id: "card-a",
      number: 3516,
      title: "보류 작업",
      status: "on_hold",
      folderName: "✨ 소울스트림",
    }],
    ...overrides,
  };
}

type SummaryProvider =
  | ResumableCardsSummary
  | ((nodeId: string) => Promise<ResumableCardsSummary> | ResumableCardsSummary);

function harness(options: {
  config?: ConfigOverrides;
  summary?: SummaryProvider;
  onLowLoadError?: boolean;
} = {}) {
  let now = START_MS;
  let sequence = 0;
  let config = configWith(options.config);
  let currentSummary: SummaryProvider = options.summary ?? summary();
  const events: NodeResourceLowLoadEvent[] = [];
  const alerts: NodeResourceAlertEvent[] = [];
  const recovered: NodeResourceRecoveredEvent[] = [];
  const lookups: string[] = [];
  const warnings: string[] = [];
  const nodes = new Map<string, { resources?: NodeResourceSnapshot }>();
  const monitor = new NodeResourceAlertMonitor({
    config: () => config,
    onAlert: (event) => { alerts.push(event); },
    onRecovered: (event) => { recovered.push(event); },
    listResumableCards: async (nodeId) => {
      lookups.push(nodeId);
      return typeof currentSummary === "function" ? await currentSummary(nodeId) : currentSummary;
    },
    onLowLoad: (event) => {
      if (options.onLowLoadError) throw new Error("callback failed");
      events.push(event);
    },
    nowMs: () => now,
    generateEventId: () => `event-${++sequence}`,
    warn: (message) => warnings.push(message),
  });
  const rawPing = (nodeId: string, resources: NodeResourceSnapshot) => {
    nodes.set(nodeId, { resources });
    return monitor.acceptNodeEvents([{ type: "node_heartbeat_ping", nodeId }], (id) => nodes.get(id));
  };
  const ping = async (nodeId: string, resources: NodeResourceSnapshot) => { await rawPing(nodeId, resources); };
  const unregister = async (nodeId: string) => {
    nodes.delete(nodeId);
    const event: NodeRegistryEvent = {
      type: "node_unregistered", nodeId, connectionId: `${nodeId}:1`, reason: "connection_closed",
    };
    await monitor.acceptNodeEvents([event], (id) => nodes.get(id));
  };
  const advance = (seconds: number) => { now += seconds * 1000; };
  const setConfig = (next: NodeResourceAlertConfig) => { config = next; };
  const setSummary = (next: SummaryProvider) => { currentSummary = next; };
  return {
    monitor, ping, rawPing, unregister, advance, setConfig, setSummary,
    events, alerts, recovered, lookups, warnings,
  };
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

async function pingLowTimes(
  h: ReturnType<typeof harness>,
  nodeId: string,
  times: number,
  snapshot: NodeResourceSnapshot = low(),
): Promise<void> {
  for (let i = 0; i < times; i += 1) await pingAfter(h, nodeId, snapshot, 50);
}

describe("NodeResourceAlertMonitor low load trigger", () => {
  it("does not fire before the sustained time and resets on a transient spike or a sample gap", async () => {
    const h = harness();
    await h.ping("node-a", low());
    await pingLowTimes(h, "node-a", 5);
    expect(h.events).toEqual([]);
    await pingAfter(h, "node-a", low(), 30);
    expect(h.events).toEqual([]);

    await pingAfter(h, "node-a", low({ cpuUsage: 60 }), 20);
    expect(h.events).toEqual([]);
    await pingAfter(h, "node-a", low(), 50);
    await pingLowTimes(h, "node-a", 5);
    expect(h.events).toEqual([]);
    await pingAfter(h, "node-a", low(), 50);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({
      eventType: "node.resource_low_load",
      nodeId: "node-a",
      sustainedSeconds: 300,
      actualSustainedSeconds: 300,
      occurredAt: new Date(START_MS + 650_000).toISOString(),
    });

    const gap = harness();
    await gap.ping("node-a", low());
    await pingAfter(gap, "node-a", low(), 50);
    await pingAfter(gap, "node-a", low(), 61);
    await pingLowTimes(gap, "node-a", 4);
    expect(gap.events).toEqual([]);
    await pingAfter(gap, "node-a", low(), 50);
    expect(gap.events).toEqual([]);
    await pingAfter(gap, "node-a", low(), 50);
    expect(gap.events).toHaveLength(1);
    expect(gap.events[0]).toMatchObject({
      actualSustainedSeconds: 300,
      occurredAt: new Date(START_MS + 411_000).toISOString(),
    });
  });

  it("gates on resumable cards without consuming cooldown and fires on the next heartbeat once cards exist", async () => {
    const h = harness({ summary: summary({ onHoldCount: 0, queuedCount: 0, candidates: [] }) });
    await h.ping("node-a", low());
    await pingLowTimes(h, "node-a", 5);
    expect(h.events).toEqual([]);
    expect(h.lookups).toEqual([]);
    await pingAfter(h, "node-a", low(), 50);
    expect(h.lookups).toEqual(["node-a"]);
    expect(h.events).toEqual([]);
    await pingAfter(h, "node-a", low(), 50);
    expect(h.lookups).toEqual(["node-a", "node-a"]);
    expect(h.events).toEqual([]);

    const cards = summary();
    h.setSummary(cards);
    await pingAfter(h, "node-a", low(), 50);
    expect(h.events).toEqual([{
      eventType: "node.resource_low_load",
      eventId: "event-1",
      occurredAt: new Date(START_MS + 400_000).toISOString(),
      nodeId: "node-a",
      sustainedSeconds: 300,
      actualSustainedSeconds: 400,
      cooldownSeconds: 1800,
      resources: { cpuUsagePercent: 10, memoryUsagePercent: 20, diskUsagePercent: 20 },
      thresholds: { cpuMaxUsagePercent: 35, memoryMaxUsagePercent: 70, diskMaxUsagePercent: 80 },
      resumableCards: cards,
    }]);
    expect(h.lookups).toHaveLength(3);
    await pingAfter(h, "node-a", low(), 50);
    expect(h.lookups).toHaveLength(3);
    expect(h.events).toHaveLength(1);
  });

  it("suppresses lookup during cooldown and duplicate sends in the same episode until candidates change", async () => {
    const h = harness();
    await h.ping("node-a", low());
    await pingLowTimes(h, "node-a", 6);
    expect(h.events).toHaveLength(1);
    expect(h.lookups).toEqual(["node-a"]);

    let elapsed = 300;
    while (elapsed < 2100) {
      await pingAfter(h, "node-a", low(), 50);
      elapsed += 50;
    }
    expect(h.lookups).toEqual(["node-a", "node-a"]);
    expect(h.events).toHaveLength(1);

    const changed = summary({
      queuedCount: 1,
      candidates: [{ id: "card-b", number: 42, title: "대기 작업", status: "queued", folderName: null }],
    });
    h.setSummary(changed);
    await pingAfter(h, "node-a", low(), 50);
    expect(h.events).toHaveLength(2);
    expect(h.events[1]).toMatchObject({ resumableCards: changed });
  });

  it("re-fires after leaving and re-entering low load once cooldown expires", async () => {
    const h = harness({ config: { lowLoad: { cooldownSeconds: 120 } } });
    await h.ping("node-a", low());
    await pingLowTimes(h, "node-a", 6);
    expect(h.events).toHaveLength(1);

    await pingAfter(h, "node-a", low({ cpuUsage: 60 }), 50);
    await pingAfter(h, "node-a", low(), 50);
    await pingLowTimes(h, "node-a", 5);
    expect(h.events).toHaveLength(1);
    await pingAfter(h, "node-a", low(), 50);
    expect(h.events).toHaveLength(2);
    expect(h.events[1]).toMatchObject({
      occurredAt: new Date(START_MS + 700_000).toISOString(),
      actualSustainedSeconds: 300,
    });
  });

  it("blocks and resets low load when disabled, during an active overload alert, and on node_unregistered", async () => {
    const disabled = harness();
    await disabled.ping("node-a", low());
    await pingLowTimes(disabled, "node-a", 2);
    disabled.setConfig(configWith({ enabled: false }));
    await pingAfter(disabled, "node-a", low(), 50);
    disabled.setConfig(configWith());
    await disabled.ping("node-a", low());
    await pingLowTimes(disabled, "node-a", 4);
    expect(disabled.events).toEqual([]);
    await pingAfter(disabled, "node-a", low(), 50);
    expect(disabled.events).toEqual([]);
    await pingAfter(disabled, "node-a", low(), 50);
    expect(disabled.events).toHaveLength(1);

    const lowLoadDisabled = harness();
    await lowLoadDisabled.ping("node-a", low());
    await pingAfter(lowLoadDisabled, "node-a", low(), 50);
    lowLoadDisabled.setConfig(configWith({ lowLoad: { enabled: false } }));
    await pingAfter(lowLoadDisabled, "node-a", low(), 50);
    lowLoadDisabled.setConfig(configWith());
    await pingAfter(lowLoadDisabled, "node-a", low(), 50);
    await pingLowTimes(lowLoadDisabled, "node-a", 4);
    expect(lowLoadDisabled.events).toEqual([]);
    await pingAfter(lowLoadDisabled, "node-a", low(), 50);
    expect(lowLoadDisabled.events).toEqual([]);
    await pingAfter(lowLoadDisabled, "node-a", low(), 50);
    expect(lowLoadDisabled.events).toHaveLength(1);

    const overload = harness({ config: { cpu: { sustainedSeconds: 0 } } });
    const overloaded = low({ loadAvg1m: 8 });
    await overload.ping("node-a", overloaded);
    expect(overload.alerts).toHaveLength(1);
    await pingLowTimes(overload, "node-a", 6, overloaded);
    expect(overload.lookups).toEqual([]);
    expect(overload.events).toEqual([]);
    await pingAfter(overload, "node-a", low(), 50);
    await pingLowTimes(overload, "node-a", 5);
    expect(overload.events).toEqual([]);
    await pingAfter(overload, "node-a", low(), 50);
    expect(overload.events).toHaveLength(1);

    const unregistered = harness();
    await unregistered.ping("node-a", low());
    await pingLowTimes(unregistered, "node-a", 5);
    await unregistered.unregister("node-a");
    await unregistered.ping("node-a", low());
    await pingLowTimes(unregistered, "node-a", 5);
    expect(unregistered.events).toEqual([]);
    await pingAfter(unregistered, "node-a", low(), 50);
    expect(unregistered.events).toHaveLength(1);

    const cooldownKept = harness();
    await cooldownKept.ping("node-a", low());
    await pingLowTimes(cooldownKept, "node-a", 6);
    expect(cooldownKept.events).toHaveLength(1);
    await cooldownKept.unregister("node-a");
    await cooldownKept.ping("node-a", low());
    await pingLowTimes(cooldownKept, "node-a", 7);
    expect(cooldownKept.events).toHaveLength(1);
    expect(cooldownKept.lookups).toHaveLength(1);
  });

  it("warns and swallows lookup and callback failures", async () => {
    let attempts = 0;
    const lookupFail = harness({
      summary: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("lookup failed");
        return summary();
      },
    });
    await lookupFail.ping("node-a", low());
    await pingLowTimes(lookupFail, "node-a", 6);
    expect(lookupFail.events).toEqual([]);
    expect(lookupFail.warnings.some(message => message.includes("resumable card lookup failed"))).toBe(true);
    await pingAfter(lookupFail, "node-a", low(), 50);
    expect(lookupFail.events).toHaveLength(1);

    const callbackFail = harness({ onLowLoadError: true });
    await callbackFail.ping("node-a", low());
    await pingLowTimes(callbackFail, "node-a", 6);
    expect(callbackFail.events).toEqual([]);
    expect(callbackFail.warnings.some(message => message.includes("node low load callback failed"))).toBe(true);
    expect(callbackFail.lookups).toHaveLength(1);
  });

  it("blocks concurrent low-load evaluations for the same node", async () => {
    let resolveLookup: ((value: ResumableCardsSummary) => void) | undefined;
    const pending = new Promise<ResumableCardsSummary>((resolve) => { resolveLookup = resolve; });
    const h = harness({ summary: () => pending });
    await h.ping("node-a", low());
    await pingLowTimes(h, "node-a", 5);
    h.advance(50);
    const first = h.rawPing("node-a", low());
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.lookups).toEqual(["node-a"]);
    h.advance(50);
    await h.ping("node-a", low());
    expect(h.lookups).toEqual(["node-a"]);
    resolveLookup?.(summary());
    await first;
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({
      occurredAt: new Date(START_MS + 300_000).toISOString(),
      actualSustainedSeconds: 300,
    });
  });
});
