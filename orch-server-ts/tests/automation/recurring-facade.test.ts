import { describe, expect, it, vi } from "vitest";

import {
  createRecurringJobsAutomationFacade,
  isRecurringDispatchPaused,
  projectRecurringJobToFacadeItem,
  type RecurringJobsAutomationFacadeService,
} from "../../src/automation/recurring_facade.js";
import { makeRecurringRun } from "../../src/recurring-jobs/run_lifecycle.js";
import { RecurringJobScheduler } from "../../src/recurring-jobs/scheduler.js";
import { RecurringJobService } from "../../src/recurring-jobs/service.js";
import type {
  RecurringJob,
  RecurringJobRepository,
  RecurringJobRun,
} from "../../src/recurring-jobs/types.js";

const now = new Date("2026-09-21T00:00:00.000Z");

describe("recurring job automation facade", () => {
  it("projects cron, once, and event jobs into facade items", () => {
    expect(projectRecurringJobToFacadeItem(job(), false)).toEqual({
      jobId: "job-1",
      title: "morning summary",
      folderId: "folder-a",
      scheduleKind: "cron",
      scheduleSummary: "* * * * * (Asia/Seoul)",
      enabled: true,
      healthState: "healthy",
      lastRunAt: null,
      lastError: null,
      ownerEmail: "owner@example.com",
      version: 2,
      pausedByKillSwitch: false,
      source: "recurring_jobs",
    });

    const once = projectRecurringJobToFacadeItem(job({
      jobId: "job-once",
      scheduleKind: "once",
      scheduleExpressions: [],
      runAt: "2026-09-22T00:00:00.000Z",
    }), false);
    expect(once).toMatchObject({
      scheduleKind: "once",
      scheduleSummary: "2026-09-22T00:00:00.000Z",
    });

    const event = projectRecurringJobToFacadeItem(job({
      jobId: "job-event",
      scheduleKind: "event",
      scheduleExpressions: [],
      eventTrigger: {
        type: "node_connected",
        nodeId: "node-b",
        settleSeconds: 180,
        cooldownSeconds: 3600,
        repeat: false,
      },
    }), true);
    expect(event).toMatchObject({
      scheduleKind: "event",
      scheduleSummary: "node_connected (node-b)",
      pausedByKillSwitch: true,
    });

    const failedRun = makeRecurringRun(job(), {
      trigger: "scheduled",
      state: "error",
      now,
      reason: { code: "CREATE_SESSION_REJECTED", message: "node rejected the session" },
    }, () => "run-error");
    expect(projectRecurringJobToFacadeItem({ ...job(), latestRun: failedRun }, false)).toMatchObject({
      healthState: "error",
      lastRunAt: now.toISOString(),
      lastError: "node rejected the session",
    });
  });

  it("lists filtered items and delegates enable changes with expected version", async () => {
    const cronJob = job({ jobId: "job-cron", folderId: "folder-a" });
    const otherJob = job({ jobId: "job-other", folderId: "folder-b", ownerEmail: "other@example.com" });
    const updated = { ...cronJob, enabled: false, version: 3 };
    const service = {
      listAllOwners: vi.fn(async () => [cronJob, otherJob]),
      latestRun: vi.fn(async () => null),
      update: vi.fn(async () => updated),
    };
    const isKillSwitchActive = vi.fn(async (folderId: string | null) => folderId === "folder-a");
    const facade = createRecurringJobsAutomationFacade({
      service: service as unknown as RecurringJobsAutomationFacadeService,
      isKillSwitchActive,
    });

    await expect(facade.listItems({ folderId: "folder-a" })).resolves.toEqual([
      expect.objectContaining({ jobId: "job-cron", pausedByKillSwitch: true }),
    ]);
    expect(service.latestRun).toHaveBeenCalledWith("job-cron");
    expect(isKillSwitchActive).toHaveBeenCalledWith("folder-a");

    await expect(facade.listItems({ ownerEmail: "other@example.com" })).resolves.toEqual([
      expect.objectContaining({ jobId: "job-other", pausedByKillSwitch: false }),
    ]);

    await expect(facade.setJobEnabled({
      jobId: "job-cron",
      ownerEmail: "owner@example.com",
      enabled: false,
      expectedVersion: 2,
    })).resolves.toMatchObject({
      jobId: "job-cron",
      enabled: false,
      version: 3,
      pausedByKillSwitch: true,
    });
    expect(service.update).toHaveBeenCalledWith(
      {
        ownerEmail: "owner@example.com",
        actorId: "owner@example.com",
        callerInfo: { source: "browser", email: "owner@example.com", user_id: "owner@example.com" },
        source: "browser",
      },
      "job-cron",
      { expectedVersion: 2, enabled: false },
    );
  });

  it("derives dispatch pause from automation kill switch settings", () => {
    const settings = {
      killSwitch: { global: false, folders: ["folder-a"] },
      maxHop: 3,
      globalMaxPerDay: 100,
    };
    expect(isRecurringDispatchPaused(settings, "folder-a")).toBe(true);
    expect(isRecurringDispatchPaused(settings, "folder-b")).toBe(false);
    expect(isRecurringDispatchPaused(undefined, "folder-a")).toBe(false);
    expect(isRecurringDispatchPaused({
      ...settings,
      killSwitch: { global: true, folders: [] },
    }, null)).toBe(true);
  });

  it("skips automatic dispatch while the kill switch is active and runs it when off", async () => {
    const dueJob = job();
    const eventJob = job({
      jobId: "job-event",
      scheduleKind: "event",
      scheduleExpressions: [],
      eventTrigger: {
        type: "node_connected",
        nodeId: "node-a",
        settleSeconds: 0,
        cooldownSeconds: 0,
        repeat: true,
      },
      nextRunAt: null,
    });
    const runs = new Map<string, RecurringJobRun>();
    const reserveScheduledRun = vi.fn(async ({ run }: { run: RecurringJobRun }) => {
      runs.set(run.runId, run);
      return { run, created: true as const };
    });
    const reserveEventRun = vi.fn(async ({ run }: { run: RecurringJobRun }) => {
      runs.set(run.runId, run);
      return { run, created: true as const };
    });
    const claimRunForDispatch = vi.fn(async (runId: string, at: Date) => {
      const run = runs.get(runId);
      if (!run) return null;
      const claimed = {
        ...run,
        state: "dispatching" as const,
        reasonCode: null,
        reasonMessage: null,
        finishedAt: null,
        updatedAt: at.toISOString(),
      };
      runs.set(runId, claimed);
      return claimed;
    });
    const updateRun = vi.fn(async (run: RecurringJobRun) => {
      runs.set(run.runId, run);
      return run;
    });
    const createRecurringSession = vi.fn(async () => ({
      state: "running" as const,
      resolvedModelPreset: null,
    }));
    let killSwitch = true;
    const service = new RecurringJobService({
      repository: repository({
        listEventJobs: async () => [eventJob],
        reserveScheduledRun,
        reserveEventRun,
        claimRunForDispatch,
        updateRun,
        listRuns: async () => [],
      }),
      isKillSwitchActive: (folderId) => killSwitch && folderId === "folder-a",
      now: () => now,
      newId: sequentialIds(),
      launcher: {
        isNodeConnected: () => true,
        createRecurringSession,
        findDurableSession: async () => null,
      },
    });

    await expect(service.reserveAndDispatchDueJob(dueJob)).resolves.toBeNull();
    await expect(service.processEventTriggers(now)).resolves.toEqual([]);
    expect(reserveScheduledRun).not.toHaveBeenCalled();
    expect(reserveEventRun).not.toHaveBeenCalled();
    expect(createRecurringSession).not.toHaveBeenCalled();

    killSwitch = false;
    await expect(service.reserveAndDispatchDueJob(dueJob)).resolves.toMatchObject({ state: "running" });
    const fired = await service.processEventTriggers(now);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ jobId: "job-event", state: "running" });
    expect(reserveScheduledRun).toHaveBeenCalledTimes(1);
    expect(reserveEventRun).toHaveBeenCalledTimes(1);
    expect(createRecurringSession).toHaveBeenCalledTimes(2);
  });

  it("still runs onTick when listing due jobs fails", async () => {
    const onTick = vi.fn(async () => undefined);
    const onError = vi.fn();
    const scheduler = new RecurringJobScheduler({
      service: {
        reconcileSession: async () => null,
        dispatchRun: async () => null,
        reserveAndDispatchDueJob: async () => null,
        processEventTriggers: async () => [],
      } as unknown as RecurringJobService,
      repository: repository({
        listDueJobs: async () => { throw new Error("database unavailable"); },
      }),
      onError,
      onTick,
    });

    await expect(scheduler.tick()).resolves.toBeUndefined();
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "tick recurring jobs");
  });
});

function job(patch: Partial<RecurringJob> = {}): RecurringJob {
  return {
    jobId: "job-1",
    ownerEmail: "owner@example.com",
    executionCaller: { source: "browser", email: "owner@example.com" },
    name: "morning summary",
    prompt: "summarize",
    scheduleKind: "recurring",
    scheduleExpressions: ["* * * * *"],
    runAt: null,
    eventTrigger: null,
    eventLastFiredAt: null,
    timezone: "Asia/Seoul",
    nodeId: "node-a",
    agentId: "agent-q",
    modelPreset: null,
    modelPresetFallbacks: [],
    folderId: "folder-a",
    enabled: true,
    archivedAt: null,
    lateRunWindowSeconds: 3600,
    nextRunAt: "2026-09-21T00:00:00.000Z",
    version: 2,
    createdIdempotencyKey: "key-1",
    createdBy: "owner@example.com",
    updatedBy: "owner@example.com",
    createdAt: "2026-09-20T00:00:00.000Z",
    updatedAt: "2026-09-20T00:00:00.000Z",
    ...patch,
  };
}

function sequentialIds(): () => string {
  let index = 0;
  return () => `id-${++index}`;
}

function repository(overrides: Partial<RecurringJobRepository> = {}): RecurringJobRepository {
  return {
    findJobForOwner: async () => null,
    listJobsForOwner: async () => [],
    findJobOwnerEmail: async () => null,
    listAllJobs: async () => [],
    createJob: async () => { throw new Error("unused"); },
    findJobByCreateIdempotency: async () => null,
    updateJob: async () => { throw new Error("unused"); },
    deleteOnceJob: async () => false,
    archiveJob: async () => null,
    listRuns: async () => [],
    findRunByManualIdempotency: async () => null,
    findActiveRun: async () => null,
    createManualRun: async () => { throw new Error("unused"); },
    listDueJobs: async () => [],
    listEventJobs: async () => [],
    getNodePresence: async () => null,
    upsertNodePresence: async (presence) => presence,
    reserveEventRun: async () => null,
    listActiveRuns: async () => [],
    getJob: async () => null,
    getRun: async () => null,
    getRunBySessionId: async () => null,
    updateRun: async () => { throw new Error("unused"); },
    claimRunForDispatch: async () => null,
    reserveScheduledRun: async () => null,
    cancelAutomaticPendingRuns: async () => undefined,
    createScheduledRun: async () => { throw new Error("unused"); },
    advanceJobNextRun: async () => undefined,
    ...overrides,
  };
}
