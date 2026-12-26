export type NodeConcurrencyLease =
  | { allowed: true; release: () => void }
  | { allowed: false; active: number; maxConcurrent: number };

export interface NodeConcurrencyGate {
  getMaxConcurrent(): number;
  tryAcquire(options?: { bypass?: boolean }): NodeConcurrencyLease;
}

export function createNodeConcurrencyGate(deps: {
  getActiveCount: () => number;
  getMaxConcurrent: () => number;
}): NodeConcurrencyGate {
  let reserved = 0;
  return {
    getMaxConcurrent: () => deps.getMaxConcurrent(),
    tryAcquire(options = {}) {
      const maxConcurrent = deps.getMaxConcurrent();
      if (options.bypass === true) {
        return { allowed: true, release: () => {} };
      }
      const active = deps.getActiveCount() + reserved;
      if (active >= maxConcurrent) {
        return { allowed: false, active, maxConcurrent };
      }
      reserved += 1;
      let released = false;
      return {
        allowed: true,
        release: () => {
          if (released) return;
          released = true;
          reserved -= 1;
        },
      };
    },
  };
}

const gates = new WeakMap<object, NodeConcurrencyGate>();

export function registerNodeConcurrencyGate(taskManager: object, gate: NodeConcurrencyGate): void {
  gates.set(taskManager, gate);
}

export function nodeConcurrencyGateFor(taskManager: object): NodeConcurrencyGate | undefined {
  return gates.get(taskManager);
}
