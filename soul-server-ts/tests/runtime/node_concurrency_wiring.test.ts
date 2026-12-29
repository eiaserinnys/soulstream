import { describe, expect, it } from "vitest";

import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";
import { registerWorkerNodeConcurrencyGate } from "../../src/runtime/node_concurrency_wiring.js";
import { nodeConcurrencyGateFor, type NodeConcurrencyGate } from "../../src/task/node_concurrency_gate.js";
import type { Task } from "../../src/task/task_models.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

const healthyResources: NodeResourceSnapshot = {
  collectedAt: "2026-12-26T00:00:00.000Z",
  cpu: { usagePercent: 10, cores: 4, loadAvg1m: 0.5 },
  memory: {
    usagePercent: 25,
    usedBytes: 2 * 1024 ** 3,
    availableBytes: 6 * 1024 ** 3,
    totalBytes: 8 * 1024 ** 3,
  },
  disk: null,
  diskQueue: null,
};

function registerGate(
  tasks: Task[],
  maxConcurrent: number | undefined,
  resourceSnapshotProvider: () => NodeResourceSnapshot | null | undefined = () => healthyResources,
): NodeConcurrencyGate {
  const taskManager = { listTasks: () => tasks };
  registerWorkerNodeConcurrencyGate(
    taskManager as never,
    { list: () => [{ id: "agent" }] },
    maxConcurrent,
    undefined,
    resourceSnapshotProvider,
  );
  const gate = nodeConcurrencyGateFor(taskManager);
  if (!gate) throw new Error("concurrency gate was not registered");
  return gate;
}

function closedEngineFailureTask(agentSessionId: string): Task {
  return makeTaskFixture({
    agentSessionId,
    status: "running",
    runner: {
      engine: {} as never,
      dispatcher: { hasClosedEngineFailureForFinalization: () => true } as never,
      eventPersistence: "host",
    },
  });
}

describe("worker node concurrency gate wiring", () => {
  it("defaults to four sessions and respects explicit limits", () => {
    expect(registerGate([], undefined).getMaxConcurrent()).toBe(4);
    expect(registerGate([], 12).getMaxConcurrent()).toBe(12);
    const manager = { listTasks: () => [] };
    registerWorkerNodeConcurrencyGate(manager as never, { list: () => [] }, 12,
      { get: () => ({ node: { maxConcurrentSessions: 10 } }) } as never, () => healthyResources);
    expect(nodeConcurrencyGateFor(manager)?.getMaxConcurrent()).toBe(10);
    const gate = registerGate([], undefined);
    const leases = Array.from({ length: 4 }, () => gate.tryAcquire());
    expect(leases.every(lease => lease.allowed)).toBe(true);
    expect(gate.tryAcquire()).toEqual({ allowed: false, active: 4, maxConcurrent: 4 });
    for (const lease of leases) if (lease.allowed) lease.release();
  });

  it("does not count ghost tasks as occupying active slots", () => {
    const ghostTasks = [
      closedEngineFailureTask("engine-dead"),
      makeTaskFixture({ agentSessionId: "hydrated-initializing", status: "initializing", hydratedFromDb: true }),
      makeTaskFixture({ agentSessionId: "hydrated-running", status: "running", hydratedFromDb: true }),
    ];
    const gate = registerGate(ghostTasks, 1);

    const lease = gate.tryAcquire();
    expect(lease.allowed).toBe(true);
    if (lease.allowed) lease.release();
  });

  it("still counts a live active task against the slot limit", () => {
    const gate = registerGate([
      makeTaskFixture({ agentSessionId: "live-running", status: "running" }),
      closedEngineFailureTask("engine-dead"),
    ], 1);

    expect(gate.tryAcquire()).toEqual({ allowed: false, active: 1, maxConcurrent: 1 });
  });

  it("excludes the active caller session from the active count by excludeSessionId", () => {
    const tasks = [makeTaskFixture({ agentSessionId: "parent-session", status: "running" })];
    const gate = registerGate(tasks, 1);

    expect(gate.tryAcquire()).toEqual({ allowed: false, active: 1, maxConcurrent: 1 });
    const lease = gate.tryAcquire({ excludeSessionId: "parent-session" });
    expect(lease.allowed).toBe(true);
    expect(gate.tryAcquire({ excludeSessionId: "parent-session" })).toEqual({
      allowed: false,
      active: 1,
      maxConcurrent: 1,
    });
    if (lease.allowed) lease.release();
  });

  it("rejects with resource_overload when the injected snapshot is overloaded", () => {
    const overloaded: NodeResourceSnapshot = {
      ...healthyResources,
      cpu: { usagePercent: 95, cores: 4, loadAvg1m: 9 },
    };
    const gate = registerGate([], 4, () => overloaded);

    expect(gate.tryAcquire()).toMatchObject({
      allowed: false,
      active: 0,
      maxConcurrent: 4,
      reason: "resource_overload",
    });
    expect(gate.tryAcquire({ bypass: true }).allowed).toBe(true);
  });
});
