import { chooseSessionModelFallbackTarget } from "../../src/task/session_model_fallback.js";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { explicitTools } from "../../src/security/host_access.js";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../src/db/session_db.js";
import type {
  EngineExecuteParams,
  EnginePort,
  SSEEventPayload,
} from "../../src/engine/protocol.js";
import type {
  RunnerIsolationIdentity,
  SessionIsolationTurnGate,
} from "../../src/security/session_isolation_turn.js";
import {
  createInProcessTaskRunnerRuntime,
  createTaskRunnerRuntime,
  type TaskRunnerRuntime,
} from "../../src/runner/task_runner_runtime.js";
import { engineEventFrame } from "../../src/runner/frame_protocol.js";
import { IsolationPreparationPolicyError } from "../../src/runner/session_filesystem_errors.js";
import { RunnerProcessDispatcher } from "../../src/runner/runner_process_dispatcher.js";
import type { RunnerRegistration } from "../../src/runner/runner_process_registry.js";
import { createRunnerProcessRuntimeFactory } from "../../src/runner/runner_process_runtime_factory.js";
import type { RunnerIsolationChildConfig } from "../../src/runner/runner_isolation_config.js";
import { type RunnerProcessRuntimeFactory, TaskExecutor } from "../../src/task/task_executor.js";
import type { Task } from "../../src/task/task_models.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";
import { makeTaskExecutor } from "../helpers/task_executor_fixture.js";
import { makeClaudeEngine, makeTaskFixture, runExecution } from "../helpers/task_fixture.js";

const silentLogger = pino({ level: "silent" });

const claudeAgent: AgentProfile = {
  id: "claude-agent-q",
  name: "Rowan",
  backend: "claude",
  workspace_dir: "/tmp/claude-agent-q",
};

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    prompt: "initial prompt",
    profileId: claudeAgent.id,
    createdAt: new Date("2026-11-09T00:00:00.000Z"),
    ...overrides,
  });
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

function makeEngine(
  turns: EngineExecuteParams[],
  onExecute?: () => void,
): EnginePort {
  return makeClaudeEngine(async function* (params) {
    turns.push(params);
    onExecute?.();
    yield {
      type: "assistant_message",
      content: "done",
      timestamp: 1,
    } as SSEEventPayload;
    yield { type: "complete", result: "done", timestamp: 2 } as SSEEventPayload;
  }, {
    async intervene() {
      return {
        status: "not_delivered",
        mechanism: "interrupt_then_next_turn",
        reason: "next_turn_required",
      };
    },
  });
}

function makeExecutor(
  engine: EnginePort,
  gate?: SessionIsolationTurnGate,
  runnerProcessFactory?: RunnerProcessRuntimeFactory,
  queuedTerminalResume?: (task: Task) => void | Promise<void>,
): TaskExecutor {
  const mocks = makeMocks();
  return makeTaskExecutor({
    engineFactory: () => engine,
    ...mocks,
    runnerProcessFactory,
    queuedTerminalResume,
    sessionIsolation: gate,
  });
}

function makeGate(
  decision: Awaited<ReturnType<SessionIsolationTurnGate["resolveDecision"]>>,
  attachedWorktreeIds: readonly string[] = [],
): SessionIsolationTurnGate & {
  resolveDecision: ReturnType<typeof vi.fn>;
  worktreeAttachmentIds: ReturnType<typeof vi.fn>;
} {
  return {
    resolveDecision: vi.fn().mockResolvedValue(decision),
    policyDigest: () => "digest-1",
    worktreeAttachmentIds: vi.fn().mockResolvedValue(attachedWorktreeIds),
  } as unknown as SessionIsolationTurnGate & {
    resolveDecision: ReturnType<typeof vi.fn>;
    worktreeAttachmentIds: ReturnType<typeof vi.fn>;
  };
}

function makeRestrictedRunner(
  engine: EnginePort,
  attachedWorktreeIds: readonly string[],
): TaskRunnerRuntime {
  const base = createInProcessTaskRunnerRuntime(engine);
  return createTaskRunnerRuntime(base.engine, base.dispatcher, "host", {
    tier: "restricted",
    policyDigest: "digest-1",
    attachedWorktreeIds,
  });
}

function makeRecoveredRunner(engine: EnginePort, restricted: boolean): TaskRunnerRuntime {
  const isolation = {
    spec: { policyDigest: "digest-1" },
    attachedWorktreeIds: ["wt-b", "wt-a"],
  } as unknown as RunnerIsolationChildConfig;
  const config = {
    sessionId: "sess-1", agent: claudeAgent, backend: "claude",
    codeSha: "release-test", snapshotPath: "/release/test",
    ...(restricted ? { isolation } : {}),
  };
  const factory = createRunnerProcessRuntimeFactory({
    env: { SOUL_RUNNER_STATE_DIR: "/runner", CLAUDE_ACCOUNT_POOL_ENABLED: false,
      SOUL_RUNNER_LEASE_TIMEOUT_MS: 90000 } as never,
    logger: silentLogger, pumpMux: {} as never,
    mcpConfigService: {} as never,
    releasePool: {
      resolveCurrentRelease: vi.fn(), ensureRelease: vi.fn(),
      describe: vi.fn(() => ({ releaseId: "release-test", releaseRoot: "/release",
        runnerModuleRoot: "/release/test" })),
    } as never,
    buildChildProcessEnv: () => ({}),
    spawner: { spawn: vi.fn(), adopt: vi.fn(async () => ({})) } as never,
  });
  // 실제 IPC·파일·프로세스 정리는 호출하지 않는다.
  const initialize = vi.spyOn(
    RunnerProcessDispatcher.prototype as unknown as { initialize(): Promise<void> },
    "initialize",
  ).mockResolvedValue(undefined);
  const recovered = factory.recover!(makeTask(), { config } as never, "adopt");
  initialize.mockRestore();
  const fake = createInProcessTaskRunnerRuntime(engine);
  return { ...recovered, engine: fake.engine, dispatcher: fake.dispatcher, eventPersistence: "host" };
}

function makeRestrictedRegistration(): RunnerRegistration {
  return {
    config: {
      sessionId: "sess-1",
      agent: claudeAgent,
      backend: "claude",
      codeSha: "release-test",
      snapshotPath: "/release/test",
      isolation: {
        spec: { policyDigest: "digest-1" },
        attachedWorktreeIds: ["wt-a"],
      } as unknown as RunnerIsolationChildConfig,
    },
  } as unknown as RunnerRegistration;
}

function makeRecoveredProcessRunner(engine: EnginePort) {
  const dispatcher = {
    dispatch: vi.fn(),
    executeFrames: vi.fn(),
    recoverFrames: vi.fn(() => (async function* () {
      yield engineEventFrame({ type: "complete", result: "recovered", timestamp: 1 });
    })()),
    registrationId: vi.fn(() => "registration-1"),
    prepareSession: vi.fn(async () => {}),
    interrupt: vi.fn(async () => true),
    close: vi.fn(async () => {}),
    detachHost: vi.fn(async () => {}),
    sendControlFrame: vi.fn(async () => true),
    requestContext: vi.fn(),
    waitForSessionAck: vi.fn(async () => null),
  };
  const runner: TaskRunnerRuntime = {
    engine,
    dispatcher: dispatcher as never,
    eventPersistence: "runner",
    isolation: {
      tier: "restricted",
      policyDigest: "digest-1",
      attachedWorktreeIds: ["wt-a"],
    },
  };
  return { runner, dispatcher };
}

/**
 * 재부착된 러너. 복구 프레임은 complete 하나이고, 다음 턴은 in-process
 * dispatcher로 실제 실행된다. dispatcher.close는 관찰만 한다.
 */
function makeAdoptableRunner(
  engine: EnginePort,
  isolation?: RunnerIsolationIdentity,
) {
  const base = createInProcessTaskRunnerRuntime(engine);
  const dispatcher = Object.assign(base.dispatcher, {
    recoverFrames: vi.fn(() => (async function* () {
      yield engineEventFrame({ type: "complete", result: "recovered", timestamp: 1 });
    })()),
  });
  return {
    runner: createTaskRunnerRuntime(
      base.engine,
      dispatcher,
      base.eventPersistence,
      isolation,
    ),
    dispatcher,
    close: vi.spyOn(dispatcher, "close"),
  };
}

function makeQueuedNextTurn() {
  return {
    text: "queued next turn",
    user: "user",
    deliveryId: "delivery-next-turn",
  };
}

describe("TaskExecutor turn isolation gate", () => {
  it.each([
    { policyDigest: "digest-1:non-admin", ready: true, accepted: true },
    { policyDigest: "digest-1", ready: true, accepted: false },
    { policyDigest: "digest-1:non-admin", ready: false, accepted: false },
  ])(
    "checks the recovered runner isolation before consuming the next turn (%s)",
    async ({ policyDigest, ready, accepted }) => {
      const turns: EngineExecuteParams[] = [];
      const recovered = makeAdoptableRunner(makeEngine(turns), {
        tier: "restricted",
        policyDigest,
        attachedWorktreeIds: [],
      });
      const task = makeTask({ interventionQueue: [makeQueuedNextTurn()] });
      const decision = {
        nonAdminOwner: true,
        profileAllowListed: false,
        requiredTier: "restricted",
      } as const;
      task.explicitTools = explicitTools(decision, "claude", claudeAgent, task);
      const runnerProcessFactory = Object.assign(
        vi.fn(() => { throw new Error("adoption must reuse the runner"); }),
        { recover: vi.fn(() => recovered.runner), isolationSupported: true },
      );
      const executor = makeTaskExecutor({
        ...makeMocks(),
        engineFactory: () => makeEngine([]),
        runnerProcessFactory,
        turnAccess: vi.fn().mockResolvedValue(decision),
        sandboxReady: () => ready,
      });

      const completion = executor.recoverRegisteredRunner(
        task, makeRestrictedRegistration(), "execute-old", "adopt",
      );
      if (accepted) {
        await expect(completion).resolves.toBeUndefined();
      } else {
        await expect(completion).rejects.toMatchObject({ code: "SESSION_ISOLATION_UNAVAILABLE" });
      }

      expect(task.executionSecurity).toBeUndefined();
      expect(turns.map(turn => turn.prompt)).toEqual(
        accepted ? ["queued next turn"] : [],
      );
    },
  );

  it.each(["held-retry", "admission-conflict"])(
    "binds recovered queued delivery scope before execution without a stored tier (%s)",
    async deliveryId => {
      const turns: EngineExecuteParams[] = [];
      const recovered = makeAdoptableRunner(makeEngine(turns), {
        tier: "restricted", policyDigest: "digest-1:non-admin", attachedWorktreeIds: [],
      });
      const decision = { nonAdminOwner: true, profileAllowListed: false, requiredTier: "restricted", scopedSteering: true } as const;
      const task = makeTask({ interventionQueue: [{ ...makeQueuedNextTurn(), deliveryId }] });
      task.explicitTools = explicitTools(decision, "claude", claudeAgent, task);
      const bind = vi.fn(async (_sessionId: string, _registration: string, _turn: string, ids: string[] | null) => {
        expect(turns).toHaveLength(ids === null ? 1 : 0);
      });
      const turnAccess = vi.fn().mockResolvedValue(decision);
      const runnerProcessFactory = Object.assign(
        vi.fn(() => { throw new Error("adoption must reuse the runner"); }),
        { recover: vi.fn(() => recovered.runner), isolationSupported: true },
      );
      const executor = makeTaskExecutor({
        ...makeMocks(), engineFactory: () => makeEngine([]), runnerProcessFactory,
        turnAccess, setSteeringTurn: bind,
      });
      await executor.recoverRegisteredRunner(task, makeRestrictedRegistration(), "execute-old", "adopt");
      expect(turnAccess).toHaveBeenCalledWith(task.agentSessionId, [deliveryId]);
      expect(bind).toHaveBeenCalledTimes(2);
      const [sessionId, registrationId, turnId] = bind.mock.calls[0]!;
      expect(bind).toHaveBeenNthCalledWith(1, sessionId, registrationId, turnId, [deliveryId]);
      expect(bind).toHaveBeenNthCalledWith(2, sessionId, registrationId, turnId, null);
    },
  );

  it("binds unrestricted delivery attribution before executing a queued turn", async () => {
    const turns: EngineExecuteParams[] = [];
    const delivery = makeQueuedNextTurn();
    const recovered = makeRecoveredProcessRunner(makeEngine(turns));
    const task = makeTask({ interventionQueue: [delivery] });
    const decision = { nonAdminOwner: false, profileAllowListed: false };
    task.explicitTools = explicitTools(decision, "claude", claudeAgent, task);
    const bind = vi.fn(async (_session: string, _registration: string, _turn: string, ids: string[] | null) => {
      expect(turns).toHaveLength(ids === null ? 1 : 0);
    });
    const turnAccess = vi.fn().mockResolvedValue(decision);
    const executor = makeTaskExecutor({
      ...makeMocks(), engineFactory: () => makeEngine([]),
      runnerProcessFactory: Object.assign(
        vi.fn(() => { throw new Error("adoption must reuse the runner"); }),
        { recover: vi.fn(() => recovered.runner), isolationSupported: true },
      ),
      turnAccess, setSteeringTurn: bind,
    });
    const registration = makeRestrictedRegistration();
    delete registration.config.isolation;
    await executor.recoverRegisteredRunner(task, registration, "execute-old", "adopt");
    expect(turnAccess).toHaveBeenCalledWith(task.agentSessionId, [delivery.deliveryId]);
    expect(bind.mock.calls.map(([, , , ids]) => ids)).toEqual([[delivery.deliveryId], null]);
  });

  it("clears the saved completion scope before an unscoped turn on the same runner", async () => {
    const turns: EngineExecuteParams[] = [];
    const scopedDelivery = makeQueuedNextTurn();
    const task = makeTask({ interventionQueue: [scopedDelivery] });
    const engine = makeEngine(turns, () => {
      if (turns.length === 1) task.interventionQueue.push({ text: "ordinary turn", user: "user" });
    });
    const recovered = makeAdoptableRunner(engine, {
      tier: "restricted", policyDigest: "digest-1:non-admin", attachedWorktreeIds: [],
    });
    const decision = { nonAdminOwner: true, profileAllowListed: false, requiredTier: "restricted" } as const;
    task.explicitTools = explicitTools(decision, "claude", claudeAgent, task);
    const bind = vi.fn(async (_session: string, _registration: string, _turn: string, ids: string[] | null) => {
      expect(turns).toHaveLength(ids && ids.length > 0 ? 0 : 1);
    });
    const executor = makeTaskExecutor({
      ...makeMocks(),
      engineFactory: () => engine,
      runnerProcessFactory: Object.assign(
        vi.fn(() => { throw new Error("adoption must reuse the runner"); }),
        { recover: vi.fn(() => recovered.runner), isolationSupported: true },
      ),
      turnAccess: vi.fn(async (_id, ids) => ({ ...decision, scopedSteering: ids?.includes(scopedDelivery.deliveryId) })),
      setSteeringTurn: bind,
    });
    await executor.recoverRegisteredRunner(task, makeRestrictedRegistration(), "execute-old", "adopt");
    expect(turns.map(turn => turn.prompt)).toEqual(["queued next turn", "ordinary turn"]);
    expect(bind.mock.calls.map(([, , , ids]) => ids)).toEqual([[scopedDelivery.deliveryId], null, []]);
  });

  it.each([
    { name: "no gate (mode off)", decision: undefined },
    {
      name: "the turn now decides full",
      decision: {
        sessionId: "sess-1",
        tier: "full",
        policyVersion: 1,
        reason: "trusted",
        presetId: null,
      } as const,
    },
  ])(
    "adopts a stored restricted runner when isolation changed since the turn started ($name)",
    async ({ decision }) => {
      const { runner, dispatcher } = makeRecoveredProcessRunner(makeEngine([]));
      const registration = makeRestrictedRegistration();
      const recover = vi.fn(
        (..._args: Parameters<NonNullable<RunnerProcessRuntimeFactory["recover"]>>) => runner,
      );
      const factory = vi.fn(() => {
        throw new Error("adoption must not spawn a fresh runner");
      }) as unknown as RunnerProcessRuntimeFactory;
      factory.recover = recover;
      factory.isolationSupported = true;
      const gate = decision === undefined ? undefined : makeGate(decision);
      const executor = makeExecutor(makeEngine([]), gate, factory);
      const task = makeTask();
      const attempts: TaskRunnerRuntime[] = [];

      const completion = executor.recoverRegisteredRunner(
        task,
        registration,
        "execute-old",
        "adopt",
        (attempt) => {
          attempts.push(attempt);
          return undefined;
        },
      );

      await expect(completion).resolves.toBeUndefined();

      expect(recover).toHaveBeenCalledOnce();
      expect(recover.mock.calls[0]?.[1]).toBe(registration);
      expect(recover.mock.calls[0]?.[2]).toBe("adopt");
      expect(dispatcher.recoverFrames).toHaveBeenCalledWith("execute-old", undefined);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.isolation?.tier).toBe("restricted");
      if (gate) expect(gate.resolveDecision).not.toHaveBeenCalled();
      expect(task.executionSecurity).toBeUndefined();
    },
  );

  it("finishes an adopted execution on its starting isolation and replaces the runner on the next execution", async () => {
    const recoveredTurns: EngineExecuteParams[] = [];
    const recovered = makeAdoptableRunner(makeEngine(recoveredTurns), {
      tier: "restricted",
      policyDigest: "digest-1",
      attachedWorktreeIds: ["wt-a"],
    });
    const freshTurns: EngineExecuteParams[] = [];
    const observedIsolations: Array<RunnerIsolationIdentity | undefined> = [];
    const task = makeTask({ interventionQueue: [makeQueuedNextTurn()] });
    const factory = vi.fn(
      () => createInProcessTaskRunnerRuntime(makeEngine(freshTurns, () => {
        observedIsolations.push(task.runner?.isolation);
      })),
    ) as unknown as RunnerProcessRuntimeFactory;
    factory.isolationSupported = true;
    factory.recover = vi.fn(() => recovered.runner);
    const gate = makeGate({
      sessionId: "sess-1",
      tier: "full",
      policyVersion: 1,
      reason: "trusted",
      presetId: null,
    });
    const resumeQueuedAfterTerminal = vi.fn();
    const executor = makeExecutor(
      makeEngine([]),
      gate,
      factory,
      resumeQueuedAfterTerminal,
    );

    await executor.recoverRegisteredRunner(
      task,
      makeRestrictedRegistration(),
      "execute-old",
      "adopt",
    );

    // 복구된 실행은 시작할 때의 격리(restricted)로 큐의 다음 턴까지 소비하고 끝난다.
    expect(recoveredTurns).toHaveLength(1);
    expect(recoveredTurns[0]?.prompt).toBe("queued next turn");
    expect(task.interventionQueue).toEqual([]);
    expect(resumeQueuedAfterTerminal).not.toHaveBeenCalled();
    expect(gate.resolveDecision).not.toHaveBeenCalled();
    expect(recovered.close).toHaveBeenCalledTimes(1);
    expect(factory).not.toHaveBeenCalled();

    // 다음 실행은 실행 시작에서 판정을 다시 내리고 takeOrCreateRunner로 러너를 바꾼다.
    task.interventionQueue.push({
      text: "next execution turn",
      user: "user",
      deliveryId: "delivery-next-execution",
    });
    await runExecution(executor, task, claudeAgent);

    expect(gate.resolveDecision).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(freshTurns).toHaveLength(1);
    expect(freshTurns[0]?.prompt).toBe("next execution turn");
    expect(freshTurns[0]?.executionSecurity).toMatchObject({ tier: "full" });
    expect(observedIsolations).toEqual([undefined]);
  });

  it.each([
    { name: "reuses recovered restricted for the same restricted turn", stored: true, tier: "restricted", reused: true },
    { name: "replaces recovered restricted for a full turn", stored: true, tier: "full", reused: false },
    { name: "reuses recovered full for a full turn", stored: false, tier: "full", reused: true },
  ] as const)("$name", async ({ stored, tier, reused }) => {
    const retainedTurns: EngineExecuteParams[] = [];
    const freshTurns: EngineExecuteParams[] = [];
    const retained = makeRecoveredRunner(makeEngine(retainedTurns), stored);
    if (stored) expect(retained.isolation).toEqual({
      tier: "restricted", policyDigest: "digest-1", attachedWorktreeIds: ["wt-a", "wt-b"],
    });
    else expect(retained.isolation?.tier ?? "full").toBe("full");
    const gate = makeGate({
      sessionId: "sess-1", tier, policyVersion: 1,
      reason: tier === "restricted" ? "untrusted-preset" : "trusted", presetId: null,
    }, ["wt-b", "wt-a"]);
    const factory = vi.fn(() => createInProcessTaskRunnerRuntime(makeEngine(freshTurns))) as unknown as RunnerProcessRuntimeFactory;
    factory.isolationSupported = true;
    const executor = makeExecutor(makeEngine([]), gate, factory);
    const task = makeTask({ runner: retained, runnerRetainedForDetachedWork: true });

    await runExecution(executor, task, claudeAgent);

    expect(retainedTurns).toHaveLength(reused ? 1 : 0);
    expect(freshTurns).toHaveLength(reused ? 0 : 1);
    expect(factory).toHaveBeenCalledTimes(reused ? 0 : 1);
  });
  it.each(["codex", "antigravity"] as const)("blocks a retained %s runner when this node is removed", async backend => {
    const turns: EngineExecuteParams[] = [];
    const engine = { ...makeEngine(turns), backendId: backend };
    const task = makeTask({ modelPresetBackend: backend, runner: makeRecoveredRunner(engine, false),
      runnerRetainedForDetachedWork: true });
    const all = { kind: "all" } as const;
    const executor = makeTaskExecutor({ ...makeMocks(), nodeId: "local", engineFactory: () => engine,
      turnAccess: async () => ({ nonAdminOwner: false, profileAllowListed: true,
        accountScopeByBackend: { claude: all, codex: all, antigravity: all,
          [backend]: { kind: "all_except", deniedAccountIds: ["NODE:LOCAL"] } } }),
    });
    await runExecution(executor, task, { ...claudeAgent, backend });
    expect(task.error).toContain("permission");
    expect(turns).toHaveLength(0);
  });

  it.each([
    [undefined, true],
    [{ claude: { kind: "all" } }, false],
    [{ claude: { kind: "accounts", accountIds: ["a"] }, codex: { kind: "all" }, antigravity: { kind: "all" } }, false],
    [{ claude: { kind: "all_except", deniedAccountIds: ["a"] }, codex: { kind: "all" }, antigravity: { kind: "all" } }, true],
  ] as const)("checks access before compact and custom endpoint execution (%j)", async (scope, runs) => {
    const order: string[] = [];
    const engine = Object.assign(makeEngine([], () => order.push("execute")), {
      compact: async () => { order.push("compact"); },
    });
    const executor = makeTaskExecutor({ ...makeMocks(), engineFactory: () => engine,
      turnAccess: async () => {
        order.push("access");
        return { nonAdminOwner: false, profileAllowListed: true, accountScopeByBackend: scope as Task["accountScopeByBackend"] };
      },
    });
    const task = makeTask({ codexThreadId: "history", claudeContextUsage: { usedTokens: 199000, maxTokens: 200000 } });
    await runExecution(executor, task, { ...claudeAgent, env: { ANTHROPIC_BASE_URL: "https://example.test", ANTHROPIC_AUTH_TOKEN: "fake" } });
    expect(order, task.error ?? "").toEqual(runs ? ["access", "compact", "execute"] : ["access"]);
    if (!runs) expect(task.error).toBeTruthy();
  });

  it.each(["offline", "denied"])("keeps a completed turn when optional compaction access is %s", async failure => {
    const compact = vi.fn(async () => undefined);
    const engine = makeClaudeEngine(async function* () {
      yield { type: "context_usage", used_tokens: 199000, max_tokens: 200000, percent: 99.5, timestamp: 1 } as SSEEventPayload;
      yield { type: "assistant_message", content: "done", timestamp: 2 } as SSEEventPayload;
      yield { type: "complete", result: "done", timestamp: 3 } as SSEEventPayload;
    }, { compact });
    const decision = { nonAdminOwner: false, profileAllowListed: true };
    const turnAccess = vi.fn().mockResolvedValueOnce(decision);
    if (failure === "offline") turnAccess.mockRejectedValue(new Error("offline"));
    else turnAccess.mockResolvedValue({ ...decision, accountScopeByBackend: {
      claude: { kind: "accounts", accountIds: ["a"] }, codex: { kind: "all" }, antigravity: { kind: "all" },
    } });
    const executor = makeTaskExecutor({ ...makeMocks(), engineFactory: () => engine, turnAccess });
    const task = makeTask({ codexThreadId: "history" });
    await runExecution(executor, task, failure === "offline" ? claudeAgent : {
      ...claudeAgent, env: { ANTHROPIC_BASE_URL: "https://example.test", ANTHROPIC_AUTH_TOKEN: "fake" },
    });
    expect(turnAccess).toHaveBeenCalledTimes(2);
    expect(compact).not.toHaveBeenCalled();
    expect(task.status).toBe("completed");
    expect(task.terminationReason).toBe("completed_ok");
  });

  it("aborts an empty permission set without a resume or fallback", async () => {
    const message = "None of the Claude accounts you can use are connected and turned on on this computer.";
    const engine = makeClaudeEngine(async function* () {
      yield { type: "error", error_code: "claude_account_unavailable", account_reason: "no_permitted_account",
        message, fatal: true, timestamp: 1 } as SSEEventPayload;
      throw new Error(message);
    });
    const queuedTerminalResume = vi.fn();
    const requestSessionModelFallbackRollover = vi.fn();
    const scheduleResumeAfterLimit = vi.fn();
    const executor = makeTaskExecutor({ ...makeMocks(), engineFactory: () => engine, queuedTerminalResume,
      sessionModelFallbackRuntime: {
        chooseTarget: (task: Task) => chooseSessionModelFallbackTarget(task, {} as never),
        persistentSessions: { requestSessionModelFallbackRollover }, scheduleService: { scheduleResumeAfterLimit },
      } as never });
    const task = makeTask();
    await runExecution(executor, task, claudeAgent);
    expect(task.terminationReason).toBe("error_aborted");
    expect(task.terminationDetail).toContain(message);
    expect(task.rateLimitStopInfo).toBeUndefined();
    expect(requestSessionModelFallbackRollover).not.toHaveBeenCalled();
    expect(scheduleResumeAfterLimit).not.toHaveBeenCalled();
    expect(queuedTerminalResume).not.toHaveBeenCalled();
  });

  it("does not resolve isolation when no gate is wired (mode off)", async () => {
    const turns: EngineExecuteParams[] = [];
    const executor = makeExecutor(makeEngine(turns));
    const task = makeTask();

    await runExecution(executor, task, claudeAgent);

    expect(turns).toHaveLength(1);
    expect(task.executionSecurity).toBeUndefined();
    expect(task.status).toBe("completed");
  });

  it("resolves exactly once with the effective preset for a CLI session", async () => {
    const turns: EngineExecuteParams[] = [];
    const gate = makeGate({
      sessionId: "sess-1",
      tier: "full",
      policyVersion: 1,
      reason: "trusted",
      presetId: "claude-sigma",
    });
    const executor = makeExecutor(makeEngine(turns), gate);
    const task = makeTask({ modelPreset: "claude-sigma", modelPresetBackend: "claude" });

    await runExecution(executor, task, claudeAgent);

    expect(gate.resolveDecision).toHaveBeenCalledTimes(1);
    expect(gate.resolveDecision).toHaveBeenCalledWith("sess-1", "claude-sigma");
    expect(task.executionSecurity).toMatchObject({ tier: "full" });
    expect(turns).toHaveLength(1);
    expect(turns[0]?.executionSecurity).toMatchObject({ tier: "full" });
  });

  it("never resolves isolation for an LLM proxy session", async () => {
    const turns: EngineExecuteParams[] = [];
    const gate = makeGate({
      sessionId: "sess-1",
      tier: "restricted",
      policyVersion: 1,
      reason: "untrusted-preset",
      presetId: null,
    });
    const executor = makeExecutor(makeEngine(turns), gate);
    const task = makeTask({ sessionType: "llm" });

    await runExecution(executor, task, claudeAgent);

    expect(gate.resolveDecision).not.toHaveBeenCalled();
    expect(task.executionSecurity).toBeUndefined();
    expect(turns).toHaveLength(1);
  });

  it("requires isolation for an allow-listed session even with a trusted preset", async () => {
    const turns: EngineExecuteParams[] = [];
    const gate = makeGate({
      sessionId: "sess-1",
      tier: "full",
      policyVersion: 1,
      reason: "trusted",
      presetId: "claude-sigma",
    });
    const executor = makeTaskExecutor({
      ...makeMocks(),
      engineFactory: () => makeEngine(turns),
      sessionIsolation: gate,
      turnAccess: async () => ({
        nonAdminOwner: true,
        profileAllowListed: true,
      }),
    });
    const task = makeTask({
      modelPreset: "claude-sigma",
      modelPresetBackend: "claude",
      requiredExecutionTier: "restricted",
    });

    await runExecution(executor, task, claudeAgent);

    expect(task.executionSecurity).toMatchObject({
      tier: "restricted",
      reason: "effective-permission",
    });
    expect(turns).toHaveLength(0);
    expect(task.error).toContain("SESSION_ISOLATION_UNAVAILABLE");
  });

  it("refuses a sandbox-required session on Windows", async () => {
    const turns: EngineExecuteParams[] = [];
    const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...originalPlatform, value: "win32" });
    try {
      const executor = makeExecutor(makeEngine(turns), makeGate(null));
      const task = makeTask({ requiredExecutionTier: "restricted" });
      await runExecution(executor, task, claudeAgent);
      expect(turns).toHaveLength(0);
      expect(task.error).toContain("require a Linux sandbox");
    } finally {
      Object.defineProperty(process, "platform", originalPlatform);
    }
  });

  it("refuses a sandbox-required LLM session", async () => {
    const turns: EngineExecuteParams[] = [];
    const executor = makeExecutor(makeEngine(turns), makeGate(null));
    const task = makeTask({ requiredExecutionTier: "restricted", sessionType: "llm" });
    await runExecution(executor, task, claudeAgent);
    expect(turns).toHaveLength(0);
    expect(task.error).toContain("Claude sandbox runner");
  });

  it("refuses a non-Admin session before launch when isolation is off", async () => {
    const turns: EngineExecuteParams[] = [];
    const reportIsolationRefusal = vi.fn();
    const executor = makeTaskExecutor({
      ...makeMocks(),
      engineFactory: () => makeEngine(turns),
      reportIsolationRefusal,
      turnAccess: async () => ({
        nonAdminOwner: true,
        profileAllowListed: true,
        requiredTier: "restricted",
      }),
    });
    const task = makeTask();

    await runExecution(executor, task, claudeAgent);

    expect(turns).toHaveLength(0);
    expect(task.error).toContain("SESSION_ISOLATION_MODE=enforce");
    expect(reportIsolationRefusal).toHaveBeenCalledWith(task.agentSessionId);
  });

  it.each(["codex", "antigravity"] as const)(
    "refuses a non-Admin session on the %s backend",
    async backend => {
      const turns: EngineExecuteParams[] = [];
      const executor = makeTaskExecutor({
        ...makeMocks(),
        engineFactory: () => makeEngine(turns),
        sessionIsolation: makeGate(null),
        turnAccess: async () => ({
          nonAdminOwner: true,
          profileAllowListed: true,
          requiredTier: "restricted",
        }),
      });
      const task = makeTask({ modelPresetBackend: backend });
      const profile: AgentProfile = { ...claudeAgent, backend };

      await runExecution(executor, task, profile);

      expect(turns).toHaveLength(0);
      expect(task.error).toContain("Claude sandbox runner");
    },
  );

  it("fails the turn with the isolation code instead of falling back to full", async () => {
    const turns: EngineExecuteParams[] = [];
    const gate = makeGate({
      sessionId: "sess-1",
      tier: "restricted",
      policyVersion: 1,
      reason: "untrusted-preset",
      presetId: "deepseek-uniform-4.1",
    });
    const executor = makeExecutor(makeEngine(turns), gate);
    const task = makeTask({ modelPreset: "deepseek-uniform-4.1", modelPresetBackend: "claude" });

    await runExecution(executor, task, claudeAgent);

    expect(gate.resolveDecision).toHaveBeenCalledTimes(1);
    expect(turns).toHaveLength(0);
    expect(task.executionSecurity).toMatchObject({ tier: "restricted" });
    const errorText = `${task.error ?? ""}`;
    expect(errorText).toContain("SESSION_ISOLATION_UNAVAILABLE");
  });

  it("surfaces the isolation code when the decision itself is unavailable", async () => {
    const turns: EngineExecuteParams[] = [];
    const gate = {
      resolveDecision: vi.fn().mockRejectedValue(
        new IsolationPreparationPolicyError("policy file is missing"),
      ),
      policyDigest: () => "digest-1",
      worktreeAttachmentIds: vi.fn().mockResolvedValue([]),
    } as unknown as SessionIsolationTurnGate;
    const executor = makeExecutor(makeEngine(turns), gate);
    const task = makeTask({ modelPreset: "claude-sigma", modelPresetBackend: "claude" });

    await runExecution(executor, task, claudeAgent);

    expect(turns).toHaveLength(0);
    expect(`${task.error ?? ""}`).toContain("ISOLATION_POLICY_UNAVAILABLE");
  });

  it("never creates a full runner for a restricted turn when the factory cannot isolate", async () => {
    const turns: EngineExecuteParams[] = [];
    const gate = makeGate({
      sessionId: "sess-1",
      tier: "restricted",
      policyVersion: 1,
      reason: "untrusted-preset",
      presetId: "deepseek-uniform-4.1",
    });
    let factoryCalls = 0;
    const factory = (() => {
      factoryCalls += 1;
      return createInProcessTaskRunnerRuntime(makeEngine(turns));
    }) as RunnerProcessRuntimeFactory;
    const executor = makeExecutor(makeEngine(turns), gate, factory);
    const task = makeTask({ modelPreset: "deepseek-uniform-4.1", modelPresetBackend: "claude" });

    await runExecution(executor, task, claudeAgent);

    expect(factoryCalls).toBe(0);
    expect(turns).toHaveLength(0);
    expect(`${task.error ?? ""}`).toContain("SESSION_ISOLATION_UNAVAILABLE");
  });

  it("reuses a retained restricted runner when the mount set is unchanged", async () => {
    const retainedTurns: EngineExecuteParams[] = [];
    const retained = makeRestrictedRunner(makeEngine(retainedTurns), ["wt-a"]);
    const gate = makeGate({
      sessionId: "sess-1",
      tier: "restricted",
      policyVersion: 1,
      reason: "untrusted-preset",
      presetId: "deepseek-uniform-4.1",
    }, ["wt-a"]);
    let factoryCalls = 0;
    const factory = (() => {
      factoryCalls += 1;
      return createInProcessTaskRunnerRuntime(makeEngine([]));
    }) as RunnerProcessRuntimeFactory;
    factory.isolationSupported = true;
    const executor = makeExecutor(makeEngine([]), gate, factory);
    const task = makeTask({
      modelPreset: "deepseek-uniform-4.1",
      modelPresetBackend: "claude",
      runner: retained,
      runnerRetainedForDetachedWork: true,
    });

    await runExecution(executor, task, claudeAgent);

    expect(gate.worktreeAttachmentIds).toHaveBeenCalledWith("sess-1", undefined);
    expect(factoryCalls).toBe(0);
    expect(retainedTurns).toHaveLength(1);
  });

  it("drops a retained restricted runner when the mount set changed", async () => {
    const retainedTurns: EngineExecuteParams[] = [];
    const retained = makeRestrictedRunner(makeEngine(retainedTurns), ["wt-a"]);
    const freshTurns: EngineExecuteParams[] = [];
    const gate = makeGate({
      sessionId: "sess-1",
      tier: "restricted",
      policyVersion: 1,
      reason: "untrusted-preset",
      presetId: "deepseek-uniform-4.1",
    }, ["wt-a", "wt-b"]);
    let factoryCalls = 0;
    const factory = (() => {
      factoryCalls += 1;
      return createInProcessTaskRunnerRuntime(makeEngine(freshTurns));
    }) as RunnerProcessRuntimeFactory;
    factory.isolationSupported = true;
    const executor = makeExecutor(makeEngine([]), gate, factory);
    const task = makeTask({
      modelPreset: "deepseek-uniform-4.1",
      modelPresetBackend: "claude",
      runner: retained,
      runnerRetainedForDetachedWork: true,
    });

    await runExecution(executor, task, claudeAgent);

    expect(factoryCalls).toBe(1);
    expect(retainedTurns).toHaveLength(0);
    expect(freshTurns).toHaveLength(1);
  });
});

it.each([true,false])("refuses a delivery once and preserves the next input (mixed %s)", async mixed => {
  const {makeDeliveryRecorder} = await import("../helpers/task_fixture.js");
  const turns: EngineExecuteParams[] = [];
  const refused = vi.fn().mockResolvedValue(undefined);
  const own = {text:"allowed text",user:"user",deliveryId:"own"};
  const task = makeTask({interventionQueue:[{...makeQueuedNextTurn(),text:"forbidden text"},...(mixed?[own]:[])]});
  const executor = makeTaskExecutor({...makeMocks(),engineFactory:()=>makeEngine(turns),
    deliveryConsumptionRecorder:makeDeliveryRecorder({recordAdmissionFailure:refused}),
    turnAccess:async (_,ids)=>({nonAdminOwner:false,profileAllowListed:true,deniedDeliveryIds:ids?.filter(id=>id==="delivery-next-turn")})});
  await runExecution(executor,task,claudeAgent);
  expect(turns).toHaveLength(mixed?1:0);
  expect(task.interventionQueue).toEqual([]);
  if (!mixed) {
    task.interventionQueue.push(own);
    await runExecution(executor,task,claudeAgent);
  }
  expect(turns).toHaveLength(1);
  expect(JSON.stringify(turns)).toContain("allowed text");
  expect(JSON.stringify(turns)).not.toContain("forbidden text");
  expect(refused).toHaveBeenCalledTimes(1);
  expect(refused).toHaveBeenCalledWith(expect.objectContaining({deliveryId:"delivery-next-turn"}),expect.stringContaining("BACKEND_ACCOUNT_USE_DENIED"));
});

it("uses the same restricted tool policy for an Admin-owned summary at launch and recheck", async () => {
  const turns: EngineExecuteParams[] = [];
  const gate = makeGate(null);
  const factory = Object.assign(
    vi.fn(() => createInProcessTaskRunnerRuntime(makeEngine(turns))),
    { isolationSupported: true as const },
  );
  const turnAccess = vi.fn().mockResolvedValue({
    nonAdminOwner: false, profileAllowListed: false, summaryRun: true, requiredTier: "restricted",
  });
  const task = makeTask({ interventionQueue: [makeQueuedNextTurn()] });
  const executor = makeTaskExecutor({
    ...makeMocks(), engineFactory: () => makeEngine([]), sessionIsolation: gate,
    runnerProcessFactory: factory, turnAccess, sandboxReady: () => true,
  });
  await runExecution(executor, task, claudeAgent);
  expect(turnAccess.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(task.error).toBeUndefined();
  expect(task.executionSecurity).toMatchObject({ tier: "restricted", reason: "effective-permission" });
  expect(turns).toHaveLength(1);
  expect(task.explicitTools).toContain("get_card");
  expect(task.explicitTools).toContain("read_atom_rule");
  expect(task.explicitTools).not.toContain("invoke_summary_agent");
  expect(task.explicitTools).not.toContain("add_card_note");
});
