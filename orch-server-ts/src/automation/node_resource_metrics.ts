import type {
  NodeDiskMetrics,
  NodeMemoryMetrics,
  NodeResourceSnapshot,
} from "@soulstream/wire-schema/node-resources";
import type { Trigger } from "./types.js";
import type { ResumableCardsSummary } from "../node/resumable_cards_lookup.js";

const GIB = 1024 ** 3;

export type NodeResourceMetric = "cpu" | "memory" | "disk";
export type NodeResourceTriggerReason = "usage_percent" | "load_per_core" | "min_available_gib";
export type NodeResourceTrigger = Extract<Trigger, { type: "node_resource" }>;

export type MetricEvaluation = {
  exceeded: boolean;
  recovered: boolean;
  usagePercent: number;
  trigger?: {
    reason: NodeResourceTriggerReason;
    current: number;
    threshold: number;
  };
};

export const METRIC_LABELS: Record<NodeResourceMetric, string> = {
  cpu: "CPU",
  memory: "RAM",
  disk: "DISK",
};

export const TRIGGER_SENTENCES: Record<NodeResourceTriggerReason, string> = {
  usage_percent: "사용률이 임계치를 넘었습니다.",
  load_per_core: "코어당 부하가 임계치를 넘었습니다.",
  min_available_gib: "가용 용량이 하한 임계치 이하로 떨어졌습니다.",
};

export function evaluateCpu(
  resources: NodeResourceSnapshot,
  trigger: NodeResourceTrigger,
): MetricEvaluation {
  const { usagePercent, cores, loadAvg1m } = resources.cpu;
  const threshold = trigger.usagePercentThreshold;
  if (threshold === undefined) return { exceeded: false, recovered: false, usagePercent };
  const loadPerCoreThreshold = trigger.loadPerCoreThreshold ?? null;
  const loadPerCore = loadAvg1m !== null && cores > 0 ? loadAvg1m / cores : null;
  const percentExceeded = usagePercent >= threshold;
  const loadExceeded = loadPerCoreThreshold !== null
    && loadPerCore !== null
    && loadPerCore >= loadPerCoreThreshold;
  const margin = trigger.recoveryMarginPercent ?? 5;
  const percentRecovered = usagePercent <= Math.max(0, threshold - margin);
  const loadRecovered = loadPerCoreThreshold === null
    || loadPerCore === null
    || loadPerCore <= loadPerCoreThreshold * (1 - margin / 100);
  const exceeded = percentExceeded || loadExceeded;
  let cause: MetricEvaluation["trigger"];
  if (percentExceeded) {
    cause = { reason: "usage_percent", current: usagePercent, threshold };
  } else if (loadExceeded && loadPerCore !== null && loadPerCoreThreshold !== null) {
    cause = { reason: "load_per_core", current: loadPerCore, threshold: loadPerCoreThreshold };
  }
  return {
    exceeded,
    recovered: !exceeded && percentRecovered && loadRecovered,
    usagePercent,
    ...(cause ? { trigger: cause } : {}),
  };
}

export function evaluateMemory(memory: NodeMemoryMetrics, trigger: NodeResourceTrigger): MetricEvaluation {
  return evaluateCapacity(memory.usagePercent, memory.availableBytes, trigger);
}

export function evaluateDisk(disk: NodeDiskMetrics, trigger: NodeResourceTrigger): MetricEvaluation {
  return evaluateCapacity(disk.usagePercent, disk.availableBytes, trigger);
}

function evaluateCapacity(
  usagePercent: number,
  availableBytes: number,
  trigger: NodeResourceTrigger,
): MetricEvaluation {
  const threshold = trigger.usagePercentThreshold;
  if (threshold === undefined) return { exceeded: false, recovered: false, usagePercent };
  const minAvailableGib = trigger.minAvailableGib ?? null;
  const availableGib = availableBytes / GIB;
  const percentExceeded = usagePercent >= threshold;
  const availableExceeded = minAvailableGib !== null && availableGib <= minAvailableGib;
  const margin = trigger.recoveryMarginPercent ?? 5;
  const percentRecovered = usagePercent <= Math.max(0, threshold - margin);
  const availableRecovered = minAvailableGib === null
    || availableGib >= minAvailableGib * (1 + margin / 100);
  const exceeded = percentExceeded || availableExceeded;
  let cause: MetricEvaluation["trigger"];
  if (percentExceeded) {
    cause = { reason: "usage_percent", current: usagePercent, threshold };
  } else if (availableExceeded && minAvailableGib !== null) {
    cause = { reason: "min_available_gib", current: availableGib, threshold: minAvailableGib };
  }
  return {
    exceeded,
    recovered: !exceeded && percentRecovered && availableRecovered,
    usagePercent,
    ...(cause ? { trigger: cause } : {}),
  };
}

export function formatAlertValue(reason: NodeResourceTriggerReason, value: number): string {
  if (reason === "usage_percent") return formatPercent(value);
  if (reason === "min_available_gib") return `${Math.round(value * 10) / 10} GiB`;
  return formatNumber(value);
}

export function formatPercent(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
}

export function formatNumber(value: number): string {
  return `${Math.round(value * 10) / 10}`;
}

export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const remaining = whole % 60;
  if (minutes === 0) return `${remaining}초`;
  if (remaining === 0) return `${minutes}분`;
  return `${minutes}분 ${remaining}초`;
}

export function formatResourcesSummary(resources: NodeResourceSnapshot): string {
  const parts = [
    `CPU ${formatPercent(resources.cpu.usagePercent)}`,
    `RAM ${formatPercent(resources.memory.usagePercent)}`,
  ];
  if (resources.disk !== null) parts.push(`DISK ${formatPercent(resources.disk.usagePercent)}`);
  return parts.join(", ");
}

export function formatResumableSummaryBlock(summary: ResumableCardsSummary): string {
  const lines = [
    `재개 후보 카드: 보류 ${summary.onHoldCount}건, 대기 ${summary.queuedCount}건`,
  ];
  for (const candidate of summary.candidates) {
    const statusLabel = candidate.status === "queued" ? "대기" : "보류";
    const folder = candidate.folderName ? ` (${candidate.folderName})` : "";
    lines.push(`- #${candidate.number} [${statusLabel}] ${candidate.title}${folder}`);
  }
  const total = summary.onHoldCount + summary.queuedCount;
  const remaining = total - summary.candidates.length;
  if (remaining > 0) lines.push(`- 외 ${remaining}건`);
  return `\n${lines.join("\n")}`;
}
