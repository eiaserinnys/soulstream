import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ORCHESTRATOR_MEMORY_LOG_INTERVAL_MS,
  ORCHESTRATOR_MAINTENANCE_INTERVAL_MS,
  OrchestratorMaintenanceService,
} from "../src/index.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("OrchestratorMaintenanceService", () => {
  it("owns one idempotent 60 second sweep timer and stops it", () => {
    vi.useFakeTimers();
    const sessionCache = {
      sweepExpired: vi.fn(() => ({
        terminalSessions: 1,
        disconnectedSessions: 2,
        total: 3,
      })),
    };
    const pushNotifier = {
      sweepExpired: vi.fn(() => ({
        toolInputs: 5,
        notificationEvents: 2,
        total: 7,
      })),
    };
    const service = new OrchestratorMaintenanceService({
      sessionCache,
      pushNotifier,
    });

    service.start();
    service.start();
    expect(sessionCache.sweepExpired).toHaveBeenCalledTimes(1);
    expect(pushNotifier.sweepExpired).toHaveBeenCalledTimes(1);
    expect(service.getLastSweepStats()).toMatchObject({
      sessionCacheEntries: 3,
      pushNotifierEntries: 7,
    });

    vi.advanceTimersByTime(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(sessionCache.sweepExpired).toHaveBeenCalledTimes(2);
    expect(pushNotifier.sweepExpired).toHaveBeenCalledTimes(2);

    service.stop();
    vi.advanceTimersByTime(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(sessionCache.sweepExpired).toHaveBeenCalledTimes(2);
    expect(pushNotifier.sweepExpired).toHaveBeenCalledTimes(2);
  });

  it("logs entry counts every five minutes and warns on heap pressure without full collection", () => {
    vi.useFakeTimers();
    let nowMs = 0;
    let heapUsed = 300;
    const summary = vi.fn(() => ({
      measuredAt: "2026-07-27T08:00:00.000Z",
      rss: 1024 ** 3,
      heapUsed,
      heapSizeLimit: 1_000,
      components: {
        session_replay_ring: 7,
        session_cache: 11,
      },
    }));
    const collect = vi.fn();
    const onInfo = vi.fn();
    const onWarning = vi.fn();
    const onHeapPressure = vi.fn();
    const service = new OrchestratorMaintenanceService({
      sessionCache: {
        sweepExpired: () => ({
          terminalSessions: 0,
          disconnectedSessions: 0,
          total: 0,
        }),
      },
      pushNotifier: {
        sweepExpired: () => ({
          toolInputs: 0,
          notificationEvents: 0,
          total: 0,
        }),
      },
      memoryStats: { summary, collect },
      nowMs: () => nowMs,
      onInfo,
      onWarning,
      onHeapPressure,
    });

    service.start();
    expect(onInfo).toHaveBeenCalledTimes(1);
    expect(onWarning).not.toHaveBeenCalled();
    expect(onHeapPressure).not.toHaveBeenCalled();

    nowMs = ORCHESTRATOR_MEMORY_LOG_INTERVAL_MS - 1;
    vi.advanceTimersByTime(4 * ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(onInfo).toHaveBeenCalledTimes(1);

    heapUsed = 500;
    nowMs = ORCHESTRATOR_MEMORY_LOG_INTERVAL_MS;
    vi.advanceTimersByTime(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(onInfo).toHaveBeenCalledTimes(2);
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledWith(expect.objectContaining({
      memory: expect.objectContaining({
        heapUsed: 500,
        components: {
          session_replay_ring: 7,
          session_cache: 11,
        },
      }),
    }));
    expect(onHeapPressure).toHaveBeenCalledWith(onWarning.mock.calls[0]![0]);
    for (const [used, warnings] of [[600, 2], [400, 2], [550, 3]] as const) {
      heapUsed = used;
      nowMs += ORCHESTRATOR_MEMORY_LOG_INTERVAL_MS;
      vi.advanceTimersByTime(ORCHESTRATOR_MEMORY_LOG_INTERVAL_MS);
      expect(onWarning).toHaveBeenCalledTimes(warnings);
      expect(onHeapPressure).toHaveBeenCalledTimes(1);
    }
    expect(collect).not.toHaveBeenCalled();
    service.stop();
  });

  it("retries due immediate deliveries on the existing maintenance cadence", async () => {
    vi.useFakeTimers();
    let deliveryState: "pending" | "consumed" = "pending";
    const attempts: string[] = [];
    const recoverPendingImmediateDeliveries = vi.fn(async () => {
      if (deliveryState !== "pending") return;
      attempts.push(`attempt-${attempts.length + 1}`);
      if (attempts.length === 2) deliveryState = "consumed";
    });
    const service = new OrchestratorMaintenanceService({
      sessionCache: {
        sweepExpired: () => ({
          terminalSessions: 0,
          disconnectedSessions: 0,
          total: 0,
        }),
      },
      pushNotifier: {
        sweepExpired: () => ({
          toolInputs: 0,
          notificationEvents: 0,
          total: 0,
        }),
      },
      recoverPendingImmediateDeliveries,
    });

    service.start();
    await service.waitForSettled();
    expect(deliveryState).toBe("pending");

    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();

    expect(attempts).toEqual(["attempt-1", "attempt-2"]);
    expect(deliveryState).toBe("consumed");
    await service.stop();
  });

  const emptySweep = () => ({
    sessionCache: {
      sweepExpired: () => ({
        terminalSessions: 0,
        disconnectedSessions: 0,
        total: 0,
      }),
    },
    pushNotifier: {
      sweepExpired: () => ({
        toolInputs: 0,
        notificationEvents: 0,
        total: 0,
      }),
    },
  });

  it("runs the child session check on the maintenance cadence and waits for it on stop", async () => {
    vi.useFakeTimers();
    const runChildSessionCheck = vi.fn(async () => {});
    const service = new OrchestratorMaintenanceService({
      ...emptySweep(),
      runChildSessionCheck,
    });

    service.start();
    await service.waitForSettled();
    expect(runChildSessionCheck).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();
    expect(runChildSessionCheck).toHaveBeenCalledTimes(2);

    await service.stop();
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(runChildSessionCheck).toHaveBeenCalledTimes(2);
  });

  it("keeps one in-flight child check across ticks and still checks while delivery recovery is pending", async () => {
    vi.useFakeTimers();
    let releaseRecovery!: () => void;
    const recoverPendingImmediateDeliveries = vi.fn()
      .mockImplementationOnce(
        () => new Promise<void>((resolve) => { releaseRecovery = resolve; }),
      )
      .mockResolvedValue(undefined);
    let releaseCheck!: () => void;
    const runChildSessionCheck = vi.fn()
      .mockImplementationOnce(
        () => new Promise<void>((resolve) => { releaseCheck = resolve; }),
      )
      .mockResolvedValue(undefined);
    const service = new OrchestratorMaintenanceService({
      ...emptySweep(),
      recoverPendingImmediateDeliveries,
      runChildSessionCheck,
    });

    service.start();
    expect(recoverPendingImmediateDeliveries).toHaveBeenCalledTimes(1);
    expect(runChildSessionCheck).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(runChildSessionCheck).toHaveBeenCalledTimes(1);

    releaseRecovery();
    releaseCheck();
    await service.waitForSettled();

    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(runChildSessionCheck).toHaveBeenCalledTimes(2);
    await service.stop();
  });

  it("isolates a failing child check, reports it and retries on the next tick", async () => {
    vi.useFakeTimers();
    const error = new Error("session query failed");
    const runChildSessionCheck = vi.fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValue(undefined);
    const onChildSessionCheckError = vi.fn();
    const sessionCache = emptySweep().sessionCache;
    const sweepExpired = vi.spyOn(sessionCache, "sweepExpired");
    const service = new OrchestratorMaintenanceService({
      sessionCache,
      pushNotifier: emptySweep().pushNotifier,
      runChildSessionCheck,
      onChildSessionCheckError,
    });

    service.start();
    await service.waitForSettled();
    expect(onChildSessionCheckError).toHaveBeenCalledWith(error);
    expect(sweepExpired).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();
    expect(runChildSessionCheck).toHaveBeenCalledTimes(2);
    expect(onChildSessionCheckError).toHaveBeenCalledTimes(1);
    await service.stop();
  });

  it("waits for an in-flight child check before stop resolves", async () => {
    vi.useFakeTimers();
    let releaseCheck!: () => void;
    const runChildSessionCheck = vi.fn(
      () => new Promise<void>((resolve) => { releaseCheck = resolve; }),
    );
    const service = new OrchestratorMaintenanceService({
      ...emptySweep(),
      runChildSessionCheck,
    });

    service.start();
    let stopped = false;
    const stopping = service.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);

    releaseCheck();
    await stopping;
    expect(stopped).toBe(true);
  });

  it("runs the session start abort check every sweep and reports its failure without stopping", async () => {
    vi.useFakeTimers();
    const runSessionStartAbortCheck = vi.fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue(undefined);
    const onSessionStartAbortCheckError = vi.fn();
    const service = new OrchestratorMaintenanceService({
      ...emptySweep(),
      runSessionStartAbortCheck,
      onSessionStartAbortCheckError,
    });

    service.start();
    await service.waitForSettled();
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();

    expect(runSessionStartAbortCheck).toHaveBeenCalledTimes(2);
    expect(onSessionStartAbortCheckError).toHaveBeenCalledTimes(1);
    await service.stop();
  });

  it("runs receipt retention at startup and every maintenance interval", async () => {
    vi.useFakeTimers();
    const runEventIngressReceiptRetention = vi.fn().mockResolvedValue(undefined);
    const service = new OrchestratorMaintenanceService({
      ...emptySweep(),
      runEventIngressReceiptRetention,
    });

    service.start();
    await service.waitForSettled();
    expect(runEventIngressReceiptRetention).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();
    expect(runEventIngressReceiptRetention).toHaveBeenCalledTimes(2);
    await service.stop();
  });

  it("does not overlap receipt retention and waits for it on stop", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const runEventIngressReceiptRetention = vi.fn(
      () => new Promise<void>((resolve) => { release = resolve; }),
    );
    const service = new OrchestratorMaintenanceService({
      ...emptySweep(),
      runEventIngressReceiptRetention,
    });

    service.start();
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(runEventIngressReceiptRetention).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = service.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  });

  it("reports receipt retention errors while other maintenance continues", async () => {
    vi.useFakeTimers();
    const error = new Error("receipt cleanup failed");
    const runEventIngressReceiptRetention = vi.fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValue(undefined);
    const onEventIngressReceiptRetentionError = vi.fn();
    const runSessionStartAbortCheck = vi.fn().mockResolvedValue(undefined);
    const service = new OrchestratorMaintenanceService({
      ...emptySweep(),
      runEventIngressReceiptRetention,
      onEventIngressReceiptRetentionError,
      runSessionStartAbortCheck,
    });

    service.start();
    await service.waitForSettled();
    expect(onEventIngressReceiptRetentionError).toHaveBeenCalledWith(error);
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();
    expect(runEventIngressReceiptRetention).toHaveBeenCalledTimes(2);
    expect(runSessionStartAbortCheck).toHaveBeenCalledTimes(2);
    await service.stop();
  });
});

describe("search index pruning maintenance", () => {
  const emptySweep = () => ({
    sessionCache: { sweepExpired: () => ({ terminalSessions: 0, disconnectedSessions: 0, total: 0 }) },
    pushNotifier: { sweepExpired: () => ({ toolInputs: 0, notificationEvents: 0, total: 0 }) },
  });

  it("runs at startup and every interval", async () => {
    vi.useFakeTimers();
    const runEventSearchIndexPruning = vi.fn().mockResolvedValue(undefined);
    const service = new OrchestratorMaintenanceService({ ...emptySweep(), runEventSearchIndexPruning });
    service.start();
    await service.waitForSettled();
    expect(runEventSearchIndexPruning).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();
    expect(runEventSearchIndexPruning).toHaveBeenCalledTimes(2);
    await service.stop();
  });

  it("does not overlap and waits for the current run on stop", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const runEventSearchIndexPruning = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const service = new OrchestratorMaintenanceService({ ...emptySweep(), runEventSearchIndexPruning });
    service.start();
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    expect(runEventSearchIndexPruning).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = service.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  });

  it("reports failures and lets other maintenance continue", async () => {
    vi.useFakeTimers();
    const error = new Error("prune failed");
    const runEventSearchIndexPruning = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(undefined);
    const onEventSearchIndexPruningError = vi.fn();
    const runEventIngressReceiptRetention = vi.fn().mockResolvedValue(undefined);
    const service = new OrchestratorMaintenanceService({ ...emptySweep(), runEventSearchIndexPruning, onEventSearchIndexPruningError, runEventIngressReceiptRetention });
    service.start();
    await service.waitForSettled();
    expect(onEventSearchIndexPruningError).toHaveBeenCalledWith(error);
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();
    expect(runEventSearchIndexPruning).toHaveBeenCalledTimes(2);
    expect(runEventIngressReceiptRetention).toHaveBeenCalledTimes(2);
    await service.stop();
  });
});

describe("archive deletion purge maintenance", () => {
  const emptySweep = () => ({
    sessionCache: { sweepExpired: () => ({ terminalSessions: 0, disconnectedSessions: 0, total: 0 }) },
    pushNotifier: { sweepExpired: () => ({ toolInputs: 0, notificationEvents: 0, total: 0 }) },
  });

  it("runs at startup and every interval", async () => {
    vi.useFakeTimers();
    const runArchiveDeletionPurge = vi.fn().mockResolvedValue(undefined);
    const service = new OrchestratorMaintenanceService({ ...emptySweep(), runArchiveDeletionPurge });
    service.start();
    await service.waitForSettled();
    expect(runArchiveDeletionPurge).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();
    expect(runArchiveDeletionPurge).toHaveBeenCalledTimes(2);
    await service.stop();
  });

  it("reports failures and lets other maintenance continue", async () => {
    vi.useFakeTimers();
    const error = new Error("purge failed");
    const runArchiveDeletionPurge = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(undefined);
    const onArchiveDeletionPurgeError = vi.fn();
    const runEventSearchIndexPruning = vi.fn().mockResolvedValue(undefined);
    const service = new OrchestratorMaintenanceService({ ...emptySweep(), runArchiveDeletionPurge, onArchiveDeletionPurgeError, runEventSearchIndexPruning });
    service.start();
    await service.waitForSettled();
    expect(onArchiveDeletionPurgeError).toHaveBeenCalledWith(error);
    expect(runEventSearchIndexPruning).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ORCHESTRATOR_MAINTENANCE_INTERVAL_MS);
    await service.waitForSettled();
    expect(runArchiveDeletionPurge).toHaveBeenCalledTimes(2);
    expect(runEventSearchIndexPruning).toHaveBeenCalledTimes(2);
    await service.stop();
  });
});
