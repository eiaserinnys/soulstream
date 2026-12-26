import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";

const DEFAULT_MAX_LOAD_PER_CORE = 2.0;
const DEFAULT_MIN_AVAILABLE_MEMORY_BYTES = 1024 * 1024 * 1024;

export type NodeConcurrencyLease =
  | { allowed: true; release: () => void }
  | {
      allowed: false;
      active: number;
      maxConcurrent: number;
      reason?: "resource_overload";
      resourceSummary?: string;
    };

export interface NodeConcurrencyGate {
  getMaxConcurrent(): number;
  tryAcquire(options?: { bypass?: boolean; excludeSessionId?: string }): NodeConcurrencyLease;
}

export interface NodeConcurrencyGateDeps {
  getActiveCount: (excludeSessionId?: string) => number;
  getMaxConcurrent: () => number;
  getResourceSnapshot?: () => NodeResourceSnapshot | null | undefined;
  maxLoadPerCore?: number;
  minAvailableMemoryBytes?: number;
}

export function createNodeConcurrencyGate(deps: NodeConcurrencyGateDeps): NodeConcurrencyGate {
  let reserved = 0;
  return {
    getMaxConcurrent: () => deps.getMaxConcurrent(),
    tryAcquire(options = {}) {
      if (options.bypass === true) {
        return { allowed: true, release: () => {} };
      }
      const maxConcurrent = deps.getMaxConcurrent();
      const active = deps.getActiveCount(options.excludeSessionId) + reserved;
      if (active >= maxConcurrent) {
        return { allowed: false, active, maxConcurrent };
      }
      const snapshot = readResourceSnapshot(deps.getResourceSnapshot);
      if (snapshot && isResourceOverloaded(snapshot, deps)) {
        return {
          allowed: false,
          active,
          maxConcurrent,
          reason: "resource_overload",
          resourceSummary: summarizeResources(snapshot),
        };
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

function readResourceSnapshot(
  provider: (() => NodeResourceSnapshot | null | undefined) | undefined,
): NodeResourceSnapshot | undefined {
  if (!provider) return undefined;
  try {
    return provider() ?? undefined;
  } catch {
    return undefined;
  }
}

function isResourceOverloaded(
  snapshot: NodeResourceSnapshot,
  deps: Pick<NodeConcurrencyGateDeps, "maxLoadPerCore" | "minAvailableMemoryBytes">,
): boolean {
  const maxLoadPerCore = deps.maxLoadPerCore ?? DEFAULT_MAX_LOAD_PER_CORE;
  const minAvailableMemoryBytes = deps.minAvailableMemoryBytes ?? DEFAULT_MIN_AVAILABLE_MEMORY_BYTES;
  const { cores, loadAvg1m } = snapshot.cpu;
  const cpuOverloaded = cores > 0 && loadAvg1m !== null && loadAvg1m / cores >= maxLoadPerCore;
  return cpuOverloaded || snapshot.memory.availableBytes < minAvailableMemoryBytes;
}

function summarizeResources(snapshot: NodeResourceSnapshot): string {
  const load = snapshot.cpu.loadAvg1m === null ? "n/a" : snapshot.cpu.loadAvg1m.toFixed(2);
  return `loadAvg1m=${load}, cores=${snapshot.cpu.cores}, availableMemoryBytes=${snapshot.memory.availableBytes}`;
}

const gates = new WeakMap<object, NodeConcurrencyGate>();

export function registerNodeConcurrencyGate(taskManager: object, gate: NodeConcurrencyGate): void {
  gates.set(taskManager, gate);
}

export function nodeConcurrencyGateFor(taskManager: object): NodeConcurrencyGate | undefined {
  return gates.get(taskManager);
}
