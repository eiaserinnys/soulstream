import { randomUUID } from "node:crypto";

import {
  readStoredPersistentSettings,
  resolveNotifyNodeConnected,
} from "@soulstream/wire-schema/persistent-session-settings";

import type { NodeRegistryEvent } from "../node/registry_types.js";
import type { NodeResourceAlertEvent, NodeResourceRecoveredEvent } from "../node/resource_alert_monitor.js";
import type { NodeResourceLowLoadEvent } from "../node/resource_low_load_tracker.js";

export const PERSISTENT_NODE_CONNECT_SETTLE_MS = 60_000;
export const PERSISTENT_NODE_CONNECT_BOOT_GRACE_MS = 120_000;
export const PERSISTENT_NODE_DISCONNECT_GRACE_MS = 300_000;
export const PERSISTENT_NODE_CONNECT_SOURCE = "persistent_node_connect";

export type PersistentNodeConnectDelivery = {
  readonly callerSessionId: string;
  readonly deliveryId: string;
  readonly text: string;
};

export type PersistentNodeConnectNotifierOptions = {
  readonly listPersistentSessions: () => Promise<
    ReadonlyArray<{
      readonly session_id: string;
      readonly agent_id: string | null;
      readonly metadata: unknown;
    }>
  >;
  readonly defaultPasAgentId: () => string | null | undefined;
  readonly getConnectedNode: (nodeId: string) => { readonly connectionId: string } | undefined;
  readonly deliver: (input: PersistentNodeConnectDelivery) => Promise<void>;
  readonly nowMs?: () => number;
  readonly schedule?: (run: () => void, delayMs: number) => void;
  readonly warn?: (message: string) => void;
};

const heapPressureDeliveryId = `heap-pressure:${randomUUID()}`;

const RESOURCE_METRIC_LABELS = { cpu: "CPU", memory: "RAM", disk: "DISK" } as const;
const RESOURCE_TRIGGER_SENTENCES = {
  usage_percent: "사용률이 임계치를 넘었습니다.",
  load_per_core: "코어당 부하가 임계치를 넘었습니다.",
  min_available_gib: "가용 용량이 하한 임계치 이하로 떨어졌습니다.",
} as const;

function formatAlertValue(reason: NodeResourceAlertEvent["triggerReason"], value: number): string {
  if (reason === "usage_percent") return `${Math.round(value * 10) / 10}%`;
  if (reason === "min_available_gib") return `${Math.round(value * 10) / 10} GiB`;
  return `${Math.round(value * 100) / 100}`;
}

function formatPercent(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
}

function formatNumber(value: number): string {
  return `${Math.round(value * 10) / 10}`;
}

function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const remaining = whole % 60;
  if (minutes === 0) return `${remaining}초`;
  if (remaining === 0) return `${minutes}분`;
  return `${minutes}분 ${remaining}초`;
}

type Registration = {
  readonly nodeId: string;
  readonly connectionId: string;
  readonly registeredAtMs: number;
};

export class PersistentNodeConnectNotifier {
  private readonly nowMs: () => number;
  private readonly schedule: (run: () => void, delayMs: number) => void;
  private readonly createdAtMs: number;
  private readonly pendingDisconnects = new Map<string, string>();

  constructor(private readonly options: PersistentNodeConnectNotifierOptions) {
    this.nowMs = options.nowMs ?? Date.now;
    this.schedule = options.schedule ?? ((run, delayMs) => { setTimeout(run, delayMs).unref(); });
    this.createdAtMs = this.nowMs();
  }

  acceptNodeEvents(events: readonly NodeRegistryEvent[]): void {
    const registeredAtMs = this.nowMs();
    for (const event of events) {
      if (event.type === "node_unregistered") {
        this.pendingDisconnects.set(event.nodeId, event.connectionId);
        this.schedule(() => {
          void this.notifyDisconnected(event).catch((error: unknown) => {
            this.options.warn?.(`node disconnect notice for ${event.nodeId} failed: ${String(error)}`);
          });
        }, PERSISTENT_NODE_DISCONNECT_GRACE_MS);
        continue;
      }
      if (event.type !== "node_registered") continue;
      this.pendingDisconnects.delete(event.nodeId);
      if (registeredAtMs - this.createdAtMs < PERSISTENT_NODE_CONNECT_BOOT_GRACE_MS) continue;
      const registration = { nodeId: event.nodeId, connectionId: event.connectionId, registeredAtMs };
      this.schedule(() => {
        void this.notifySettled(registration).catch((error: unknown) => {
          this.options.warn?.(`node connect notice for ${registration.nodeId} failed: ${String(error)}`);
        });
      }, PERSISTENT_NODE_CONNECT_SETTLE_MS);
    }
  }

  async notifyHeapPressure({ heapUsed, heapSizeLimit }: { heapUsed: number; heapSizeLimit: number }): Promise<void> {
    const percent = Math.round(heapUsed / heapSizeLimit * 100);
    const used = Math.round(heapUsed / 1024 ** 2);
    const limit = Math.round(heapSizeLimit / 1024 ** 2);
    const text = [
      `[힙 경고] 오케스트레이터가 힙 한도 ${limit} MiB 중 ${used} MiB(${percent}%)를 사용하고 있습니다.`,
      "힙이 더 차면 서버가 멈출 수 있습니다. 재시작하기 전에 원인을 먼저 확인하세요.",
      "영구 세션 설정의 「노드 연결 상태 알림」이 켜져 있어 보냅니다. 할 일이 없으면 [SILENT]만 답하세요.",
    ].join("\n");
    await this.deliverNotice(text, heapPressureDeliveryId, "heap pressure");
  }

  async notifyResourceAlert(event: NodeResourceAlertEvent): Promise<void> {
    const metricLabel = RESOURCE_METRIC_LABELS[event.metric];
    const triggerSentence = RESOURCE_TRIGGER_SENTENCES[event.triggerReason] ?? "수치가 임계치를 넘었습니다.";
    const current = formatAlertValue(event.triggerReason, event.current);
    const threshold = formatAlertValue(event.triggerReason, event.threshold);
    const sustained = formatDuration(event.actualSustainedSeconds > 0 ? event.actualSustainedSeconds : event.sustainedSeconds);
    const cooldown = formatDuration(event.cooldownSeconds);
    const text = [
      `[노드 자원 경고] 노드 ${event.nodeId}의 ${metricLabel} ${triggerSentence}`,
      `현재 ${current}, 임계치 ${threshold}, 지속 시간 ${sustained}, 재알림 쿨다운 ${cooldown}.`,
      "영구 세션 설정의 「노드 연결 상태 알림」이 켜져 있어 보냅니다. 할 일이 없으면 [SILENT]만 답하세요.",
    ].join("\n");
    await this.deliverNotice(text, `node-resource-alert:${event.eventId}`, "resource alert");
  }

  async notifyResourceRecovered(event: NodeResourceRecoveredEvent): Promise<void> {
    const metricLabel = RESOURCE_METRIC_LABELS[event.metric];
    const resourceParts: string[] = [];
    if (event.resources) {
      resourceParts.push(`CPU ${formatPercent(event.resources.cpuUsagePercent)}`);
      resourceParts.push(`RAM ${formatPercent(event.resources.memoryUsagePercent)}`);
      if (event.resources.diskUsagePercent !== null) {
        resourceParts.push(`DISK ${formatPercent(event.resources.diskUsagePercent)}`);
      }
    }
    const resourceSegment = resourceParts.length > 0 ? ` (${resourceParts.join(", ")})` : "";
    const text = [
      `[노드 자원 회복] 노드 ${event.nodeId}의 ${metricLabel} 사용량이 안정 범위로 회복됐습니다.`,
      `현재 ${formatPercent(event.current)}${resourceSegment}. 보류 또는 대기 작업 재개를 검토할 수 있습니다.`,
      "영구 세션 설정의 「노드 연결 상태 알림」이 켜져 있어 보냅니다. 할 일이 없으면 [SILENT]만 답하세요.",
    ].join("\n");
    await this.deliverNotice(text, `node-resource-recovered:${event.eventId}`, "resource recovered");
  }

  async notifyResourceLowLoad(event: NodeResourceLowLoadEvent): Promise<void> {
    const sustained = formatDuration(
      event.actualSustainedSeconds > 0 ? event.actualSustainedSeconds : event.sustainedSeconds,
    );
    const currentResources = [
      `CPU ${formatPercent(event.resources.cpuUsagePercent)}`,
      `RAM ${formatPercent(event.resources.memoryUsagePercent)}`,
    ];
    if (event.resources.diskUsagePercent !== null) {
      currentResources.push(`DISK ${formatPercent(event.resources.diskUsagePercent)}`);
    }
    const thresholds = [
      `CPU <= ${formatNumber(event.thresholds.cpuMaxUsagePercent)}%`,
      `RAM <= ${formatNumber(event.thresholds.memoryMaxUsagePercent)}%`,
      `DISK <= ${formatNumber(event.thresholds.diskMaxUsagePercent)}%`,
      `쿨다운 ${formatDuration(event.cooldownSeconds)}`,
    ].join(", ");
    const lines = [
      `[노드 저부하 여유] 노드 ${event.nodeId}가 ${sustained} 동안 여유 상태를 유지하고 있습니다.`,
      `현재 자원: ${currentResources.join(", ")} (기준 ${thresholds}).`,
      `재개 후보 카드: 보류 ${event.resumableCards.onHoldCount}건, 대기 ${event.resumableCards.queuedCount}건`,
    ];
    for (const candidate of event.resumableCards.candidates) {
      const statusLabel = candidate.status === "queued" ? "대기" : "보류";
      const folder = candidate.folderName ? ` (${candidate.folderName})` : "";
      lines.push(`- #${candidate.number} [${statusLabel}] ${candidate.title}${folder}`);
    }
    const total = event.resumableCards.onHoldCount + event.resumableCards.queuedCount;
    const remaining = total - event.resumableCards.candidates.length;
    if (remaining > 0) lines.push(`- 외 ${remaining}건`);
    lines.push(
      "보류 또는 대기 작업의 자동 재개 여부를 검토해 주세요. 영구 세션 설정의 「노드 연결 상태 알림」이 켜져 있어 보냅니다. 할 일이 없으면 [SILENT]만 답하세요.",
    );
    await this.deliverNotice(lines.join("\n"), `node-resource-low-load:${event.eventId}`, "resource low load");
  }

  private async notifySettled({ nodeId, connectionId, registeredAtMs }: Registration): Promise<void> {
    if (this.options.getConnectedNode(nodeId)?.connectionId !== connectionId) return;
    const text = [
      `[노드 연결] 노드 ${nodeId}가 연결됐습니다.`,
      "영구 세션 설정의 「노드 연결 상태 알림」이 켜져 있어 보냅니다. 할 일이 없으면 [SILENT]만 답하세요.",
    ].join("\n");
    await this.deliverNotice(text, `node-connected:${nodeId}:${connectionId}:${registeredAtMs}`, "connect");
  }

  private async notifyDisconnected({ nodeId, connectionId, reason }: Extract<NodeRegistryEvent, { type: "node_unregistered" }>): Promise<void> {
    if (this.pendingDisconnects.get(nodeId) !== connectionId || this.options.getConnectedNode(nodeId)) return;
    this.pendingDisconnects.delete(nodeId);
    const text = [
      `[노드 단절] 노드 ${nodeId}의 연결이 끊긴 뒤 5분 동안 다시 연결되지 않았습니다. (끊긴 까닭: ${reason})`,
      "영구 세션 설정의 「노드 연결 상태 알림」이 켜져 있어 보냅니다. 할 일이 없으면 [SILENT]만 답하세요.",
    ].join("\n");
    await this.deliverNotice(text, `node-disconnected:${nodeId}:${connectionId}`, "disconnect");
  }

  private async deliverNotice(text: string, deliveryId: string, kind: "connect" | "disconnect" | "heap pressure" | "resource alert" | "resource recovered" | "resource low load"): Promise<void> {
    const defaultPasAgentId = this.options.defaultPasAgentId();
    for (const session of await this.options.listPersistentSessions()) {
      const stored = readStoredPersistentSettings(session.metadata, [])?.notify_node_connected;
      if (!resolveNotifyNodeConnected(stored, session.agent_id, defaultPasAgentId)) continue;
      try {
        await this.options.deliver({
          callerSessionId: session.session_id,
          deliveryId: `${deliveryId}:${session.session_id}`,
          text,
        });
      } catch (error) {
        this.options.warn?.(`node ${kind} notice to ${session.session_id} failed: ${String(error)}`);
      }
    }
  }
}
