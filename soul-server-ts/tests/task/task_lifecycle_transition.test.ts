import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { EnginePort } from "../../src/engine/protocol.js";
import { InProcessRunnerCommandDispatcher } from
  "../../src/runner/runner_command_dispatcher.js";
import { TaskExecutor } from "../../src/task/task_executor.js";
import { TaskExecutorFinalizer } from
  "../../src/task/task_executor_finalizer.js";
import { TaskLifecycleTransition } from "../../src/task/task_lifecycle_transition.js";
import { TaskRunnerRecovery } from "../../src/task/task_runner_recovery.js";
import type { Task } from "../../src/task/task_models.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

const silentLogger = pino({ level: "silent" });

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    createdAt: new Date("2026-05-23T01:00:00.000Z"),
    lastEventId: 7,
    ...overrides,
  });
}

function makeMocks(completionNotifier?: { notify(task: Task): Promise<void> }) {
  const enqueueTerminalTransitionAndWaitForApplication = vi.fn(async (
    _sessionId: string,
    _event: unknown,
    effect: {
      status: string;
      termination_reason: string;
      termination_detail: string | null;
      review_state: string;
      last_assistant_text?: string | null;
      updated_at: string;
    },
  ) => ({
    eventId: 8,
    applied: true,
    canonicalSession: {
      status: effect.status,
      termination_reason: effect.termination_reason,
      termination_detail: effect.termination_detail,
      review_state: effect.review_state,
      last_assistant_text: effect.last_assistant_text ?? null,
      termination_event_id: 8,
      updated_at: effect.updated_at,
      last_event_id: 8,
    },
  }));

  const transition = new TaskLifecycleTransition({
    logger: silentLogger,
    persistence: { enqueueTerminalTransitionAndWaitForApplication } as never,
    completionNotifier,
  });

  return {
    transition,
    enqueueTerminalTransitionAndWaitForApplication,
  };
}

describe("TaskLifecycleTransition.cancelRunningTask", () => {
  const stopReasons = [undefined, "owner disabled", "owner access changed"];
  it.each(stopReasons)("marks a running task interrupted once with reason %s", async reason => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask();
    const interrupt = vi.fn(async () => {
      expect(task.status).toBe("running");
      return true;
    });
    const engine = { interrupt } as unknown as EnginePort;
    const runnerCommandDispatcher = new InProcessRunnerCommandDispatcher(engine);
    const dispatch = vi.spyOn(runnerCommandDispatcher, "dispatch");
    task.runner = { eventPersistence: "host",  engine, dispatcher: runnerCommandDispatcher };

    await expect(transition.cancelRunningTask(task, { reason })).resolves.toBe(true);
    await expect(transition.cancelRunningTask(task)).resolves.toBe(true);

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      channel: "command",
      kind: "interrupt",
      commandId: expect.any(String),
    }));
    expect(interrupt).toHaveBeenCalledOnce();
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledOnce();
    expect(task.status).toBe("interrupted");
    expect(task.terminationDetail).toBe(reason ?? "user_stop");
  });

  it("registers a completion notification for a user requested stop", async () => {
    const completionNotifier = { notify: vi.fn().mockResolvedValue(undefined) };
    const { transition } = makeMocks(completionNotifier);
    const task = makeTask({ callerSessionId: "parent-session" });
    const engine = { interrupt: vi.fn().mockResolvedValue(true) } as unknown as EnginePort;
    task.runner = {
      eventPersistence: "host",
      engine,
      dispatcher: new InProcessRunnerCommandDispatcher(engine),
    };

    await expect(transition.cancelRunningTask(task)).resolves.toBe(true);

    expect(completionNotifier.notify).toHaveBeenCalledOnce();
    expect(completionNotifier.notify).toHaveBeenCalledWith(task);
    expect(task.terminationDetail).toBe("user_stop");
  });

  it.each([
    { label: "negative ACK", interrupt: async () => false },
    { label: "transport failure", interrupt: async () => { throw new Error("ipc down"); } },
  ])("fences stop_failed after $label", async ({ interrupt }) => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask();
    const pendingDelivery = {
      text: "held input",
      user: "user",
      deliveryId: "held-stop-delivery",
    };
    task.interventionQueue.push(pendingDelivery);
    const engine = { interrupt: vi.fn(interrupt) } as unknown as EnginePort;
    task.runner = {
      eventPersistence: "host",
      engine,
      dispatcher: new InProcessRunnerCommandDispatcher(engine),
    };

    await expect(transition.cancelRunningTask(task)).resolves.toBe(false);
    await expect(transition.cancelRunningTask(task)).resolves.toBe(true);

    expect(task.status).toBe("error");
    expect(task.terminationReason).toBe("error_aborted");
    expect(task.terminationDetail).toBe("runner stop was not confirmed");
    expect(task.runner).toBeUndefined();
    expect(engine.interrupt).toHaveBeenCalledOnce();
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledOnce();
    expect(task.interventionQueue).toEqual([pendingDelivery]);
  });

  it("accepts only a fully converged terminal task as an idempotent no-op", async () => {
    const { transition } = makeMocks();
    const terminalZombie = makeTask({ status: "completed" });
    const terminalConverged = makeTask({ status: "completed" });
    const engine = { interrupt: vi.fn() } as unknown as EnginePort;
    terminalZombie.runner = {
      eventPersistence: "host",
      engine,
      dispatcher: new InProcessRunnerCommandDispatcher(engine),
    };
    const noEngine = makeTask();

    await expect(transition.cancelRunningTask(undefined)).resolves.toBe(false);
    await expect(transition.cancelRunningTask(terminalZombie)).resolves.toBe(false);
    await expect(transition.cancelRunningTask(terminalConverged)).resolves.toBe(true);
    await expect(transition.cancelRunningTask(noEngine)).resolves.toBe(false);

    expect(terminalZombie.status).toBe("completed");
    expect(terminalConverged.status).toBe("completed");
    expect(noEngine.status).toBe("running");
  });

  it("retries terminal persistence after a transport failure without interrupting twice", async () => {
    const enqueueTerminalTransitionAndWaitForApplication = vi.fn()
      .mockRejectedValueOnce(new Error("persistence unavailable"))
      .mockImplementation(async (
        _sessionId: string,
        _event: unknown,
        effect: {
          status: string;
          termination_reason: string;
          termination_detail: string | null;
          review_state: string;
          updated_at: string;
        },
      ) => ({
        eventId: 9,
        applied: true,
        canonicalSession: {
          status: effect.status,
          termination_reason: effect.termination_reason,
          termination_detail: effect.termination_detail,
          review_state: effect.review_state,
          last_assistant_text: null,
          termination_event_id: 9,
          updated_at: effect.updated_at,
          last_event_id: 9,
        },
      }));
    const transition = new TaskLifecycleTransition({
      logger: silentLogger,
      persistence: { enqueueTerminalTransitionAndWaitForApplication } as never,
    });
    const task = makeTask({ executionPromise: Promise.resolve() });
    const pendingDelivery = {
      text: "held input",
      user: "user",
      deliveryId: "held-transport-failure",
    };
    task.interventionQueue.push(pendingDelivery);
    const interrupt = vi.fn().mockResolvedValue(true);
    const engine = { interrupt } as unknown as EnginePort;
    task.runner = {
      eventPersistence: "host",
      engine,
      dispatcher: new InProcessRunnerCommandDispatcher(engine),
    };

    const first = await transition.cancelRunningTask(task).then(
      (succeeded) => ({ succeeded }),
      () => ({ succeeded: false }),
    );
    expect(first.succeeded).toBe(false);
    await expect(transition.cancelRunningTask(task)).resolves.toBe(true);

    expect(interrupt).toHaveBeenCalledOnce();
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledTimes(2);
    const terminalEvents = enqueueTerminalTransitionAndWaitForApplication.mock.calls
      .map((call) => call[1] as { _dedupe_key: string; timestamp: number });
    expect(terminalEvents[0]?._dedupe_key).toMatch(/^session_terminal:/);
    expect(terminalEvents[1]?._dedupe_key).toBe(terminalEvents[0]?._dedupe_key);
    expect(terminalEvents[1]?.timestamp).toBe(terminalEvents[0]?.timestamp);
    expect(task.runner).toBeUndefined();
    expect(task.executionPromise).toBeUndefined();
    expect(task.interventionQueue).toEqual([pendingDelivery]);
  });

  it("retries the same stop fence after executor finalization clears the runner", async () => {
    const enqueueTerminalTransitionAndWaitForApplication = vi.fn()
      .mockRejectedValueOnce(new Error("persistence unavailable"))
      .mockImplementation(async (
        _sessionId: string,
        event: {
          status: string;
          termination_reason: string;
          termination_detail: string | null;
          _dedupe_key: string;
          timestamp: number;
        },
      ) => ({
        eventId: 9,
        applied: true,
        canonicalSession: {
          status: event.status,
          termination_reason: event.termination_reason,
          termination_detail: event.termination_detail,
          review_state: "acknowledged",
          last_assistant_text: null,
          termination_event_id: 9,
          updated_at: "2026-05-23T01:05:00.000Z",
          last_event_id: 9,
        },
        canonicalExecutionRegistration: null,
      }));
    const transition = new TaskLifecycleTransition({
      logger: silentLogger,
      persistence: { enqueueTerminalTransitionAndWaitForApplication } as never,
    });
    const pendingDelivery = {
      text: "held input",
      user: "user",
      deliveryId: "held-finalizer-race",
    };
    const interrupt = vi.fn().mockResolvedValue(true);
    const close = vi.fn().mockResolvedValue(undefined);
    const engine = { interrupt, close } as unknown as EnginePort;
    const task = makeTask({
      executionPromise: Promise.resolve(),
      executionRegistration: {
        registrationId: "registration-1",
        executionCommandId: "execute-1",
      },
      interventionQueue: [pendingDelivery],
      runner: {
        eventPersistence: "host",
        engine,
        dispatcher: new InProcessRunnerCommandDispatcher(engine),
      },
    });
    const consumeSuccessfulDeliveries = vi.fn().mockResolvedValue(undefined);
    const finalizer = new TaskExecutorFinalizer({
      lifecycleTransition: transition,
      logger: silentLogger,
    });
    const holdExecutionSlot = TaskExecutor.prototype["holdExecutionSlot"];

    await expect(transition.cancelRunningTask(task)).resolves.toBe(false);
    await holdExecutionSlot.call(
      Object.assign(Object.create(TaskExecutor.prototype), {
        lateFatalEngineErrors: new WeakMap(),
        fatalReadEnded: new WeakMap(),
        turnAccessFailures: new WeakMap(),
        localWebhookRefusals: new WeakMap(),
      }),
      task,
      finalizer.finalize(task, consumeSuccessfulDeliveries),
    );
    await expect(transition.cancelRunningTask(task)).resolves.toBe(true);

    expect(interrupt).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledTimes(2);
    const terminalEvents = enqueueTerminalTransitionAndWaitForApplication.mock.calls
      .map((call) => call[1] as { _dedupe_key: string; timestamp: number });
    expect(terminalEvents[1]?._dedupe_key).toBe(terminalEvents[0]?._dedupe_key);
    expect(terminalEvents[1]?.timestamp).toBe(terminalEvents[0]?.timestamp);
    expect(task.status).toBe("interrupted");
    expect(task.executionRegistration).toBeUndefined();
    expect(task.runner).toBeUndefined();
    expect(task.executionPromise).toBeUndefined();
    expect(task.interventionQueue).toEqual([pendingDelivery]);
    expect(consumeSuccessfulDeliveries).toHaveBeenCalledOnce();
  });

  it("cleans stale local execution after a CAS miss proves canonical terminal", async () => {
    const enqueueTerminalTransitionAndWaitForApplication = vi.fn(async () => ({
      eventId: 9,
      applied: false,
      canonicalSession: {
        status: "interrupted",
        termination_reason: "killed",
        termination_detail: "user_stop",
        review_state: "acknowledged",
        last_assistant_text: null,
        termination_event_id: 9,
        updated_at: "2026-05-23T01:05:00.000Z",
        last_event_id: 9,
      },
    }));
    const transition = new TaskLifecycleTransition({
      logger: silentLogger,
      persistence: { enqueueTerminalTransitionAndWaitForApplication } as never,
    });
    const task = makeTask({ executionPromise: Promise.resolve() });
    const interrupt = vi.fn().mockResolvedValue(true);
    const engine = { interrupt } as unknown as EnginePort;
    task.runner = {
      eventPersistence: "host",
      engine,
      dispatcher: new InProcessRunnerCommandDispatcher(engine),
    };

    await transition.cancelRunningTask(task);

    expect(task.status).toBe("interrupted");
    expect(task.runner).toBeUndefined();
    expect(task.executionPromise).toBeUndefined();
    await expect(transition.cancelRunningTask(task)).resolves.toBe(true);
    expect(interrupt).toHaveBeenCalledOnce();
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledOnce();
  });

  it("retries a CAS miss with canonical active without interrupting twice", async () => {
    const enqueueTerminalTransitionAndWaitForApplication = vi.fn()
      .mockResolvedValueOnce({
        eventId: 9,
        applied: false,
        canonicalSession: {
          status: "running",
          termination_reason: null,
          termination_detail: null,
          review_state: "not_required",
          last_assistant_text: null,
          termination_event_id: null,
          updated_at: "2026-05-23T01:05:00.000Z",
          last_event_id: 9,
        },
      })
      .mockImplementation(async (
        _sessionId: string,
        _event: unknown,
        effect: {
          status: string;
          termination_reason: string;
          termination_detail: string | null;
          review_state: string;
          updated_at: string;
        },
      ) => ({
        eventId: 10,
        applied: true,
        canonicalSession: {
          status: effect.status,
          termination_reason: effect.termination_reason,
          termination_detail: effect.termination_detail,
          review_state: effect.review_state,
          last_assistant_text: null,
          termination_event_id: 10,
          updated_at: effect.updated_at,
          last_event_id: 10,
        },
      }));
    const transition = new TaskLifecycleTransition({
      logger: silentLogger,
      persistence: { enqueueTerminalTransitionAndWaitForApplication } as never,
    });
    const task = makeTask({ executionPromise: Promise.resolve() });
    const interrupt = vi.fn().mockResolvedValue(true);
    const engine = { interrupt } as unknown as EnginePort;
    task.runner = {
      eventPersistence: "host",
      engine,
      dispatcher: new InProcessRunnerCommandDispatcher(engine),
    };

    await expect(transition.cancelRunningTask(task)).resolves.toBe(false);
    expect(task.status).toBe("running");
    expect(task.runner).toBeDefined();
    await expect(transition.cancelRunningTask(task)).resolves.toBe(true);

    expect(interrupt).toHaveBeenCalledOnce();
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledTimes(2);
    expect(task.runner).toBeUndefined();
    expect(task.executionPromise).toBeUndefined();
  });
});

describe("TaskLifecycleTransition completion notification recovery", () => {
  it("notifies the parent when runner death finalization is applied", async () => {
    const completionNotifier = { notify: vi.fn().mockResolvedValue(undefined) };
    const { transition } = makeMocks(completionNotifier);
    const recovery = new TaskRunnerRecovery({
      getTask: vi.fn(),
      loadTask: vi.fn(),
      rememberTask: vi.fn(),
      lifecycleTransition: transition,
      logger: silentLogger,
    });
    const task = makeTask({ callerSessionId: "parent-session" });

    await recovery.markFailure(task, "runner exited");

    expect(completionNotifier.notify).toHaveBeenCalledWith(task);
  });

  it("notifies the parent when closed runner finalization is applied", async () => {
    const completionNotifier = { notify: vi.fn().mockResolvedValue(undefined) };
    const { transition } = makeMocks(completionNotifier);
    const recovery = new TaskRunnerRecovery({
      getTask: vi.fn(),
      loadTask: vi.fn(),
      rememberTask: vi.fn(),
      lifecycleTransition: transition,
      logger: silentLogger,
    });
    const task = makeTask({ callerSessionId: "parent-session" });

    await expect(recovery.projectClosed(task, "runner closed")).resolves.toBe(true);

    expect(completionNotifier.notify).toHaveBeenCalledWith(task);
  });
});

describe("TaskLifecycleTransition.finalizeExternalTask", () => {
  it("records completed result, usage, and final-state side effects", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({ lastAssistantText: "final answer" });

    const result = await transition.finalizeExternalTask(task, {
      result: "done",
      llmUsage: { input_tokens: 1, output_tokens: 2 },
    });

    expect(result).toBe(task);
    expect(task.status).toBe("completed");
    expect(task.result).toBe("done");
    expect(task.error).toBeUndefined();
    expect(task.llmUsage).toEqual({ input_tokens: 1, output_tokens: 2 });
    expect(task.completedAt).toBeInstanceOf(Date);
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledWith(
      "sess-1",
      expect.objectContaining({ type: "session_ended" }),
      expect.objectContaining({
        kind: "terminal_transition",
        status: "completed",
        termination_reason: "completed_ok",
        review_state: "acknowledged",
        last_assistant_text: "final answer",
      }),
    );
  });

  it("enqueues and ACKs session_ended once when finalizing a completed task", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask();

    await transition.finalizeExternalTask(task, { result: "done" });
    await expect(transition.persistExecutorFinalState(task)).resolves.toEqual({
      newlyFinalized: false,
      terminalTransitionApplied: false,
    });

    expect(task.terminationReason).toBe("completed_ok");
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledTimes(1);
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledWith(
      "sess-1",
      expect.objectContaining({
        type: "session_ended",
        status: "completed",
        termination_reason: "completed_ok",
      }),
      expect.objectContaining({
        kind: "terminal_transition",
        status: "completed",
        termination_reason: "completed_ok",
      }),
    );
  });

  it("lets completed_ok outrank a prior limit_hit hint", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({
      pendingTerminationHint: "limit_hit",
      pendingTerminationDetail: "rate limited once",
    });

    await transition.finalizeExternalTask(task, { result: "done" });

    expect(task.terminationReason).toBe("completed_ok");
    expect(enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2]).toMatchObject({
      kind: "terminal_transition",
      termination_reason: "completed_ok",
    });
  });

  it("records error result and clears stale completed result", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({ result: "old" });

    await transition.finalizeExternalTask(task, { error: "boom" });

    expect(task.status).toBe("error");
    expect(task.error).toBe("boom");
    expect(task.result).toBeUndefined();
    expect(task.completedAt).toBeInstanceOf(Date);
    expect(enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2]).toMatchObject({
      status: "error",
      termination_reason: "unknown",
      review_state: "acknowledged",
    });
  });

  it("marks every human-owned terminal result as needs_review", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({
      reviewRequired: true,
      reviewState: "acknowledged",
    });

    await transition.finalizeExternalTask(task, { result: "new result" });

    expect(task.reviewState).toBe("needs_review");
    expect(enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2]).toMatchObject({
      review_state: "needs_review",
    });
  });

  it("auto-acknowledges a non-user terminal result", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({
      callerInfo: { source: "agent", agent_id: "delegator" },
      reviewRequired: false,
      reviewState: "not_required",
    });

    await transition.finalizeExternalTask(task, { result: "delegated result" });

    expect(task.reviewState).toBe("acknowledged");
    expect(enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2]).toMatchObject({
      review_state: "acknowledged",
    });
  });

  it("does not reopen an acknowledged review when finalization is retried", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({
      status: "completed",
      completedAt: new Date("2026-05-23T01:05:00.000Z"),
      terminationReason: "completed_ok",
      terminationDetail: null,
      reviewRequired: true,
      reviewState: "acknowledged",
    });

    await expect(transition.persistExecutorFinalState(task)).resolves.toEqual({
      newlyFinalized: false,
      terminalTransitionApplied: false,
    });

    expect(task.reviewState).toBe("acknowledged");
    expect(enqueueTerminalTransitionAndWaitForApplication).not.toHaveBeenCalled();
  });

  it("uses pending termination hints by precedence for non-completed final states", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({
      pendingTerminationHint: "limit_hit",
      pendingTerminationDetail: "rate limit",
    });

    await transition.finalizeExternalTask(task, { error: "boom" });

    expect(task.terminationReason).toBe("limit_hit");
    expect(enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2]).toMatchObject({
      status: "error",
      termination_reason: "limit_hit",
      termination_detail: "rate limit",
      review_state: "acknowledged",
    });
  });
});

describe("TaskLifecycleTransition.persistExecutorFinalState", () => {
  it("retries a terminal transition that failed before its durable receipt", async () => {
    const projectionFailure = new Error("terminal projection RPC reset");
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    enqueueTerminalTransitionAndWaitForApplication.mockRejectedValueOnce(projectionFailure);
    const task = makeTask({
      status: "completed",
      completedAt: new Date("2026-08-31T11:32:49.000Z"),
    });

    await expect(transition.persistExecutorFinalState(task, true)).rejects.toBe(projectionFailure);
    expect(task.terminationReason).toBe("completed_ok");
    expect(task.terminationEventRecorded).not.toBe(true);

    await expect(transition.persistExecutorFinalState(task, true)).resolves.toEqual({
      newlyFinalized: false,
      terminalTransitionApplied: true,
    });
    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledTimes(2);
    expect(task.terminationEventRecorded).toBe(true);
  });

  it("projects a reaped recovery through the ordinary terminal transition", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({
      status: "error",
      error: "runner exited",
      completedAt: new Date("2026-08-18T00:00:00.000Z"),
      runnerTerminalFact: "reaped",
    });

    await expect(transition.persistExecutorFinalState(task)).resolves.toEqual({
      newlyFinalized: true,
      terminalTransitionApplied: true,
    });

    expect(enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledWith(
      "sess-1",
      expect.objectContaining({ type: "session_ended" }),
      expect.objectContaining({ kind: "terminal_transition", status: "error" }),
    );
  });

  it("persists and broadcasts the existing final status without mutating it", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const completedAt = new Date("2026-05-23T01:05:00.000Z");
    const task = makeTask({ status: "interrupted", completedAt });

    await expect(transition.persistExecutorFinalState(task)).resolves.toEqual({
      newlyFinalized: true,
      terminalTransitionApplied: true,
    });

    expect(task.status).toBe("interrupted");
    expect(task.completedAt).toEqual(completedAt);
    expect(task.terminalEventId).toBe(8);
    expect(enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2]).toMatchObject({
      status: "interrupted",
      termination_reason: "unknown",
      termination_detail: null,
      review_state: "acknowledged",
    });
  });

  it("does not append another terminal effect after it was recorded", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({
      status: "completed",
      terminationReason: "completed_ok",
      terminationEventRecorded: true,
    });

    await expect(transition.persistExecutorFinalState(task)).resolves.toEqual({
      newlyFinalized: false,
      terminalTransitionApplied: false,
    });

    expect(enqueueTerminalTransitionAndWaitForApplication).not.toHaveBeenCalled();
  });

  it("treats a durable terminal receipt as finalized even when a legacy reason is absent", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask({
      status: "completed",
      terminationEventRecorded: true,
      terminalEventId: 41,
    });

    await expect(transition.persistExecutorFinalState(task)).resolves.toEqual({
      newlyFinalized: false,
      terminalTransitionApplied: false,
    });

    expect(task.terminationReason).toBe("completed_ok");
    expect(enqueueTerminalTransitionAndWaitForApplication).not.toHaveBeenCalled();
  });
});

describe("TaskLifecycleTransition shutdown/delete interrupt helpers", () => {
  it("marks running tasks interrupted for shutdown and persists that state", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const task = makeTask();
    const shutdownAt = new Date("2026-05-23T01:10:00.000Z");

    await transition.markRunningTaskInterruptedForShutdown(task, shutdownAt);

    expect(task.status).toBe("interrupted");
    expect(task.completedAt).toEqual(shutdownAt);
    expect(enqueueTerminalTransitionAndWaitForApplication.mock.calls[0]?.[2]).toMatchObject({
      status: "interrupted",
      termination_reason: "killed",
      termination_detail: "shutdown",
      review_state: "acknowledged",
    });
  });

  it("does not mutate terminal tasks during shutdown interrupt preparation", async () => {
    const { transition, enqueueTerminalTransitionAndWaitForApplication } = makeMocks();
    const completedAt = new Date("2026-05-23T01:05:00.000Z");
    const task = makeTask({ status: "completed", completedAt });

    await transition.markRunningTaskInterruptedForShutdown(task, new Date());

    expect(task.status).toBe("completed");
    expect(task.completedAt).toBe(completedAt);
    expect(enqueueTerminalTransitionAndWaitForApplication).not.toHaveBeenCalled();
  });

  it("delete interrupt helper waits for drain and isolates interrupt/drain failures", async () => {
    const { transition } = makeMocks();
    const task = makeTask({
      executionPromise: Promise.reject(new Error("drain rejected")),
    });
    const interrupt = vi.fn().mockRejectedValue(new Error("already closed"));
    const engine = { interrupt } as unknown as EnginePort;
    task.runner = {
      eventPersistence: "host",
      engine,
      dispatcher: new InProcessRunnerCommandDispatcher(engine),
    };

    await expect(transition.interruptAndDrain(task)).resolves.toBeUndefined();

    expect(interrupt).toHaveBeenCalledTimes(1);
  });

  it("shutdown interrupt helper lets callers collect drain without awaiting it", async () => {
    const { transition } = makeMocks();
    let releaseDrain!: () => void;
    const drain = new Promise<void>((resolve) => {
      releaseDrain = resolve;
    });
    const task = makeTask({ executionPromise: drain });
    const interrupt = vi.fn().mockResolvedValue(true);
    const engine = { interrupt } as unknown as EnginePort;
    task.runner = {
      eventPersistence: "host",
      engine,
      dispatcher: new InProcessRunnerCommandDispatcher(engine),
    };

    await transition.interruptForShutdown(task);
    const drainPromise = transition.getDrainPromise(task);

    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(drainPromise).toBeDefined();
    releaseDrain();
    await expect(drainPromise).resolves.toBeUndefined();
  });
});
