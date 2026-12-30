import { afterEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "pino";

import * as transport from "../../src/control_plane/persistence_host_transport.js";
import {
  WORKER_NOTIFICATION_ACCESS_POLICY,
  WORKER_TURN_START_ACCESS_POLICY,
  readWorkerTurnAccess,
} from "../../src/runtime/worker_turn_access.js";

import { TurnAccessUnavailableError } from "../../src/security/host_access.js";

const orch = { baseUrl: "http://localhost:5200", headers: {} };

afterEach(() => { vi.restoreAllMocks(); });

function recordingLogger() {
  const warnings: Array<Record<string, unknown>> = [];
  const infos: Array<Record<string, unknown>> = [];
  const logger = {
    warn: (fields: Record<string, unknown>) => { warnings.push(fields); },
    info: (fields: Record<string, unknown>) => { infos.push(fields); },
  } as unknown as Pick<Logger, "warn" | "info">;
  return { logger, warnings, infos };
}

describe("readWorkerTurnAccess policies", () => {
  it("rejects after the 45s turn-start budget and logs failure kind and elapsed time", async () => {
    let nowMs = 0;
    const attemptTimeouts: Array<number | undefined> = [];
    vi.spyOn(transport, "fetchOrchResponse").mockImplementation(
      async (_config, _method, _path, _body, options) => {
        attemptTimeouts.push(options?.timeoutMs);
        nowMs += options?.timeoutMs ?? 0;
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    );
    const delays: number[] = [];
    const { logger, warnings, infos } = recordingLogger();
    let error: unknown;
    try {
      await readWorkerTurnAccess(orch, "sess-turn", ["delivery-1"], WORKER_TURN_START_ACCESS_POLICY, {
        logger,
        now: () => nowMs,
        delay: async (delayMs: number) => { delays.push(delayMs); nowMs += delayMs; },
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(TurnAccessUnavailableError);
    expect((error as Error).message).toBe("The host allow-list is unavailable.");
    expect((error as Error).cause).toMatchObject({ name: "TimeoutError" });
    expect(attemptTimeouts).toEqual([10_000, 10_000, 10_000, 10_000, 1_250]);
    expect(delays).toEqual([250, 500, 1_000, 2_000]);
    expect(infos).toEqual([]);
    expect(warnings).toHaveLength(6);
    expect(warnings[0]).toMatchObject({
      sessionId: "sess-turn",
      policy: "turn-start",
      attempt: 1,
      failureKind: "timeout",
      errorCode: "TimeoutError",
      attemptElapsedMs: 10_000,
    });
    expect(warnings[4]).toMatchObject({
      sessionId: "sess-turn",
      policy: "turn-start",
      attempt: 5,
      failureKind: "timeout",
      errorCode: "TimeoutError",
      attemptElapsedMs: 1_250,
    });
    expect(warnings[5]).toMatchObject({
      sessionId: "sess-turn",
      policy: "turn-start",
      attempts: 5,
      failureKind: "timeout",
      errorCode: "TimeoutError",
      elapsedMs: 45_000,
    });
  });

  it.each([401, 403])("rejects HTTP %i immediately after one attempt", async (status) => {
    let nowMs = 0;
    const fetchSpy = vi.spyOn(transport, "fetchOrchResponse").mockImplementation(async () => {
      nowMs += 12;
      return new Response(null, { status });
    });
    const delay = vi.fn(async () => undefined);
    const { logger, warnings, infos } = recordingLogger();
    let error: unknown;
    try {
      await readWorkerTurnAccess(orch, "sess-denied", ["delivery-1"], WORKER_TURN_START_ACCESS_POLICY, {
        logger,
        now: () => nowMs,
        delay,
      });
    } catch (caught) {
      error = caught;
    }

    expect((error as Error).message).toBe("The host allow-list is unavailable.");
    expect((error as Error & { cause?: Error }).cause?.message)
      .toBe(`worker turn access failed with HTTP ${status}`);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(delay).not.toHaveBeenCalled();
    expect(infos).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({
      sessionId: "sess-denied",
      policy: "turn-start",
      attempt: 1,
      failureKind: "http",
      status,
      attemptElapsedMs: 12,
    });
    expect(warnings[1]).toMatchObject({
      sessionId: "sess-denied",
      policy: "turn-start",
      attempts: 1,
      failureKind: "http",
      status,
      elapsedMs: 12,
    });
  });

  it("stops after two attempts under the notification policy and logs them", async () => {
    let nowMs = 0;
    const attemptTimeouts: Array<number | undefined> = [];
    const fetchSpy = vi.spyOn(transport, "fetchOrchResponse").mockImplementation(
      async (_config, _method, _path, _body, options) => {
        attemptTimeouts.push(options?.timeoutMs);
        nowMs += options?.timeoutMs ?? 0;
        return new Response(null, { status: 503 });
      },
    );
    const delays: number[] = [];
    const { logger, warnings } = recordingLogger();
    let error: unknown;
    try {
      await readWorkerTurnAccess(
        orch, "sess-notify", ["delivery-2"], WORKER_NOTIFICATION_ACCESS_POLICY,
        {
          logger,
          now: () => nowMs,
          delay: async (delayMs: number) => { delays.push(delayMs); nowMs += delayMs; },
        },
      );
    } catch (caught) {
      error = caught;
    }

    expect((error as Error).message).toBe("The host allow-list is unavailable.");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(attemptTimeouts).toEqual([2_000, 2_000]);
    expect(delays).toEqual([250]);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatchObject({
      sessionId: "sess-notify",
      policy: "notification",
      attempt: 1,
      failureKind: "http",
      status: 503,
      attemptElapsedMs: 2_000,
    });
    expect(warnings[1]).toMatchObject({
      sessionId: "sess-notify",
      policy: "notification",
      attempt: 2,
      failureKind: "http",
      status: 503,
      attemptElapsedMs: 2_000,
    });
    expect(warnings[2]).toMatchObject({
      sessionId: "sess-notify",
      policy: "notification",
      attempts: 2,
      failureKind: "http",
      status: 503,
      elapsedMs: 4_250,
    });
  });
});

it("requires a restricted tier in an Admin-owned summary decision", async () => {
  const payload = { nonAdminOwner: false, profileAllowListed: false, summaryRun: true, requiredTier: "restricted" };
  const fetch = vi.spyOn(transport, "fetchOrchResponse").mockImplementation(async () => Response.json(payload));
  const read = () => readWorkerTurnAccess(orch, "summary-run", [], WORKER_TURN_START_ACCESS_POLICY, { logger: recordingLogger().logger });
  await expect(read()).resolves.toMatchObject(payload);
  fetch.mockImplementation(async () => Response.json({ ...payload, profileAllowListed: true }));
  await expect(read()).rejects.toThrow();
});
