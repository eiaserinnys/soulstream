import type { SSEEventPayload } from "../engine/protocol.js";
import { isUsageLimitStopErrorCode } from "../engine/usage_limit_stop.js";
import type { Task } from "./task_models.js";

export interface TurnStartSignal {
  readonly promise: Promise<void>;
  isPending(): boolean;
  resolve(): void;
}

export function isTurnStartEvent(event: SSEEventPayload): boolean {
  const payload = event as Record<string, unknown>;
  const isUsageLimitFatalError = event.type === "error"
    && payload.fatal === true
    && isUsageLimitStopErrorCode(payload.error_code);
  return !(
    event.type === "session"
    || (event.type === "error" && !isUsageLimitFatalError)
    || event.type === "input_material_manifest"
    || event.type === "usage_observation"
  );
}

export function beginTurnStartSignal(task: Task): TurnStartSignal | undefined {
  if (task.turnStartSignal?.isPending()) return undefined;
  const signal = createTurnStartSignal();
  task.turnStartSignal = signal;
  return signal;
}

export function resolveTurnStartSignal(task: Task): void {
  task.turnStartSignal?.resolve();
}

export function endTurnStartSignal(task: Task, signal?: TurnStartSignal): void {
  const current = task.turnStartSignal;
  if (!current) return;
  if (signal !== undefined && current !== signal) return;
  delete task.turnStartSignal;
  current.resolve();
}

function createTurnStartSignal(): TurnStartSignal {
  let settle!: () => void;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  let pending = true;
  return {
    promise,
    isPending: () => pending,
    resolve: () => {
      if (!pending) return;
      pending = false;
      settle();
    },
  };
}
