import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";

import type { NodeResourceAlertConfig } from "../settings/node_resource_alert_settings.js";

const SAMPLE_GAP_MS = 60_000;

export type NodeResourceUsageSummary = {
  readonly cpuUsagePercent: number;
  readonly memoryUsagePercent: number;
  readonly diskUsagePercent: number | null;
};

export type ResumableCardCandidate = {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status: "on_hold" | "queued";
  readonly folderName?: string | null;
};

export type ResumableCardsSummary = {
  readonly onHoldCount: number;
  readonly queuedCount: number;
  readonly candidates: readonly ResumableCardCandidate[];
};

export type NodeResourceLowLoadEvent = {
  readonly eventType: "node.resource_low_load";
  readonly eventId: string;
  readonly occurredAt: string;
  readonly nodeId: string;
  readonly sustainedSeconds: number;
  readonly actualSustainedSeconds: number;
  readonly cooldownSeconds: number;
  readonly resources: NodeResourceUsageSummary;
  readonly thresholds: {
    readonly cpuMaxUsagePercent: number;
    readonly memoryMaxUsagePercent: number;
    readonly diskMaxUsagePercent: number;
  };
  readonly resumableCards: ResumableCardsSummary;
};

export type ResourceLowLoadTrackerOptions = {
  readonly nowMs: () => number;
  readonly generateEventId: () => string;
  readonly listResumableCards?: (nodeId: string) => Promise<ResumableCardsSummary> | ResumableCardsSummary;
  readonly onLowLoad?: (event: NodeResourceLowLoadEvent) => void | Promise<void>;
  readonly warn?: (message: string) => void;
};

type LowLoadEpisode = {
  sustainedStartMs: number;
  lastSampleAtMs: number;
  lastNotifiedSignature: string | null;
};

export class ResourceLowLoadTracker {
  private readonly episodes = new Map<string, LowLoadEpisode>();
  private readonly lastFiredAtMs = new Map<string, number>();
  private readonly inFlightNodes = new Set<string>();

  constructor(private readonly options: ResourceLowLoadTrackerOptions) {}

  clearAll(): void {
    this.episodes.clear();
  }

  clearNode(nodeId: string): void {
    this.episodes.delete(nodeId);
  }

  async evaluate(
    nodeId: string,
    resources: NodeResourceSnapshot,
    config: NodeResourceAlertConfig,
    hasActiveAlerting: boolean,
  ): Promise<void> {
    if (!config.enabled || !config.lowLoad.enabled) {
      this.clearAll();
      return;
    }
    const { onLowLoad, listResumableCards } = this.options;
    if (!onLowLoad || !listResumableCards) return;
    const now = this.options.nowMs();
    const lowLoad = config.lowLoad;
    const diskUsagePercent = resources.disk?.usagePercent ?? null;
    const isLow = resources.cpu.usagePercent <= lowLoad.cpuMaxUsagePercent
      && resources.memory.usagePercent <= lowLoad.memoryMaxUsagePercent
      && (diskUsagePercent === null || diskUsagePercent <= lowLoad.diskMaxUsagePercent);

    let episode = this.episodes.get(nodeId);
    if (episode && now - episode.lastSampleAtMs > SAMPLE_GAP_MS) {
      this.episodes.delete(nodeId);
      episode = undefined;
    }
    if (!isLow || hasActiveAlerting) {
      this.episodes.delete(nodeId);
      return;
    }
    if (!episode) {
      episode = { sustainedStartMs: now, lastSampleAtMs: now, lastNotifiedSignature: null };
      this.episodes.set(nodeId, episode);
    } else {
      episode.lastSampleAtMs = now;
    }
    if (now - episode.sustainedStartMs < lowLoad.sustainedSeconds * 1000) return;

    const lastFired = this.lastFiredAtMs.get(nodeId);
    if (lastFired !== undefined && now - lastFired < lowLoad.cooldownSeconds * 1000) return;
    if (this.inFlightNodes.has(nodeId)) return;
    this.inFlightNodes.add(nodeId);
    try {
      let summary: ResumableCardsSummary;
      try {
        summary = await listResumableCards(nodeId);
      } catch (error) {
        this.options.warn?.(`resumable card lookup failed for ${nodeId}: ${String(error)}`);
        return;
      }
      if (this.episodes.get(nodeId) !== episode) return;
      if (summary.onHoldCount + summary.queuedCount <= 0) return;
      const signature = resumableSignature(summary);
      if (episode.lastNotifiedSignature === signature) return;
      this.lastFiredAtMs.set(nodeId, now);
      episode.lastNotifiedSignature = signature;
      const event: NodeResourceLowLoadEvent = {
        eventType: "node.resource_low_load",
        eventId: this.options.generateEventId(),
        occurredAt: new Date(now).toISOString(),
        nodeId,
        sustainedSeconds: lowLoad.sustainedSeconds,
        actualSustainedSeconds: Math.max(0, Math.round((now - episode.sustainedStartMs) / 1000)),
        cooldownSeconds: lowLoad.cooldownSeconds,
        resources: {
          cpuUsagePercent: resources.cpu.usagePercent,
          memoryUsagePercent: resources.memory.usagePercent,
          diskUsagePercent,
        },
        thresholds: {
          cpuMaxUsagePercent: lowLoad.cpuMaxUsagePercent,
          memoryMaxUsagePercent: lowLoad.memoryMaxUsagePercent,
          diskMaxUsagePercent: lowLoad.diskMaxUsagePercent,
        },
        resumableCards: summary,
      };
      try {
        await onLowLoad(event);
      } catch (error) {
        this.options.warn?.(`node low load callback failed for ${nodeId}: ${String(error)}`);
      }
    } finally {
      this.inFlightNodes.delete(nodeId);
    }
  }
}

function resumableSignature(summary: ResumableCardsSummary): string {
  const candidates = summary.candidates.map(candidate => `${candidate.id}:${candidate.status}`).sort().join(",");
  return `${summary.onHoldCount}:${summary.queuedCount}:${candidates}`;
}
