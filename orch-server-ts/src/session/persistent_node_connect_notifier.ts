import { randomUUID } from "node:crypto";

import {
  readStoredPersistentSettings,
  resolveNotifyNodeConnected,
} from "@soulstream/wire-schema/persistent-session-settings";

import type { NodeRegistryEvent } from "../node/registry_types.js";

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

  private async deliverNotice(text: string, deliveryId: string, kind: "connect" | "disconnect" | "heap pressure"): Promise<void> {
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
