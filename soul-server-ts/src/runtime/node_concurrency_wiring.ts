import type { TaskManager } from "../task/task_manager.js";
import { isActiveTaskStatus } from "../task/task_models.js";
import { createNodeConcurrencyGate, registerNodeConcurrencyGate } from "../task/node_concurrency_gate.js";
import { bindConcurrencyLimitReannounce } from "../upstream/registration.js";
import type { WorkerRuntimeConfigSource } from "./worker_runtime_config_source.js";

type RuntimeConfigSource = Pick<WorkerRuntimeConfigSource, "get"> & Partial<Pick<WorkerRuntimeConfigSource, "onUpdate">>;

export function registerWorkerNodeConcurrencyGate(
  taskManager: TaskManager,
  agentRegistry: { list(): unknown[] },
  maxConcurrentFromEnv: number | undefined,
  workerRuntimeConfigSource?: RuntimeConfigSource,
): void {
  registerNodeConcurrencyGate(taskManager, createNodeConcurrencyGate({
    getActiveCount: () =>
      taskManager.listTasks().filter((task) => isActiveTaskStatus(task.status)).length,
    getMaxConcurrent: () =>
      workerRuntimeConfigSource?.get()?.node.maxConcurrentSessions
      ?? maxConcurrentFromEnv
      ?? Math.max(1, agentRegistry.list().length),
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
