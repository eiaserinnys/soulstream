import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { Env } from "../../src/config.js";
import { SessionDataHostError } from
  "../../src/control_plane/session_data_host_client.js";
import type { SessionDB } from "../../src/db/session_db.js";
import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import type {
  EngineExecuteParams,
  EnginePort,
  SSEEventPayload,
} from "../../src/engine/protocol.js";
import { composeSessionIsolation } from
  "../../src/runtime/session_isolation_composition.js";
import { composeTaskRuntime } from "../../src/runtime/task_runtime_composition.js";
import * as orchTransport from "../../src/control_plane/persistence_host_transport.js";
import { engineEventFrame } from "../../src/runner/frame_protocol.js";
import { prepareRecoveredTask } from "../../src/runner/runner_recovery_task.js";
import {
  createInProcessTaskRunnerRuntime,
  createTaskRunnerRuntime,
} from "../../src/runner/task_runner_runtime.js";
import type { RunnerRegistration } from "../../src/runner/runner_process_registry.js";
import { IsolationPreparationPolicyError, SessionIsolationUnavailableError } from
  "../../src/runner/session_filesystem_errors.js";
import type { SessionIsolationTurnGate } from
  "../../src/security/session_isolation_turn.js";
import { QueuedDeliveryTranscriptRecovery } from
  "../../src/task/queued_delivery_transcript_recovery.js";
import { AutoResumeTransition } from "../../src/task/task_auto_resume_transition.js";
import { TaskDeliveryLedgerGate } from "../../src/task/task_delivery_ledger_gate.js";
import { type RunnerProcessRuntimeFactory, TaskExecutor } from "../../src/task/task_executor.js";
import {
  createExecutionActivation,
  type InterventionMessage,
  type Task,
} from "../../src/task/task_models.js";
import type { TaskManager } from "../../src/task/task_manager.js";
import { TransientEventLogAggregator } from
  "../../src/task/transient_event_log_aggregator.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";
import { makeTaskExecutor } from "../helpers/task_executor_fixture.js";
import { makeCodexEngine, makeTaskFixture } from "../helpers/task_fixture.js";

const isolationModuleMocks = vi.hoisted(() => ({
  prepareIsolationPlan: vi.fn(async (input: Record<string, unknown>) => ({
    spec: {
      sessionId: input.sessionId,
      workspaceDir: input.workspaceDir,
      scratchWorkspaceDir: input.scratchWorkspaceDir,
      bindings: [],
      masks: [],
    },
    sanitizedServers: [],
    env: {},
    resolvConfPath: "/etc/resolv.conf",
    contextNotice: "",
  })),
  createIsolationHostPorts: vi.fn(() => ({
    resolveGitCommonDir: async (repositoryPath: string) => `/git-common${repositoryPath}`,
    detectWsl: async () => false,
  })),
}));
vi.mock("../../src/runner/session_filesystem_plan.js", () => ({
  prepareIsolationPlan: isolationModuleMocks.prepareIsolationPlan,
}));
vi.mock("../../src/runner/session_isolation_host_ports.js", () => ({
  createIsolationHostPorts: isolationModuleMocks.createIsolationHostPorts,
}));

const silentLogger = pino({ level: "silent" });

const PROFILE_WORKSPACE = "/agents/profile-w";
const ATTACHED_WORKTREE = "/projects/soulstream--attachment-t";

const profileAgent: AgentProfile = {
  id: "profile-w",
  name: "Profile W",
  backend: "codex",
  workspace_dir: PROFILE_WORKSPACE,
  env: { PROFILE_ENV_MARKER: "from-profile" },
};

/** prepareRecoveredTask restores the registration agent, already the worktree. */
const restoredAgent: AgentProfile = {
  ...profileAgent,
  workspace_dir: ATTACHED_WORKTREE,
};

const restrictedDecision = {
  sessionId: "sess-1",
  tier: "restricted",
  policyVersion: 1,
  reason: "untrusted-preset",
  presetId: null,
} as const;

function makeEngine(turns: EngineExecuteParams[]): EnginePort {
  return makeCodexEngine(async function* (params) {
    turns.push(params);
    yield {
      type: "assistant_message",
      content: "done",
      timestamp: 1,
    } as SSEEventPayload;
    yield { type: "complete", result: "done", timestamp: 2 } as SSEEventPayload;
  }, {
    backendId: "codex",
    workspaceDir: ATTACHED_WORKTREE,
    async intervene() {
      return {
        status: "not_delivered",
        mechanism: "interrupt_then_next_turn",
        reason: "next_turn_required",
      };
    },
  });
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    prompt: "previous prompt",
    status: "completed",
    profileId: profileAgent.id,
    createdAt: new Date("2026-11-09T00:00:00.000Z"),
    lastEventId: 12,
    terminalEventId: 12,
    terminationReason: "completed_ok",
    ...overrides,
  });
}

function makeRegistration(): RunnerRegistration {
  return {
    config: {
      sessionId: "sess-1",
      agent: restoredAgent,
      backend: "codex",
      codeSha: "release-test",
      snapshotPath: "/release/test",
    },
  } as unknown as RunnerRegistration;
}

function makeGate(): SessionIsolationTurnGate & {
  resolveDecision: ReturnType<typeof vi.fn>;
} {
  return {
    resolveDecision: vi.fn().mockResolvedValue(restrictedDecision),
    policyDigest: () => "digest-1",
    worktreeAttachmentIds: vi.fn().mockResolvedValue(["wt-1"]),
  } as unknown as SessionIsolationTurnGate & {
    resolveDecision: ReturnType<typeof vi.fn>;
  };
}

function makeEnv(): Env {
  return {
    SOULSTREAM_NODE_ID: "node-test",
    SOULSTREAM_UPSTREAM_URL: "ws://localhost:5200/ws/node",
    EVENT_OUTBOX_DIR: "/tmp/soulstream-event-outbox-test",
    CLAUDE_SESSION_RUNTIME_V2_ENABLED: false,
    CLAUDE_ACCOUNT_POOL_ENABLED: false,
    SESSION_ISOLATION_MODE: "enforce",
    SESSION_ISOLATION_PASTA_PATH: "/usr/bin/pasta",
    MCP_REQUIRE_AUTH: true,
    SOUL_RUNNER_STATE_DIR: "/runner",
    WORKTREE_PROJECTS_ROOT: "/projects",
    INCOMING_FILE_DIR: "/incoming",
    MCP_INTERNAL_PORT: 4308,
    MCP_PATH: "/mcp",
    AUTH_BEARER_TOKEN: "host-bearer",
  } as unknown as Env;
}

function makeMocks() {
  const persistenceDouble = makeEventPersistenceTestDouble(async () => undefined);
  const db = {
    updateSession: vi.fn().mockResolvedValue(undefined),
    setClaudeSessionId: vi.fn().mockResolvedValue(undefined),
  } as unknown as SessionDB;
  const broadcaster = {
    emitEventEnvelope: vi.fn().mockResolvedValue(undefined),
    emitSessionUpdated: vi.fn().mockResolvedValue(undefined),
  } as unknown as SessionBroadcaster;
  return { ...persistenceDouble, db, broadcaster };
}

function makeWorktreeService() {
  return {
    listSessionAttachments: vi.fn(async () => [{
      worktreeId: "wt-1",
      repoId: "repo-a",
      path: ATTACHED_WORKTREE,
      discoveryKind: "managed",
      dbState: "ready",
      ownerKind: "session",
      ownerId: "sess-1",
      activeSessionId: "sess-1",
    }]),
    listRepositoryIds: vi.fn(() => ["repo-a"]),
  };
}

function makeScheduleService() {
  return {
    makeToolHandler: vi.fn(() => vi.fn()),
    touchNodeHeartbeat: vi.fn().mockResolvedValue(undefined),
    repairExpiredClaims: vi.fn().mockResolvedValue([]),
    restoreOrphanSchedulesForLiveNodes: vi.fn().mockResolvedValue([]),
    markOrphanDueSchedules: vi.fn().mockResolvedValue([]),
    claimDueSchedules: vi.fn().mockResolvedValue([]),
    consumeClaimedSchedule: vi.fn(),
    confirmScheduleStillFiring: vi.fn(),
    deferDispatch: vi.fn(),
    finishDispatch: vi.fn(),
    failDispatch: vi.fn(),
  };
}

function userMessage(overrides: Partial<InterventionMessage> = {}): InterventionMessage {
  return {
    text: "next user turn",
    user: "user",
    deliveryId: "delivery-next",
    // A user message that survives to a later turn is a controlled delivery;
    // the ledger gate ignores intents outside DELIVERY_INTENTS.
    deliveryIntent: "human_live_steer",
    ...overrides,
  };
}

async function flushDrain(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

const emptyCentralDocument = {
  additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [],
  node: { additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [] },
  localMcp: [], excludedMcpServerNames: [],
};

describe("recovered isolated execution workspace", () => {
  it.each([
    { name: "user message", runtimeFollowup: false, slowCentral: false },
    { name: "runtime followup during an orchestrator restart", runtimeFollowup: true, slowCentral: false },
    { name: "user message after a 30-second slow central permission lookup", runtimeFollowup: false, slowCentral: true },
  ])(
    "resumes a $name on the profile workspace and the attached worktree",
    async ({ runtimeFollowup, slowCentral }) => {
      vi.clearAllMocks();
      const logLines: string[] = [];
      const logger = slowCentral
        ? pino({ level: "info" }, { write: (line: string) => { logLines.push(line); } })
        : silentLogger;
      let virtualNow = 0;
      const delays: number[] = [];
      const turns: EngineExecuteParams[] = [];
      const engine = makeEngine(turns);
      const mocks = makeMocks();
      const message = userMessage(runtimeFollowup
        ? { text: "runtime followup", deliveryIntent: "runtime_followup" }
        : {});
      const task = makeTask({
        worktreeId: "wt-1",
        interventionQueue: runtimeFollowup ? [message] : [],
      });
      prepareRecoveredTask(task, makeRegistration());

      const isolation = composeSessionIsolation({
        env: makeEnv(),
        codexCliPath: { path: process.execPath } as never,
        worktreeService: makeWorktreeService() as never,
        mcpConfigService: { resolveMcpProfile: vi.fn(() => null) } as never,
        centralDocument: () => emptyCentralDocument,
      });
      expect(isolation).toBeDefined();
      const preparations: Array<Promise<unknown>> = [];
      const factoryCalls: Array<{
        profileWorkspaceDir: string | undefined;
        agentWorkspaceDir: string;
      }> = [];
      const factory = ((factoryTask: Task, factoryAgent: AgentProfile) => {
        factoryCalls.push({
          profileWorkspaceDir: factoryTask.profileWorkspaceDir,
          agentWorkspaceDir: factoryAgent.workspace_dir,
        });
        const preparation = isolation!.host.prepare({
          task: factoryTask,
          agent: factoryAgent,
          backend: "codex",
        });
        void preparation.catch(() => undefined);
        preparations.push(preparation);
        const base = createInProcessTaskRunnerRuntime(engine);
        return createTaskRunnerRuntime(
          base.engine,
          base.dispatcher,
          "host",
          {
            tier: "restricted",
            policyDigest: "digest-1",
            attachedWorktreeIds: ["wt-1"],
          },
        );
      }) as unknown as RunnerProcessRuntimeFactory;
      factory.isolationSupported = true;
      const worktreeResolver = {
        resolveExecutionWorkspace: vi.fn(async () => ATTACHED_WORKTREE),
      };
      const taskManager = {
        resolveExecutionSecurity: vi.fn().mockResolvedValue(restrictedDecision),
        resumeQueuedAfterTerminal: vi.fn().mockResolvedValue(false),
        getDeliveryConsumptionRecorder: vi.fn(),
        persistentSessions: {},
      } as unknown as TaskManager;
      const composition = composeTaskRuntime({
        env: makeEnv(),
        db: mocks.db,
        logger,
        agentRegistry: {
          get: vi.fn((id: string) => id === profileAgent.id ? profileAgent : undefined),
        } as never,
        taskManager,
        engineFactory: (() => engine) as never,
        modelCatalog: {
          resolve: vi.fn(() => undefined),
          snapshot: vi.fn(() => ({ presets: [], models: [], persistent_defaults: { fallback_models: [] } })),
        } as never,
        contextBuilder: undefined as never,
        persistence: mocks.persistence,
        broadcaster: mocks.broadcaster,
        scheduleService: makeScheduleService() as never,
        orchProxyConfig: { baseUrl: "http://localhost:5200", headers: {} },
        runnerProcessFactory: factory,
        worktreeResolver: worktreeResolver as never,
        transientEventLogAggregator: new TransientEventLogAggregator(silentLogger),
        sessionIsolation: isolation,
        ...(slowCentral ? {
          turnAccessOptions: {
            now: () => virtualNow,
            delay: async (delayMs: number) => {
              delays.push(delayMs);
              virtualNow += delayMs;
            },
          },
        } : {}),
      });
      const transition = new AutoResumeTransition({
        logger: silentLogger,
        persistence: mocks.persistence,
      });
      let fetchCalls = 0;
      const steeringRequests: unknown[] = [];
      const turnAccess = vi.spyOn(orchTransport, "fetchOrchResponse").mockImplementation(async (_config, method, path, body, options) => {
        if (path === "/api/agent-profiles/runtime/steering-turn") {
          expect(method).toBe("POST");
          steeringRequests.push(body);
          return new Response(null, { status: 204 });
        }
        expect(method).toBe("GET");
        expect(path).toBe(`/api/agent-profiles/runtime?turn_session=${task.agentSessionId}&delivery_id=${message.deliveryId}`);
        fetchCalls += 1;
        if (slowCentral) {
          if (fetchCalls === 1 || fetchCalls === 3) {
            virtualNow += options?.timeoutMs ?? 0;
            throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
          }
          if (fetchCalls === 2) {
            virtualNow += options?.timeoutMs ?? 0;
            return new Response(null, { status: 503 });
          }
        }
        return Response.json({ nonAdminOwner: false, profileAllowListed: false });
      });
      if (runtimeFollowup) turnAccess.mockResolvedValueOnce(new Response(null, { status: 503 }));

      try {
        if (runtimeFollowup) {
          await expect(
            transition.resumeQueuedAfterTerminal(task, composition.onResume),
          ).resolves.toBe(true);
        } else {
          await transition.resume(task, message, composition.onResume);
        }
        await task.executionPromise;
        await flushDrain();
        await preparations[0];
        expect(turnAccess.mock.calls.filter(([, method]) => method === "GET")).toHaveLength(
          slowCentral ? 5 : runtimeFollowup ? 3 : 2,
        );
        expect(steeringRequests).toEqual([
          expect.objectContaining({ sessionId: task.agentSessionId, deliveryIds: [message.deliveryId] }),
          expect.objectContaining({ sessionId: task.agentSessionId, deliveryIds: null }),
        ]);
        if (slowCentral) {
          expect(delays).toEqual([250, 500, 1_000]);
          const logs = logLines.map((line) => JSON.parse(line) as Record<string, unknown>);
          expect(logs.filter((entry) => entry.msg === "worker turn access recovered after retry"))
            .toEqual([expect.objectContaining({
              sessionId: task.agentSessionId,
              policy: "turn-start",
              attempts: 4,
              elapsedMs: 31_750,
            })]);
        }
      } finally {
        turnAccess.mockRestore();
        composition.scheduleDispatcher.stop();
      }

      expect(turns).toHaveLength(1);
      expect(turns[0]?.prompt).toBe(message.text);
      expect(worktreeResolver.resolveExecutionWorkspace)
        .toHaveBeenCalledWith("wt-1");
      expect(factoryCalls).toEqual([{
        profileWorkspaceDir: PROFILE_WORKSPACE,
        agentWorkspaceDir: ATTACHED_WORKTREE,
      }]);
      expect(task.profileWorkspaceDir).toBe(PROFILE_WORKSPACE);
      expect(task.resolvedWorkspaceDir).toBe(ATTACHED_WORKTREE);
      // The restored snapshot stays the worktree agent; only the host root comes
      // from the registry profile.
      expect(task.agentProfileSnapshot).toBe(restoredAgent);
      expect(task.agentProfileSnapshot?.env).toEqual(profileAgent.env);
      expect(task.status).toBe("completed");

      const planInput = isolationModuleMocks.prepareIsolationPlan
        .mock.calls[0]?.[0] as unknown as Record<string, unknown>;
      expect(planInput.hostWorkspaceRoot).toBe(PROFILE_WORKSPACE);
      expect(planInput.workspaceDir).toBe(ATTACHED_WORKTREE);
      expect(planInput.scratchWorkspaceDir).toBe(ATTACHED_WORKTREE);
      expect(planInput.decision).toBe(restrictedDecision);
    },
  );
});

describe("execution preparation failure", () => {
  /**
   * The real ledger gate over a recording repository, so the executor must go
   * through the actual controlled-delivery filter and markUncertain path.
   */
  function makeLedger() {
    const repository = {
      get: vi.fn(),
      markUncertain: vi.fn().mockResolvedValue({}),
      markConsumed: vi.fn().mockResolvedValue(true),
      markConsumedByRelation: vi.fn(),
      recordRelationConsumed: vi.fn(),
      markPendingSuperseded: vi.fn(),
      markRunnerHandoff: vi.fn(),
    };
    const gate = new TaskDeliveryLedgerGate(true, repository as never);
    return { gate, repository };
  }

  /**
   * A real in-process dispatcher whose identity proof fails exactly like a
   * restricted runner whose isolation preparation rejected before spawn.
   */
  function makeFailureExecutor(options: {
    failure: unknown;
    ledger: ReturnType<typeof makeLedger>;
    queuedTerminalResume?: ReturnType<typeof vi.fn>;
    failOnceOnly?: boolean;
  }) {
    const mocks = makeMocks();
    const turns: EngineExecuteParams[] = [];
    const engine = makeEngine(turns);
    const base = createInProcessTaskRunnerRuntime(engine);
    const prepareExecutionIdentity = vi.spyOn(
      base.dispatcher as unknown as { prepareExecutionIdentity(): Promise<unknown> },
      "prepareExecutionIdentity",
    );
    const identity = {
      registrationId: "registration-retry",
      pid: process.pid,
      startIdentity: "start-retry",
      executionCommandId: "exec-retry",
    };
    if (options.failOnceOnly) {
      prepareExecutionIdentity
        .mockRejectedValueOnce(options.failure)
        .mockResolvedValue(identity);
    } else {
      prepareExecutionIdentity.mockRejectedValue(options.failure);
    }
    const gate = makeGate();
    const factory = (() => ({
      engine: base.engine,
      dispatcher: base.dispatcher,
      eventPersistence: "host",
    })) as unknown as RunnerProcessRuntimeFactory;
    factory.isolationSupported = true;
    const executor = makeTaskExecutor({
      engineFactory: () => engine,
      ...mocks,
      deliveryConsumptionRecorder: options.ledger.gate,
      runnerProcessFactory: factory,
      queuedTerminalResume: options.queuedTerminalResume,
      worktreeResolver: { resolveExecutionWorkspace: async () => ATTACHED_WORKTREE },
      sessionIsolation: gate,
      profileWorkspaceResolver: { resolveProfileWorkspace: () => PROFILE_WORKSPACE },
    });
    return { executor, turns, mocks, gate, prepareExecutionIdentity };
  }

  it("closes a deterministic preparation failure as one error terminal", async () => {
    const failure = new IsolationPreparationPolicyError("policy unavailable");
    const ledger = makeLedger();
    const queuedTerminalResume = vi.fn();
    const { executor, turns, mocks, prepareExecutionIdentity } = makeFailureExecutor({
      failure,
      ledger,
      queuedTerminalResume,
    });
    const task = makeTask({ interventionQueue: [userMessage({ deliveryId: "delivery-other" })] });
    prepareRecoveredTask(task, makeRegistration());
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: mocks.persistence,
    });
    const message = userMessage({ deliveryId: "delivery-failed" });
    let activation: ReturnType<typeof createExecutionActivation> | undefined;
    const onResume = (resumed: Task, resumedActivation?: typeof activation) => {
      activation = resumedActivation;
      return executor.startNewExecution(resumed, restoredAgent, resumedActivation);
    };

    await transition.resume(task, message, onResume);
    await expect(activation!.promise).rejects.toThrow("policy unavailable");
    await flushDrain();

    expect(turns).toHaveLength(0);
    expect(prepareExecutionIdentity).toHaveBeenCalledOnce();
    // Never consumed: the delivery was admitted but no turn ran, so the ledger
    // records it as uncertain under its own id.
    expect(ledger.repository.markConsumed).not.toHaveBeenCalled();
    expect(ledger.repository.markUncertain).toHaveBeenCalledOnce();
    expect(ledger.repository.markUncertain).toHaveBeenCalledWith(
      "delivery-failed",
      undefined,
      "ISOLATION_POLICY_UNAVAILABLE: policy unavailable",
    );
    expect(mocks.enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledOnce();
    const terminalEffect = mocks.enqueueTerminalTransitionAndWaitForApplication
      .mock.calls[0]?.[2];
    expect(terminalEffect).toMatchObject({
      status: "error",
      termination_reason: "error_aborted",
      termination_detail: "ISOLATION_POLICY_UNAVAILABLE: policy unavailable",
    });
    expect(task.status).toBe("error");
    expect(task.error).toBe("ISOLATION_POLICY_UNAVAILABLE: policy unavailable");
    expect(task.interventionQueue.map((queued) => queued.deliveryId))
      .toEqual(["delivery-other"]);
    expect(task.queuedTerminalResumeBlocked).toBe(true);
    expect(queuedTerminalResume).not.toHaveBeenCalled();
  });

  it("records the worktree inventory gate failure code only once", async () => {
    const { executor, gate } = makeFailureExecutor({ failure: new Error("unused"), ledger: makeLedger() });
    vi.mocked(gate.worktreeAttachmentIds).mockRejectedValue(
      new SessionIsolationUnavailableError("SESSION_ISOLATION_UNAVAILABLE: worktree inventory failed"),
    );
    const task = makeTask({ worktreeId: "wt-1", status: "initializing" });
    const activation = createExecutionActivation();
    const failure = activation.promise.catch((value: unknown) => value);
    await executor.startNewExecution(task, restoredAgent, activation);
    const error = await failure;
    expect((error as Error).message).toBe("SESSION_ISOLATION_UNAVAILABLE: worktree inventory failed");
    expect(task.error).toBe("SESSION_ISOLATION_UNAVAILABLE: worktree inventory failed");
  });

  it("restores the previous terminal when an ordinary failure rolls back the admission", async () => {
    const failure = new Error("admission race lost");
    const ledger = makeLedger();
    const queuedTerminalResume = vi.fn();
    const { executor, turns, mocks } = makeFailureExecutor({
      failure,
      ledger,
      queuedTerminalResume,
    });
    const task = makeTask();
    prepareRecoveredTask(task, makeRegistration());
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: mocks.persistence,
    });
    const message = userMessage({ deliveryId: "delivery-race" });
    let activation: ReturnType<typeof createExecutionActivation> | undefined;
    const onResume = (resumed: Task, resumedActivation?: typeof activation) => {
      activation = resumedActivation;
      return executor.startNewExecution(resumed, restoredAgent, resumedActivation);
    };

    await transition.resume(task, message, onResume);
    await expect(activation!.promise).rejects.toThrow("admission race lost");
    await flushDrain();

    expect(turns).toHaveLength(0);
    // An ordinary admission race keeps the delivery queued for its retry.
    expect(ledger.repository.markUncertain).not.toHaveBeenCalled();
    expect(ledger.repository.markConsumed).not.toHaveBeenCalled();
    expect(mocks.enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledOnce();
    expect(mocks.enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2])
      .toMatchObject({ status: "completed", termination_reason: "completed_ok" });
    expect(task.status).toBe("completed");
    expect(task.interventionQueue.map((queued) => queued.deliveryId))
      .toEqual(["delivery-race"]);
    expect(task.queuedTerminalResumeBlocked).toBeUndefined();
  });

  it("retains the orchestrator's tier on resume and retry", async () => {
    const { executor, turns, mocks, gate } = makeFailureExecutor({
      failure: new IsolationPreparationPolicyError("policy unavailable"),
      ledger: makeLedger(),
    });
    gate.resolveDecision.mockResolvedValue({
      sessionId: "sess-1",
      tier: "full",
      policyVersion: 1,
      reason: "trusted",
      presetId: null,
    });
    const task = makeTask({
      requiredExecutionTier: "restricted",
      modelPresetBackend: "claude",
    });
    const sandboxAgent: AgentProfile = { ...restoredAgent, backend: "claude" };
    prepareRecoveredTask(task, makeRegistration());
    const transition = new AutoResumeTransition({ logger: silentLogger, persistence: mocks.persistence });
    let activation: ReturnType<typeof createExecutionActivation> | undefined;
    await transition.resume(task, userMessage({ deliveryId: "restricted-resume" }), (resumed, resumedActivation) => {
      activation = resumedActivation;
      return executor.startNewExecution(resumed, sandboxAgent, resumedActivation);
    });
    await expect(activation!.promise).rejects.toThrow("policy unavailable");
    expect(task.executionSecurity?.tier).toBe("restricted");
    await flushDrain();

    const retryActivation = createExecutionActivation();
    await executor.startNewExecution(task, sandboxAgent, retryActivation);
    await expect(retryActivation.promise).rejects.toThrow("policy unavailable");
    await flushDrain();
    expect(gate.resolveDecision).toHaveBeenCalledTimes(2);
    expect(task.executionSecurity?.tier).toBe("restricted");
    expect(turns).toHaveLength(0);
  });

  it("reopens the drain on an explicit retry", async () => {
    const failure = new IsolationPreparationPolicyError("policy unavailable");
    const ledger = makeLedger();
    const queuedTerminalResume = vi.fn();
    const { executor, turns, mocks, gate } = makeFailureExecutor({
      failure,
      ledger,
      queuedTerminalResume,
      failOnceOnly: true,
    });
    const task = makeTask({ interventionQueue: [userMessage({ deliveryId: "delivery-other" })] });
    prepareRecoveredTask(task, makeRegistration());
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: mocks.persistence,
    });
    const message = userMessage({ deliveryId: "delivery-failed" });
    let activation: ReturnType<typeof createExecutionActivation> | undefined;
    await transition.resume(task, message, (resumed, resumedActivation) => {
      activation = resumedActivation;
      return executor.startNewExecution(resumed, restoredAgent, resumedActivation);
    });
    await expect(activation!.promise).rejects.toThrow("policy unavailable");
    await flushDrain();
    expect(task.queuedTerminalResumeBlocked).toBe(true);

    gate.resolveDecision.mockResolvedValue({
      sessionId: "sess-1",
      tier: "full",
      policyVersion: 1,
      reason: "trusted",
      presetId: null,
    });
    const retryActivation = createExecutionActivation();
    await executor.startNewExecution(task, restoredAgent, retryActivation);
    await retryActivation.promise;
    await flushDrain();

    expect(turns).toHaveLength(1);
    // The explicit start cleared the block; the input that survived the failure
    // is the one the retry turn consumes, and it is consumed, not replayed.
    expect(turns[0]?.prompt).toContain("next user turn");
    expect(task.queuedTerminalResumeBlocked).toBeUndefined();
    expect(task.status).toBe("completed");
    expect(task.interventionQueue).toEqual([]);
    expect(ledger.repository.markConsumed.mock.calls[0]?.[0]).toBe("delivery-other");
    expect(queuedTerminalResume).not.toHaveBeenCalled();
  });
});

describe("turn input preparation failure ownership", () => {
  function hostContextFailure(): SessionDataHostError {
    return new SessionDataHostError({
      operation: "list_running",
      retryable: true,
      message: "session-data host list_running failed",
    });
  }

  /**
   * A ledger double that keeps the same row predicates as the restart claim:
   * only `queued` rows whose aggregate is neither consumed nor dead-lettered
   * are claimed by boot recovery.
   */
  function makeRestartLedger(deliveryIds: readonly string[]) {
    interface Row {
      state: string;
      aggregate_state: string;
      attempt_token: string | null;
      last_error: string | null;
    }
    const rows = new Map<string, Row>(
      deliveryIds.map((deliveryId) => [deliveryId, {
        state: "queued",
        aggregate_state: "pending",
        attempt_token: null,
        last_error: null,
      }]),
    );
    const rowView = (deliveryId: string): SessionDeliveryRow | null => {
      const row = rows.get(deliveryId);
      return row
        ? { delivery_id: deliveryId, ...row } as unknown as SessionDeliveryRow
        : null;
    };
    const repository = {
      get: vi.fn(async (deliveryId: string) => rowView(deliveryId)),
      markUncertain: vi.fn(async (
        deliveryId: string,
        _attemptToken: string | undefined,
        reason: string,
      ) => {
        const row = rows.get(deliveryId);
        if (!row) return null;
        if (row.aggregate_state === "consumed" || row.aggregate_state === "dead_letter") {
          return null;
        }
        rows.set(deliveryId, {
          state: "uncertain",
          aggregate_state: "dead_letter",
          attempt_token: null,
          last_error: reason,
        });
        return rowView(deliveryId);
      }),
      markConsumed: vi.fn(async (deliveryId: string) => {
        const row = rows.get(deliveryId);
        if (!row) return null;
        rows.set(deliveryId, {
          ...row,
          state: "consumed",
          aggregate_state: "consumed",
          attempt_token: null,
        });
        return rowView(deliveryId);
      }),
      markConsumedByRelation: vi.fn(),
      recordRelationConsumed: vi.fn(),
      markPendingSuperseded: vi.fn(),
      markRunnerHandoff: vi.fn(),
    };
    const gate = new TaskDeliveryLedgerGate(true, repository as never);
    const claimQueuedAfterNodeRestart = vi.fn(async (
      _nodeId: string,
      workerId: string,
    ) => [...rows.entries()].flatMap(([deliveryId, row]) => (
      row.state === "queued"
        && row.aggregate_state !== "consumed"
        && row.aggregate_state !== "dead_letter"
        ? [{
            delivery_id: deliveryId,
            state: "claimed",
            aggregate_state: row.aggregate_state,
            attempt_token: workerId,
          } as unknown as SessionDeliveryRow]
        : []
    )));
    return { rows, gate, repository, claimQueuedAfterNodeRestart };
  }

  function makeInputFailureExecutor(options: {
    ledger: ReturnType<typeof makeRestartLedger>;
    buildFollowupContext: ReturnType<typeof vi.fn>;
    build?: ReturnType<typeof vi.fn>;
    queuedTerminalResume?: ReturnType<typeof vi.fn>;
    engine?: EnginePort;
    turns: EngineExecuteParams[];
  }) {
    const mocks = makeMocks();
    const engine = options.engine ?? makeEngine(options.turns);
    const base = createInProcessTaskRunnerRuntime(engine);
    vi.spyOn(
      base.dispatcher as unknown as { prepareExecutionIdentity(): Promise<unknown> },
      "prepareExecutionIdentity",
    ).mockResolvedValue({
      registrationId: "registration-input",
      pid: process.pid,
      startIdentity: "start-input",
      executionCommandId: "exec-input",
    });
    const factory = (() => ({
      engine: base.engine,
      dispatcher: base.dispatcher,
      eventPersistence: "host",
    })) as unknown as RunnerProcessRuntimeFactory;
    factory.isolationSupported = true;
    const executor = makeTaskExecutor({
      engineFactory: () => engine,
      ...mocks,
      contextBuilder: {
        build: options.build ?? vi.fn().mockResolvedValue(undefined),
        buildFollowupContext: options.buildFollowupContext,
      } as never,
      deliveryConsumptionRecorder: options.ledger.gate,
      runnerProcessFactory: factory,
      queuedTerminalResume: options.queuedTerminalResume,
      sessionIsolation: makeGate(),
      profileWorkspaceResolver: { resolveProfileWorkspace: () => PROFILE_WORKSPACE },
    });
    return { executor, mocks, turns: options.turns };
  }

  async function startAutoResume(
    executor: TaskExecutor,
    task: Task,
    message: InterventionMessage,
    persistence: ReturnType<typeof makeMocks>["persistence"],
  ) {
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence,
    });
    await transition.resume(task, message, (resumed, resumedActivation) =>
      executor.startNewExecution(resumed, restoredAgent, resumedActivation));
  }

  /**
   * The activation resolves at admission, so a failure after that point is
   * observed through the task's terminal outcome and its ledger settlement.
   */
  async function waitForInputFailureSettlement(
    ledger: ReturnType<typeof makeRestartLedger>,
    mocks: ReturnType<typeof makeMocks>,
    uncertainCount = 1,
  ): Promise<void> {
    await vi.waitFor(() => {
      expect(ledger.repository.markUncertain).toHaveBeenCalledTimes(uncertainCount);
      expect(mocks.enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledOnce();
    });
  }

  it("closes the admitted batch and keeps it closed across a five-hour restart", async () => {
    const ledger = makeRestartLedger(["delivery-failed", "delivery-batch-mate"]);
    const queuedTerminalResume = vi.fn();
    const { executor, mocks } = makeInputFailureExecutor({
      ledger,
      buildFollowupContext: vi.fn().mockRejectedValue(hostContextFailure()),
      queuedTerminalResume,
      turns: [],
    });
    const batchMate = userMessage({
      deliveryId: "delivery-batch-mate",
      text: "같이 실패한 입력",
    });
    const task = makeTask({ interventionQueue: [batchMate] });
    prepareRecoveredTask(task, makeRegistration());
    const message = userMessage({ deliveryId: "delivery-failed", text: "옛 입력" });

    await startAutoResume(executor, task, message, mocks.persistence);
    await waitForInputFailureSettlement(ledger, mocks, 2);
    await flushDrain();

    // Both ordinary messages shared the batch that never reached the SDK.
    expect(ledger.repository.markConsumed).not.toHaveBeenCalled();
    expect(ledger.repository.markUncertain).toHaveBeenCalledTimes(2);
    expect(ledger.repository.markUncertain.mock.calls.map((call) => call[0]))
      .toEqual(expect.arrayContaining(["delivery-failed", "delivery-batch-mate"]));
    expect(ledger.repository.markUncertain).toHaveBeenCalledWith(
      "delivery-failed",
      undefined,
      expect.stringContaining("list_running"),
    );
    expect(ledger.rows.get("delivery-failed")).toMatchObject({
      state: "uncertain",
      aggregate_state: "dead_letter",
    });
    expect(ledger.rows.get("delivery-batch-mate")).toMatchObject({
      state: "uncertain",
      aggregate_state: "dead_letter",
    });
    expect(mocks.enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledOnce();
    expect(mocks.enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2])
      .toMatchObject({
        status: "error",
        termination_reason: "error_aborted",
        termination_detail: expect.stringContaining("INPUT_PREPARATION_FAILED"),
      });
    expect(task.status).toBe("error");
    expect(task.interventionQueue).toEqual([]);
    expect(task.queuedTerminalResumeBlocked).toBe(true);
    expect(queuedTerminalResume).not.toHaveBeenCalled();

    // Node restarts five hours later and claims queued rows for transcript
    // reconciliation. The closed delivery is no longer queued, so no SDK input
    // is rebuilt and no transcript read happens.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-10T05:00:00.000Z"));
    const inspect = vi.fn();
    const recovery = new QueuedDeliveryTranscriptRecovery({
      // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
      instructionReceipt: { lookup: async () => "not_applied" as const },
      deliveryRepository: {
        get: ledger.repository.get,
        markConsumed: ledger.repository.markConsumed,
        markUncertain: ledger.repository.markUncertain,
        retryDeliveryAttempt: vi.fn(),
      },
      recoveryRepository: {
        claimQueuedAfterNodeRestart: ledger.claimQueuedAfterNodeRestart,
        markDeliveredFromTranscript: vi.fn(),
      },
      transcriptReceipt: { inspect },
      redeliverContent: vi.fn(),
      logger: { warn: vi.fn() },
    }, "startup-worker");
    try {
      await expect(recovery.recoverAfterNodeRestart("node-test"))
        .resolves.toEqual({ claimed: 0, settled: 0 });
    } finally {
      vi.useRealTimers();
    }
    expect(inspect).not.toHaveBeenCalled();
  });

  it("settles a follow-up batch that fails after the first turn without a second SDK input", async () => {
    const ledger = makeRestartLedger(["delivery-initial", "delivery-followup"]);
    const queuedTerminalResume = vi.fn();
    const turns: EngineExecuteParams[] = [];
    let taskRef: Task | undefined;
    let queuedFollowup = false;
    const engine: EnginePort = makeCodexEngine(async function* (params) {
      turns.push(params);
      yield {
        type: "assistant_message",
        content: "first turn done",
        timestamp: 1,
      } as SSEEventPayload;
      if (!queuedFollowup) {
        queuedFollowup = true;
        taskRef!.interventionQueue.push(userMessage({
          deliveryId: "delivery-followup",
          text: "실행 중 들어온 입력",
        }));
      }
      yield { type: "complete", result: "first turn done" } as SSEEventPayload;
    }, {
      backendId: "codex",
      workspaceDir: ATTACHED_WORKTREE,
      async intervene() {
        return {
          status: "not_delivered",
          mechanism: "interrupt_then_next_turn",
          reason: "next_turn_required",
        };
      },
    });
    const { executor, mocks } = makeInputFailureExecutor({
      ledger,
      buildFollowupContext: vi.fn()
        .mockResolvedValueOnce({ contextItems: [] })
        .mockRejectedValueOnce(hostContextFailure()),
      queuedTerminalResume,
      engine,
      turns,
    });
    const task = makeTask();
    taskRef = task;
    prepareRecoveredTask(task, makeRegistration());
    const message = userMessage({ deliveryId: "delivery-initial", text: "첫 입력" });

    await startAutoResume(executor, task, message, mocks.persistence);
    await waitForInputFailureSettlement(ledger, mocks);
    await flushDrain();

    // Only the first turn reached the SDK. The failed follow-up never did.
    expect(turns).toHaveLength(1);
    expect(turns[0]?.prompt).toContain("첫 입력");
    expect(ledger.repository.markUncertain).toHaveBeenCalledOnce();
    expect(ledger.repository.markUncertain).toHaveBeenCalledWith(
      "delivery-followup",
      undefined,
      expect.stringContaining("list_running"),
    );
    expect(mocks.enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledOnce();
    expect(mocks.enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2])
      .toMatchObject({ status: "error", termination_reason: "error_aborted" });
    expect(task.status).toBe("error");
    expect(task.interventionQueue).toEqual([]);
    expect(task.queuedTerminalResumeBlocked).toBe(true);
    expect(queuedTerminalResume).not.toHaveBeenCalled();
  });

  it("preserves a separate waiting input and never re-mixes the failed batch on retry", async () => {
    const ledger = makeRestartLedger([
      "delivery-failed",
      "delivery-waiting",
      "delivery-retry",
    ]);
    const queuedTerminalResume = vi.fn();
    const buildFollowupContext = vi.fn()
      .mockRejectedValueOnce(hostContextFailure())
      .mockResolvedValue({ contextItems: [] });
    const { executor, mocks, turns } = makeInputFailureExecutor({
      ledger,
      buildFollowupContext,
      queuedTerminalResume,
      turns: [],
    });
    const waiting = userMessage({
      deliveryId: "delivery-waiting",
      deliveryIntent: "runtime_followup",
      text: "대기 중인 런타임 후속",
    });
    const task = makeTask({ interventionQueue: [waiting] });
    prepareRecoveredTask(task, makeRegistration());
    const message = userMessage({ deliveryId: "delivery-failed", text: "실패한 입력" });

    await startAutoResume(executor, task, message, mocks.persistence);
    await waitForInputFailureSettlement(ledger, mocks);
    await flushDrain();

    expect(ledger.repository.markUncertain).toHaveBeenCalledOnce();
    expect(ledger.repository.markUncertain.mock.calls[0]?.[0]).toBe("delivery-failed");
    expect(task.interventionQueue.map((queued) => queued.deliveryId))
      .toEqual(["delivery-waiting"]);
    expect(task.queuedTerminalResumeBlocked).toBe(true);
    expect(queuedTerminalResume).not.toHaveBeenCalled();

    // A new explicit delivery C reopens the drain. The failed batch is gone
    // from the queue and cannot rejoin the retry turn.
    const retry = userMessage({ deliveryId: "delivery-retry", text: "새 입력" });
    task.interventionQueue.push(retry);
    const retryActivation = createExecutionActivation();
    await executor.startNewExecution(task, restoredAgent, retryActivation);
    await retryActivation.promise;
    await flushDrain();

    expect(task.queuedTerminalResumeBlocked).toBeUndefined();
    expect(buildFollowupContext).toHaveBeenCalledTimes(3);
    expect(turns.map((turn) => turn.prompt)).toEqual([
      expect.stringContaining("새 입력"),
      expect.stringContaining("대기 중인 런타임 후속"),
    ]);
    expect(turns.some((turn) => turn.prompt.includes("실패한 입력"))).toBe(false);
    expect(task.interventionQueue).toEqual([]);
    // 실패한 배치는 재시도 전에 한 번 닫히고, 대기하던 런타임 후속은
    // 재시도 턴에 들어갔다가 소비 증거 없이 끝나 그 턴에서 닫힌다.
    expect(ledger.repository.markUncertain).toHaveBeenCalledTimes(2);
    expect(ledger.repository.markUncertain.mock.calls[0]?.[0]).toBe("delivery-failed");
    expect(ledger.repository.markUncertain.mock.calls[1]?.[0]).toBe("delivery-waiting");
  });

  it("ends a recovered execution as an error instead of yielding to a waiting input", async () => {
    const ledger = makeRestartLedger(["delivery-failed"]);
    const queuedTerminalResume = vi.fn();
    const turns: EngineExecuteParams[] = [];
    const engine = makeEngine(turns);
    const { executor, mocks } = makeInputFailureExecutor({
      ledger,
      buildFollowupContext: vi.fn().mockRejectedValue(hostContextFailure()),
      queuedTerminalResume,
      engine,
      turns,
    });
    // The real recovered-frames consumer runs; only the frames are stubbed.
    const base = createInProcessTaskRunnerRuntime(engine);
    const dispatcher = Object.assign(base.dispatcher, {
      recoverFrames: vi.fn(() => (async function* () {
        yield engineEventFrame({ type: "complete", result: "recovered", timestamp: 1 });
      })()),
    });
    const runner = createTaskRunnerRuntime(
      base.engine,
      dispatcher,
      base.eventPersistence,
    );
    const failed = userMessage({ deliveryId: "delivery-failed", text: "실패한 입력" });
    const waiting = userMessage({
      deliveryId: "delivery-waiting",
      deliveryIntent: "runtime_followup",
      text: "대기 중인 런타임 후속",
    });
    const task = makeTask({
      status: "running",
      terminationReason: undefined,
      terminalEventId: undefined,
      interventionQueue: [failed, waiting],
    });

    await executor.recoverRunnerExecution(
      task,
      restoredAgent,
      runner,
      "execute-old",
      "replay",
    );
    await flushDrain();

    // No SDK input ever received the batch, and the recovery attempt owns one
    // error terminal even though a separate runtime follow-up is still queued.
    expect(turns).toEqual([]);
    expect(task.status).toBe("error");
    const terminal = mocks.enqueueTerminalTransitionAndWaitForApplication;
    expect(terminal).toHaveBeenCalledOnce();
    expect(terminal.mock.calls[0]?.[2]).toMatchObject({
      status: "error",
      termination_reason: "error_aborted",
    });
    expect(ledger.repository.markConsumed).not.toHaveBeenCalled();
    expect(ledger.repository.markUncertain).toHaveBeenCalledOnce();
    expect(ledger.repository.markUncertain.mock.calls[0]?.[0]).toBe("delivery-failed");
    expect(ledger.rows.get("delivery-failed")).toMatchObject({
      state: "uncertain",
      aggregate_state: "dead_letter",
    });
    expect(task.interventionQueue.map((queued) => queued.deliveryId))
      .toEqual(["delivery-waiting"]);
    expect(task.queuedTerminalResumeBlocked).toBe(true);
    expect(queuedTerminalResume).not.toHaveBeenCalled();
  });
});
