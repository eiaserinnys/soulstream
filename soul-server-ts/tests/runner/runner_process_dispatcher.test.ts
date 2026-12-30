import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  engineEventFrame,
  executionEndedControlFrame,
  invokeCommandFrame,
  outboxAvailableControlFrame,
  prepareSessionCommandFrame,
  runnerCommandResultFrame,
  runnerRequestFrame,
  type RunnerFrame,
} from "../../src/runner/frame_protocol.js";
import {
  RunnerAdoptionFailureRecovery,
  type RunnerAdoptionFailureRecoveryDeps,
} from "../../src/runner/runner_adoption_failure_recovery.js";
import { RunnerOrphanedSpawnError, RunnerProcessDispatcher } from
  "../../src/runner/runner_process_dispatcher.js";
import { RunnerNotAliveError } from
  "../../src/runner/runner_process_runtime_factory.js";
import type { RunnerRegistration } from "../../src/runner/runner_process_registry.js";
import { IsolationPreparationPolicyError } from
  "../../src/runner/session_filesystem_errors.js";
import {
  RunnerIpcConnection,
  RunnerIpcRequestTimeoutError,
} from "../../src/runner/runner_ipc_connection.js";
import { RunnerParentOutbox } from "../../src/runner/runner_parent_outbox.js";
import { RunnerParentSharedWorkerLostError } from "../../src/runner/runner_parent_storage_worker_client.js";
import { RUNNER_PARENT_STORAGE_IDENTITY_MISMATCH } from "../../src/runner/runner_parent_storage_protocol.js";
import { ProcessFrameStream } from "../../src/runner/runner_process_frame_stream.js";
import { RunnerProcessEngineProxy } from "../../src/runner/runner_process_engine_proxy.js";
import { isClosedClaudeEngineFailure } from "../../src/runner/closed_engine_error.js";
import { readRunnerHostAcknowledgedThrough, runnerHostStatePath } from "../../src/runner/runner_host_state_store.js";
import { runnerProcessPaths } from "../../src/runner/runner_process_paths.js";
import {
  pendingRunnerRegistrationIdentity,
  runnerRegistrationIdentityPath,
  writeRunnerRegistrationIdentity,
} from "../../src/runner/runner_registration_identity.js";
import {
  connectRunnerSocket,
  RunnerSocketEndpoint,
} from "../../src/runner/runner_socket_endpoint.js";
import { RunnerSqliteEventOutbox } from "../../src/runner/sqlite_event_outbox.js";
import {
  inspectRunnerWriterLock,
  RunnerWriterLock,
} from "../../src/runner/runner_writer_lock.js";
import { RunnerSqliteLifecycle } from "../../src/runner/sqlite_runner_lifecycle.js";
import { createTaskRunnerRuntime } from "../../src/runner/task_runner_runtime.js";
import { TaskExecutorFinalizer } from "../../src/task/task_executor_finalizer.js";
import type { Task } from "../../src/task/task_models.js";
import type { EventOutboxBatch } from "../../src/upstream/event_outbox.js";
import { EventOutboxPump } from "../../src/upstream/event_outbox_pump.js";
import { EventOutboxPumpMux } from "../../src/upstream/event_outbox_pump_mux.js";
import { collect, createSilentLogger, deferred } from "../helpers/claude_runner_test_helpers.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as
  typeof import("node:sqlite");

it("waits five minutes for the turn-boundary acknowledgement", async () => {
  const waitForAcknowledgement = vi.fn(async () => 42);
  const record = { source_seq: 1 };
  const dispatcher = dispatcherWithState({
    latestPendingRecord: record,
    outbox: { ackedSeq: 0 },
    pump: { waitForAcknowledgement },
  });
  await expect(dispatcher.waitForSessionAck()).resolves.toBe(42);
  expect(waitForAcknowledgement).toHaveBeenCalledWith(record, { timeoutMs: 300_000 });
});

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(
    async (directory) => await rm(directory, { recursive: true, force: true }),
  ));
});

describe("RunnerProcessDispatcher", () => {
  it.each([
    { closed: true, closeCommandInFlight: false },
    { closed: false, closeCommandInFlight: true },
  ])("does not send consumed-frame or checkpoint acknowledgements after close begins: %o", async (state) => {
    const send = vi.fn(async () => {});
    const dispatcher = dispatcherWithState({
      closed: false,
      closeCommandInFlight: false,
      connection: { send },
      options: { logger: { warn: vi.fn() } },
    });

    await dispatcher["acknowledgeConsumedFrame"](1);
    await dispatcher["synchronizeChildCheckpoint"](1);
    expect(send).toHaveBeenCalledTimes(2);
    send.mockClear();
    Object.assign(dispatcher, state);

    await dispatcher["acknowledgeConsumedFrame"](2);
    await dispatcher["synchronizeChildCheckpoint"](2);
    expect(send).not.toHaveBeenCalled();
  });

  it("wakes the runner pump after replay when its IPC connection is attached again", async () => {
    let available = false;
    const store = {
      ...emptyStore("runner-stream"),
      readBatch: vi.fn(async (): Promise<EventOutboxBatch | null> => available ? {
        type: "event_append_batch" as const, protocol_version: 1, stream_id: "runner-stream", first_seq: 1,
        events: [{ stream_id: "runner-stream", source_seq: 1, session_id: "session-a", event_type: "complete",
          payload: { type: "complete" }, searchable_text: "", created_at: "2026-11-17T00:00:00.000Z",
          semantic_dedupe_key: null, session_effect: null, payload_hash: "a".repeat(64) }],
      } : null),
    };
    const pump = new EventOutboxPump(store, vi.fn());
    const sent: EventOutboxBatch[] = [];
    await pump.connect(async (batch) => { sent.push(batch); });
    available = true; // A child wrote while IPC was disconnected: no doorbell.
    const replay = vi.fn(async () => {});
    const dispatcher = Object.assign(Object.create(RunnerProcessDispatcher.prototype), {
      pump, options: { logger: { error: vi.fn(), info: vi.fn() } },
      replayPendingFrames: replay, reconcileActiveLifecycleTerminal: vi.fn(async () => {}),
    });
    const connection = { onFrame: vi.fn(), onFailure: vi.fn() };
    dispatcher.attachConnection(connection, "socket");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(replay).toHaveBeenCalledOnce();
    expect(store.readBatch).toHaveBeenCalledTimes(2);
    pump.disconnect();
  });

  it.each(["replaced", "removed", "retired", "pid-cleared"] as const)(
    "stops reconnecting after its registration is %s and releases its event stream",
    async (change) => {
      const { stateDirectory, paths } = await sessionDirectoryFixture();
      const identity = await writeIdentity(paths, 1001);
      const mux = new EventOutboxPumpMux(emptyPump("fallback-stream"));
      const unregister = mux.register(emptyPump("stream-session-a"));
      let connectCalls = 0;
      const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
      const stream = new ProcessFrameStream(async () => {});
      const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
        ...reconnectLoopState(stateDirectory, paths, identity.registrationId),
        reconnectCause: new Error("initial socket failure"),
        options: {
          ...reconnectLoopOptions(logger),
          connectSocket: async () => {
            connectCalls += 1;
            if (connectCalls === 1) {
              if (change === "replaced") {
                await writeRunnerRegistrationIdentity(paths.sessionDirectory, {
                  ...identity, registrationId: "replacement-registration",
                });
              } else if (change === "removed") {
                await rm(runnerRegistrationIdentityPath(paths.sessionDirectory));
              } else if (change === "retired") {
                await writeRunnerRegistrationIdentity(paths.sessionDirectory, {
                  ...identity, retiredAt: new Date().toISOString(),
                });
              } else {
                await writeRunnerRegistrationIdentity(paths.sessionDirectory, {
                  ...identity, pid: null, startIdentity: null,
                });
              }
              throw new Error("initial socket failure");
            }
            dispatcher["closed"] = true;
            throw new Error("unexpected reconnect");
          },
        },
        activeExecution: {
          commandId: "execute-a",
          registrationId: identity.registrationId,
          stream,
          acceptsInterventions: true,
        },
        requestLifetimes: new Map(),
        releaseHostResources: vi.fn(async () => { unregister(); }),
      });

      await dispatcher["runReconnectLoop"](paths.socketPath, 0);

      expect(connectCalls).toBe(1);
      expect(dispatcher.isClosed()).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ expectedRegistrationId: identity.registrationId }),
        expect.stringContaining("Runner registration lost"),
      );
      await expect(collect(stream)).rejects.toThrow(
        "runner registration replaced or removed while the host was reconnecting",
      );
      expect(() => mux.register(emptyPump("stream-session-a")))
      .not.toThrow();
    },
  );

  it("continues reconnecting while the runner registration is still owned", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    const identity = await writeIdentity(paths, 1001);
    let connectCalls = 0;
    const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
      ...reconnectLoopState(stateDirectory, paths, identity.registrationId),
      reconnectCause: new Error("socket failure"),
      options: {
        ...reconnectLoopOptions({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }),
        connectSocket: async () => {
          connectCalls += 1;
          if (connectCalls === 2) dispatcher["closed"] = true;
          throw new Error("socket failure");
        },
      },
    });

    await dispatcher["runReconnectLoop"](paths.socketPath, 0);
    expect(connectCalls).toBe(2);
  });

  it("stops on a free writer lock without settling the active stream and rejects queued dispatches", async () => {
    const sleepStarted = deferred<void>();
    const releaseSleep = deferred<void>();
    const inspectWriterLock = vi.fn(async () => ({ kind: "free" }));
    const executeReceived = deferred<void>();
    const fixture = await connectedDispatcherFixture({
      reconnectSleep: async () => {
        sleepStarted.resolve();
        await releaseSleep.promise;
      },
      inspectWriterLock,
      onCommand: async (endpoint, frame) => {
        if (frame.kind === "execute") executeReceived.resolve();
        await acknowledgeCommand(endpoint, frame.commandId);
      },
    });

    try {
      const stream = fixture.dispatcher.executeFrames(turnInput("leave execution open"));
      const streamOutcome = observePromise(collect(stream), 300);
      await executeReceived.promise;
      await vi.waitFor(() => expect(fixture.dispatcher.hasActiveExecution()).toBe(true));

      fixture.endpoint.currentConnection!.close();
      await sleepStarted.promise;
      const inFlightDispatch = fixture.dispatcher.dispatch(
        invokeCommandFrame("activity-during-reconnect", "codexDetachedCommandActivity", []),
      );
      const inFlightOutcome = observePromise(inFlightDispatch, 300);
      releaseSleep.resolve();

      await vi.waitFor(() => expect(hasLostRunner(fixture.dispatcher)).toBe(true), {
        timeout: 500,
      });
      expect(fixture.connectSocket).toHaveBeenCalledOnce();
      expect(inspectWriterLock).toHaveBeenCalledOnce();
      expect(fixture.dispatcher.isClosed()).toBe(false);
      expect(fixture.dispatcher.hasActiveExecution()).toBe(true);
      expect((await streamOutcome).status).toBe("pending");
      const inFlightResult = await inFlightOutcome;
      expectRunnerUnavailable(inFlightResult);

      const laterOutcome = await observePromise(fixture.dispatcher.dispatch(
        invokeCommandFrame("activity-after-reconnect", "codexDetachedCommandActivity", []),
      ), 300);
      expectRunnerUnavailable(laterOutcome);
    } finally {
      releaseSleep.resolve();
      await fixture.dispatcher.detachHost().catch(() => undefined);
      await fixture.endpoint.close();
    }
  });

  it.each(["held", "unavailable", "throw"] as const)(
    "continues reconnecting when writer lock inspection is %s",
    async (inspection) => {
      const inspectWriterLock = vi.fn(async () => {
        if (inspection === "throw") throw new Error("lock inspection failed");
        return inspection === "held"
          ? { kind: "held", owner: { pid: 2002, startIdentity: "start-2002" } }
          : { kind: "unavailable" };
      });
      const fixture = await connectedDispatcherFixture({
        reconnectSleep: async () => undefined,
        inspectWriterLock,
      });

      try {
        fixture.endpoint.currentConnection!.close();
        await vi.waitFor(() => expect(fixture.connectSocket).toHaveBeenCalledTimes(2), {
          timeout: 1_000,
        });
        expect(inspectWriterLock).toHaveBeenCalledOnce();
        expect(hasLostRunner(fixture.dispatcher)).toBe(false);
      } finally {
        await fixture.dispatcher.detachHost().catch(() => undefined);
        await fixture.endpoint.close();
      }
    },
  );

  it("lets terminal retirement finish when its activity query dispatches during a lost-runner reconnect", async () => {
    const firstSleepStarted = deferred<void>();
    const releaseFirstSleep = deferred<void>();
    const releaseLaterSleep = deferred<void>();
    let sleepCount = 0;
    const inspectWriterLock = vi.fn(async () => ({ kind: "free" }));
    const retireTerminalRegistration = vi.fn(async () => undefined);
    const fixture = await connectedDispatcherFixture({
      reconnectSleep: async () => {
        sleepCount += 1;
        if (sleepCount === 1) {
          firstSleepStarted.resolve();
          await releaseFirstSleep.promise;
        } else {
          await releaseLaterSleep.promise;
        }
      },
      inspectWriterLock,
      retireTerminalRegistration,
      connectSocketAttempt: async (attempt, socketPath, options) => {
        if (attempt === 1) return await connectRunnerSocket(socketPath, options);
        throw new Error("ECONNREFUSED");
      },
    });
    const engine = new RunnerProcessEngineProxy(
      "codex",
      "/workspace/a",
      fixture.dispatcher,
    );
    const activityStarted = deferred<void>();
    let activityError: unknown;

    try {
      fixture.endpoint.currentConnection!.close();
      await firstSleepStarted.promise;
      const retirement = fixture.dispatcher.retireTerminalRegistration(async () => {
        const query = engine.codexDetachedCommandActivity();
        activityStarted.resolve();
        try {
          await query;
        } catch (error) {
          activityError = error;
        }
      });
      await activityStarted.promise;
      releaseFirstSleep.resolve();

      const retirementOutcome = await observePromise(retirement, 500);
      expect(retirementOutcome.status).toBe("resolved");
      expect(activityError).toMatchObject({
        message: "Runner process is unavailable: session-a",
      });
      expect(fixture.connectSocket).toHaveBeenCalledOnce();
      expect(inspectWriterLock).toHaveBeenCalledOnce();
      expect(retireTerminalRegistration).toHaveBeenCalledOnce();
      expect(fixture.dispatcher.isClosed()).toBe(true);
    } finally {
      releaseFirstSleep.resolve();
      releaseLaterSleep.resolve();
      await fixture.dispatcher.detachHost().catch(() => undefined);
      await fixture.endpoint.close();
    }
  });

  it("classifies only the exact closed-engine failure from Claude", () => {
    const exact = {
      code: "execution_failed",
      message: "ClaudeEngineAdapter.execute called after close()",
    };

    expect(isClosedClaudeEngineFailure("claude", exact)).toBe(true);
    expect(isClosedClaudeEngineFailure("codex", exact)).toBe(false);
    expect(isClosedClaudeEngineFailure("claude", {
      ...exact,
      code: "close_failed",
    })).toBe(false);
    expect(isClosedClaudeEngineFailure("claude", {
      ...exact,
      message: `${exact.message} while preparing`,
    })).toBe(false);
    expect(isClosedClaudeEngineFailure("claude", {
      ...exact,
      message: `wrapped: ${exact.message}`,
    })).toBe(false);
  });

  it("continues settling close host-calls after closing admission", async () => {
    const fixture = await spawnedInitializationFixture();
    let allowCloseAck!: () => void;
    let closeCommandSeen!: () => void;
    const closeAck = new Promise<void>((resolve) => { allowCloseAck = resolve; });
    const closeSeen = new Promise<void>((resolve) => { closeCommandSeen = resolve; });
    const terminate = vi.fn(async () => undefined);
    const hostCall = vi.fn(async () => ({ released: true }));
    const responseSent = vi.fn(async (_frame: unknown) => { allowCloseAck(); });
    const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
      ready: Promise.resolve(),
      spawnedProcess: fixture.spawned,
      spawnInput: spawnInput(fixture.stateDirectory),
      closed: false,
      inFlightFrameHandlers: new Set<Promise<void>>(),
      inFlightClaudeRuntimeObservations: new Set<Promise<void>>(),
      requestLifetimes: new Map(),
      recentHostResponses: new Map(),
      dispatch: async (frame: { commandId: string }) => {
        closeCommandSeen();
        await closeAck;
        return runnerCommandResultFrame(frame.commandId, { status: "ok" });
      },
      releaseHostResources: vi.fn(async () => undefined),
      options: {
        logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
        spawner: { terminate },
        handleHostCall: hostCall,
      },
      hostCallIdempotency: passthroughIdempotency(),
      connection: { send: responseSent, close: vi.fn() },
    });

    const closing = dispatcher.close();
    await closeSeen;
    await dispatcher["trackFrameHandler"](
      hostCallFrame("release-during-close", "claude_accounts", "release"));
    const settledBeforeFallback = await Promise.race([
      closing.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 200)),
    ]);
    allowCloseAck();
    await closing;

    expect(settledBeforeFallback).toBe(true);
    expect(hostCall).toHaveBeenCalledOnce();
    expect(responseSent).toHaveBeenCalledWith(expect.objectContaining({
      kind: "response",
      correlationId: "release-during-close",
    }));
    expect(terminate).toHaveBeenCalledWith(fixture.spawned.paths, {
      registrationId: fixture.spawned.registrationId,
      pid: fixture.spawned.pid,
      startIdentity: "start-7101",
    });
    await dispatcher["trackFrameHandler"](
      hostCallFrame("after-close", "claude_accounts", "release"));
    expect(hostCall).toHaveBeenCalledOnce();
  });

  it("forwards terminal registration retirement with the spawned generation", async () => {
    const retireTerminalRegistration = vi.fn(async () => {});
    const spawned = {
      registrationId: "registration-a",
      paths: { sessionDirectory: "/state/session-a" },
    };
    const dispatcher = closableDispatcher({
      ready: Promise.resolve(),
      spawnedProcess: spawned,
      spawner: { retireTerminalRegistration },
    });

    await dispatcher.retireTerminalRegistration();

    expect(retireTerminalRegistration).toHaveBeenCalledWith(
      spawned.paths,
      "registration-a",
    );
  });

  it("does not settle the previous execution when the active execution turns over during the lifecycle read", async () => {
    let resolveLifecycle: (value: unknown) => void = () => {};
    const lifecycleRead = new Promise<unknown>((resolve) => {
      resolveLifecycle = resolve;
    });
    const previousStream = new ProcessFrameStream(async () => {});
    const currentStream = new ProcessFrameStream(async () => {});
    const previous = {
      commandId: "command-a",
      registrationId: undefined,
      stream: previousStream,
      acceptsInterventions: true,
    };
    const current = {
      commandId: "command-b",
      registrationId: undefined,
      stream: currentStream,
      acceptsInterventions: true,
    };
    const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
      outbox: { readLifecycle: async () => await lifecycleRead },
      spawnInput: { backend: "claude" },
      spawnedProcess: undefined,
      activeExecution: previous,
      requestLifetimes: new Map(),
    });

    const reconciliation = (dispatcher as unknown as {
      reconcileActiveLifecycleTerminal: () => Promise<boolean>;
    }).reconcileActiveLifecycleTerminal();
    (dispatcher as unknown as { activeExecution: unknown }).activeExecution = current;
    resolveLifecycle({
      session_id: "session-a",
      runner_pid: 1001,
      execution_command_id: "command-a",
      execution_state: "completed",
      progress_seq: 2,
      progress_at: "2026-09-02T04:52:10.000Z",
      liveness_at: "2026-09-02T04:52:10.000Z",
      in_flight_tools: [],
      terminal_error: null,
    });

    await expect(reconciliation).resolves.toBe(false);
    expect(previousStream.isSettled()).toBe(false);
    expect(currentStream.isSettled()).toBe(false);
    expect(dispatcher.activeExecutionCommandId()).toBe("command-b");
  });

  it("completes close when restricted preparation fails before any spawn", async () => {
    const terminate = vi.fn(async () => {});
    const failure = new IsolationPreparationPolicyError("policy unavailable");
    const dispatcher = closableDispatcher({
      ready: Promise.reject(failure),
      spawnedProcess: undefined,
      spawner: { terminate },
    });

    await expect(dispatcher.close()).resolves.toBeUndefined();

    expect(dispatcher.isClosed()).toBe(true);
    expect(terminate).not.toHaveBeenCalled();
  });

  it("completes terminal retirement when restricted preparation failed before any spawn", async () => {
    const retireTerminalRegistration = vi.fn(async () => {});
    const beforeRegistrationRetired = vi.fn(async () => {});
    const failure = new IsolationPreparationPolicyError("policy unavailable");
    const dispatcher = closableDispatcher({
      ready: Promise.reject(failure),
      spawnedProcess: undefined,
      spawner: { retireTerminalRegistration },
    });

    await expect(
      dispatcher.retireTerminalRegistration(beforeRegistrationRetired),
    ).resolves.toBeUndefined();

    expect(dispatcher.isClosed()).toBe(true);
    expect(beforeRegistrationRetired).not.toHaveBeenCalled();
    expect(retireTerminalRegistration).not.toHaveBeenCalled();
  });

  it("propagates a pre-spawn failure once a child was spawned, without terminating it", async () => {
    const terminate = vi.fn(async () => {});
    const failure = new IsolationPreparationPolicyError("policy unavailable");
    const spawned = {
      registrationId: "registration-a",
      paths: { sessionDirectory: "/state/session-a" },
    };
    const dispatcher = closableDispatcher({
      ready: Promise.reject(failure),
      spawnedProcess: spawned,
      spawner: { terminate },
    });

    await expect(dispatcher.close()).rejects.toBe(failure);
    await expect(dispatcher.retireTerminalRegistration()).rejects.toBe(failure);

    expect(terminate).not.toHaveBeenCalled();
  });

  it("reports a failed initialization synchronously so a retained runner can be dropped", async () => {
    const failure = new Error("spawn input failed");
    const dispatcher = createDispatcher({
      spawn: Promise.reject(failure),
      runnerProcess: null,
    });

    await expect(dispatcher["ready"]).rejects.toBe(failure);

    expect(dispatcher.initializationFailed()).toBe(true);
  });

  it("does not emit an unhandled rejection when a failed initialization is detached unawaited", async () => {
    const failure = new RunnerNotAliveError("session-a");
    const stateDirectory = await temporaryDirectory();
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);
    try {
      const dispatcher = createDispatcher({
        spawn: spawnInput(stateDirectory),
        runnerProcess: Promise.reject(failure),
      });

      // The offline replay retention decision finishes before anything awaits
      // `ready`, so the host is detached while initialization is still settling.
      await dispatcher.detachHost();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(unhandledRejections).toEqual([]);
      expect(dispatcher.initializationFailed()).toBe(true);
      await expect(dispatcher.dispatch(
        invokeCommandFrame("invoke:test", "capability-a", []),
      )).rejects.toBe(failure);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  it.each(["spawn", "outbox open", "IPC connect"])(
    "sends close and terminates the runner when closing during %s",
    async (phase) => {
      const { stateDirectory, paths, spawned } = await spawnedInitializationFixture();
      await seedOutbox(paths.databasePath, "2026-09-02T04:52:10.000Z");
      const closeReceived = vi.fn();
      const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
        if (frame.kind === "close") closeReceived();
        await acknowledgeCommand(endpoint, frame.commandId);
      });
      let resume!: () => void;
      const gate = new Promise<void>((resolve) => { resume = resolve; });
      let signalBlocked!: () => void;
      const blocked = new Promise<void>((resolve) => { signalBlocked = resolve; });
      const pause = async (step: string) => {
        if (phase !== step) return;
        signalBlocked();
        await gate;
      };
      const terminate = vi.fn(async () => {
        expect(closeReceived).toHaveBeenCalledOnce();
        return "registration_invalidated" as const;
      });
      const dispatcher = createDispatcher({
        spawn: spawnInput(stateDirectory),
        runnerProcess: pause("spawn").then(() => spawned),
        openParentOutbox: async (...args) => {
          await pause("outbox open");
          return await RunnerParentOutbox.open(...args);
        },
        connectSocket: async (...args) => {
          await pause("IPC connect");
          return await connectRunnerSocket(...args);
        },
        spawner: { terminate },
      });
      try {
        await blocked;
        const closing = dispatcher.close();
        resume();
        await expect(closing).resolves.toBeUndefined();
        expect(terminate).toHaveBeenCalledExactlyOnceWith(paths, {
          registrationId: spawned.registrationId,
          pid: spawned.pid,
          startIdentity: "start-7101",
        });
      } finally {
        resume();
        await endpoint.close();
      }
    },
  );

  it("refuses the replacement registration during initial parent outbox open", async () => {
    const { stateDirectory, paths, spawned } = await spawnedInitializationFixture();
    await seedOutbox(paths.databasePath);
    const connectSocket = vi.fn();
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: { ...spawned, adopted: true },
      openParentOutbox: async (...args) => {
        await writeIdentity(paths, spawned.pid + 1);
        return await RunnerParentOutbox.open(...args);
      },
      connectSocket,
    });
    try {
      await expect(dispatcher["ready"]).rejects.toMatchObject({
        code: RUNNER_PARENT_STORAGE_IDENTITY_MISMATCH,
      });
      expect(connectSocket).not.toHaveBeenCalled();
    } finally {
      await dispatcher.detachHost();
    }
  });

  it("replays an accepted execute after another session times out on the shared worker", async () => {
    const { stateDirectory, paths, spawned } = await spawnedInitializationFixture();
    await seedOutbox(paths.databasePath, "2026-09-02T04:52:10.000Z");
    const otherPaths = runnerProcessPaths(stateDirectory, "session-b");
    await mkdir(otherPaths.sessionDirectory, { recursive: true });
    await seedOutbox(otherPaths.databasePath);
    const otherIdentity = pendingRunnerRegistrationIdentity("session-b", "sha-a");
    await writeRunnerRegistrationIdentity(otherPaths.sessionDirectory, otherIdentity);
    const other = await RunnerParentOutbox.open(otherPaths.databasePath, "session-b", {
      sharedWorker: true,
      expectedRegistrationId: otherIdentity.registrationId,
    });
    const execute = vi.fn<(commandId: string) => void>();
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, socket) => {
      if (frame.kind === "execute") execute(frame.commandId);
      await acknowledgeCommand(socket, frame.commandId);
    });
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: { ...spawned, adopted: true },
    });
    try {
      await dispatcher["ready"];
      const outbox = dispatcher["outbox"];
      const workerOf = (box: RunnerParentOutbox) => (box["client"] as unknown as { worker: Worker }).worker;
      const worker = workerOf(outbox);
      expect(workerOf(other)).toBe(worker);
      const replayInFlight = deferred<void>();
      const replaySucceeded = deferred<void>();
      const read = outbox.readPendingIpcFrames.bind(outbox);
      const replay = vi.spyOn(outbox, "readPendingIpcFrames").mockImplementation(async () => {
        const frames = await read();
        replaySucceeded.resolve();
        return frames;
      });
      const post = worker.postMessage.bind(worker);
      const stalled = vi.spyOn(worker, "postMessage").mockImplementation((message) => {
        if (message.operation === "readBatch") return;
        if (message.operation === "readPendingIpcFrames") {
          replayInFlight.resolve();
          return;
        }
        post(message);
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const timeout = other.readBatch().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(1);
      const frames = collect(dispatcher.executeFrames(turnInput("hello")));
      void frames.catch(() => {});
      try {
        await replayInFlight.promise;
        expect(execute).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(29_999);
        expect(await timeout).toBeInstanceOf(RunnerParentSharedWorkerLostError);
      } finally {
        vi.useRealTimers();
        stalled.mockRestore();
      }
      await Promise.race([replaySucceeded.promise, frames]);
      expect(replay).toHaveBeenCalledTimes(2);
      const commandId = execute.mock.calls[0]![0];
      expect(dispatcher["activeExecution"]?.commandId).toBe(commandId);
      await endpoint.currentConnection!.send(executionEndedControlFrame(commandId));
      await expect(frames).resolves.toEqual([]);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      await dispatcher.detachHost();
      await other.close();
      await endpoint.close();
    }
  });

  it("keeps an accepted execute active when reconnect loses its lifecycle read", async () => {
    const execute = vi.fn<(commandId: string) => void>();
    const { dispatcher, endpoint, connectSocket } = await connectedDispatcherFixture({
      reconnectSleep: async () => {},
      inspectWriterLock: inspectHeldWriterLock,
      onCommand: async (socket, frame) => {
        if (frame.kind === "execute") execute(frame.commandId);
        await acknowledgeCommand(socket, frame.commandId);
      },
    });
    try {
      const outbox = dispatcher["outbox"];
      const replayed = deferred<void>();
      const readPending = outbox.readPendingIpcFrames.bind(outbox);
      vi.spyOn(outbox, "readPendingIpcFrames").mockImplementationOnce(async () => {
        const frames = await readPending();
        replayed.resolve();
        return frames;
      });
      const frames = collect(dispatcher.executeFrames(turnInput("hello")));
      void frames.catch(() => {});
      await Promise.race([replayed.promise, frames]);
      expect(execute).toHaveBeenCalledTimes(1);

      const lifecycleInFlight = deferred<void>();
      const lifecycleRecovered = deferred<void>();
      const readLifecycle = outbox.readLifecycle.bind(outbox);
      const lifecycle = vi.spyOn(outbox, "readLifecycle").mockImplementation(async () => {
        const result = await readLifecycle();
        lifecycleRecovered.resolve();
        return result;
      });
      const worker = (outbox["client"] as unknown as { worker: Worker }).worker;
      const post = worker.postMessage.bind(worker);
      const stalled = vi.spyOn(worker, "postMessage").mockImplementation((message) => {
        if (message.operation === "readLifecycle") {
          lifecycleInFlight.resolve();
          return;
        }
        post(message);
      });
      try {
        endpoint.currentConnection!.close();
        await Promise.race([lifecycleInFlight.promise, frames]);
        expect(connectSocket).toHaveBeenCalledTimes(2);
        await worker.terminate();
      } finally {
        stalled.mockRestore();
      }

      await Promise.race([lifecycleRecovered.promise, frames]);
      expect(lifecycle).toHaveBeenCalledTimes(2);
      const commandId = execute.mock.calls[0]![0];
      expect(dispatcher["activeExecution"]?.commandId).toBe(commandId);
      await endpoint.currentConnection!.send(executionEndedControlFrame(commandId));
      await expect(frames).resolves.toEqual([]);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      await dispatcher.detachHost();
      await endpoint.close();
    }
  });

  it("closes a real shared parent outbox that finishes opening after detach", async () => {
    const { stateDirectory, paths, spawned } = await spawnedInitializationFixture();
    await seedOutbox(paths.databasePath, "2026-09-02T04:52:10.000Z");
    let resumeOpen!: () => void;
    const openGate = new Promise<void>((resolve) => { resumeOpen = resolve; });
    let signalOpen!: (outbox: RunnerParentOutbox) => void;
    const opening = new Promise<RunnerParentOutbox>((resolve) => { signalOpen = resolve; });
    const connectSocket = vi.fn(async () => { throw new Error("unexpected socket connection"); });
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawned,
      openParentOutbox: async (...args) => {
        expect(args[2]?.sharedWorker).toBe(true);
        const outbox = await RunnerParentOutbox.open(...args);
        signalOpen(outbox);
        await openGate;
        return outbox;
      },
      connectSocket,
    });
    const outbox = await opening;
    await dispatcher.detachHost();
    resumeOpen();
    await dispatcher["ready"];
    await expect(outbox.readBatch()).rejects.toThrow(/closed/);
    expect(connectSocket).not.toHaveBeenCalled();
  });

  it("rejects a running recovery when its exact registration is retired", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    await seedOutbox(paths.databasePath, "2026-09-02T04:52:10.000Z");
    beginOldExecution(paths.databasePath, "2026-09-02T04:52:10.000Z");
    const endpoint = await listenCommandEndpoint(paths.socketPath, async () => undefined);
    const retireTerminalRegistration = vi.fn(async () => {});
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawnedProcessForTest(paths),
      spawner: { retireTerminalRegistration },
    });

    const recovery = collect(dispatcher.recoverFrames("execute-old"));
    // Attach the rejection expectation before retirement so the worker-backed
    // close path cannot surface the stream failure as an unhandled rejection.
    const recoveryFailure = expect(recovery).rejects.toThrow(
      "runner registration retired before terminal frame replay",
    );
    await vi.waitFor(() => expect(dispatcher.hasActiveExecution()).toBe(true));
    await dispatcher.retireTerminalRegistration();

    await recoveryFailure;
    expect(dispatcher.activeExecutionCommandId()).toBeUndefined();
    expect(dispatcher.isClosed()).toBe(true);
    expect(retireTerminalRegistration).toHaveBeenCalledWith(
      paths,
      expect.any(String),
    );
    await endpoint.close();
  });

  it("released event stream registration은 뒤늦은 pump 등록도 남기지 않는다", async () => {
    // An adoption can be rejected before the pump has started registering, so
    // releasing the registration finds nothing to release and the registration
    // lands afterwards -- owned by a dispatcher nobody holds. The next turn
    // then cannot register the session's stream at all and answers nothing
    // ("Durable event stream already registered", 260822 lab F9 next turn).
    //
    // The dispatcher is built without its spawn path on purpose: the contract
    // under test is two lines of pump bookkeeping, and starting a real child
    // would only add an unrelated failure mode to a test about them.
    const registerPump = vi.fn(() => vi.fn());
    const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
      options: { pumpMux: { register: registerPump } },
      eventStreamReleased: false,
      pump: undefined,
      pumpInitialization: undefined,
      unregisterPump: undefined,
    });

    await dispatcher.releaseEventStreamRegistration();
    await dispatcher["ensurePump"]();

    expect(registerPump).not.toHaveBeenCalled();
  });

  it("[A2] sends the host response before continuation and logs continuation failure", async () => {
    const order: string[] = [];
    const sent: unknown[] = [];
    const warn = vi.fn();
    const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
      options: {
        logger: { warn },
        handleHostCall: async (
          _call: unknown,
          registerPostResponse: (continuation: () => Promise<void>) => void,
        ) => {
          order.push("publish");
          registerPostResponse(async () => {
            order.push("continuation");
            throw new Error("follow-up failed");
          });
          return { published: true };
        },
      },
      recentHostResponses: new Map(),
      hostCallIdempotency: passthroughIdempotency(),
      sendBestEffort: async (frame: unknown) => {
        order.push("response");
        sent.push(frame);
      },
    });

    const continuation: (() => Promise<void>) | undefined =
      await dispatcher["handleHostRequest"](
        hostCallFrame("host:a2", "detached_event", "publish", [
          "session-a",
          { type: "text", text: "done", timestamp: 1 },
        ]));
    await continuation?.();

    expect(order).toEqual(["publish", "response", "continuation"]);
    expect(sent).toEqual([
      expect.objectContaining({
        kind: "response",
        result: expect.objectContaining({ status: "ok" }),
      }),
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ correlationId: "host:a2" }),
      "Runner host post-response continuation failed; durable delivery remains pending",
    );
  });

  it("[A2] removes the current host handler before a continuation closes its stream owner", async () => {
    const mux = nodeStreamMux();
    const firstPump = emptyPump("runner-stream");
    const unregisterFirst = vi.fn(mux.register(firstPump));
    const responses: string[] = [];
    const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
      closed: false,
      eventStreamReleased: false,
      finishActiveRunnerObservation: undefined,
      inFlightFrameHandlers: new Set<Promise<void>>(),
      inFlightClaudeRuntimeObservations: new Set<Promise<void>>(),
      recentHostResponses: new Map(),
      requestLifetimes: new Map(),
      pump: firstPump,
      pumpInitialization: undefined,
      unregisterPump: unregisterFirst,
      outbox: { close: vi.fn() },
      options: {
        offlineExisting: true,
        logger: { info: vi.fn(), warn: vi.fn() },
        handleHostCall: async (
          _call: unknown,
          registerPostResponse: (continuation: () => Promise<void>) => void,
        ) => {
          registerPostResponse(async () => await dispatcher.close());
          return { published: true };
        },
      },
      hostCallIdempotency: passthroughIdempotency(),
      connection: {
        send: recordCorrelationIds(responses),
        close: vi.fn(),
      },
    });

    const handling = dispatcher["trackFrameHandler"](
      hostCallFrame("host:self-close", "detached_event", "publish", [
        "session-a",
        { type: "text", text: "done", timestamp: 1 },
      ]));
    const settled = await Promise.race([
      handling.then(() => true),
      new Promise<false>((resolve) => setImmediate(() => resolve(false))),
    ]);

    expect(responses).toEqual(["host:self-close"]);
    expect(settled).toBe(true);
    expect(unregisterFirst).toHaveBeenCalledTimes(1);
    expect(() => mux.register(emptyPump("runner-stream")))
      .not.toThrow();
  });

  it("logs host resource release when spawn input is unavailable", async () => {
    const info = vi.fn();
    const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
      instanceId: "dispatcher-without-spawn",
      spawnInput: undefined,
      socketPath: undefined,
      options: { logger: { info } },
      connection: undefined,
      pumpInitialization: undefined,
      finishActiveRunnerObservation: undefined,
      unregisterPump: undefined,
      outbox: undefined,
      stoppedRunnerWriter: undefined,
      stoppedRunnerWriterLock: undefined,
      inFlightFrameHandlers: new Set<Promise<void>>(),
    });
    const releaser = dispatcher as unknown as {
      releaseHostResources(reason: "close"): Promise<void>;
    };

    await expect(releaser.releaseHostResources("close")).resolves.toBeUndefined();

    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith({
      dispatcherId: "dispatcher-without-spawn",
      sessionId: undefined,
      socketPath: undefined,
      reason: "close",
      hadConnection: false,
    }, "Runner host IPC connection released");
  });

  it("waits for an exact Claude runtime observation before detached follow-up admission", async () => {
    const fixture = await spawnedInitializationFixture();
    let releaseObservation!: () => void;
    const observationGate = new Promise<void>((resolve) => {
      releaseObservation = resolve;
    });
    const mutations: string[] = [];
    const receipts: string[] = [];
    const responses: string[] = [];
    const admissions: string[] = [];
    const trackedObservations = new Set<Promise<void>>();
    const dispatcher: RunnerProcessDispatcher = dispatcherWithState({
      ready: Promise.resolve(),
      spawnedProcess: fixture.spawned,
      spawnInput: spawnInput(fixture.stateDirectory),
      closed: false,
      inFlightFrameHandlers: new Set<Promise<void>>(),
      inFlightClaudeRuntimeObservations: trackedObservations,
      recentHostResponses: new Map(),
      options: {
        logger: { warn: vi.fn() },
        handleHostCall: async (
          call: { correlationId: string; service: string; operation: string },
          registerPostResponse: (continuation: () => Promise<void>) => void,
        ) => {
          if (call.service === "claude_runtime" && call.operation === "observe") {
            mutations.push(call.correlationId);
            await observationGate;
            return { observed: true };
          }
          registerPostResponse(async () => {
            const identity = await dispatcher.prepareExecutionIdentity("execution-E2");
            admissions.push(identity.executionCommandId);
          });
          return { published: true };
        },
      },
      hostCallIdempotency: {
        execute: async (
          call: { correlationId: string },
          apply: (idempotencyKey: string) => Promise<unknown>,
        ) => {
          const data = await apply(call.correlationId);
          receipts.push(call.correlationId);
          return { data, replayed: false };
        },
      },
      connection: { send: recordCorrelationIds(responses) },
    });

    const observing = dispatcher["trackFrameHandler"](
      hostCallFrame("host:observe", "claude_runtime", "observe", [
        { type: "task_progress", task_id: "task-E1" },
      ]));
    await vi.waitFor(() => expect(mutations).toEqual(["host:observe"]));
    expect(trackedObservations.size).toBe(1);
    const detached = dispatcher["trackFrameHandler"](
      hostCallFrame("host:detached", "detached_event", "publish", [
        "session-a",
        { type: "task_notification", task_id: "task-E1" },
      ]));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(admissions).toEqual([]);
    expect(responses).not.toContain("host:observe");

    releaseObservation();
    await Promise.all([observing, detached]);

    expect(trackedObservations.size).toBe(0);
    expect(admissions).toEqual(["execution-E2"]);
    expect(mutations).toEqual(["host:observe"]);
    expect(receipts.filter((value) => value === "host:observe")).toHaveLength(1);
    expect(responses.filter((value) => value === "host:observe")).toHaveLength(1);
  });

  it("holds the offline writer lock while an in-flight open finishes during detach", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    await seedOutbox(paths.databasePath);
    const release = vi.spyOn(RunnerWriterLock.prototype, "release");
    const opening = deferred<void>();
    const finishOpen = deferred<void>();
    const open = RunnerSqliteEventOutbox.open.bind(RunnerSqliteEventOutbox);
    const spy = vi.spyOn(RunnerSqliteEventOutbox, "open").mockImplementationOnce(async (...args) => {
      opening.resolve();
      await finishOpen.promise;
      return await open(...args);
    });
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: null,
      offlineExisting: true,
    });
    try {
      await opening.promise;
      const detaching = dispatcher.detachHost();
      try {
        await expect(inspectRunnerWriterLock(paths.lockPath)).resolves.toMatchObject({ kind: "held" });
        expect(release).not.toHaveBeenCalled();
      } finally {
        finishOpen.resolve();
        await detaching;
      }
      await expect(inspectRunnerWriterLock(paths.lockPath)).resolves.toMatchObject({ kind: "free" });
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      release.mockRestore();
      spy.mockRestore();
    }
  });

  it("releases an offline writer lock even when an earlier cleanup step throws", async () => {
    const { paths, dispatcher } = await offlineDispatcherFixture();
    (dispatcher as unknown as { finishActiveRunnerObservation: () => void })
      .finishActiveRunnerObservation = () => { throw new Error("observer close boom"); };

    await expect(dispatcher.close()).rejects.toThrow("runner host resource cleanup failed");

    await expect(access(paths.lockPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("gives an offline writer lock back when an unadopted recovery is released", async () => {
    const { paths, dispatcher } = await offlineDispatcherFixture();

    await expect(inspectRunnerWriterLock(paths.lockPath)).resolves.toMatchObject({
      kind: "held",
      owner: { pid: process.pid },
    });

    await dispatcher.releaseUnadoptedRecovery();

    // The session must be able to take its writer lock again right away; while
    // it stayed owned by this process, the next spawn treated soul-server as
    // the previous runner and sent it SIGTERM (card #1265).
    const reacquired = await RunnerWriterLock.acquire(paths.lockPath);
    await reacquired.release();
    await expect(inspectRunnerWriterLock(paths.lockPath)).resolves.toMatchObject({
      kind: "free",
    });
  });

  it("waits for in-flight frame handlers before closing runner-host.sqlite", async () => {
    const { dispatcher } = await offlineDispatcherFixture();
    let releaseFrame!: () => void;
    const inFlightFrame = new Promise<void>((resolve) => { releaseFrame = resolve; });
    (dispatcher as unknown as { inFlightFrameHandlers: Set<Promise<void>> })
      .inFlightFrameHandlers = new Set([inFlightFrame]);
    let closed = false;

    const closing = dispatcher.close().then(() => { closed = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);

    releaseFrame();
    await closing;
    expect(closed).toBe(true);
  });

  it.each(["outbox", "socket"] as const)(
    "identity-fenced rollback removes a spawned child after %s parent initialization failure",
    async (failurePoint) => {
      const fixture = await spawnedInitializationFixture();
      const terminate = vi.fn(async () => "registration_invalidated" as const);
      const close = vi.fn();
      const dispatcher = createDispatcher({
        spawn: spawnInput(fixture.stateDirectory),
        runnerProcess: fixture.spawned,
        spawner: { terminate },
        openParentOutbox: failurePoint === "outbox"
          ? async () => { throw new Error("outbox open failed"); }
          : async () => ({ close } as never),
        connectSocket: async () => { throw new Error("socket connect failed"); },
      });

      await expect(dispatcher.prepareExecutionIdentity()).rejects.toThrow(
        failurePoint === "outbox" ? "outbox open failed" : "socket connect failed",
      );
      expect(terminate).toHaveBeenCalledWith(fixture.paths, {
        pid: 7101,
        startIdentity: "start-7101",
      });
      if (failurePoint === "socket") expect(close).toHaveBeenCalledOnce();
    },
  );

  it("hands an unkillable spawned child to durable orphaned_spawn recovery", async () => {
    const fixture = await spawnedInitializationFixture();
    const dispatcher = createDispatcher({
      spawn: spawnInput(fixture.stateDirectory),
      runnerProcess: fixture.spawned,
      spawner: {
        terminate: async () => { throw new Error("child remained alive"); },
      },
      openParentOutbox: async () => { throw new Error("outbox open failed"); },
      connectSocket: async () => { throw new Error("must not connect"); },
    });

    const error = await dispatcher.prepareExecutionIdentity().then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(RunnerOrphanedSpawnError);
    expect(error).toMatchObject({
      proof: {
        registrationId: expect.any(String),
        pid: 7101,
        startIdentity: "start-7101",
        executionCommandId: expect.stringMatching(/^command:/),
      },
    });
  });

  it("does not accept execute when another pump owns the bootstrap stream", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    const { writer, bootstrap } = await openBootstrappedWriter(
      paths.databasePath,
      "2026-08-17T00:00:00.000Z",
    );
    const execute = vi.fn();
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      if (frame.kind === "execute") execute();
      await acknowledgeAndEndExecution(endpoint, frame);
    });
    const mux = nodeStreamMux();
    const unregisterExistingPump = mux.register(emptyPump(bootstrap.stream_id));
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawnedProcessForTest(paths),
      pumpMux: mux,
    });

    try {
      await dispatcher.prepareExecutionIdentity("owner-test");
      await expect(collect(dispatcher.executeFrames(turnInput("hello")))).rejects.toThrow(
        `Durable event stream already registered: ${bootstrap.stream_id}`,
      );
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await dispatcher.close();
      unregisterExistingPump();
      writer.close();
      await endpoint.close();
    }
  });

  it("waits for delayed bootstrap preparation before accepting execute", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    const { writer } = await openBootstrappedWriter(paths.databasePath, "2026-08-17T00:00:00.000Z");
    let resolveBootstrapReadStarted!: () => void;
    const bootstrapReadStarted = new Promise<void>((resolve) => {
      resolveBootstrapReadStarted = resolve;
    });
    let releaseBootstrapRead!: () => void;
    const bootstrapReadGate = new Promise<void>((resolve) => {
      releaseBootstrapRead = resolve;
    });
    const execute = vi.fn();
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      if (frame.kind === "execute") execute();
      await acknowledgeAndEndExecution(endpoint, frame);
    });
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawnedProcessForTest(paths),
      openParentOutbox: async (databasePath, sessionId, options) => {
        const outbox = await RunnerParentOutbox.open(databasePath, sessionId, options);
        const readBootstrap = outbox.readBootstrap.bind(outbox);
        vi.spyOn(outbox, "readBootstrap").mockImplementation(async () => {
          resolveBootstrapReadStarted();
          await bootstrapReadGate;
          return await readBootstrap();
        });
        return outbox;
      },
    });
    await dispatcher.prepareExecutionIdentity("owner-test");
    const stream = dispatcher.executeFrames(turnInput("hello"));
    const streamResult = collect(stream);

    try {
      await bootstrapReadStarted;
      expect(execute).not.toHaveBeenCalled();
      releaseBootstrapRead();
      await expect(streamResult).resolves.toEqual([]);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      releaseBootstrapRead();
      await streamResult.catch(() => undefined);
      await dispatcher.close();
      writer.close();
      await endpoint.close();
    }
  });

  it("executes the first turn without a bootstrap and registers it after bootstrap appears", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    const writer = await RunnerSqliteEventOutbox.create(paths.databasePath);
    const execute = vi.fn();
    let createdBootstrap: { stream_id: string } | undefined;
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      await acknowledgeCommand(endpoint, frame.commandId);
      if (frame.kind !== "execute") return;
      execute();
      createdBootstrap = await writer.initializeBootstrap(
        bootstrapInput("2026-08-17T00:00:00.000Z"),
      );
      await endpoint.currentConnection!.send(outboxAvailableControlFrame(1));
      await endpoint.currentConnection!.send(executionEndedControlFrame(frame.commandId));
    });
    const mux = nodeStreamMux();
    const registerPump = vi.spyOn(mux, "register");
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawnedProcessForTest(paths),
      pumpMux: mux,
    });

    try {
      await dispatcher.prepareExecutionIdentity("owner-test");
      await expect(collect(dispatcher.executeFrames(turnInput("hello")))).resolves.toEqual([]);
      await vi.waitFor(() => expect(registerPump).toHaveBeenCalledTimes(1));
      expect(execute).toHaveBeenCalledTimes(1);
      expect(registerPump).toHaveBeenCalledWith(
        expect.objectContaining({ streamId: createdBootstrap!.stream_id }),
      );
    } finally {
      await dispatcher.close();
      writer.close();
      await endpoint.close();
    }
  });

  it("replays a durable child frame, preserves source lineage, and compacts after both ACKs", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    const { writer, bootstrap } = await openBootstrappedWriter(
      paths.databasePath,
      "2026-08-11T00:00:00.000Z",
    );
    const endpoint = await listenCommandEndpoint(
      paths.socketPath,
      async (frame, endpoint) => {
        await acknowledgeCommand(endpoint, frame.commandId);
        if (frame.kind !== "execute") return;
        const durable = await appendAssistantMessage(writer, "durable", "2026-08-11T00:00:01.000Z");
        await endpoint.currentConnection!.send(outboxAvailableControlFrame(durable.source_seq));
        await endpoint.currentConnection!.send(executionEndedControlFrame(frame.commandId));
      },
      async (frameSeq) => {
        const durableBootstrap = await writer.readBootstrap();
        const hostAck = readRunnerHostAcknowledgedThrough(
          runnerHostStatePath(paths.databasePath),
          durableBootstrap!.stream_id,
          durableBootstrap!.session_id,
        );
        if (hostAck !== null && hostAck > writer.ackedSeq) {
          await writer.acknowledge(durableBootstrap!.stream_id, hostAck);
        }
        await writer.acknowledgeHostFrame(frameSeq);
      },
    );

    const primary = emptyPump("node-stream");
    const mux = new EventOutboxPumpMux(primary);
    const batches: EventOutboxBatch[] = [];
    mux.connect(async (batch) => { batches.push(batch); });
    const finishRunnerOperation = vi.fn();
    const beginRunnerOperation = vi.fn(() => finishRunnerOperation);
    const sqliteTransactionObserver = vi.fn();
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawnedProcessForTest(paths),
      pumpMux: mux,
      nodeStallMonitor: { beginRunnerOperation, sqliteTransactionObserver },
    });

    const frames = await collect(dispatcher.executeFrames(turnInput("hello")));
    await vi.waitFor(() => expect(batches.some(
      (batch) => batch.stream_id === bootstrap.stream_id,
    )).toBe(true));
    const batch = batches.find((candidate) => candidate.stream_id === bootstrap.stream_id)!;
    await mux.handleAck({
      type: "event_append_ack",
      stream_id: batch.stream_id,
      acked_through: batch.events.at(-1)!.source_seq,
      events: batch.events.map((event, index) => ({
        source_seq: event.source_seq,
        event_id: 9000 + index,
      })),
    });

    expect(frames).toEqual([assistantMessageFrame("durable")]);
    expect(beginRunnerOperation).toHaveBeenCalledWith({
      sessionId: "session-a",
      commandId: expect.stringMatching(/^execute:/),
      operation: "execution:execute",
    });
    expect(beginRunnerOperation).toHaveBeenCalledWith({
      sessionId: "session-a",
      commandId: expect.stringMatching(/^execute:/),
      operation: "command:execute",
    });
    expect(finishRunnerOperation).toHaveBeenCalledTimes(2);
    const observedTransactionLabels = sqliteTransactionObserver.mock.calls.map(
      ([event]) => (event as { transactionLabel: string }).transactionLabel,
    );
    expect(observedTransactionLabels).toEqual(expect.arrayContaining([
      "runner_host.initialize_checkpoint",
      "runner_host.acknowledge_event",
    ]));
    expect(observedTransactionLabels.every(
      (label) => label.startsWith("runner_host."),
    )).toBe(true);
    await expect(dispatcher.waitForSessionAck()).resolves.toBeNull();
    await vi.waitFor(async () => {
      const observer = await RunnerSqliteEventOutbox.create(paths.databasePath);
      try {
        expect(await observer.readPendingIpcFrames()).toEqual([]);
      } finally {
        observer.close();
      }
    });
    await dispatcher.close();
    writer.close();
    await endpoint.close();
  });

  it.each([
    { delivery: "as soon as the storage worker answers", readDelayMs: 0 },
    // A pending-frame read issued for the first execution answers after the
    // second execution is installed, as a busy storage worker did in CI.
    { delivery: "late, after the next execution starts", readDelayMs: 20 },
  ])("replays only the current registration and settles stale registration IPC frames when pending-frame reads arrive $delivery", async ({ readDelayMs }) => {
    if (readDelayMs > 0) {
      const readPendingIpcFrames = RunnerParentOutbox.prototype.readPendingIpcFrames;
      const delayedReads = vi.spyOn(RunnerParentOutbox.prototype, "readPendingIpcFrames")
        .mockImplementation(async function (this: RunnerParentOutbox) {
          const pending = await readPendingIpcFrames.call(this);
          await new Promise((resolve) => setTimeout(resolve, readDelayMs));
          return pending;
        });
      onTestFinished(() => delayedReads.mockRestore());
    }
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    const registrationA = await writeIdentity(paths, 1001, "sha-a");
    const { writer: writerA } = await openBootstrappedWriter(
      paths.databasePath,
      "2026-09-03T08:27:49.000Z",
    );
    await appendAssistantMessage(writerA, "registration-a-stale", "2026-09-03T08:27:50.000Z");
    writerA.close();

    const registrationB = await writeIdentity(paths, 1002, "sha-b");
    const writerB = await RunnerSqliteEventOutbox.open(paths.databasePath);
    await appendAssistantMessage(writerB, "registration-b-current", "2026-09-03T09:00:38.000Z");

    const endpoint = await listenCommandEndpoint(
      paths.socketPath,
      async (frame, endpoint) => {
        await acknowledgeAndEndExecution(endpoint, frame);
      },
      async (frameSeq) => {
        await writerB.acknowledgeHostFrame(frameSeq);
      },
    );
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: Promise.resolve(
        spawnedProcess(paths, registrationB.pid!, registrationB.registrationId),
      ),
    });

    const frames = await collect(dispatcher.executeFrames(
      resumedTurnInput("resume with registration b"),
    ));

    expect(frames.map((frame) => frame.kind === "engine_event" && frame.payload)).toEqual([
      { type: "assistant_message", content: "registration-b-current" },
    ]);
    await vi.waitFor(() => expect(readRegistrationJournal(paths.databasePath)).toEqual([
      { registration_id: registrationA.registrationId, host_acked: 1 },
      { registration_id: registrationB.registrationId, host_acked: 1 },
    ]));
    expect(dispatcher.hasActiveExecution()).toBe(false);
    await expect(collect(dispatcher.executeFrames(
      resumedTurnInput("next message after replay"),
    ))).resolves.toEqual([]);
    expect(dispatcher.hasActiveExecution()).toBe(false);

    await dispatcher.close();
    writerB.close();
    await endpoint.close();
  });

  it("keeps the original stream when an accepted execute ACK is lost", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    await seedOutbox(paths.databasePath);
    const executeCommandIds: string[] = [];
    const statusExecutionCommandIds: Array<string | null> = [];
    let acceptedCommandId: string | undefined;
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      if (frame.kind === "execute") {
        executeCommandIds.push(frame.commandId);
        acceptedCommandId = frame.commandId;
        endpoint.currentConnection!.close();
        return;
      }
      if (frame.kind === "execution_status") {
        statusExecutionCommandIds.push(acceptedCommandId ?? null);
        await reportExecutionStatus(endpoint, frame.commandId, acceptedCommandId ?? null);
        await endpoint.currentConnection!.send(executionEndedControlFrame(acceptedCommandId!));
        return;
      }
      await acknowledgeCommand(endpoint, frame.commandId);
    });
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawnedProcessForTest(paths),
      reconnectPolicy: fastReconnectPolicy(),
      reconnectSleep: async () => undefined,
      inspectWriterLock: inspectHeldWriterLock,
    });

    const stream = dispatcher.executeFrames(turnInput("hello"));

    await expect(collect(stream)).resolves.toEqual([]);
    expect(executeCommandIds).toHaveLength(1);
    expect(statusExecutionCommandIds).toEqual([executeCommandIds[0]]);

    await dispatcher.close();
    await endpoint.close();
  });

  it("fails recovery with the restart-window error when the registered runner never started an execution", async () => {
    const { dispatcher, endpoint, statusCommandIds } = await unstartedExecutionFixture();

    await expect(collect(dispatcher.recoverFrames())).rejects.toMatchObject({
      name: "RunnerExecutionNotStartedError",
      code: "execution_not_started",
      message: "노드 서버가 재시작되는 사이에 세션이 시작되지 못했습니다. 같은 지시를 다시 보내 주세요.",
    });
    expect(statusCommandIds).toHaveLength(1);
    expect(dispatcher.hasActiveExecution()).toBe(false);

    await dispatcher.close();
    await endpoint.close();
  });

  it("recovers a lifecycle-running registration by its command without asking the child for status", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    await seedOutbox(paths.databasePath, "2026-09-05T00:00:00.000Z");
    beginOldExecution(paths.databasePath, "2026-09-05T00:00:00.000Z");
    const commandKinds: string[] = [];
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      commandKinds.push(frame.kind === "invoke" ? frame.capability : frame.kind);
      await acknowledgeCommand(endpoint, frame.commandId);
    });
    const spawned = await spawnedProcessForTest(paths);
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawned,
      inspectWriterLock: inspectHeldWriterLock,
    });

    let replayedOnce!: () => void;
    const replaySettled = new Promise<void>((resolve) => { replayedOnce = resolve; });
    dispatcher.recoverFrames("execute-old", replayedOnce);
    await replaySettled;
    expect(commandKinds.filter((kind) => kind === "execution_status")).toEqual([]);

    await dispatcher.detachHost();
    await endpoint.close();
  });

  it("carries the restart-window failure from recovery into adoption terminalization", async () => {
    const { paths, dispatcher, endpoint } = await unstartedExecutionFixture();

    // The adoption drain consumes the recovery stream and rejects with this
    // exact value; the failure recovery classifies that rejection.
    const failure = await collect(dispatcher.recoverFrames()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "execution_not_started" });

    const registration: RunnerRegistration = {
      config: {
        sessionId: "session-a",
        codeSha: "sha-a",
        claudeRuntimeTurnTimeoutMs: 1_800_000,
        agent: { id: "agent-a", name: "Agent A" },
        paths: {
          sessionDirectory: paths.sessionDirectory,
          socketPath: paths.socketPath,
        },
      } as RunnerRegistration["config"],
      pid: 1001,
      pidAlive: true,
      registeredAtMs: Date.now() - 1_000,
      bootstrap: null,
      lifecycle: null,
      registrationId: "registration-a",
      pidStartIdentity: "start-1001",
    };
    const recoveryTask: Task = {
      agentSessionId: "session-a",
      prompt: "hello",
      status: "running",
      createdAt: new Date(Date.now() - 10_000),
      lastEventId: 0,
      lastReadEventId: 0,
      interventionQueue: [],
    };
    const terminateRegistration = vi.fn(async () => {});
    const invalidateRegistration = vi.fn(async () => {});
    const markReaped = vi.fn(async () => {});
    const markFailure = vi.fn(async () => {});
    const deps: RunnerAdoptionFailureRecoveryDeps = {
      leaseTimeoutMs: 60_000,
      logger: { info: vi.fn(), warn: vi.fn() },
      refreshRegistration: async (value) => value,
      hydrateRegistration: async (value) => value,
      terminateRegistration,
      invalidateRegistration,
      markReaped,
      recoverOffline: async (_registration, recoveredTask) => ({ task: recoveredTask, replayed: false }),
      retireTerminal: vi.fn(async () => {}),
      drainClosedTail: vi.fn(async () => {}),
      markFailure,
      onFailure: vi.fn(),
    };
    const adoptionRecovery = new RunnerAdoptionFailureRecovery(deps);
    const completion = Promise.resolve();
    recoveryTask.executionPromise = completion;
    await adoptionRecovery.schedule({
      registration,
      disposition: "adopt_prebootstrap",
      task: recoveryTask,
      completion,
      ownedRunner: undefined,
      attemptRunner: undefined,
      error: failure,
    });
    expect(terminateRegistration).toHaveBeenCalledWith(registration);
    expect(markFailure).toHaveBeenCalledWith(
      recoveryTask,
      "노드 서버가 재시작되는 사이에 세션이 시작되지 못했습니다. 같은 지시를 다시 보내 주세요.",
    );
    expect(markReaped).not.toHaveBeenCalled();
    expect(adoptionRecovery.shouldSkip("session-a")).toBe(false);

    await dispatcher.close();
    await endpoint.close();
  });

  it("reconnects the same registered runner after a request deadline and replays its active stream once", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    const { writer } = await openBootstrappedWriter(paths.databasePath, "2026-09-05T00:00:00.000Z");
    beginOldExecution(paths.databasePath, "2026-09-05T00:00:00.000Z");
    const commandKinds: string[] = [];
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      commandKinds.push(frame.kind === "invoke" ? frame.capability : frame.kind);
      if (frame.kind === "prepare_session" && frame.commandId === "deadline-stall") return;
      await acknowledgeCommand(endpoint, frame.commandId);
    });
    const spawned = await spawnedProcessForTest(paths);
    const terminate = vi.fn(async () => "registration_invalidated" as const);
    let connectionCount = 0;
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawned,
      spawner: { terminate, retireTerminalRegistration: vi.fn(async () => undefined) },
      connectSocket: async (socketPath, options) => {
        const connection = await connectRunnerSocket(socketPath, options);
        connectionCount += 1;
        return connection;
      },
      reconnectPolicy: fastReconnectPolicy(),
      reconnectSleep: async () => undefined,
      inspectWriterLock: inspectHeldWriterLock,
    });

    try {
      const recovery = collect(dispatcher.recoverFrames("execute-old"));
      // The parent outbox now opens its storage in a real worker thread, so the
      // first connection waits for that worker to start under the test loader.
      await vi.waitFor(() => expect(connectionCount).toBe(1), { timeout: 10_000 });
      const identityBefore = await dispatcher.prepareExecutionIdentity("owner-r33");
      const hostConnection = (dispatcher as unknown as {
        connection?: RunnerIpcConnection;
      }).connection;
      expect(hostConnection).toBeDefined();

      await expect(hostConnection!.request(
        prepareSessionCommandFrame("deadline-stall", "session-a"),
        { timeoutMs: 10 },
      )).rejects.toBeInstanceOf(RunnerIpcRequestTimeoutError);

      await vi.waitFor(() => expect(connectionCount).toBe(2));
      expect(dispatcher.hasActiveExecution()).toBe(true);
      const identityAfter = await dispatcher.prepareExecutionIdentity("owner-r33");
      expect(identityAfter).toEqual(identityBefore);
      expect(identityAfter).toMatchObject({
        pid: spawned.pid,
        startIdentity: "start-1001",
      });

      const durable = await appendAssistantMessage(
        writer,
        "after reconnect",
        "2026-09-05T00:00:01.000Z",
      );
      await endpoint.currentConnection!.send(outboxAvailableControlFrame(durable.source_seq));
      await endpoint.currentConnection!.send(executionEndedControlFrame("execute-old"));

      await expect(recovery).resolves.toEqual([assistantMessageFrame("after reconnect")]);
      expect(commandKinds.filter((kind) => kind === "interrupt" || kind === "close")).toEqual([]);
      expect(terminate).not.toHaveBeenCalled();
    } finally {
      await dispatcher.detachHost();
      writer.close();
      await endpoint.close();
    }
  });

  it("expires an unanswered runner request and removes its request lifetime", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    await seedOutbox(paths.databasePath);
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      await acknowledgeCommand(endpoint, frame.commandId);
      if (frame.kind !== "execute") return;
      await endpoint.currentConnection!.send(runnerRequestFrame("schedule:1", {
        kind: "schedule_tool_use",
        agentSessionId: "session-a",
        toolUseId: "tool-1",
        toolName: "schedule",
        input: {},
        now: "2026-08-11T00:00:00.000Z",
      }, { timeoutMs: 10 }));
    });
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawnedProcessForTest(paths),
    });

    const iterator = dispatcher.executeFrames(turnInput("hello"))[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toEqual(expect.objectContaining({
      value: expect.objectContaining({ correlationId: "schedule:1" }),
      done: false,
    }));
    const context = dispatcher.requestContext("schedule:1");
    expect(context?.timeoutMs).toBe(10);
    await vi.waitFor(() => expect(context?.signal.aborted).toBe(true));
    expect(dispatcher.requestContext("schedule:1")).toBeUndefined();

    await dispatcher.close();
    await endpoint.close();
  });

  it("cleans an exact closed Claude turn and accepts the next input on a fresh runner", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    await seedOutbox(paths.databasePath, "2026-10-30T00:00:00.000Z", {
      codex_home: null,
      rollout_root: null,
    });
    const lifecycle = RunnerSqliteLifecycle.open(paths.databasePath);
    const spawned = await spawnedProcessForTest(paths);
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      await acknowledgeCommand(endpoint, frame.commandId);
      if (frame.kind !== "execute") return;
      lifecycle.begin({
        pid: spawned.pid,
        commandId: frame.commandId,
        progressedAt: new Date().toISOString(),
      });
      await endpoint.currentConnection!.send(engineEventFrame({
        type: "input_material_manifest",
        schema_version: 1,
        timestamp: 1,
        output_command_id: frame.commandId,
        input_id: "input-before-closed-error",
      }));
      lifecycle.finish(frame.commandId, "failed", new Date().toISOString(), {
        code: "execution_failed",
        message: "ClaudeEngineAdapter.execute called after close()",
      });
      await endpoint.currentConnection!.send(executionEndedControlFrame(frame.commandId, {
        code: "execution_failed",
        message: "ClaudeEngineAdapter.execute called after close()",
      }));
    });
    const codexInput = spawnInput(stateDirectory);
    const backend = {
      ...codexInput,
      backend: "claude" as const,
      agent: { ...codexInput.agent, backend: "claude" as const },
    };
    const terminate = vi.fn(async () => "registration_invalidated" as const);
    const dispatcher = createDispatcher({
      spawn: backend,
      runnerProcess: spawned,
      spawner: { terminate },
    });
    const task = {
      agentSessionId: "session-a",
      status: "error",
      runner: createTaskRunnerRuntime({
        backendId: "claude",
        detachedClaudeRuntime: true,
        close: vi.fn(async () => undefined),
      } as never, dispatcher, "runner"),
    } as unknown as Task;
    const finalizer = new TaskExecutorFinalizer({
      lifecycleTransition: {
        persistExecutorFinalState: vi.fn(async () => ({ terminalTransitionApplied: true })),
        notifyCompletionIfApplied: vi.fn(async () => undefined),
      } as never,
      logger: createSilentLogger(),
    });
    let nextEndpoint: RunnerSocketEndpoint | undefined;
    let nextDispatcher: RunnerProcessDispatcher | undefined;
    let endpointClosed = false;

    try {
      await dispatcher.prepareSession("session-a");
      await expect(collect(dispatcher.executeFrames(turnInput("old turn")))).rejects.toThrow(
        "ClaudeEngineAdapter.execute called after close()",
      );
      expect(dispatcher.hasClosedEngineFailureForFinalization()).toBe(true);

      await finalizer.finalize(task);

      expect(task.runner).toBeUndefined();
      expect(terminate).toHaveBeenCalledWith(paths, {
        registrationId: spawned.registrationId,
        pid: spawned.pid,
        startIdentity: "start-1001",
      });
      await endpoint.close();
      endpointClosed = true;

      const nextSpawned = await spawnedProcessForTest(paths, 1002);
      nextEndpoint = await listenCommandEndpoint(paths.socketPath, async (frame) => {
        const connection = nextEndpoint?.currentConnection;
        if (!connection) throw new Error("next wake has no IPC connection");
        await connection.send(runnerCommandResultFrame(frame.commandId, { status: "ok" }));
        if (frame.kind !== "execute") return;
        lifecycle.begin({
          pid: nextSpawned.pid,
          commandId: frame.commandId,
          progressedAt: new Date().toISOString(),
        });
        await connection.send(engineEventFrame({
          type: "assistant_message",
          content: "new runner answered",
          timestamp: 2,
        }));
        await connection.send(engineEventFrame({
          type: "complete",
          result: "new runner answered",
          timestamp: 3,
        }));
        lifecycle.finish(frame.commandId, "completed", new Date().toISOString());
        await connection.send(executionEndedControlFrame(frame.commandId));
      });
      const nextTerminate = vi.fn(async () => "registration_invalidated" as const);
      nextDispatcher = createDispatcher({
        spawn: backend,
        runnerProcess: nextSpawned,
        spawner: { terminate: nextTerminate },
      });

      await nextDispatcher.prepareSession("session-a");
      const nextEvents = await collect(nextDispatcher.executeFrames(turnInput("new input")));

      expect(nextDispatcher.registrationId()).toBe(nextSpawned.registrationId);
      expect(nextDispatcher.registrationId()).not.toBe(spawned.registrationId);
      expect(nextEvents.some((frame) =>
        frame.kind === "engine_event" && frame.payload.type === "complete"
      )).toBe(true);
      expect(nextTerminate).not.toHaveBeenCalled();
    } finally {
      lifecycle.close();
      await dispatcher.close();
      if (!endpointClosed) await endpoint.close();
      if (nextDispatcher) await nextDispatcher.close();
      if (nextEndpoint) await nextEndpoint.close();
    }
  });

  it("converges a running recovery from durable terminal state after IPC reconnect", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    await seedOutbox(paths.databasePath, "2026-08-17T00:00:00.000Z");
    beginOldExecution(paths.databasePath, "2026-08-17T00:00:00.000Z");

    let connectionCount = 0;
    let resolveFailureServerStopped!: () => void;
    const failureServerStopped = new Promise<void>((resolve) => {
      resolveFailureServerStopped = resolve;
    });
    const server = createServer((socket) => {
      connectionCount += 1;
      socket.destroy();
      if (connectionCount === 5) {
        server.close(resolveFailureServerStopped);
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(paths.socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const logger = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const unregisterPump = vi.fn();
    const registerPump = vi.fn(() => unregisterPump);
    const finishRecoveryObservation = vi.fn();
    const dispatcher = new RunnerProcessDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: spawnedProcessForTest(paths),
      pumpMux: { register: registerPump } as never,
      logger,
      handleHostCall: async () => null,
      inspectWriterLock: inspectHeldWriterLock,
      nodeStallMonitor: {
        beginRunnerOperation: vi.fn((input) => input.operation === "execution:recover"
          ? finishRecoveryObservation
          : vi.fn()),
      } as never,
      reconnectPolicy: fastReconnectPolicy(2),
    } as never);

    let recoverySettled = false;
    const recovery = collect(dispatcher.recoverFrames("execute-old")).finally(() => {
      recoverySettled = true;
    });
    await failureServerStopped;

    expect(connectionCount).toBe(5);
    expect(recoverySettled).toBe(false);
    expect(dispatcher.isClosed()).toBe(false);
    expect(dispatcher.hasActiveExecution()).toBe(true);
    expect(unregisterPump).not.toHaveBeenCalled();
    expect(finishRecoveryObservation).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-a",
        runnerDirectory: paths.sessionDirectory,
        socketPath: paths.socketPath,
        reconnectAttempt: 4,
        reconnectBackoffStep: 3,
        reconnectDelayMs: 2,
      }),
      "Runner IPC disconnected; reconnecting",
    );

    const completedLifecycle = RunnerSqliteLifecycle.open(paths.databasePath);
    completedLifecycle.finish(
      "execute-old",
      "completed",
      "2026-08-17T00:01:00.000Z",
    );
    completedLifecycle.close();

    const endpoint = await listenCommandEndpoint(paths.socketPath, async () => undefined);
    try {
      await vi.waitFor(() => expect(endpoint.currentConnection).toBeDefined());
      await vi.waitFor(() => expect(recoverySettled).toBe(true));
      await expect(recovery).resolves.toEqual([]);
      await vi.waitFor(() => {
        expect(registerPump).toHaveBeenCalledOnce();
        expect(unregisterPump).not.toHaveBeenCalled();
        expect(finishRecoveryObservation).toHaveBeenCalledOnce();
      });
      expect(dispatcher.isClosed()).toBe(false);
      expect(dispatcher.hasActiveExecution()).toBe(false);
    } finally {
      await dispatcher.detachHost();
      await endpoint.close();
    }
  });

  it("does not reuse an adopted command identity for the next execute turn", async () => {
    const { stateDirectory, paths } = await sessionDirectoryFixture();
    const { writer } = await openBootstrappedWriter(paths.databasePath, "2026-08-11T00:00:00.000Z");
    await appendAssistantMessage(writer, "replayed", "2026-08-11T00:00:01.000Z");
    const lifecycle = RunnerSqliteLifecycle.open(paths.databasePath);
    lifecycle.begin({
      pid: 1001,
      commandId: "execute-old",
      progressedAt: "2026-08-11T00:00:01.000Z",
    });
    lifecycle.finish("execute-old", "completed", "2026-08-11T00:00:02.000Z");
    lifecycle.close();
    const spawned = await spawnedProcessForTest(paths);
    let followupCommandId: string | undefined;
    const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
      if (frame.kind !== "execute") return;
      followupCommandId = frame.commandId;
      await acknowledgeCommand(endpoint, frame.commandId);
      await endpoint.currentConnection!.send(executionEndedControlFrame(frame.commandId));
    });
    const dispatcher = createDispatcher({
      spawn: spawnInput(stateDirectory),
      runnerProcess: { ...spawned, adopted: true },
    });

    await expect(dispatcher.prepareExecutionIdentity("owner-old")).resolves.toMatchObject({
      executionCommandId: "owner-old",
    });
    await expect(collect(dispatcher.recoverFrames("execute-old"))).resolves.toEqual([
      assistantMessageFrame("replayed"),
    ]);
    await collect(dispatcher.executeFrames(resumedTurnInput("intervention follow-up")));
    expect(followupCommandId).toMatch(/^execute:/);
    expect(followupCommandId).not.toBe("execute-old");

    await dispatcher.detachHost();
    writer.close();
    await endpoint.close();
  });
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "soulstream-runner-dispatcher-"));
  directories.push(directory);
  return directory;
}

function dispatcherWithState(state: Record<string, unknown>): RunnerProcessDispatcher {
  return Object.assign(
    Object.create(RunnerProcessDispatcher.prototype),
    state,
  ) as RunnerProcessDispatcher;
}

function closableDispatcher(state: {
  ready: Promise<void>;
  spawnedProcess: unknown;
  spawner: object;
}): RunnerProcessDispatcher {
  return dispatcherWithState({
    ready: state.ready,
    spawnedProcess: state.spawnedProcess,
    spawnInput: { sessionId: "session-a" },
    options: {
      spawner: state.spawner,
      logger: { info: vi.fn() },
    },
    activeExecution: undefined,
    closed: false,
    inFlightFrameHandlers: new Set(),
    recentHostResponses: new Map(),
    requestLifetimes: new Map(),
  });
}

function reconnectLoopState(
  stateDirectory: string,
  paths: ReturnType<typeof runnerProcessPaths>,
  registrationId: string,
) {
  return {
    closed: false,
    reconnectRequested: true,
    reconnectAttempts: 0,
    reconnectPolicy: fastReconnectPolicy(),
    spawnInput: spawnInput(stateDirectory),
    spawnedProcess: { registrationId, paths, pid: 1001 },
  };
}

function reconnectLoopOptions(logger: object) {
  return {
    logger,
    reconnectSleep: async () => undefined,
    inspectWriterLock: inspectHeldWriterLock,
  };
}

function fastReconnectPolicy(maxDelayMs = 1) {
  return { initialDelayMs: 1, maxDelayMs, maxAttempts: 3, stableConnectionMs: 1_000 };
}

async function inspectHeldWriterLock() {
  return {
    kind: "held" as const,
    owner: { pid: 1001, startIdentity: "start-1001" },
  };
}

function hostCallFrame(
  correlationId: string,
  service: "claude_accounts" | "claude_runtime" | "detached_event",
  operation: string,
  args: unknown[] = [],
) {
  return runnerRequestFrame(correlationId, { kind: "host_call", service, operation, args });
}

function passthroughIdempotency() {
  return {
    execute: async (
      call: { correlationId: string },
      apply: (idempotencyKey: string) => Promise<unknown>,
    ) => ({ data: await apply(call.correlationId), replayed: false }),
  };
}

function recordCorrelationIds(responses: string[]) {
  return async (frame: { correlationId?: string }) => {
    responses.push(frame.correlationId ?? "missing");
  };
}

function expectRunnerUnavailable(outcome: Awaited<ReturnType<typeof observePromise>>): void {
  expect(outcome).toMatchObject({ status: "rejected" });
  expect((outcome as { status: "rejected"; error: unknown }).error)
    .toMatchObject({ message: "Runner process is unavailable: session-a" });
}

function nodeStreamMux(): EventOutboxPumpMux {
  return new EventOutboxPumpMux(emptyPump("node-stream"));
}

function emptyPump(streamId: string): EventOutboxPump {
  return new EventOutboxPump(emptyStore(streamId), vi.fn());
}

type DispatcherOptions = ConstructorParameters<typeof RunnerProcessDispatcher>[0];
type DefaultedDispatcherOption = "pumpMux" | "logger" | "handleHostCall";

function createDispatcher(
  options: Omit<DispatcherOptions, DefaultedDispatcherOption>
    & Partial<Pick<DispatcherOptions, DefaultedDispatcherOption>>,
): RunnerProcessDispatcher {
  return new RunnerProcessDispatcher({
    ...options,
    pumpMux: options.pumpMux ?? nodeStreamMux(),
    logger: options.logger ?? createSilentLogger(),
    handleHostCall: options.handleHostCall ?? (async () => null),
  });
}

function turnInput(prompt: string) {
  return { agentSessionId: "session-a", prompt };
}

function resumedTurnInput(prompt: string) {
  return { ...turnInput(prompt), resumeSessionId: "backend-a" };
}

function bootstrapInput(
  createdAt: string,
  resume: { codex_home?: null; rollout_root?: null } = {},
) {
  return {
    session_id: "session-a",
    created_at: createdAt,
    resume: {
      schema_version: 1 as const,
      backend_session_id: "backend-a",
      cwd: "/workspace/a",
      codex_home: "/home/test/.codex",
      rollout_root: "/home/test/.codex/sessions",
      code_sha: "sha-a",
      snapshot_path: "/release/sha-a/soul-server-ts",
      ...resume,
    },
  };
}

async function openBootstrappedWriter(databasePath: string, createdAt: string) {
  const writer = await RunnerSqliteEventOutbox.create(databasePath);
  const bootstrap = await writer.initializeBootstrap(bootstrapInput(createdAt));
  return { writer, bootstrap };
}

async function seedOutbox(
  databasePath: string,
  bootstrapCreatedAt?: string,
  resume?: Parameters<typeof bootstrapInput>[1],
): Promise<void> {
  const outbox = await RunnerSqliteEventOutbox.create(databasePath);
  if (bootstrapCreatedAt) {
    await outbox.initializeBootstrap(bootstrapInput(bootstrapCreatedAt, resume));
  }
  outbox.close();
}

function beginOldExecution(databasePath: string, progressedAt: string): void {
  const lifecycle = RunnerSqliteLifecycle.open(databasePath);
  lifecycle.begin({ pid: 1001, commandId: "execute-old", progressedAt });
  lifecycle.close();
}

function appendAssistantMessage(
  writer: RunnerSqliteEventOutbox,
  content: string,
  createdAt: string,
) {
  return writer.appendEngineFrame({
    session_id: "session-a",
    event_type: "assistant_message",
    payload: { type: "assistant_message", content },
    searchable_text: content,
    created_at: createdAt,
    semantic_dedupe_key: null,
    session_effect: null,
  }, {
    protocolVersion: 1,
    channel: "event",
    kind: "engine_event",
    payload: { type: "assistant_message", content },
  });
}

function assistantMessageFrame(content: string) {
  return expect.objectContaining({
    kind: "engine_event",
    payload: { type: "assistant_message", content },
  });
}

async function listenCommandEndpoint(
  socketPath: string,
  onCommand: (
    frame: Extract<RunnerFrame, { channel: "command" }>,
    endpoint: RunnerSocketEndpoint,
  ) => Promise<void>,
  onHostFrameApplied?: (frameSeq: number) => Promise<void>,
): Promise<RunnerSocketEndpoint> {
  let endpoint!: RunnerSocketEndpoint;
  endpoint = new RunnerSocketEndpoint(socketPath, async (frame) => {
    if (frame.channel === "command") {
      await onCommand(frame, endpoint);
    } else if (frame.channel === "control" && frame.kind === "host_frame_applied") {
      await onHostFrameApplied?.(frame.frameSeq);
    }
  }, vi.fn());
  await endpoint.listen();
  return endpoint;
}

function acknowledgeCommand(endpoint: RunnerSocketEndpoint, commandId: string) {
  return endpoint.currentConnection!.send(
    runnerCommandResultFrame(commandId, { status: "ok" }),
  );
}

async function acknowledgeAndEndExecution(
  endpoint: RunnerSocketEndpoint,
  frame: Extract<RunnerFrame, { channel: "command" }>,
): Promise<void> {
  await acknowledgeCommand(endpoint, frame.commandId);
  if (frame.kind === "execute") {
    await endpoint.currentConnection!.send(executionEndedControlFrame(frame.commandId));
  }
}

function reportExecutionStatus(
  endpoint: RunnerSocketEndpoint,
  commandId: string,
  executionCommandId: string | null,
) {
  return endpoint.currentConnection!.send(runnerCommandResultFrame(commandId, {
    status: "ok",
    data: { executionCommandId },
  }));
}

async function sessionDirectoryFixture() {
  const stateDirectory = await temporaryDirectory();
  const paths = runnerProcessPaths(stateDirectory, "session-a");
  await mkdir(paths.sessionDirectory, { recursive: true });
  return { stateDirectory, paths };
}

async function offlineDispatcherFixture() {
  const { stateDirectory, paths } = await sessionDirectoryFixture();
  await seedOutbox(paths.databasePath, "2026-08-17T00:00:00.000Z");
  const dispatcher = createDispatcher({
    spawn: spawnInput(stateDirectory),
    runnerProcess: null,
    offlineExisting: true,
  });
  await dispatcher["ready"];
  return { paths, dispatcher };
}

async function unstartedExecutionFixture() {
  const { stateDirectory, paths } = await sessionDirectoryFixture();
  await seedOutbox(paths.databasePath);
  const statusCommandIds: string[] = [];
  const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
    if (frame.kind === "execution_status") {
      statusCommandIds.push(frame.commandId);
      await reportExecutionStatus(endpoint, frame.commandId, null);
      return;
    }
    await acknowledgeCommand(endpoint, frame.commandId);
  });
  const spawned = await spawnedProcessForTest(paths);
  const dispatcher = createDispatcher({
    spawn: spawnInput(stateDirectory),
    runnerProcess: spawned,
    inspectWriterLock: inspectHeldWriterLock,
  });
  return { paths, endpoint, dispatcher, statusCommandIds };
}

async function connectedDispatcherFixture(options: {
  reconnectSleep(delayMs: number): Promise<void>;
  inspectWriterLock(path: string): Promise<unknown>;
  onCommand?(
    endpoint: RunnerSocketEndpoint,
    frame: Extract<RunnerFrame, { channel: "command" }>,
  ): Promise<void>;
  retireTerminalRegistration?(): Promise<void>;
  connectSocketAttempt?(
    attempt: number,
    socketPath: string,
    connectOptions: Parameters<typeof connectRunnerSocket>[1],
  ): Promise<RunnerIpcConnection>;
}) {
  const { stateDirectory, paths } = await sessionDirectoryFixture();
  await seedOutbox(paths.databasePath, "2026-11-03T00:00:00.000Z");
  const spawned = await spawnedProcessForTest(paths);
  const endpoint = await listenCommandEndpoint(paths.socketPath, async (frame, endpoint) => {
    if (options.onCommand) {
      await options.onCommand(endpoint, frame);
      return;
    }
    await acknowledgeCommand(endpoint, frame.commandId);
  });

  let connectAttemptCount = 0;
  const connectSocket = vi.fn(async (
    socketPath: string,
    connectOptions: Parameters<typeof connectRunnerSocket>[1],
  ) => {
    connectAttemptCount += 1;
    return await (options.connectSocketAttempt
      ? options.connectSocketAttempt(connectAttemptCount, socketPath, connectOptions)
      : connectRunnerSocket(socketPath, connectOptions));
  });
  const dispatcherOptions = {
    spawn: spawnInput(stateDirectory),
    runnerProcess: { ...spawned, adopted: true },
    spawner: {
      retireTerminalRegistration: options.retireTerminalRegistration ?? vi.fn(async () => undefined),
    },
    connectSocket,
    reconnectSleep: options.reconnectSleep,
    inspectWriterLock: options.inspectWriterLock,
  } as unknown as Parameters<typeof createDispatcher>[0];
  const dispatcher = createDispatcher(dispatcherOptions);
  await dispatcher.prepareSession("session-a");

  return { dispatcher, endpoint, paths, connectSocket };
}

function hasLostRunner(dispatcher: RunnerProcessDispatcher): boolean {
  return (dispatcher as RunnerProcessDispatcher & { hasLostRunner?(): boolean })
    .hasLostRunner?.() === true;
}

function observePromise<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<
  | { status: "resolved"; value: T }
  | { status: "rejected"; error: unknown }
  | { status: "pending" }
> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ status: "pending" }), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve({ status: "resolved", value });
      },
      (error: unknown) => {
        clearTimeout(timer);
        resolve({ status: "rejected", error });
      },
    );
  });
}

async function writeIdentity(
  paths: ReturnType<typeof runnerProcessPaths>,
  pid: number,
  codeSha = "sha-a",
) {
  const identity = {
    ...pendingRunnerRegistrationIdentity("session-a", codeSha),
    pid,
    startIdentity: `start-${pid}`,
  };
  await writeRunnerRegistrationIdentity(paths.sessionDirectory, identity);
  return identity;
}

function spawnedProcess(
  paths: ReturnType<typeof runnerProcessPaths>,
  pid: number,
  registrationId: string,
) {
  return { pid, registrationId, paths, config: {} as never, adopted: false };
}

async function spawnedProcessForTest(
  paths: ReturnType<typeof runnerProcessPaths>,
  pid = 1001,
) {
  const identity = await writeIdentity(paths, pid);
  return spawnedProcess(paths, pid, identity.registrationId);
}

async function spawnedInitializationFixture() {
  const { stateDirectory, paths } = await sessionDirectoryFixture();
  const spawned = await spawnedProcessForTest(paths, 7101);
  return { stateDirectory, paths, spawned };
}

function spawnInput(stateDirectory: string) {
  return {
    stateDirectory,
    sessionId: "session-a",
    backend: "codex" as const,
    agent: {
      id: "agent-a",
      name: "Agent A",
      backend: "codex" as const,
      workspace_dir: "/workspace/a",
    },
    codeSha: "sha-a",
    snapshotPath: "/release/sha-a/soul-server-ts",
    codexAdapterMode: "sdk" as const,
    claudeRuntimeV2Enabled: true,
    claudeRuntimeIdleTtlMs: 300_000,
    claudeRuntimeMaxEntries: 16,
    claudeRuntimeTurnTimeoutMs: 1_800_000,
    codexHome: "/home/test/.codex",
    rolloutRoot: "/home/test/.codex/sessions",
    internalMcpUrl: "http://127.0.0.1:4100/mcp",
    codexDetachedResultRetentionMs: 1_800_000,
  };
}

function emptyStore(streamId: string) {
  return {
    streamId,
    ackedSeq: 0,
    onAppend: () => () => {},
    async readBatch() { return null; },
    async acknowledge() {},
  };
}

function readRegistrationJournal(databasePath: string): Array<{
  registration_id: string | null;
  host_acked: number;
}> {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return database.prepare(`
      SELECT outbox.registration_id, journal.host_acked
      FROM runner_ipc_journal AS journal
      JOIN runner_event_outbox AS outbox
        ON outbox.source_seq = journal.outbox_source_seq
      ORDER BY journal.frame_seq
    `).all() as Array<{ registration_id: string | null; host_acked: number }>;
  } finally {
    database.close();
  }
}

describe("overlapping adoption handles", () => {
  async function liveRunner() {
    const { stateDirectory, paths, spawned } = await spawnedInitializationFixture();
    const { writer } = await openBootstrappedWriter(paths.databasePath, "2026-08-17T00:00:00.000Z");
    writer.close();
    const lifecycle = RunnerSqliteLifecycle.open(paths.databasePath);
    lifecycle.begin({ pid: spawned.pid, commandId: "execute-old", progressedAt: new Date().toISOString() });
    lifecycle.close();
    return {
      spawn: spawnInput(stateDirectory),
      runnerProcess: { ...spawned, adopted: true },
    };
  }

  it("hydrates the registration after a missing socket before releasing the first handle", async () => {
    const options = await liveRunner();
    const dispatcher = createDispatcher({
      ...options,
      connectSocket: async () => {
        throw Object.assign(new Error("connect ENOENT"), { code: "ENOENT" });
      },
    });
    try {
      const error = await dispatcher.prepareExecutionIdentity().catch((cause: unknown) => cause);
      expect(error).toMatchObject({ code: "ENOENT" });
      const { paths, pid, registrationId } = options.runnerProcess;
      const registration: RunnerRegistration = {
        config: { ...options.spawn, schemaVersion: 1, paths },
        pid, registrationId, pidAlive: true, registeredAtMs: Date.now(),
        bootstrap: null, lifecycle: null, pidStartIdentity: `start-${pid}`,
      };
      const terminateRegistration = vi.fn(async () => {});
      const onFailure = vi.fn();
      const recovery = new RunnerAdoptionFailureRecovery({
        leaseTimeoutMs: 60_000,
        logger: { info: vi.fn(), warn: vi.fn() },
        refreshRegistration: async value => value,
        terminateRegistration,
        invalidateRegistration: vi.fn(),
        markReaped: vi.fn(),
        recoverOffline: async (_, task) => ({ task, replayed: false }),
        retireTerminal: vi.fn(),
        drainClosedTail: vi.fn(),
        markFailure: vi.fn(),
        onFailure,
      });
      const runner = createTaskRunnerRuntime({} as never, dispatcher, "runner");
      const completion = Promise.resolve();
      const task: Task = {
        agentSessionId: "session-a", status: "running", prompt: "hello",
        createdAt: new Date(), lastEventId: 0, lastReadEventId: 0, interventionQueue: [],
        runner, executionPromise: completion,
      };
      await recovery.schedule({
        registration, disposition: "adopt_running", task, completion,
        ownedRunner: runner, attemptRunner: runner, error,
      });
      expect(onFailure).not.toHaveBeenCalled();
      expect(terminateRegistration).toHaveBeenCalledOnce();
    } finally {
      await dispatcher.detachHost().catch(() => {});
    }
  });

  it("allows a second live dispatcher after the first adoption is rejected", async () => {
    const options = await liveRunner();
    const endpoint = await listenCommandEndpoint(options.runnerProcess.paths.socketPath,
      async (frame, socket) => { await acknowledgeCommand(socket, frame.commandId); });
    const first = createDispatcher(options);
    let second: RunnerProcessDispatcher | undefined;
    try {
      await first.prepareExecutionIdentity();
      await first.releaseUnadoptedRecovery();
      second = createDispatcher(options);
      await expect(second.prepareExecutionIdentity()).resolves.toMatchObject({
        pid: options.runnerProcess.pid,
      });
    } finally {
      await second?.detachHost();
      await first.detachHost();
      await endpoint.close();
    }
  });
});
