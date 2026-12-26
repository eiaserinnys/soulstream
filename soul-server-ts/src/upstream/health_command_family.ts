import type { AgentRegistry } from "../agent_registry.js";
import type { TaskManager } from "../task/task_manager.js";
import { isActiveTaskStatus } from "../task/task_models.js";
import { nodeConcurrencyGateFor } from "../task/node_concurrency_gate.js";
import type {
  CommandHandlerMap,
  CommandLike,
  SendFn,
} from "./command_family.js";

interface HealthCommandFamilyDeps {
  send: SendFn;
  nodeId: string;
  agentRegistry: Pick<AgentRegistry, "list">;
  taskManager: Pick<TaskManager, "listTasks">;
  getMaxConcurrent?: () => number;
}

export function createHealthCommandFamily(
  deps: HealthCommandFamilyDeps,
): CommandHandlerMap {
  return {
    health_check: (cmd) => handleHealthCheck(deps, cmd),
  };
}

async function handleHealthCheck(
  deps: HealthCommandFamilyDeps,
  cmd: CommandLike,
): Promise<void> {
  const agents = deps.agentRegistry.list();
  await deps.send({
    type: "health_status",
    runners: {
      max_concurrent: deps.getMaxConcurrent?.()
        ?? nodeConcurrencyGateFor(deps.taskManager)?.getMaxConcurrent()
        ?? agents.length,
      active: deps.taskManager.listTasks().filter((t) => isActiveTaskStatus(t.status)).length,
    },
    node_id: deps.nodeId,
    requestId: cmd.requestId ?? cmd.request_id ?? "",
  });
}
