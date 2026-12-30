import { describe, expect, it } from "vitest";

import type { NodeRegistryEvent } from "../src/node/registry_types.js";
import type { NodeResourceAlertEvent } from "../src/node/resource_alert_monitor.js";
import {
  PERSISTENT_NODE_CONNECT_BOOT_GRACE_MS,
  PERSISTENT_NODE_CONNECT_SETTLE_MS,
  PersistentNodeConnectNotifier,
} from "../src/session/persistent_node_connect_notifier.js";

const BOOT = Date.parse("2026-11-10T20:00:00+09:00");

const DEFAULT_PAS_AGENT = "agent-default-pas";
const OTHER_PAS_AGENT = "agent-other-pas";

function pas(sessionId: string, agentId: string, settings?: Record<string, unknown>) {
  return {
    session_id: sessionId,
    agent_id: agentId,
    metadata: [
      { type: "persistent_session", value: { enabled: true } },
      ...(settings === undefined ? [] : [{ type: "persistent_settings", value: settings }]),
    ],
  };
}

function harness(options: { failFor?: string } = {}) {
  let now = BOOT;
  const timers: Array<{ atMs: number; run: () => void }> = [];
  const connections = new Map<string, string>();
  const delivered: Array<{ callerSessionId: string; deliveryId: string; text: string }> = [];
  const warnings: string[] = [];
  const service = new PersistentNodeConnectNotifier({
    listPersistentSessions: async () => [
      pas("default-unset", DEFAULT_PAS_AGENT),
      pas("default-off", DEFAULT_PAS_AGENT, { notify_node_connected: false }),
      pas("other-unset", OTHER_PAS_AGENT),
      pas("other-off", OTHER_PAS_AGENT, { notify_node_connected: false }),
      pas("other-on", OTHER_PAS_AGENT, { notify_node_connected: true }),
    ],
    defaultPasAgentId: () => DEFAULT_PAS_AGENT,
    getConnectedNode: (nodeId) => {
      const connectionId = connections.get(nodeId);
      return connectionId === undefined ? undefined : { connectionId };
    },
    deliver: async (delivery) => {
      if (delivery.callerSessionId === options.failFor) throw new Error("delivery refused");
      delivered.push(delivery);
    },
    nowMs: () => now,
    schedule: (run, delayMs) => {
      timers.push({ atMs: now + delayMs, run });
    },
    warn: (message) => warnings.push(message),
  });
  const register = (nodeId: string, connectionId: string) => {
    connections.set(nodeId, connectionId);
    const event: NodeRegistryEvent = { type: "node_registered", nodeId, connectionId };
    service.acceptNodeEvents([event]);
  };
  const unregister = (nodeId: string, connectionId: string, reason = "connection_closed") => {
    connections.delete(nodeId);
    const event: NodeRegistryEvent = { type: "node_unregistered", nodeId, connectionId, reason };
    service.acceptNodeEvents([event]);
  };
  const advance = async (ms: number) => {
    now += ms;
    for (const timer of timers.splice(0)) {
      if (timer.atMs <= now) timer.run();
      else timers.push(timer);
    }
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { service, register, unregister, advance, connections, delivered, warnings };
}

describe("PersistentNodeConnectNotifier", () => {
  it("sends heap usage percentage only to enabled sessions", async () => {
    const { service, delivered } = harness();
    await service.notifyHeapPressure({ heapUsed: 620 * 1024 ** 2, heapSizeLimit: 1000 * 1024 ** 2 });
    expect(delivered.map(item => item.callerSessionId)).toEqual(["default-unset", "other-on"]);
    for (const item of delivered) expect(item.text).toContain("62%");
  });

  it("notifies enabled sessions once after a node has been disconnected for 300 seconds", async () => {
    const h = harness();
    h.unregister("node-a", "node-a:1");
    await h.advance(299_000);
    expect(h.delivered).toEqual([]);
    await h.advance(1_000);

    expect(h.delivered.map((delivery) => delivery.callerSessionId)).toEqual(["default-unset", "other-on"]);
    expect(h.delivered[0]!.text.split("\n")[0]).toMatch(/^\[노드 단절\].*node-a/);
    expect(h.delivered[0]!.deliveryId).toBe("node-disconnected:node-a:node-a:1:default-unset");
    await h.advance(300_000);
    expect(h.delivered).toHaveLength(2);
  });

  it("cancels a pending disconnect on reconnect and waits 300 seconds from the next disconnect", async () => {
    const h = harness();
    h.unregister("node-a", "node-a:1");
    await h.advance(30_000);
    h.register("node-a", "node-a:2");
    await h.advance(30_000);
    h.unregister("node-a", "node-a:2");
    await h.advance(240_000);
    expect(h.delivered).toEqual([]);
    await h.advance(59_999);
    expect(h.delivered).toEqual([]);
    await h.advance(1);
    expect(h.delivered.map((delivery) => delivery.deliveryId)).toEqual([
      "node-disconnected:node-a:node-a:2:default-unset",
      "node-disconnected:node-a:node-a:2:other-on",
    ]);
  });

  it("does not notify explicitly disabled or unset non-default sessions", async () => {
    const h = harness();
    h.unregister("node-a", "node-a:1");
    await h.advance(300_000);
    expect(h.delivered.map((delivery) => delivery.callerSessionId)).toEqual(["default-unset", "other-on"]);
    expect(h.delivered.some((delivery) => ["default-off", "other-off", "other-unset"].includes(delivery.callerSessionId))).toBe(false);
  });

  it("notifies the PAS whose effective setting is on once the connection settles: unset default PAS and explicit on", async () => {
    const h = harness();
    await h.advance(PERSISTENT_NODE_CONNECT_BOOT_GRACE_MS);
    h.register("node-a", "node-a:1");
    await h.advance(PERSISTENT_NODE_CONNECT_SETTLE_MS - 1);
    expect(h.delivered).toEqual([]);
    await h.advance(1);

    expect(h.delivered.map((delivery) => delivery.callerSessionId)).toEqual(["default-unset", "other-on"]);
    for (const delivery of h.delivered) {
      const firstLine = delivery.text.split("\n")[0]!;
      expect(firstLine.startsWith("[노드 연결]")).toBe(true);
      expect(firstLine).toContain("node-a");
    }
    const registeredAtMs = BOOT + PERSISTENT_NODE_CONNECT_BOOT_GRACE_MS;
    expect(h.delivered[0]!.deliveryId).toBe(`node-connected:node-a:node-a:1:${registeredAtMs}:default-unset`);
    await h.advance(PERSISTENT_NODE_CONNECT_SETTLE_MS);
    expect(h.delivered).toHaveLength(2);
  });

  it("stays silent for registrations inside the boot grace", async () => {
    const h = harness();
    await h.advance(PERSISTENT_NODE_CONNECT_BOOT_GRACE_MS - 1);
    h.register("node-a", "node-a:1");
    await h.advance(PERSISTENT_NODE_CONNECT_SETTLE_MS * 2);

    expect(h.delivered).toEqual([]);
  });

  it("drops a registration whose connection ended or changed before it settled", async () => {
    const h = harness();
    await h.advance(PERSISTENT_NODE_CONNECT_BOOT_GRACE_MS);
    h.register("node-gone", "node-gone:1");
    h.register("node-back", "node-back:1");
    await h.advance(PERSISTENT_NODE_CONNECT_SETTLE_MS / 2);
    h.connections.delete("node-gone");
    h.register("node-back", "node-back:2");
    await h.advance(PERSISTENT_NODE_CONNECT_SETTLE_MS / 2);
    expect(h.delivered).toEqual([]);

    await h.advance(PERSISTENT_NODE_CONNECT_SETTLE_MS / 2);
    expect(h.delivered.map((delivery) => delivery.deliveryId.split(":").slice(1, 4).join(":")))
      .toEqual(["node-back:node-back:2", "node-back:node-back:2"]);
  });

  it("sends resource alerts only to enabled sessions", async () => {
    const h = harness();
    const event: NodeResourceAlertEvent = {
      eventType: "node.resource_threshold_exceeded",
      eventId: "alert-1",
      occurredAt: "2026-12-30T00:00:00.000Z",
      nodeId: "node-a",
      metric: "cpu",
      triggerReason: "usage_percent",
      current: 95,
      threshold: 90,
      sustainedSeconds: 180,
      actualSustainedSeconds: 185,
      cooldownSeconds: 1800,
    };
    await h.service.notifyResourceAlert(event);

    expect(h.delivered.map((delivery) => delivery.callerSessionId)).toEqual(["default-unset", "other-on"]);
    for (const delivery of h.delivered) {
      expect(delivery.text.split("\n")[0]).toMatch(/^\[노드 자원 경고\].*node-a/);
      expect(delivery.text).toContain("CPU");
      expect(delivery.text).toContain("95");
      expect(delivery.text).toContain("90");
      expect(delivery.text).toContain("3분 5초");
      expect(delivery.text).toContain("30분");
      expect(delivery.text).toContain("영구 세션 설정의 「노드 연결 상태 알림」이 켜져 있어 보냅니다. 할 일이 없으면 [SILENT]만 답하세요.");
      expect(delivery.deliveryId).toBe(`node-resource-alert:alert-1:${delivery.callerSessionId}`);
    }
  });

  it("states minimum available space alerts as dropping below the lower threshold", async () => {
    const h = harness();
    const event: NodeResourceAlertEvent = {
      eventType: "node.resource_threshold_exceeded",
      eventId: "alert-min",
      occurredAt: "2026-12-30T00:00:00.000Z",
      nodeId: "node-a",
      metric: "memory",
      triggerReason: "min_available_gib",
      current: 0.5,
      threshold: 1,
      sustainedSeconds: 120,
      actualSustainedSeconds: 120,
      cooldownSeconds: 1800,
    };
    await h.service.notifyResourceAlert(event);

    expect(h.delivered.map((delivery) => delivery.callerSessionId)).toEqual(["default-unset", "other-on"]);
    for (const delivery of h.delivered) {
      const [firstLine, secondLine] = delivery.text.split("\n");
      expect(firstLine).toBe("[노드 자원 경고] 노드 node-a의 RAM 가용 용량이 하한 임계치 이하로 떨어졌습니다.");
      expect(secondLine).toContain("현재 0.5 GiB, 임계치 1 GiB");
      expect(secondLine).not.toContain("임계치를 넘");
    }
  });

  it("keeps sending to the others when one delivery fails and warns", async () => {
    const h = harness({ failFor: "default-unset" });
    await h.advance(PERSISTENT_NODE_CONNECT_BOOT_GRACE_MS);
    h.register("node-a", "node-a:1");
    await h.advance(PERSISTENT_NODE_CONNECT_SETTLE_MS);

    expect(h.delivered.map((delivery) => delivery.callerSessionId)).toEqual(["other-on"]);
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]).toContain("default-unset");
  });
});
