import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";
import type { TaskManager } from "../task/task_manager.js";
import { createNodeConcurrencyGate, registerNodeConcurrencyGate } from "../task/node_concurrency_gate.js";
import { isLiveActiveTask } from "../upstream/adapter.js";
import { NodeResourceCollector } from "../upstream/node_resource_collector.js";
import { bindConcurrencyLimitReannounce } from "../upstream/registration.js";
import type { WorkerRuntimeConfigSource } from "./worker_runtime_config_source.js";

type RuntimeConfigSource = Pick<WorkerRuntimeConfigSource, "get"> & Partial<Pick<WorkerRuntimeConfigSource, "onUpdate">>;

export function registerWorkerNodeConcurrencyGate(
  taskManager: TaskManager,
  agentRegistry: { list(): unknown[] },
  maxConcurrentFromEnv: number | undefined,
  workerRuntimeConfigSource?: RuntimeConfigSource,
  resourceSnapshotProvider?: () => NodeResourceSnapshot | null | undefined,
): void {
  let getResourceSnapshot = resourceSnapshotProvider;
  if (getResourceSnapshot === undefined) {
    const collector = new NodeResourceCollector({ diskPath: process.cwd(), enableWindowsTypeperf: false });
    getResourceSnapshot = () => {
      try {
        return collector.collectSync();
      } catch {
        return undefined;
      }
    };
  }
  registerNodeConcurrencyGate(taskManager, createNodeConcurrencyGate({
    getActiveCount: (excludeSessionId?: string) =>
      taskManager.listTasks()
        .filter((task) =>
          isLiveActiveTask(task)
          && (excludeSessionId === undefined || task.agentSessionId !== excludeSessionId),
        )
        .length,
    getMaxConcurrent: () =>
      workerRuntimeConfigSource?.get()?.node.maxConcurrentSessions
      ?? maxConcurrentFromEnv
      ?? Math.max(1, agentRegistry.list().length),
    getResourceSnapshot,
  }));
}

export function bindWorkerConcurrencyLimitReannounce(
  source: RuntimeConfigSource | undefined,
  reannounce: () => Promise<void> | void,
  onError: (err: unknown) => void,
): void {
  if (!source) return;
  bindConcurrencyLimitReannounce(source, reannounce, onError);
}
