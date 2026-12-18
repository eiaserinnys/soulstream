import { randomUUID } from "node:crypto";

import {
  hostCallAppliedControlFrame,
  runnerRequestFrame,
  type RunnerControlFrame,
} from "./frame_protocol.js";
import {
  type RunnerIpcConnection,
  RunnerIpcFrameTooLargeError,
  RunnerObservationDroppedError,
} from "./runner_ipc_connection.js";

export type RunnerHostService =
  | "claude_accounts"
  | "claude_runtime"
  | "detached_event"
  | "event_archive";

export interface RunnerHostRequestOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  /**
   * Total lifetime for retries. When omitted, bounded-attempt callers retain
   * timeoutMs as their overall deadline and unbounded callers retry until
   * their signal aborts.
   */
  deadlineMs?: number;
  attempts?: number;
  retryDelayMs?: number;
}

export class RunnerHostUnavailableError extends Error {
  override readonly name = "RunnerHostUnavailableError";
}

/**
 * Runner-side proxy for host-owned state. Retries retain the same correlation
 * id so a replacement host can retry the same durable-owner mutation without
 * committing its side effect twice. Omitting attempts keeps retrying until an
 * explicit abort or deadline while preserving timeoutMs as the per-attempt
 * wait bound.
 */
export class RunnerHostRequestClient {
  constructor(
    private readonly getConnection: () => RunnerIpcConnection | undefined,
    private readonly delay: (ms: number, signal?: AbortSignal) => Promise<void> = abortableDelay,
  ) {}

  async call(
    service: RunnerHostService,
    operation: string,
    args: unknown[],
    options: RunnerHostRequestOptions,
  ): Promise<unknown> {
    const correlationId = `host:${randomUUID()}`;
    const maxAttempts = options.attempts;
    const retryDelayMs = options.retryDelayMs ?? 100;
    if (
      maxAttempts !== undefined
      && (!Number.isInteger(maxAttempts) || maxAttempts <= 0)
    ) {
      throw new Error("Runner host request attempts must be positive");
    }
    if (
      options.deadlineMs !== undefined
      && (!Number.isFinite(options.deadlineMs) || options.deadlineMs <= 0)
    ) {
      throw new Error("Runner host request deadline must be positive");
    }
    const frame = runnerRequestFrame(correlationId, {
      kind: "host_call",
      service,
      operation,
      args,
    }, { timeoutMs: options.timeoutMs });
    const overallTimeoutMs = options.deadlineMs
      ?? (maxAttempts === undefined ? undefined : options.timeoutMs);
    let lastError: Error | undefined;
    const lifetime = createRequestLifetime(
      options.signal,
      overallTimeoutMs,
      overallTimeoutMs === undefined
        ? undefined
        : () => new RunnerHostUnavailableError(
          `Runner host request ${service}.${operation} timed out after ${overallTimeoutMs}ms`,
          lastError === undefined ? undefined : { cause: lastError },
        ),
    );
    const deadline = overallTimeoutMs === undefined ? undefined : Date.now() + overallTimeoutMs;
    try {
      for (let attempt = 1; ; attempt += 1) {
        if (lifetime.signal.aborted) throw abortReason(lifetime.signal);
        const connection = this.getConnection();
        if (!connection) {
          lastError = new Error("Runner host connection unavailable");
        } else {
          let response: RunnerControlFrame | undefined;
          try {
            response = await connection.request(frame, {
              signal: lifetime.signal,
              timeoutMs: deadline === undefined
                ? options.timeoutMs
                : Math.max(1, deadline - Date.now()),
            });
          } catch (error) {
            if (error instanceof RunnerIpcFrameTooLargeError) throw error;
            if (error instanceof RunnerObservationDroppedError) return true;
            if (lifetime.signal.aborted) throw abortReason(lifetime.signal);
            lastError = asError(error);
          }
          if (response !== undefined) {
            const data = readResponse(response);
            try {
              await connection.send(hostCallAppliedControlFrame(correlationId));
              return data;
            } catch (error) {
              if (error instanceof RunnerIpcFrameTooLargeError) throw error;
              if (lifetime.signal.aborted) throw abortReason(lifetime.signal);
              lastError = asError(error);
            }
          }
        }
        if (maxAttempts !== undefined && attempt >= maxAttempts) {
          throw new RunnerHostUnavailableError(
            `Runner host request ${service}.${operation} failed after ${maxAttempts} attempts`,
            { cause: lastError },
          );
        }
        await this.delay(retryDelayMs, lifetime.signal);
      }
    } finally {
      lifetime.cleanup();
    }
  }
}

function readResponse(frame: RunnerControlFrame): unknown {
  if (frame.kind !== "response") throw new Error("Runner host request received wrong response");
  if (frame.result.status === "ok") return frame.result.data;
  throw new Error(
    `Runner host request failed (${frame.result.error.code}): ${frame.result.error.message}`,
  );
}

async function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortReason(signal);
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener("abort", rejectOnAbort);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    const rejectOnAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", rejectOnAbort);
      reject(abortReason(signal!));
    };
    signal?.addEventListener("abort", rejectOnAbort, { once: true });
  });
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(signal.reason ? String(signal.reason) : "Runner host request aborted");
}

function createRequestLifetime(
  parent: AbortSignal | undefined,
  timeoutMs?: number,
  timeoutReason?: () => Error,
): {
  signal: AbortSignal;
  cleanup(): void;
} {
  const controller = new AbortController();
  const relayParentAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) relayParentAbort();
  else parent?.addEventListener("abort", relayParentAbort, { once: true });
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
    controller.abort(
      timeoutReason?.() ?? new Error(`Runner host request timed out after ${timeoutMs}ms`),
    );
  }, timeoutMs);
  timer?.unref?.();
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer !== undefined) clearTimeout(timer);
      parent?.removeEventListener("abort", relayParentAbort);
    },
  };
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
