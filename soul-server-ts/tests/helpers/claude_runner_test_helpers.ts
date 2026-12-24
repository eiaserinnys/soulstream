import pino from "pino";
import { expect, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../src/db/session_db.js";
import type { EnginePort, SSEEventPayload } from "../../src/engine/protocol.js";
import { RunnerRecoveryCoordinator } from "../../src/runner/runner_recovery_coordinator.js";
import type { RunnerRegistration } from "../../src/runner/runner_process_registry.js";
import type { TaskRunnerRuntime } from "../../src/runner/task_runner_runtime.js";
import type { RunnerProcessRuntimeFactory } from "../../src/task/task_executor.js";
import type { Task } from "../../src/task/task_models.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";
import type { FullSliceObservation, FullSliceScenario, FullSliceBackend } from
  "../runner/s4_new_session_full_slice_types.js";
import { makeEventPersistenceTestDouble } from "../task/event_persistence_test_double.js";
import { makeTaskExecutor } from "./task_executor_fixture.js";

export function createSilentLogger(): pino.Logger {
  return pino({ level: "silent" });
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of iterable) {
    values.push(value);
  }
  return values;
}

export function codexDefaultAgent(): AgentProfile {
  return {
    id: "codex-default",
    name: "Codex Default",
    backend: "codex",
    workspace_dir: "/tmp/codex-default",
  };
}

export function codexRunnerRegistration(options: {
  sessionId: string;
  agent: { id: string; name: string; workspace_dir: string };
  registeredAt: string;
  pidAlive?: boolean;
  executionCommandId: string;
  executionState: NonNullable<RunnerRegistration["lifecycle"]>["execution_state"];
  progressedAt: string;
}): RunnerRegistration {
  const { sessionId, agent } = options;
  return {
    config: {
      schemaVersion: 1,
      sessionId,
      backend: "codex",
      agent: { id: agent.id, name: agent.name, backend: "codex", workspace_dir: agent.workspace_dir },
      paths: {
        sessionDirectory: `/runner/${sessionId}`,
        databasePath: `/runner/${sessionId}/runner.sqlite`,
        socketPath: `/runner/${sessionId}/runner.sock`,
        socketKind: "unix_socket",
        pidPath: `/runner/${sessionId}/runner.pid`,
        lockPath: `/runner/${sessionId}/runner.lock`,
        configPath: `/runner/${sessionId}/runner-config.json`,
        logPath: `/runner/${sessionId}/runner.log`,
      },
      codeSha: "sha-a",
      snapshotPath: "/release/sha-a/soul-server-ts",
      codexAdapterMode: "sdk",
      codexDetachedResultRetentionMs: 1_800_000,
      claudeRuntimeV2Enabled: true,
      claudeRuntimeIdleTtlMs: 300_000,
      claudeRuntimeMaxEntries: 16,
      claudeRuntimeTurnTimeoutMs: 600_000,
      internalMcpUrl: "http://127.0.0.1:4206/mcp/internal",
      codexHome: "/home/test/.codex",
      rolloutRoot: "/home/test/.codex/sessions",
    },
    pid: 4123,
    registrationId: "registration-a",
    pidStartIdentity: "start-4123",
    pidAlive: options.pidAlive ?? true,
    registeredAtMs: Date.parse(options.registeredAt),
    bootstrap: {
      stream_id: `stream-${sessionId}`,
      source_seq: 1,
      session_id: sessionId,
      event_type: "runner_bootstrap",
      payload: {
        schema_version: 1,
        backend_session_id: `backend-${sessionId}`,
        cwd: agent.workspace_dir,
        codex_home: "/home/test/.codex",
        rollout_root: "/home/test/.codex/sessions",
        code_sha: "sha-a",
        snapshot_path: "/release/sha-a/soul-server-ts",
      },
      searchable_text: null,
      created_at: options.registeredAt,
      semantic_dedupe_key: null,
      session_effect: null,
      payload_hash: "0".repeat(64),
    },
    lifecycle: {
      session_id: sessionId,
      runner_pid: 4123,
      execution_command_id: options.executionCommandId,
      execution_state: options.executionState,
      progress_seq: 3,
      progress_at: options.progressedAt,
      liveness_at: options.progressedAt,
      in_flight_tools: [],
      terminal_error: null,
    },
  };
}

export function completedNextTurnTask(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "sess-a",
    prompt: "next turn",
    status: "completed",
    profileId: codexDefaultAgent().id,
    createdAt: new Date("2026-11-13T00:00:00.000Z"),
    completedAt: new Date("2026-11-13T00:00:10.000Z"),
    lastEventId: 10,
    lastReadEventId: 10,
    interventionQueue: [],
    ...overrides,
  };
}

export function makeRecoveryScanSubject(options: {
  task: Task;
  registrations: RunnerRegistration[];
  nowMs: number;
  retireTerminalRegistration?: ReturnType<typeof vi.fn>;
  projectClosedRunner?: (task: Task, detail: string) => Promise<unknown>;
}) {
  const terminate = vi.fn(async () => {});
  const retireTerminalRegistration = options.retireTerminalRegistration ?? vi.fn(async () => {});
  const forgetRunnerRecoveryTask = vi.fn();
  const logger = { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const coordinator = new RunnerRecoveryCoordinator({
    nodeId: "node-a",
    stateDirectory: "/runner",
    leaseTimeoutMs: 120_000,
    scanIntervalMs: 15_000,
    closedTailDrainer: { drain: vi.fn(async () => {}) },
    logger,
    spawner: {
      terminate,
      invalidateRegistration: vi.fn(async () => {}),
      retireTerminalRegistration,
    },
    scan: async () => structuredClone({ registrations: options.registrations, errors: [] }),
    hydrate: async (registration: RunnerRegistration) => registration,
    now: () => options.nowMs,
    taskManager: {
      hydrateRunnerRecoveryTask: vi.fn(async () => options.task),
      markRunnerFailure: vi.fn(async () => {}),
      projectClosedRunner: options.projectClosedRunner ?? vi.fn(async () => {}),
      listTasks: () => [options.task],
      forgetRunnerRecoveryTask,
    },
    taskExecutor: {
      recoverRegisteredRunner: vi.fn(async () => {}),
      retainRegisteredDetachedRunner: vi.fn(async () => false),
      releaseExpiredRetainedRunner: vi.fn(async () => "not_released" as const),
      completeRetainedRunnerReleaseAfterTermination: vi.fn(() => false),
    },
  } as never);
  return {
    coordinator, terminate, retireTerminalRegistration, forgetRunnerRecoveryTask, logger,
  };
}

export async function scanAndSettle(
  coordinator: RunnerRecoveryCoordinator,
  times = 1,
): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await coordinator.scanOnce();
    await coordinator.waitForSettled();
  }
}

export function appliedExecutionRegistration(registrationId: string, executionCommandId: string) {
  return {
    eventId: 20,
    applied: true,
    canonicalSession: {
      status: "running",
      termination_reason: null,
      termination_detail: null,
      review_state: "not_required",
      last_assistant_text: null,
      termination_event_id: null,
      updated_at: "2026-11-13T00:00:20.000Z",
      last_event_id: 20,
    },
    canonicalExecutionRegistration: { registrationId, executionCommandId },
  };
}

function idleCodexEngine(): EnginePort {
  return {
    backendId: "codex",
    intervene: async () => ({
      status: "not_delivered", mechanism: "unsupported", reason: "not_supported",
    } as const),
    workspaceDir: "/tmp/codex-default",
    async *execute(): AsyncIterable<SSEEventPayload> {},
    async interrupt() { return true; },
    async close() {},
  };
}

export function makeRunnerRuntime(options: {
  executeFrames: () => AsyncGenerator<never>;
  registrationId?: string;
  executionCommandId?: string;
}) {
  const registrationId = options.registrationId ?? "registration-a";
  const executionCommandId = options.executionCommandId ?? "execute-next";
  const dispatcher = {
    dispatch: vi.fn(),
    executeFrames: vi.fn(options.executeFrames),
    recoverFrames: vi.fn(async function* () {}),
    registrationId: vi.fn(() => registrationId),
    prepareExecutionIdentity: vi.fn(async () => ({
      registrationId,
      pid: 4123,
      startIdentity: "start-4123",
      executionCommandId,
    })),
    rollbackExecutionIdentity: vi.fn(async () => {}),
    prepareSession: vi.fn(async () => {}),
    interrupt: vi.fn(async () => true),
    close: vi.fn(async () => {}),
    detachHost: vi.fn(async () => {}),
    releaseEventStreamRegistration: vi.fn(async () => {}),
    sendControlFrame: vi.fn(async () => true),
    waitForSessionAck: vi.fn(async () => 12),
  };
  const runner = {
    engine: idleCodexEngine(),
    dispatcher: dispatcher as never,
    eventPersistence: "runner",
  } as TaskRunnerRuntime;
  return { dispatcher, runner };
}

export function makeAttachedRunnerExecutor(options: {
  executeFrames: () => AsyncGenerator<never>;
  recordExecutionRegistration: (
    sessionId: string,
    input: { registrationId: string; executionCommandId: string },
  ) => Promise<unknown>;
  spawnRefusal: string;
  spawnRunner?: () => TaskRunnerRuntime;
}) {
  const { dispatcher, runner } = makeRunnerRuntime({ executeFrames: options.executeFrames });
  const double = makeEventPersistenceTestDouble();
  Object.assign(double.persistence, {
    recordExecutionRegistrationAndWaitForApplication: vi.fn(options.recordExecutionRegistration),
  });
  const factory = vi.fn(
    options.spawnRunner ?? (() => {
      throw new Error(options.spawnRefusal);
    }),
  ) as unknown as RunnerProcessRuntimeFactory;
  const executor = makeTaskExecutor({
    engineFactory: () => idleCodexEngine(),
    db: { updateSession: vi.fn(), setClaudeSessionId: vi.fn(), getSession: vi.fn() } as unknown as SessionDB,
    persistence: double.persistence,
    broadcaster: { emitEventEnvelope: vi.fn(), emitSessionUpdated: vi.fn() } as unknown as SessionBroadcaster,
    runnerProcessFactory: factory,
  });
  return { dispatcher, runner, factory, executor, persistenceDouble: double };
}

export async function runThenCleanup(
  label: string,
  scenario: () => Promise<void>,
  cleanups: ReadonlyArray<() => Promise<unknown> | undefined>,
): Promise<void> {
  let scenarioFailed = false;
  let scenarioError: unknown;
  try {
    await scenario();
  } catch (error) {
    scenarioFailed = true;
    scenarioError = error;
  }
  const cleanupErrors: unknown[] = [];
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (scenarioFailed) {
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [scenarioError, ...cleanupErrors],
        `${label} scenario and cleanup failed`,
      );
    }
    throw scenarioError;
  }
  if (cleanupErrors.length === 1) throw cleanupErrors[0];
  if (cleanupErrors.length > 1) {
    throw new AggregateError(cleanupErrors, `${label} cleanup failed`);
  }
}

export function expectFullSliceBaseline(
  observed: FullSliceObservation,
  scenario: FullSliceScenario,
  backend: FullSliceBackend,
  expectedAssistantContents: string[],
  expectedTerminalCount: number,
): void {
  expect(observed.scenario).toBe(scenario);
  expect(observed.backend).toBe(backend);
  const createAcks = observed.publicAcks.filter((ack) => ack.operation === "create");
  expect(createAcks).toHaveLength(1);
  expect(createAcks[0]?.status).toBe(201);
  expect(observed.durable.status).toBe("completed");
  expect(observed.durable.assistantContents).toEqual(expectedAssistantContents);
  expect(observed.durable.sessionEndedCount).toBe(expectedTerminalCount);
  expect(observed.durable.errorEventCount).toBe(0);
}

export function expectDifferentSuccessor(observed: FullSliceObservation): void {
  expect(observed.runner.successor).not.toBeNull();
  expect(observed.runner.successor?.registrationId)
    .not.toBe(observed.runner.first.registrationId);
  expect(observed.runner.successor?.pid).not.toBe(observed.runner.first.pid);
  expect(observed.runner.successor?.startIdentity)
    .not.toBe(observed.runner.first.startIdentity);
}

export function expectFollowupPromptWithAppendedContext(prompt: string, original: string): void {
  expect(prompt.split(original)).toHaveLength(2);
  expect(prompt.startsWith(`${original}\n\n<context>\n`)).toBe(true);
  expect(prompt.endsWith("\n</context>")).toBe(true);
}

export function expectConsumedDelivery(
  observed: FullSliceObservation,
  deliveryId: string,
): void {
  expect(observed.delivery).toEqual({
    rowCount: 1,
    deliveryId,
    targetSessionId: observed.sessionId,
    state: "consumed",
    aggregateState: "consumed",
    consumedAt: expect.any(String),
  });
}

export function expectAutoResumedDelivery(observed: FullSliceObservation): void {
  const interveneAcks = observed.publicAcks.filter(
    (ack) => ack.operation === "intervene",
  );
  expect(interveneAcks).toHaveLength(1);
  expect(interveneAcks[0]).toMatchObject({
    status: 200,
    body: {
      type: "intervene_ack",
      status: "ok",
      outcome: "auto_resumed",
    },
  });
  expect(interveneAcks[0]?.deliveryId).not.toBeNull();
  expectConsumedDelivery(observed, interveneAcks[0]?.deliveryId ?? "");
}
