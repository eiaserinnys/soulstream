import { describe, expect, it } from "vitest";

import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";
import {
  createNodeConcurrencyGate,
  nodeConcurrencyGateFor,
  registerNodeConcurrencyGate,
} from "../../src/task/node_concurrency_gate.js";

function resourceSnapshot(overrides: {
  cores?: number;
  loadAvg1m?: number | null;
  availableBytes?: number;
} = {}): NodeResourceSnapshot {
  const availableBytes = overrides.availableBytes ?? 8 * 1024 ** 3;
  return {
    collectedAt: "2026-12-26T00:00:00.000Z",
    cpu: {
      usagePercent: 50,
      cores: overrides.cores ?? 4,
      loadAvg1m: overrides.loadAvg1m === undefined ? 1 : overrides.loadAvg1m,
    },
    memory: {
      usagePercent: 40,
      usedBytes: 14 * 1024 ** 3 - availableBytes,
      availableBytes,
      totalBytes: 14 * 1024 ** 3,
    },
    disk: null,
    diskQueue: null,
  };
}

describe("NodeConcurrencyGate", () => {
  it("allows up to the limit, rejects at the limit with counts, and allows again after release", () => {
    const gate = createNodeConcurrencyGate({
      getActiveCount: () => 1,
      getMaxConcurrent: () => 3,
    });

    const first = gate.tryAcquire();
    const second = gate.tryAcquire();
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(gate.tryAcquire()).toEqual({ allowed: false, active: 3, maxConcurrent: 3 });

    if (first.allowed) first.release();
    expect(gate.tryAcquire().allowed).toBe(true);
  });

  it("reserves slots synchronously so concurrent acquires cannot exceed the limit", () => {
    const gate = createNodeConcurrencyGate({
      getActiveCount: () => 0,
      getMaxConcurrent: () => 1,
    });

    const [first, second] = [gate.tryAcquire(), gate.tryAcquire()];
    expect(first.allowed).toBe(true);
    expect(second).toEqual({ allowed: false, active: 1, maxConcurrent: 1 });
    if (first.allowed) {
      first.release();
      first.release();
    }
    expect(gate.tryAcquire().allowed).toBe(true);
  });

  it("bypasses the limit without reserving a slot", () => {
    const gate = createNodeConcurrencyGate({
      getActiveCount: () => 5,
      getMaxConcurrent: () => 2,
    });

    const bypass = gate.tryAcquire({ bypass: true });
    expect(bypass.allowed).toBe(true);
    expect(gate.tryAcquire()).toEqual({ allowed: false, active: 5, maxConcurrent: 2 });
    if (bypass.allowed) bypass.release();
  });

  it("excludes the caller session slot and stops a second concurrent reservation at the limit", () => {
    const activeSessions = ["caller-session", "other-session"];
    const gate = createNodeConcurrencyGate({
      getActiveCount: (excludeSessionId) =>
        activeSessions.filter((sessionId) => sessionId !== excludeSessionId).length,
      getMaxConcurrent: () => 2,
    });

    const first = gate.tryAcquire({ excludeSessionId: "caller-session" });
    expect(first.allowed).toBe(true);
    expect(gate.tryAcquire({ excludeSessionId: "caller-session" })).toEqual({
      allowed: false,
      active: 2,
      maxConcurrent: 2,
    });
    if (first.allowed) first.release();
  });

  it("rejects with resource_overload at or above 2.0 load per core and lets bypass through", () => {
    const gate = createNodeConcurrencyGate({
      getActiveCount: () => 0,
      getMaxConcurrent: () => 4,
      getResourceSnapshot: () => resourceSnapshot({ cores: 2, loadAvg1m: 4 }),
    });

    expect(gate.tryAcquire()).toMatchObject({
      allowed: false,
      active: 0,
      maxConcurrent: 4,
      reason: "resource_overload",
    });
    expect(gate.tryAcquire({ bypass: true }).allowed).toBe(true);
  });

  it("rejects with resource_overload below 1 GiB available memory and lets bypass through", () => {
    const gate = createNodeConcurrencyGate({
      getActiveCount: () => 0,
      getMaxConcurrent: () => 4,
      getResourceSnapshot: () => resourceSnapshot({ cores: 4, loadAvg1m: 0.5, availableBytes: 512 * 1024 ** 2 }),
    });

    expect(gate.tryAcquire()).toMatchObject({
      allowed: false,
      active: 0,
      maxConcurrent: 4,
      reason: "resource_overload",
    });
    expect(gate.tryAcquire({ bypass: true }).allowed).toBe(true);
  });

  it("allows creation when the snapshot is within limits, absent, or throws", () => {
    const gates = [
      createNodeConcurrencyGate({
        getActiveCount: () => 0,
        getMaxConcurrent: () => 4,
        getResourceSnapshot: () => resourceSnapshot({ cores: 4, loadAvg1m: 7.96, availableBytes: 1024 ** 3 }),
      }),
      createNodeConcurrencyGate({
        getActiveCount: () => 0,
        getMaxConcurrent: () => 4,
        getResourceSnapshot: () => null,
      }),
      createNodeConcurrencyGate({
        getActiveCount: () => 0,
        getMaxConcurrent: () => 4,
        getResourceSnapshot: () => { throw new Error("snapshot failed"); },
      }),
    ];
    for (const gate of gates) {
      const lease = gate.tryAcquire();
      expect(lease.allowed).toBe(true);
      if (lease.allowed) lease.release();
    }
  });

  it("looks up a gate registered on a task manager instance", () => {
    const gate = createNodeConcurrencyGate({
      getActiveCount: () => 0,
      getMaxConcurrent: () => 4,
    });
    const manager = {};
    expect(nodeConcurrencyGateFor(manager)).toBeUndefined();
    registerNodeConcurrencyGate(manager, gate);
    expect(nodeConcurrencyGateFor(manager)).toBe(gate);
    expect(nodeConcurrencyGateFor({})).toBeUndefined();
  });
});
