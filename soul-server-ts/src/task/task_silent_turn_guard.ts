import type { SSEEventPayload } from "../engine/protocol.js";
import { hasPendingClaudeRuntimeWork } from "./claude_runtime_state.js";
import { isCacheKeepaliveInput } from "./persistent_keepalive_marker.js";
import { isRuntimeFollowup } from "./task_intervention_queue.js";
import type { InterventionMessage, Task } from "./task_models.js";

export const SILENT_TURN_MESSAGE = "엔진이 응답 없이 턴을 끝냈습니다";

const RESPONSE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "assistant_message",
  "text_start",
  "text_delta",
  "text_end",
  "tool_start",
  "complete",
]);

export function isTurnResponseEvent(event: SSEEventPayload): boolean {
  return RESPONSE_EVENT_TYPES.has(event.type);
}

export function wouldCompleteWithoutResponse(
  task: Task,
  turnInterventions: readonly InterventionMessage[],
  responded: boolean,
): boolean {
  const isBackgroundTurn = turnInterventions.length > 0 && turnInterventions.every(
    (message) => isCacheKeepaliveInput(message) || isRuntimeFollowup(message),
  );
  return !responded
    && !isBackgroundTurn
    && task.status === "running"
    && task.interventionQueue.length === 0
    && !hasPendingClaudeRuntimeWork(task);
}
