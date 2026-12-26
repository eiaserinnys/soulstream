import { describe, expect, it } from "vitest";

import {
  createNodeConcurrencyGate,
  nodeConcurrencyGateFor,
  registerNodeConcurrencyGate,
} from "../../src/task/node_concurrency_gate.js";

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
