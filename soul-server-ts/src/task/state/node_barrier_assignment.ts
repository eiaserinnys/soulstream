import type { Task } from "../task_models.js";

import {
  type NodeBarrierEventType,
  type NodeBarrierKind,
  type NodeBarrierState,
} from "./node_barrier_machine.js";
import { stepNodeBarrier } from "./node_barrier_decision.js";

/** 장벽을 이루는 Task의 두 칸이다. 이 모듈만 가변 꼴로 쓴다. */
interface BarrierSlots {
  interruptRequest?: Promise<boolean>;
  interruptBarrierKind?: NodeBarrierKind;
}

/**
 * 장벽이 서 있는 모양이다. 요청이 없으면 장벽이 없고, 요청만 있고 종류가 없으면
 * 멈춤 장벽이다. 멈춤이 넘기기를 기다리는 모양은 종류가 넘기기로 남아 따로 읽히지 않는다.
 */
function barrierStateOf(task: BarrierSlots): NodeBarrierState {
  if (task.interruptRequest === undefined) return "none";
  if (task.interruptBarrierKind === "intervention_handoff") return "intervention_handoff";
  if (task.interruptBarrierKind === "execution_start") return "execution_start";
  return "stop";
}

function kindOfState(state: NodeBarrierState): NodeBarrierKind | undefined {
  if (state === "none") return undefined;
  if (state === "stop_waiting_handoff") return "intervention_handoff";
  return state;
}

/**
 * 장벽 사건 하나를 기계에 넣어 다음 장벽을 정하고 Task의 두 칸을 함께 쓴다.
 * `request`는 장벽이 올라가는 사건(HANDOFF_BEGUN, STOP_REQUESTED)이 새로 거는 요청이고,
 * 풀리는 사건은 요청 없이 부른다. 장벽을 바꾸는 유일한 자리다.
 */
export function applyNodeBarrier(
  task: Task,
  event: NodeBarrierEventType,
  request?: Promise<boolean>,
): NodeBarrierState {
  const slots: BarrierSlots = task;
  const next = stepNodeBarrier(barrierStateOf(slots), event).state;
  if (next === "none") {
    slots.interruptRequest = undefined;
    slots.interruptBarrierKind = undefined;
    return next;
  }
  if (request !== undefined) slots.interruptRequest = request;
  slots.interruptBarrierKind = kindOfState(next);
  return next;
}
