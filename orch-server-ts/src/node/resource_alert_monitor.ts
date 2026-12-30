import { randomUUID } from "node:crypto";

import type {
  NodeDiskMetrics,
  NodeMemoryMetrics,
  NodeResourceSnapshot,
} from "@soulstream/wire-schema/node-resources";

import type { NodeRegistryEvent } from "./registry_types.js";
import type { NodeResourceAlertConfig } from "../settings/node_resource_alert_settings.js";
import {
  ResourceLowLoadTracker,
  type NodeResourceLowLoadEvent,
  type NodeResourceUsageSummary,
  type ResumableCardsSummary,
} from "./resource_low_load_tracker.js";

const GIB = 1024 ** 3;
const SAMPLE_GAP_MS = 60_000;

export type NodeResourceMetric = "cpu" | "memory" | "disk";
export type NodeResourceAlertTriggerReason = "usage_percent" | "load_per_core" | "min_available_gib";

export type NodeResourceAlertEvent = {
  readonly eventType: "node.resource_threshold_exceeded";
  readonly eventId: string;
  readonly occurredAt: string;
  readonly nodeId: string;
  readonly metric: NodeResourceMetric;
  readonly triggerReason: NodeResourceAlertTriggerReason;
  readonly current: number;
  readonly threshold: number;
  readonly sustainedSeconds: number;
  readonly actualSustainedSeconds: number;
  readonly cooldownSeconds: number;
};

export type NodeResourceRecoveredEvent = {
  readonly eventType: "node.resource_recovered";
  readonly eventId: string;
  readonly occurredAt: string;
  readonly nodeId: string;
  readonly metric: NodeResourceMetric;
  readonly current: number;
  readonly resources?: NodeResourceUsageSummary;
};

export type NodeResourceAlertMonitorOptions = {
  readonly config: () => NodeResourceAlertConfig;
  readonly onAlert: (event: NodeResourceAlertEvent) => void | Promise<void>;
  readonly onRecovered?: (event: NodeResourceRecoveredEvent) => void | Promise<void>;
  readonly listResumableCards?: (nodeId: string) => Promise<ResumableCardsSummary> | ResumableCardsSummary;
  readonly onLowLoad?: (event: NodeResourceLowLoadEvent) => void | Promise<void>;
  readonly nowMs?: () => number;
  readonly generateEventId?: () => string;
  readonly warn?: (message: string) => void;
};

export type NodeResourceAlertNodeLookup = (
  nodeId: string,
) => { readonly resources?: NodeResourceSnapshot } | undefined;

type MetricEvaluation = {
  exceeded: boolean;
  recovered: boolean;
  usagePercent: number;
  trigger?: {
    reason: NodeResourceAlertTriggerReason;
    current: number;
    threshold: number;
  };
};

type MetricState = {
  metric: NodeResourceMetric;
  phase: "pending" | "alerting";
  sustainedStartMs: number;
  lastSampleAtMs: number;
  firedInEpisode: boolean;
};

type CapacityConfig = {
  usagePercentThreshold: number;
  minAvailableGib: number | null;
  recoveryMarginPercent: number;
};

export class NodeResourceAlertMonitor {
  private readonly nowMs: () => number;
  private readonly generateEventId: () => string;
  private readonly states = new Map<string, MetricState>();
  private readonly lastFiredAtMs = new Map<string, number>();
  private readonly lowLoadTracker: ResourceLowLoadTracker;

  constructor(private readonly options: NodeResourceAlertMonitorOptions) {
    this.nowMs = options.nowMs ?? Date.now;
    this.generateEventId = options.generateEventId ?? randomUUID;
    this.lowLoadTracker = new ResourceLowLoadTracker({
      nowMs: this.nowMs,
      generateEventId: this.generateEventId,
      listResumableCards: options.listResumableCards,
      onLowLoad: options.onLowLoad,
      warn: options.warn,
    });
  }

  async acceptNodeEvents(
    events: readonly NodeRegistryEvent[],
    getConnectedNode: NodeResourceAlertNodeLookup,
  ): Promise<void> {
    const config = this.options.config();
    this.pruneDisabled(config);
    for (const event of events) {
      if (event.type === "node_unregistered") {
        this.clearNode(event.nodeId);
        this.lowLoadTracker.clearNode(event.nodeId);
        continue;
      }
      if (event.type !== "node_heartbeat_ping" || !config.enabled) continue;
      const resources = getConnectedNode(event.nodeId)?.resources;
      if (!resources) continue;
      await this.evaluateNode(event.nodeId, resources, config);
    }
  }

  private pruneDisabled(config: NodeResourceAlertConfig): void {
    for (const [key, state] of this.states) {
      if (!config.enabled || !config[state.metric].enabled) this.states.delete(key);
    }
    if (!config.enabled || !config.lowLoad.enabled) this.lowLoadTracker.clearAll();
  }

  private clearNode(nodeId: string): void {
    const prefix = `${nodeId}\u0000`;
    for (const key of this.states.keys()) {
      if (key.startsWith(prefix)) this.states.delete(key);
    }
  }

  private hasActiveAlerting(nodeId: string): boolean {
    const prefix = `${nodeId}\u0000`;
    for (const [key, state] of this.states) {
      if (key.startsWith(prefix) && state.phase === "alerting") return true;
    }
    return false;
  }

  private async evaluateNode(
    nodeId: string,
    resources: NodeResourceSnapshot,
    config: NodeResourceAlertConfig,
  ): Promise<void> {
    const now = this.nowMs();
    if (config.cpu.enabled) {
      await this.applySample(nodeId, "cpu", evaluateCpu(resources, config.cpu), resources, config, now);
    }
    if (config.memory.enabled) {
      await this.applySample(nodeId, "memory", evaluateMemory(resources.memory, config.memory), resources, config, now);
    }
    if (config.disk.enabled && resources.disk !== null) {
      await this.applySample(nodeId, "disk", evaluateDisk(resources.disk, config.disk), resources, config, now);
    }
    await this.lowLoadTracker.evaluate(nodeId, resources, config, this.hasActiveAlerting(nodeId));
  }

  private async applySample(
    nodeId: string,
    metric: NodeResourceMetric,
    evaluation: MetricEvaluation,
    resources: NodeResourceSnapshot,
    config: NodeResourceAlertConfig,
    now: number,
  ): Promise<void> {
    const key = stateKey(nodeId, metric);
    let state = this.states.get(key);
    if (state && state.phase === "pending" && now - state.lastSampleAtMs > SAMPLE_GAP_MS) {
      this.states.delete(key);
      state = undefined;
    }
    if (!state) {
      if (!evaluation.exceeded) return;
      state = {
        metric,
        phase: "pending",
        sustainedStartMs: now,
        lastSampleAtMs: now,
        firedInEpisode: false,
      };
      this.states.set(key, state);
    } else {
      state.lastSampleAtMs = now;
    }

    const metricConfig = config[metric];
    if (state.phase === "pending") {
      if (!evaluation.exceeded) {
        this.states.delete(key);
        return;
      }
      if (now - state.sustainedStartMs >= metricConfig.sustainedSeconds * 1000) {
        state.phase = "alerting";
        if (this.cooldownExpired(key, now, config.cooldownSeconds)) {
          await this.fireAlert(nodeId, metric, state, evaluation, config, now);
        }
      }
      return;
    }

    if (evaluation.recovered) {
      const fired = state.firedInEpisode;
      this.states.delete(key);
      if (fired && config.recovery.enabled) {
        await this.emitRecovered(nodeId, metric, evaluation.usagePercent, resourceUsageSummary(resources), now);
      }
      return;
    }
    if (evaluation.exceeded && this.cooldownExpired(key, now, config.cooldownSeconds)) {
      await this.fireAlert(nodeId, metric, state, evaluation, config, now);
    }
  }

  private cooldownExpired(key: string, now: number, cooldownSeconds: number): boolean {
    const lastFiredAtMs = this.lastFiredAtMs.get(key);
    return lastFiredAtMs === undefined || now - lastFiredAtMs >= cooldownSeconds * 1000;
  }

  private async fireAlert(
    nodeId: string,
    metric: NodeResourceMetric,
    state: MetricState,
    evaluation: MetricEvaluation,
    config: NodeResourceAlertConfig,
    now: number,
  ): Promise<void> {
    const trigger = evaluation.trigger;
    if (!trigger) return;
    const metricConfig = config[metric];
    this.lastFiredAtMs.set(stateKey(nodeId, metric), now);
    state.firedInEpisode = true;
    const event: NodeResourceAlertEvent = {
      eventType: "node.resource_threshold_exceeded",
      eventId: this.generateEventId(),
      occurredAt: new Date(now).toISOString(),
      nodeId,
      metric,
      triggerReason: trigger.reason,
      current: trigger.current,
      threshold: trigger.threshold,
      sustainedSeconds: metricConfig.sustainedSeconds,
      actualSustainedSeconds: Math.max(0, Math.round((now - state.sustainedStartMs) / 1000)),
      cooldownSeconds: config.cooldownSeconds,
    };
    try {
      await this.options.onAlert(event);
    } catch (error) {
      this.options.warn?.(`node resource alert callback failed for ${nodeId} ${metric}: ${String(error)}`);
    }
  }

  private async emitRecovered(
    nodeId: string,
    metric: NodeResourceMetric,
    current: number,
    resources: NodeResourceUsageSummary,
    now: number,
  ): Promise<void> {
    const event: NodeResourceRecoveredEvent = {
      eventType: "node.resource_recovered",
      eventId: this.generateEventId(),
      occurredAt: new Date(now).toISOString(),
      nodeId,
      metric,
      current,
      resources,
    };
    try {
      await this.options.onRecovered?.(event);
    } catch (error) {
      this.options.warn?.(`node resource recovery callback failed for ${nodeId} ${metric}: ${String(error)}`);
    }
  }
}

function stateKey(nodeId: string, metric: NodeResourceMetric): string {
  return `${nodeId}\u0000${metric}`;
}

function resourceUsageSummary(resources: NodeResourceSnapshot): NodeResourceUsageSummary {
  return {
    cpuUsagePercent: resources.cpu.usagePercent,
    memoryUsagePercent: resources.memory.usagePercent,
    diskUsagePercent: resources.disk?.usagePercent ?? null,
  };
}

function evaluateCpu(resources: NodeResourceSnapshot, config: NodeResourceAlertConfig["cpu"]): MetricEvaluation {
  const { usagePercent, cores, loadAvg1m } = resources.cpu;
  const loadPerCore = loadAvg1m !== null && cores > 0 ? loadAvg1m / cores : null;
  const percentExceeded = usagePercent >= config.usagePercentThreshold;
  const loadExceeded = config.loadPerCoreThreshold !== null
    && loadPerCore !== null
    && loadPerCore >= config.loadPerCoreThreshold;
  const margin = config.recoveryMarginPercent;
  const percentRecovered = usagePercent <= Math.max(0, config.usagePercentThreshold - margin);
  const loadRecovered = config.loadPerCoreThreshold === null
    || loadPerCore === null
    || loadPerCore <= config.loadPerCoreThreshold * (1 - margin / 100);
  const exceeded = percentExceeded || loadExceeded;
  let trigger: MetricEvaluation["trigger"];
  if (percentExceeded) {
    trigger = { reason: "usage_percent", current: usagePercent, threshold: config.usagePercentThreshold };
  } else if (loadExceeded && loadPerCore !== null && config.loadPerCoreThreshold !== null) {
    trigger = { reason: "load_per_core", current: loadPerCore, threshold: config.loadPerCoreThreshold };
  }
  return {
    exceeded,
    recovered: !exceeded && percentRecovered && loadRecovered,
    usagePercent,
    trigger,
  };
}

function evaluateMemory(memory: NodeMemoryMetrics, config: NodeResourceAlertConfig["memory"]): MetricEvaluation {
  return evaluateCapacity(memory.usagePercent, memory.availableBytes, config);
}

function evaluateDisk(disk: NodeDiskMetrics, config: NodeResourceAlertConfig["disk"]): MetricEvaluation {
  return evaluateCapacity(disk.usagePercent, disk.availableBytes, config);
}

function evaluateCapacity(usagePercent: number, availableBytes: number, config: CapacityConfig): MetricEvaluation {
  const availableGib = availableBytes / GIB;
  const percentExceeded = usagePercent >= config.usagePercentThreshold;
  const availableExceeded = config.minAvailableGib !== null && availableGib <= config.minAvailableGib;
  const margin = config.recoveryMarginPercent;
  const percentRecovered = usagePercent <= Math.max(0, config.usagePercentThreshold - margin);
  const availableRecovered = config.minAvailableGib === null
    || availableGib >= config.minAvailableGib * (1 + margin / 100);
  const exceeded = percentExceeded || availableExceeded;
  let trigger: MetricEvaluation["trigger"];
  if (percentExceeded) {
    trigger = { reason: "usage_percent", current: usagePercent, threshold: config.usagePercentThreshold };
  } else if (availableExceeded && config.minAvailableGib !== null) {
    trigger = { reason: "min_available_gib", current: availableGib, threshold: config.minAvailableGib };
  }
  return {
    exceeded,
    recovered: !exceeded && percentRecovered && availableRecovered,
    usagePercent,
    trigger,
  };
}
