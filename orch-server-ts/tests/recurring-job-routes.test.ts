import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/index.js";
import { RecurringJobService } from "../src/recurring-jobs/service.js";
import type {
  RecurringJob,
  RecurringJobActor,
  RecurringJobRepository,
  RecurringNodePresence,
} from "../src/recurring-jobs/types.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const config = createTestOrchConfig({ authBearerToken: "service-token" });

const browserActor: RecurringJobActor = {
  ownerEmail: "owner@example.com",
  actorId: "owner@example.com",
  callerInfo: { source: "browser", email: "owner@example.com" },
  source: "browser",
};
const agentActor: RecurringJobActor = {
  ownerEmail: "owner@example.com",
  actorId: "agent-session-1",
  callerInfo: { source: "agent", email: "owner@example.com" },
  source: "agent",
};

describe("recurring job routes", () => {
  it("uses the same service for authenticated UI and bearer-authorized MCP host creation", async () => {
    const service = fakeService();
    const app = createApp({
      config,
      recurringJobRoutes: { service, resolveActor: async () => browserActor },
      recurringJobHostRoutes: { service, authBearerToken: "service-token", nodeCredentials: null },
    });
    try {
      const ui = await app.inject({ method: "POST", url: "/api/recurring-jobs", payload: createBody("ui-create") });
      const host = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/host/create",
        headers: { authorization: "Bearer service-token" },
        payload: { ...createBody("agent-create"), actor: agentActor },
      });
      const hostUpdate = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/host/update",
        headers: { authorization: "Bearer service-token" },
        payload: {
          job_id: "job-1",
          expected_version: 1,
          enabled: false,
          actor: agentActor,
        },
      });
      expect(ui.statusCode).toBe(201);
      expect(host.statusCode).toBe(200);
      expect(hostUpdate.statusCode).toBe(200);
      expect(service.create).toHaveBeenNthCalledWith(1, browserActor, expect.objectContaining({ idempotencyKey: "ui-create", enabled: false }));
      expect(service.create).toHaveBeenNthCalledWith(2, agentActor, expect.objectContaining({ idempotencyKey: "agent-create", enabled: false }));
      expect(service.update).toHaveBeenCalledWith(
        agentActor,
        "job-1",
        expect.objectContaining({ expectedVersion: 1, enabled: false }),
      );
    } finally {
      await app.close();
    }
  });

  it("keeps an explicit camelCase modelPreset null, as the installer sends for the daily review job", async () => {
    const service = fakeService();
    const app = createApp({ config, recurringJobRoutes: { service, resolveActor: async () => browserActor } });
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs",
        payload: {
          idempotencyKey: "clean-install-daily-review",
          name: "일간 정리",
          prompt: "daily review",
          timezone: "UTC",
          scheduleExpressions: ["0 9 * * *"],
          nodeId: "local",
          agentId: "seosoyoung",
          modelPreset: null,
          folderId: "folder-a",
          enabled: false,
        },
      });
      const updated = await app.inject({
        method: "PATCH",
        url: "/api/recurring-jobs/job-1",
        payload: { expectedVersion: 1, modelPreset: null },
      });
      expect(created.statusCode).toBe(201);
      expect(service.create).toHaveBeenCalledWith(
        browserActor,
        expect.objectContaining({ idempotencyKey: "clean-install-daily-review", modelPreset: null, enabled: false }),
      );
      expect(updated.statusCode).toBe(200);
      expect(service.update).toHaveBeenCalledWith(browserActor, "job-1", expect.objectContaining({ modelPreset: null }));
    } finally {
      await app.close();
    }
  });

  it("parses once create and update timestamps through both HTTP boundaries and serializes them", async () => {
    const service = fakeService();
    const createdRunAt = "2099-09-22T09:00:00+09:00";
    const updatedRunAt = "2099-09-23T09:00:00+09:00";
    const onceJob = {
      ...job(),
      scheduleKind: "once" as const,
      scheduleExpressions: [] as string[],
      runAt: createdRunAt,
      nextRunAt: createdRunAt,
    };
    service.create.mockResolvedValue(onceJob);
    service.update.mockResolvedValue({ ...onceJob, runAt: updatedRunAt, nextRunAt: updatedRunAt });
    const app = createApp({
      config,
      recurringJobRoutes: { service, resolveActor: async () => browserActor },
      recurringJobHostRoutes: { service, authBearerToken: "service-token", nodeCredentials: null },
    });
    const { schedule_expressions: _scheduleExpressions, ...base } = createBody("once-create");
    try {
      const http = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs",
        payload: { ...base, run_at: createdRunAt },
      });
      const host = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/host/create",
        headers: { authorization: "Bearer service-token" },
        payload: { ...base, idempotency_key: "once-host", run_at: createdRunAt, actor: agentActor },
      });
      const update = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/host/update",
        headers: { authorization: "Bearer service-token" },
        payload: {
          job_id: onceJob.jobId,
          expected_version: 1,
          run_at: updatedRunAt,
          actor: agentActor,
        },
      });

      expect(http.statusCode).toBe(201);
      expect(host.statusCode).toBe(200);
      expect(update.statusCode).toBe(200);
      expect(http.json()).toMatchObject({
        job: { schedule_kind: "once", schedule_expressions: [], run_at: createdRunAt },
      });
      expect(host.json()).toMatchObject({
        job: { schedule_kind: "once", schedule_expressions: [], run_at: createdRunAt },
      });
      expect(update.json()).toMatchObject({
        job: { schedule_kind: "once", schedule_expressions: [], run_at: updatedRunAt },
      });
      expect(service.create.mock.calls[0]?.[1]).toMatchObject({ runAt: createdRunAt });
      expect(service.create.mock.calls[0]?.[1]).not.toHaveProperty("scheduleExpressions");
      expect(service.create.mock.calls[1]?.[1]).toMatchObject({ runAt: createdRunAt });
      expect(service.create.mock.calls[1]?.[1]).not.toHaveProperty("scheduleExpressions");
      expect(service.update).toHaveBeenCalledWith(agentActor, onceJob.jobId, expect.objectContaining({
        runAt: updatedRunAt,
      }));
    } finally {
      await app.close();
    }
  });

  it("parses nested event triggers through both HTTP boundaries and serializes them", async () => {
    const service = fakeService();
    const eventJob = {
      ...job(),
      scheduleKind: "event" as const,
      scheduleExpressions: [] as string[],
      runAt: null,
      nextRunAt: null,
      eventTrigger: {
        type: "node_connected" as const,
        nodeId: "node-b",
        settleSeconds: 180,
        cooldownSeconds: 3600,
        repeat: false,
      },
      eventLastFiredAt: "2026-09-21T00:00:00.000Z",
    };
    service.create.mockResolvedValue(eventJob);
    service.update.mockResolvedValue(eventJob);
    const app = createApp({
      config,
      recurringJobRoutes: { service, resolveActor: async () => browserActor },
      recurringJobHostRoutes: { service, authBearerToken: "service-token", nodeCredentials: null },
    });
    const { schedule_expressions: _scheduleExpressions, ...base } = createBody("event-http");
    try {
      const http = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs",
        payload: { ...base, event_trigger: { type: "node_connected", node_id: "node-b" } },
      });
      const host = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/host/create",
        headers: { authorization: "Bearer service-token" },
        payload: {
          ...base,
          idempotency_key: "event-host",
          event_trigger: { type: "node_connected", settle_seconds: 60, cooldown_seconds: 600, repeat: true },
          actor: agentActor,
        },
      });
      const update = await app.inject({
        method: "PATCH",
        url: `/api/recurring-jobs/${eventJob.jobId}`,
        payload: {
          expected_version: 1,
          event_trigger: { type: "node_connected", settle_seconds: 0, repeat: true },
        },
      });

      expect(http.statusCode).toBe(201);
      expect(host.statusCode).toBe(200);
      expect(update.statusCode).toBe(200);
      expect(http.json()).toMatchObject({
        job: {
          schedule_kind: "event",
          schedule_expressions: [],
          run_at: null,
          event_trigger: {
            type: "node_connected",
            node_id: "node-b",
            settle_seconds: 180,
            cooldown_seconds: 3600,
            repeat: false,
          },
          event_last_fired_at: "2026-09-21T00:00:00.000Z",
        },
      });
      expect(service.create.mock.calls[0]?.[1]).toMatchObject({
        eventTrigger: { type: "node_connected", nodeId: "node-b" },
      });
      expect(service.create.mock.calls[0]?.[1]).not.toHaveProperty("scheduleExpressions");
      expect(service.create.mock.calls[1]?.[1]).toMatchObject({
        eventTrigger: {
          type: "node_connected",
          settleSeconds: 60,
          cooldownSeconds: 600,
          repeat: true,
        },
      });
      expect(service.update).toHaveBeenCalledWith(browserActor, eventJob.jobId, expect.objectContaining({
        eventTrigger: { type: "node_connected", settleSeconds: 0, repeat: true },
      }));
    } finally {
      await app.close();
    }
  });

  it("persists a verified agent caller through the host route and shared target gate", async () => {
    const { service, validateTarget } = persistedService();
    const app = createApp({
      config,
      recurringJobHostRoutes: { service, authBearerToken: "service-token", nodeCredentials: null },
    });
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/host/create",
        headers: { authorization: "Bearer service-token" },
        payload: { ...createBody("trusted-agent-create"), model_preset_fallbacks: ["fallback"], actor: agentActor },
      });
      expect(created.statusCode).toBe(200);
      expect(created.json()).toMatchObject({
        job: {
          owner_email: agentActor.ownerEmail,
          node_id: "node-a",
          agent_id: "agent-q",
          model_preset_fallbacks: ["fallback"],
          version: 1,
        },
      });

      const jobId = created.json<{ job: { job_id: string } }>().job.job_id;
      const updated = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/host/update",
        headers: { authorization: "Bearer service-token" },
        payload: { job_id: jobId, expected_version: 1, enabled: false, actor: agentActor },
      });
      const listed = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/host/list",
        headers: { authorization: "Bearer service-token" },
        payload: { actor: agentActor },
      });

      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toMatchObject({ job: { enabled: false, version: 2, model_preset_fallbacks: ["fallback"] } });
      expect(listed.json()).toMatchObject({ jobs: [{ job_id: jobId, enabled: false, model_preset_fallbacks: ["fallback"] }] });
      expect(validateTarget).toHaveBeenNthCalledWith(1, {
        actor: agentActor,
        target: expect.objectContaining({ nodeId: "node-a", folderId: "folder-a" }),
        requireAvailableTarget: true,
        purpose: "settings",
      });
      expect(validateTarget).toHaveBeenNthCalledWith(2, {
        actor: agentActor,
        target: expect.objectContaining({ nodeId: "node-a", folderId: "folder-a" }),
        requireAvailableTarget: false,
        purpose: "settings",
      });
      const cleared = await app.inject({ method: "POST", url: "/api/recurring-jobs/host/update",
        headers: { authorization: "Bearer service-token" },
        payload: { job_id: jobId, expected_version: 2, model_preset_fallbacks: [], actor: agentActor } });
      expect(cleared.json()).toMatchObject({ job: { model_preset_fallbacks: [] } });
    } finally {
      await app.close();
    }
  });

  it("does not let an unauthenticated browser request select an owner", async () => {
    const service = fakeService();
    const app = createApp({
      config,
      recurringJobRoutes: { service, resolveActor: async () => null },
    });
    try {
      const result = await app.inject({
        method: "GET",
        url: "/api/recurring-jobs?owner_email=spoof@example.com",
      });
      expect(result.statusCode).toBe(401);
      expect(service.list).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns a validation response for an invalid schedule instead of an internal error", async () => {
    const service = new RecurringJobService({ repository: failingRepository() });
    const app = createApp({
      config,
      recurringJobRoutes: { service, resolveActor: async () => browserActor },
    });
    try {
      const result = await app.inject({
        method: "POST",
        url: "/api/recurring-jobs/preview",
        payload: { timezone: "Asia/Seoul", schedule_expressions: ["not a cron"] },
      });
      expect(result.statusCode).toBe(422);
      expect(result.json()).toMatchObject({ detail: { error: { code: "VALIDATION" } } });
    } finally {
      await app.close();
    }
  });
});

function fakeService() {
  return {
    list: vi.fn(async () => []),
    get: vi.fn(async () => job()),
    preview: vi.fn(() => ({ timezone: "Asia/Seoul", scheduleExpressions: ["0 9 * * 1-5"], nextRuns: [] })),
    create: vi.fn(async () => job()),
    update: vi.fn(async () => job()),
    archive: vi.fn(async () => job()),
    listRuns: vi.fn(async () => []),
    runManual: vi.fn(async () => ({ runId: "run-1" })),
  } as unknown as RecurringJobService & {
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    list: ReturnType<typeof vi.fn>;
  };
}

function persistedService() {
  const jobs = new Map<string, RecurringJob>();
  const repository = failingRepository() as unknown as RecurringJobRepository;
  repository.findJobByCreateIdempotency = async (ownerEmail, idempotencyKey) =>
    [...jobs.values()].find((candidate) =>
      candidate.ownerEmail === ownerEmail && candidate.createdIdempotencyKey === idempotencyKey,
    ) ?? null;
  repository.createJob = async (input) => {
    jobs.set(input.jobId, input);
    return input;
  };
  repository.findJobForOwner = async (jobId, ownerEmail, includeArchived = false) => {
    const candidate = jobs.get(jobId);
    return candidate?.ownerEmail === ownerEmail && (includeArchived || candidate.archivedAt === null)
      ? candidate
      : null;
  };
  repository.listJobsForOwner = async (ownerEmail, includeArchived = false) =>
    [...jobs.values()].filter((candidate) =>
      candidate.ownerEmail === ownerEmail && (includeArchived || candidate.archivedAt === null),
    );
  repository.updateJob = async (candidate, expectedVersion) => {
    const current = jobs.get(candidate.jobId);
    if (!current || current.version !== expectedVersion) {
      return { code: "VERSION_CONFLICT" as const, job: current ?? candidate };
    }
    const updated = { ...candidate, version: expectedVersion + 1 };
    jobs.set(updated.jobId, updated);
    return updated;
  };
  const validateTarget = vi.fn(async () => undefined);
  return {
    service: new RecurringJobService({ repository, validateTarget }),
    validateTarget,
  };
}

function failingRepository() {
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
    upsertNodePresence: async (presence: RecurringNodePresence) => presence,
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
  };
}

function createBody(idempotencyKey: string) {
  return {
    idempotency_key: idempotencyKey,
    name: "music recommendation",
    prompt: "recommend music",
    timezone: "Asia/Seoul",
    schedule_expressions: ["0 9,12 * * 1-5"],
    node_id: "node-a",
    agent_id: "agent-q",
    model_preset: null,

    folder_id: "folder-a",
    enabled: false,
  };
}

function job(): RecurringJob {
  return {
    jobId: "job-1", ownerEmail: "owner@example.com", executionCaller: {},
    name: "music recommendation", prompt: "recommend music", timezone: "Asia/Seoul",
    scheduleKind: "recurring", runAt: null, eventTrigger: null, eventLastFiredAt: null,
    scheduleExpressions: ["0 9,12 * * 1-5"], nodeId: "node-a", agentId: "agent-q",
    modelPreset: null, modelPresetFallbacks: [], folderId: "folder-a",
    enabled: true, archivedAt: null, lateRunWindowSeconds: 1800, nextRunAt: "2026-09-22T00:00:00.000Z",
    version: 1, createdIdempotencyKey: "create", createdBy: "owner", updatedBy: "owner",
    createdAt: "2026-09-21T00:00:00.000Z", updatedAt: "2026-09-21T00:00:00.000Z",
  };
}
