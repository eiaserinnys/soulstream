import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { AgentRegistry } from "../../src/agent_registry.js";
import type { ExecutionContextBuilder } from "../../src/context/context_builder.js";
import type { EventPersistence } from "../../src/db/event_persistence.js";
import type { EnginePort, SupportsCodexDetachedCommandRuntime } from "../../src/engine/protocol.js";
import {
  createInProcessTaskRunnerRuntime,
  createTaskRunnerRuntime,
} from "../../src/runner/task_runner_runtime.js";
import type { InterventionMessage, Task } from "../../src/task/task_models.js";
import { AutoResumeTransition } from "../../src/task/task_auto_resume_transition.js";
import { TaskInterventionRoute } from "../../src/task/task_intervention_route.js";
import { TaskExecutorFinalizer } from "../../src/task/task_executor_finalizer.js";
import { TaskLifecycleTransition } from "../../src/task/task_lifecycle_transition.js";
import { buildDeliveryInputUuid } from "@soulstream/wire-schema/delivery";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";

const silentLogger = pino({ level: "silent" });

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function makeTerminalTask(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "s1",
    prompt: "original prompt",
    status: "completed",
    profileId: "codex-default",
    createdAt: new Date("2026-05-23T01:00:00.000Z"),
    completedAt: new Date("2026-05-23T01:05:00.000Z"),
    lastEventId: 7,
    terminalEventId: 6,
    lastReadEventId: 3,
    result: "old result",
    error: "old error",
    interventionQueue: [],
    metadata: [],
    ...overrides,
  };
}

describe("AutoResumeTransition", () => {
  it("keeps original conversation text on the user event during auto-resume", async () => {
    const task = makeTerminalTask();
    const persistenceDouble = makeEventPersistenceTestDouble();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });

    await transition.resume(
      task,
      {
        text: "visible\n\nagent context",
        conversationText: "visible",
        user: "u",
      },
      vi.fn(),
    );

    const userMessage = persistenceDouble.enqueueEvent.mock.calls
      .map(([, event]) => event)
      .find((event) => event.type === "user_message");
    expect(userMessage).toMatchObject({
      type: "user_message",
      text: "visible\n\nagent context",
      _conversation_text: "visible",
    });
  });

  it("keys the resumed user event by the delivery input when the message carries a delivery id", async () => {
    const task = makeTerminalTask();
    const persistenceDouble = makeEventPersistenceTestDouble();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });

    await transition.resume(task, {
      text: "retry",
      user: "u",
      deliveryId: "delivery-1",
    }, vi.fn());

    const userMessage = persistenceDouble.enqueueEvent.mock.calls
      .map(([, event]) => event)
      .find((event) => event.type === "user_message");
    expect((userMessage as Record<string, unknown> | undefined)?._dedupe_key)
      .toBe("delivery_input:delivery-1");
  });

  it("persists a delivery input once across rejected resume attempts", async () => {
    const task = makeTerminalTask({ status: "interrupted" });
    const double = makeEventPersistenceTestDouble();
    const enqueueEvent = vi.spyOn(double.persistence, "enqueueEvent");
    const rejected = {
      eventId: 9,
      applied: false,
      rejectionReason: "worktree_not_ready",
      canonicalSession: {
        status: "interrupted",
        termination_reason: null,
        termination_detail: null,
        review_state: "not_required",
        last_assistant_text: null,
        termination_event_id: null,
        updated_at: "2026-11-15T00:00:00.000Z",
        last_event_id: 9,
      },
    };
    double.enqueueRunningTransitionAndWaitForApplication.mockResolvedValue(rejected);
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: double.persistence,
    });
    const message = { text: "retry", user: "u", deliveryId: "delivery-1" };

    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(transition.resume(task, message, vi.fn()))
        .rejects.toThrow("auto-resume running transition rejected");
    }

    expect(double.enqueueRunningTransitionAndWaitForApplication).toHaveBeenCalledTimes(2);
    expect(enqueueEvent.mock.calls.filter(([, event]) =>
      event.type === "user_message" &&
      (event as Record<string, unknown>)._dedupe_key === "delivery_input:delivery-1"
    )).toHaveLength(1);
  });

  it("retries a delivery input when its first persistence attempt fails", async () => {
    const task = makeTerminalTask({ status: "interrupted" });
    const double = makeEventPersistenceTestDouble();
    const enqueueEvent = vi.spyOn(double.persistence, "enqueueEvent")
      .mockRejectedValueOnce(new Error("events DB unavailable"));
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: double.persistence,
    });
    const message = { text: "retry", user: "u", deliveryId: "delivery-1" };

    await expect(transition.resume(task, message, vi.fn()))
      .rejects.toThrow("events DB unavailable");
    await expect(transition.resume(task, message, vi.fn()))
      .resolves.toEqual({ autoResumed: true });

    expect(enqueueEvent.mock.calls.filter(([, event]) =>
      event.type === "user_message" &&
      (event as Record<string, unknown>)._dedupe_key === "delivery_input:delivery-1"
    )).toHaveLength(2);
  });

  it("leaves the resumed user event unkeyed when the message has no delivery id", async () => {
    const task = makeTerminalTask();
    const persistenceDouble = makeEventPersistenceTestDouble();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });

    await transition.resume(task, {
      text: "resume",
      user: "u",
    }, vi.fn());

    const userMessage = persistenceDouble.enqueueEvent.mock.calls
      .map(([, event]) => event)
      .find((event) => event.type === "user_message");
    expect((userMessage as Record<string, unknown> | undefined)?._dedupe_key)
      .toBeUndefined();
  });

  it.each(["slack", "browser", "soul-app"])(
    "starts persistent resume observation for %s after the saved input without waiting for it",
    async (source) => {
    const task = makeTerminalTask({
      persistent: true,
      persistentGeneration: {
        number: 1,
        pending: {
          number: 2,
          reason: "requested",
          requestedAt: "2026-10-05T18:00:00.000Z",
          targetModelPreset: "claude-sigma",
        },
      },
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    const observation = deferred<void>();
    const order: string[] = [];
    const observePersistentResume = vi.fn(() => {
      order.push("observe");
      return observation.promise;
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      order.push("resume");
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
      observePersistentResume,
    });

    await expect(transition.resume(
      task,
      {
        text: "use the saved project notes",
        user: "u",
        deliveryId: "delivery-1",
        callerInfo: { source } as NonNullable<Parameters<typeof transition.resume>[1]["callerInfo"]>,
      },
      onResume,
    )).resolves.toEqual({ autoResumed: true });

    expect(order).toEqual(["observe", "resume"]);
    expect(observePersistentResume).toHaveBeenCalledWith({
      sessionId: "s1",
      inputId: buildDeliveryInputUuid("delivery-1"),
      request: "use the saved project notes",
    });
    expect(persistenceDouble.enqueueEvent).toHaveBeenNthCalledWith(
      2,
      "s1",
      expect.objectContaining({ type: "user_message", input_id: buildDeliveryInputUuid("delivery-1") }),
    );
    expect(onResume).toHaveBeenCalled();
    observation.resolve();
    },
  );

  it.each([
    ["agent source", { source: "agent" }, true, true],
    ["missing source", undefined, true, true],
    ["non-persistent session", { source: "browser" }, false, true],
    ["queued message", { source: "browser" }, true, false],
  ])("skips persistent observation for %s", async (_label, callerInfo, persistent, publishUserMessage) => {
    const task = makeTerminalTask({ persistent });
    const observePersistentResume = vi.fn(async () => undefined);
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: makeEventPersistenceTestDouble(undefined, [], {
        capabilityProfile: "execution_registration",
      }).persistence,
      observePersistentResume,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    await transition.resume(
      task,
      {
        text: "resume",
        user: "u",
        deliveryId: "delivery-1",
        ...(callerInfo === undefined ? {} : {
          callerInfo: callerInfo as NonNullable<Parameters<typeof transition.resume>[1]["callerInfo"]>,
        }),
      },
      onResume,
      { publishUserMessage },
    );

    expect(observePersistentResume).not.toHaveBeenCalled();
  });

  it("skips observation when the created user_message has no input_id", async () => {
    const task = makeTerminalTask({ persistent: true });
    const observePersistentResume = vi.fn(async () => undefined);
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: makeEventPersistenceTestDouble(undefined, [], {
        capabilityProfile: "execution_registration",
      }).persistence,
      observePersistentResume,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    await transition.resume(task, {
      text: "resume without delivery identity",
      user: "u",
      callerInfo: { source: "browser" },
    }, onResume);

    expect(observePersistentResume).not.toHaveBeenCalled();
  });

  it("does not send a system cache keepalive input to the persistent Jev observer", async () => {
    const task = makeTerminalTask({ persistent: true });
    const observePersistentResume = vi.fn(async () => undefined);
    const persistence = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistence.persistence,
      observePersistentResume,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    await transition.resume(task, {
      text: "캐시 유지용 호출입니다. 도구를 쓰지 말고 '[SILENT]'만 답하십시오.",
      user: "Soulstream Scheduler",
      callerInfo: { source: "system", user_id: "soulstream-scheduler" },
      purpose: "cache_keepalive",
    }, onResume);

    expect(observePersistentResume).not.toHaveBeenCalled();
    expect(persistence.enqueueEvent).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        purpose: "cache_keepalive",
      }),
    );
  });

  it("skips observation when the original status was initializing", async () => {
    const task = makeTerminalTask({ status: "initializing", persistent: true });
    const observePersistentResume = vi.fn(async () => undefined);
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: makeEventPersistenceTestDouble(undefined, [], {
        capabilityProfile: "execution_registration",
      }).persistence,
      observePersistentResume,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    await transition.resume(task, {
      text: "resume initializing session",
      user: "u",
      deliveryId: "delivery-1",
      callerInfo: { source: "browser" },
    }, onResume);

    expect(observePersistentResume).not.toHaveBeenCalled();
  });

  it("accepts an already-running ownerless session through the non-terminal transition", async () => {
    const task = makeTerminalTask({
      status: "running",
      completedAt: undefined,
      terminalEventId: undefined,
      result: undefined,
      error: undefined,
      persistent: true,
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    persistenceDouble.enqueueRunningTransitionAndWaitForApplication
      .mockImplementationOnce(async (_sessionId, input) => ({
        eventId: 8,
        applied: input.expectedTerminalEventId === undefined,
        canonicalSession: {
          status: "running",
          termination_reason: null,
          termination_detail: null,
          review_state: input.reviewState,
          last_assistant_text: null,
          termination_event_id: null,
          updated_at: "2026-09-01T00:00:00.000Z",
          last_event_id: 8,
        },
      }));
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });
    const observePersistentResume = vi.fn(async () => undefined);
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
      observePersistentResume,
    });

    await expect(transition.resume(
      task,
      {
        text: "resume ownerless running",
        user: "u",
        deliveryId: "delivery-1",
        callerInfo: { source: "browser" },
      },
      onResume,
    )).resolves.toEqual({ autoResumed: true });

    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication)
      .toHaveBeenCalledWith("s1", expect.not.objectContaining({
        expectedTerminalEventId: expect.anything(),
      }));
    expect(observePersistentResume).not.toHaveBeenCalled();
    expect(onResume).toHaveBeenCalledWith(task, expect.any(Object));
  });

  it("rejects direct auto-resume while a running session has live execution evidence", async () => {
    const close = vi.fn(async () => undefined);
    const runner = createInProcessTaskRunnerRuntime({
      backendId: "codex",
      workspaceDir: "/tmp/codex-work",
      async *execute(): AsyncIterable<never> {},
      interrupt: vi.fn(async () => true),
      close,
    } as unknown as EnginePort);
    vi.spyOn(runner.dispatcher, "hasActiveExecution").mockReturnValue(true);
    const task = makeTerminalTask({
      status: "running",
      completedAt: undefined,
      terminalEventId: undefined,
      runner,
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    const onResume = vi.fn();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });

    await expect(transition.resume(
      task,
      { text: "must stay on the live turn", user: "u" },
      onResume,
    )).rejects.toThrow("auto-resume running transition rejected");

    expect(close).not.toHaveBeenCalled();
    expect(persistenceDouble.enqueueEvent).not.toHaveBeenCalled();
    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication)
      .not.toHaveBeenCalled();
    expect(onResume).not.toHaveBeenCalled();
  });

  it("[A1] resumes through the durable running transition without ownership activation", async () => {
    const task = makeTerminalTask({ status: "error" });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    const recordExecutionRegistrationAndWaitForApplication = vi.fn();
    const persistence = Object.assign(persistenceDouble.persistence, {
      recordExecutionRegistrationAndWaitForApplication,
    });
    const startNewExecution = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      expect(resumedTask.status).toBe("initializing");
      expect(resumedTask.executionActivation).toBe(activation);
      expect(resumedTask.pendingExecutionExpectedTerminalEventId).toBeUndefined();
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      startNewExecution(resumedTask, activation);
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence,
    });

    await expect(
      transition.resume(task, { text: "owned resume", user: "u" }, onResume),
    ).resolves.toEqual({ autoResumed: true });

    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onResume).toHaveBeenCalledWith(task, expect.any(Object));
    expect(startNewExecution).toHaveBeenCalledTimes(1);
    expect(startNewExecution).toHaveBeenCalledWith(task, expect.any(Object));
    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication)
      .toHaveBeenCalledTimes(1);
    expect(recordExecutionRegistrationAndWaitForApplication).not.toHaveBeenCalled();
  });

  it("fences a resume running transition to the terminal revision captured before async metadata work", async () => {
    const task = makeTerminalTask();
    let releaseMetadata!: () => void;
    const metadataBlocked = new Promise<void>((resolve) => { releaseMetadata = resolve; });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    const enqueueMetadataEffect = vi.fn(async () => await metadataBlocked);
    const persistence = Object.assign(persistenceDouble.persistence, {
      recordExecutionRegistrationAndWaitForApplication: vi.fn(),
      enqueueMetadataEffect,
    });
    const transition = new AutoResumeTransition({ logger: silentLogger, persistence });
    const onResume = vi.fn();

    const resuming = transition.resume(task, {
      text: "fenced resume",
      user: "u",
      callerInfo: { source: "browser", display_name: "Alice" },
    }, onResume);
    await vi.waitFor(() => expect(enqueueMetadataEffect).toHaveBeenCalledOnce());
    task.terminalEventId = 99;
    releaseMetadata();
    await resuming;

    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication)
      .toHaveBeenCalledWith("s1", expect.objectContaining({
        expectedTerminalEventId: 6,
      }));
    expect(task.pendingExecutionExpectedTerminalEventId).toBeUndefined();
    expect(onResume).toHaveBeenCalledOnce();
  });

  it("promotes resume through one durable running effect without a direct status broadcast", async () => {
    const order: string[] = [];
    const task = makeTerminalTask();
    const callerInfo = { source: "slack", display_name: "Alice" };

    const appendMetadata = vi.fn(async () => {
      order.push("appendMetadata");
      return 1;
    });
    const enqueueEvent = vi.fn(async (_sessionId, event, effect) => {
      order.push("enqueueEvent");
      expect(event).toMatchObject({
        type: "user_message",
        user: "Alice",
        text: "resume text",
        caller_info: callerInfo,
        attachments: ["/tmp/a.png"],
        input_id: buildDeliveryInputUuid("resume-delivery"),
      });
      expect(effect).toBeUndefined();
      expect((event as Record<string, unknown>)._event_id).toBeUndefined();
      return { source_seq: 1 };
    });
    const enqueueRunningTransition = vi.fn(async (_sessionId, input) => {
      order.push("enqueueRunningTransition");
      expect(input).toMatchObject({
        reviewState: "not_required",
        transitionId: "resume:7",
        expectedTerminalEventId: 6,
      });
      return { source_seq: 2 };
    });
    const enqueueRunningTransitionAndWaitForApplication = vi.fn(
      async (sessionId, input) => {
        await enqueueRunningTransition(sessionId, input);
        return {
          eventId: 8,
          applied: true,
          canonicalSession: {
            status: "running",
            termination_reason: null,
            termination_detail: null,
            review_state: "not_required",
            last_assistant_text: null,
            termination_event_id: null,
            updated_at: "2026-08-11T00:00:00.000Z",
            last_event_id: 8,
          },
        };
      },
    );
    const handleSideEffects = vi.fn(async (_sessionId, event, handledTask) => {
      order.push("handleSideEffects");
      expect(handledTask).toBe(task);
      expect(task.lastEventId).toBe(7);
      expect((event as Record<string, unknown>)._event_id).toBeUndefined();
    });
    const persistence = {
      enqueueEvent,
      enqueueRunningTransition,
      enqueueRunningTransitionAndWaitForApplication,
      handleSideEffects,
      enqueueMetadataEffect: appendMetadata,
    } as unknown as EventPersistence;

    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      order.push("onResume");
      expect(resumedTask).toBe(task);
      expect(resumedTask.status).toBe("initializing");
      expect(resumedTask.interventionQueue).toHaveLength(1);
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    await expect(
      transition.resume(task, {
        text: "resume text",
        user: "alice",
        callerInfo,
        attachmentPaths: ["/tmp/a.png"],
        deliveryId: "resume-delivery",
      }, onResume),
    ).resolves.toEqual({ autoResumed: true });

    expect(order).toEqual([
      "appendMetadata",
      "enqueueEvent",
      "enqueueRunningTransition",
      "handleSideEffects",
      "onResume",
    ]);
    expect(task.prompt).toBe("resume text");
    expect(task.clientId).toBe("alice");
    expect(task.callerInfo).toBe(callerInfo);
    expect(task.attachmentPaths).toEqual(["/tmp/a.png"]);
    expect(enqueueEvent).toHaveBeenCalledTimes(1);
    expect(enqueueRunningTransition).toHaveBeenCalledTimes(1);
    expect(handleSideEffects).toHaveBeenCalledTimes(1);
    expect(task.metadata).toContainEqual({ type: "caller_info", value: callerInfo });
    expect(appendMetadata).toHaveBeenCalledWith("s1", {
      type: "caller_info",
      value: callerInfo,
    });
  });

  it("carries attachment ids and bindings into the auto-resume user_message", async () => {
    const bindings = [
      { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
    ];
    const task = makeTerminalTask({
      attachmentPaths: ["/tmp/old.png"],
      attachmentIds: ["old-id"],
      attachmentBindings: [
        { attachment_id: "old-id", node_id: "node-old", path: "/tmp/old.png" },
      ],
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    await expect(
      transition.resume(task, {
        text: "next turn",
        user: "u",
        attachmentPaths: ["/tmp/a.png"],
        attachmentIds: ["att-a"],
        attachmentBindings: bindings,
      }, onResume),
    ).resolves.toEqual({ autoResumed: true });

    expect(persistenceDouble.enqueueEvent).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        text: "next turn",
        attachment_ids: ["att-a"],
        attachment_count: 1,
        attachments: ["/tmp/a.png"],
      }),
    );
    expect(task.attachmentIds).toEqual(["att-a"]);
    expect(task.attachmentBindings).toEqual(bindings);
  });

  it("clears the previous turn attachments when the resume message has none", async () => {
    const task = makeTerminalTask({
      attachmentPaths: ["/tmp/old.png"],
      attachmentIds: ["old-id"],
      attachmentBindings: [
        { attachment_id: "old-id", node_id: "node-old", path: "/tmp/old.png" },
      ],
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    await expect(
      transition.resume(task, { text: "plain next turn", user: "u" }, onResume),
    ).resolves.toEqual({ autoResumed: true });

    expect(task.attachmentPaths).toEqual([]);
    expect(task.attachmentIds).toEqual([]);
    expect(task.attachmentBindings).toEqual([]);
    const [sessionId, event] = persistenceDouble.enqueueEvent.mock.calls[0]!;
    expect(sessionId).toBe("s1");
    expect(event).not.toHaveProperty("attachment_ids");
  });

  it("keeps the local task on the canonical terminal row when resume CAS is rejected", async () => {
    const task = makeTerminalTask({
      status: "interrupted",
      terminationReason: "killed",
      terminationDetail: "operator stop",
      reviewState: "needs_review",
      lastAssistantText: "canonical answer",
      persistent: true,
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "legacy_transition_only",
    });
    persistenceDouble.enqueueRunningTransitionAndWaitForApplication
      .mockResolvedValueOnce({
        eventId: 9,
        applied: false,
        canonicalSession: {
          status: "interrupted",
          termination_reason: "killed",
          termination_detail: "operator stop",
          review_state: "needs_review",
          last_assistant_text: "canonical answer",
          termination_event_id: 6,
          updated_at: "2026-08-11T00:00:00.000Z",
          last_event_id: 9,
        },
    });
    const onResume = vi.fn();
    const observePersistentResume = vi.fn(async () => undefined);
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
      observePersistentResume,
    });

    await expect(
      transition.resume(task, {
        text: "resume",
        user: "u",
        deliveryId: "delivery-1",
        callerInfo: { source: "browser" },
      }, onResume),
    ).rejects.toThrow("auto-resume running transition rejected");

    expect(task).toMatchObject({
      status: "interrupted",
      terminationReason: "killed",
      terminationDetail: "operator stop",
      reviewState: "needs_review",
      terminalEventId: 6,
      lastEventId: 9,
      lastAssistantText: "canonical answer",
    });
    expect(task.completedAt?.toISOString()).toBe("2026-08-11T00:00:00.000Z");
    expect(onResume).not.toHaveBeenCalled();
    expect(observePersistentResume).not.toHaveBeenCalled();
  });

  it("resumes on the next message after a rejected resume leaves a running row with no runner", async () => {
    const task = makeTerminalTask({
      terminalEventId: undefined,
      executionRegistration: {
        registrationId: "registration-old",
        executionCommandId: "execute-old",
      },
    });
    const persistenceDouble = makeEventPersistenceTestDouble();
    persistenceDouble.enqueueRunningTransitionAndWaitForApplication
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
          updated_at: "2026-12-23T15:09:08.426Z",
          last_event_id: 9,
        },
      });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const deliver = vi.fn();
    const route = new TaskInterventionRoute({
      getTask: () => task,
      loadEvictedTask: async () => null,
      rememberTask: vi.fn(),
      runningInterventionTransition: { deliver, queueOnly: vi.fn() },
      autoResumeTransition: transition,
    });
    const onResume = vi.fn((_task: Task, activation?: Task["executionActivation"]) => {
      activation?.resolve();
    });
    const send = (text: string) =>
      route.addIntervention({ agentSessionId: "s1", text, user: "u" }, onResume);

    await expect(send("first")).rejects.toThrow("auto-resume running transition rejected");
    expect(task.status).toBe("running");

    await expect(send("second")).resolves.toEqual({ autoResumed: true });
    expect(deliver).not.toHaveBeenCalled();
    expect(onResume).toHaveBeenCalledOnce();
    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication.mock.calls[1]![1])
      .not.toHaveProperty("expectedTerminalEventId");
  });

  it("rejects auto-resume before changing task state when user_message persistence fails", async () => {
    const task = makeTerminalTask({ status: "interrupted" });
    const enqueueEvent = vi.fn().mockRejectedValue(new Error("events DB unavailable"));
    const onResume = vi.fn();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: {
        enqueueEvent,
        handleSideEffects: vi.fn(),
      } as unknown as EventPersistence,
    });

    await expect(
      transition.resume(task, { text: "resume", user: "u" }, onResume),
    ).rejects.toThrow("events DB unavailable");

    expect(task.status).toBe("interrupted");
    expect(task.interventionQueue).toEqual([]);
    expect(onResume).not.toHaveBeenCalled();
  });

  it("rejects auto-resume before side effects when the persisted profile is unavailable", async () => {
    const task = makeTerminalTask({ status: "interrupted", profileId: "missing-profile" });
    const onResume = vi.fn();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      agentRegistry: { get: vi.fn().mockReturnValue(undefined) } as unknown as AgentRegistry,
    });

    await expect(
      transition.resume(task, { text: "resume", user: "u" }, onResume),
    ).rejects.toThrow("unknown agent profile missing-profile");

    expect(task.status).toBe("interrupted");
    expect(task.interventionQueue).toEqual([]);
    expect(onResume).not.toHaveBeenCalled();
  });

  it("accepts the session profile snapshot when the mutable registry no longer has the profile", async () => {
    const task = makeTerminalTask({
      profileId: "db-profile",
      agentProfileSnapshot: {
        id: "db-profile",
        name: "DB Profile",
        backend: "codex",
        workspace_dir: "/tmp/db-profile",
      },
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      expect(resumedTask.executionActivation).toBe(activation);
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });
    const transition = new AutoResumeTransition({
      persistence: makeEventPersistenceTestDouble(undefined, [], {
        capabilityProfile: "execution_registration",
      }).persistence,
      logger: silentLogger,
      agentRegistry: { get: vi.fn().mockReturnValue(undefined) } as unknown as AgentRegistry,
    });

    await expect(
      transition.resume(task, { text: "resume", user: "u" }, onResume),
    ).resolves.toEqual({ autoResumed: true });
    expect(onResume).toHaveBeenCalledWith(task, expect.any(Object));
  });

  it("clears termination state so a resumed turn can finalize with a fresh session_ended event", async () => {
    const task = makeTerminalTask({
      terminationReason: "completed_ok",
      terminationDetail: null,
      pendingTerminationHint: "limit_hit",
      pendingTerminationDetail: "stale limit",
      terminationEventRecorded: true,
      rateLimitStopInfo: {
        rateLimitType: "seven_day",
        resetsAt: "2026-09-26T08:23:50.000Z",
      },
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "legacy_transition_only",
    });
    const autoResume = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const lifecycle = new TaskLifecycleTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });

    await autoResume.resume(task, { text: "retry", user: "u" }, vi.fn());
    expect(task.rateLimitStopInfo).toBeUndefined();
    task.pendingTerminationHint = "limit_hit";
    task.pendingTerminationDetail = "fresh limit";
    await lifecycle.finalizeExternalTask(task, { error: "rate limited" });

    expect(persistenceDouble.enqueueEvent).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ type: "user_message", text: "retry" }),
    );
    expect(persistenceDouble.enqueueRunningTransition).toHaveBeenCalledTimes(1);
    expect(task.terminationReason).toBe("limit_hit");
    expect(task.terminationDetail).toBe("fresh limit");
    expect(task.terminationEventRecorded).toBe(true);
    expect(persistenceDouble.enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "session_ended",
        termination_reason: "limit_hit",
      }),
      expect.objectContaining({
        kind: "terminal_transition",
        termination_reason: "limit_hit",
      }),
    );
  });

  it("resumes from the terminal fact applied while the previous execution drains", async () => {
    const drain = deferred<void>();
    const task = makeTerminalTask({
      status: "initializing",
      terminalEventId: undefined,
      executionPromise: drain.promise,
    });
    const persistenceDouble = makeEventPersistenceTestDouble();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const onResume = vi.fn((resumedTask: Task) => {
      expect(resumedTask.status).toBe("initializing");
    });

    const resuming = transition.resume(task, { text: "redelivered", user: "u" }, onResume);
    expect(task.status).toBe("initializing");
    expect(task.executionActivation).toBeDefined();
    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication).not.toHaveBeenCalled();
    task.status = "error";
    task.terminalEventId = 8;
    task.lastEventId = 9;
    drain.resolve();
    await resuming;

    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication)
      .toHaveBeenCalledWith("s1", expect.objectContaining({
        transitionId: "resume:9",
        expectedTerminalEventId: 8,
      }));
    expect(onResume).toHaveBeenCalledOnce();
  });

  it("restores the drained terminal when preparation fails before the running transition", async () => {
    const drain = deferred<void>();
    const task = makeTerminalTask({
      status: "initializing",
      terminalEventId: undefined,
      executionPromise: drain.promise,
    });
    const persistenceDouble = makeEventPersistenceTestDouble();
    const observedStatuses: Task["status"][] = [];
    const transitionError = new Error("running transition failed");
    persistenceDouble.enqueueRunningTransitionAndWaitForApplication.mockImplementationOnce(async () => {
      observedStatuses.push(task.status);
      throw transitionError;
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const onResume = vi.fn();
    const resuming = transition.resume(task, { text: "redelivered", user: "u" }, onResume, {
      publishUserMessage: false,
    });
    task.status = "error";
    task.terminalEventId = 8;
    task.lastEventId = 9;
    drain.resolve();

    await expect(resuming).rejects.toBe(transitionError);
    expect(observedStatuses).toEqual(["initializing"]);
    expect(task.status).toBe("error");
    expect(task.terminalEventId).toBe(8);
    expect(onResume).not.toHaveBeenCalled();
  });

  it("restores the drained terminal when admission fails after the running transition", async () => {
    const drain = deferred<void>();
    const task = makeTerminalTask({
      status: "initializing",
      terminalEventId: undefined,
      executionPromise: drain.promise,
    });
    const persistenceDouble = makeEventPersistenceTestDouble();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const admissionError = new Error("admission failed");
    const resuming = transition.resume(task, { text: "redelivered", user: "u" }, vi.fn(), {
      afterRunningTransition: vi.fn().mockRejectedValue(admissionError),
    });
    task.status = "error";
    task.terminationReason = "error_aborted";
    task.terminationDetail = "replayed terminal";
    task.terminalEventId = 8;
    task.lastEventId = 9;
    drain.resolve();

    await expect(resuming).rejects.toBe(admissionError);
    expect(persistenceDouble.enqueueTerminalTransitionAndWaitForApplication)
      .toHaveBeenCalledWith("s1", expect.objectContaining({
        status: "error",
        termination_reason: "error_aborted",
        termination_detail: "replayed terminal",
        _dedupe_key: "resume_compensation:s1:9",
      }), expect.objectContaining({ status: "error" }));
    expect(task.status).toBe("error");
    expect(task.terminationDetail).toBe("replayed terminal");
  });

  it("clears a stale drained engine before resuming the next user turn", async () => {
    const order: string[] = [];
    const close = vi.fn(async () => {
      order.push("close");
    });
    const engine = {
      backendId: "claude",
      workspaceDir: "/tmp/claude-work",
      execute: vi.fn(),
      interrupt: vi.fn(),
      close,
    } as unknown as EnginePort;
    const task = makeTerminalTask({
      runner: createInProcessTaskRunnerRuntime(engine),
      executionPromise: Promise.resolve(),
    });
    const persistenceDouble = makeEventPersistenceTestDouble(
      async () => {
        order.push("handleSideEffects");
      },
      [],
      { capabilityProfile: "execution_registration" },
    );

    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const onResume = vi.fn((resumedTask: Task) => {
      order.push("onResume");
      expect(resumedTask.runner).toBeUndefined();
      expect(resumedTask.executionPromise).toBeUndefined();
    });

    await transition.resume(
      task,
      {
        text: "resume",
        user: "u",
      },
      onResume,
    );

    expect(close).toHaveBeenCalledTimes(1);
    expect(task.runner).toBeUndefined();
    expect(task.executionPromise).toBeUndefined();
    expect(order).toEqual([
      "close",
      "handleSideEffects",
      "onResume",
    ]);
  });

  it("preserves a runner retained for Claude background work across auto-resume", async () => {
    const close = vi.fn(async () => undefined);
    const engine = {
      backendId: "claude",
      workspaceDir: "/tmp/claude-work",
      execute: vi.fn(),
      interrupt: vi.fn(),
      close,
    } as unknown as EnginePort;
    const runner = createInProcessTaskRunnerRuntime(engine);
    const task = makeTerminalTask({
      runner,
      runnerRetainedForDetachedWork: true,
      executionPromise: Promise.resolve(),
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: makeEventPersistenceTestDouble(undefined, [], {
        capabilityProfile: "execution_registration",
      }).persistence,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      expect(resumedTask.runner).toBe(runner);
      expect(resumedTask.runnerRetainedForDetachedWork).toBe(true);
      expect(resumedTask.executionPromise).toBeUndefined();
      expect(resumedTask.executionActivation).toBe(activation);
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    await transition.resume(task, { text: "runtime result", user: "system" }, onResume);

    expect(close).not.toHaveBeenCalled();
    expect(onResume).toHaveBeenCalledWith(task, expect.any(Object));
  });

  it("lets foreground activation beat a deferred expired-result query", async () => {
    const activity = deferred<{
      activeForegroundCount: number;
      detachedRunningCount: number;
      retainedTerminalResultCount: number;
      earliestRetainedTerminalDeadlineAtMs: null;
    }>();
    const query = vi.fn(() => activity.promise);
    const close = vi.fn(async () => undefined);
    const engine = {
      backendId: "codex",
      workspaceDir: "/tmp/codex-work",
      codexDetachedCommandRuntime: true,
      codexDetachedCommandActivity: query,
      intervene: async () => ({
        status: "not_delivered",
        mechanism: "unsupported",
        reason: "not_supported",
      } as const),
      async *execute(): AsyncIterable<never> {},
      interrupt: vi.fn(async () => true),
      close: vi.fn(async () => undefined),
    } satisfies EnginePort & SupportsCodexDetachedCommandRuntime;
    const runner = createTaskRunnerRuntime(engine, {
      close,
      registrationId: () => "registration-a",
      activeExecutionCommandId: () => undefined,
      hasActiveExecution: () => false,
    } as never);
    const task = makeTerminalTask({
      runner,
      runnerRetainedForDetachedWork: true,
      terminationReason: "completed_ok",
      terminationEventRecorded: true,
      terminalEventId: 6,
    });
    const finalizer = new TaskExecutorFinalizer({
      lifecycleTransition: {
        persistExecutorFinalState: vi.fn(),
        notifyCompletionIfApplied: vi.fn(),
      },
      logger: silentLogger,
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "execution_registration",
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const onResume = vi.fn((
      resumedTask: Task,
      activation?: NonNullable<Task["executionActivation"]>,
    ) => {
      resumedTask.status = "running";
      resumedTask.executionActivation = undefined;
      activation!.resolve();
    });

    const release = finalizer.releaseExpiredRetainedRunner(
      task,
      "registration-a",
      true,
    );
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
    const resumed = transition.resume(
      task,
      { text: "foreground wins", user: "u" },
      onResume,
    );
    expect(task.status).toBe("initializing");
    expect(task.executionActivation).toBeDefined();
    activity.resolve({
      activeForegroundCount: 0,
      detachedRunningCount: 0,
      retainedTerminalResultCount: 0,
      earliestRetainedTerminalDeadlineAtMs: null,
    });

    await expect(release).resolves.toBe("not_released");
    await expect(resumed).resolves.toEqual({ autoResumed: true });
    expect(close).not.toHaveBeenCalled();
    expect(task.runner).toBe(runner);
    expect(task.runnerReleaseClaim).toBeUndefined();
  });

  it("auto-acknowledges a needs_review result before terminal follow-up resumes", async () => {
    const task = makeTerminalTask({
      reviewRequired: true,
      reviewState: "needs_review",
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "legacy_transition_only",
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });

    await transition.resume(task, { text: "follow up", user: "human" }, vi.fn());

    expect(task.reviewState).toBe("acknowledged");
    expect(persistenceDouble.enqueueEvent).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
      }),
    );
    expect(persistenceDouble.enqueueRunningTransition).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        reviewState: "acknowledged",
        expectedTerminalEventId: 6,
      }),
    );
  });

  it("restores the terminal task when post-transition durable admission fails", async () => {
    const task = makeTerminalTask({
      terminationReason: "completed_ok",
      terminationDetail: null,
      terminationEventRecorded: true,
      reviewState: "needs_review",
      lastAssistantText: "completed answer",
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "legacy_transition_only",
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const admissionError = new Error("notification outbox already exists");
    const onResume = vi.fn();

    await expect(transition.resume(
      task,
      { text: "redelivered completion", user: "agent" },
      onResume,
      {
        afterRunningTransition: vi.fn().mockRejectedValue(admissionError),
      },
    )).rejects.toBe(admissionError);

    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication)
      .toHaveBeenCalledOnce();
    expect(persistenceDouble.enqueueTerminalTransitionAndWaitForApplication)
      .toHaveBeenCalledWith(
        "s1",
        expect.objectContaining({
          type: "session_ended",
          status: "completed",
          termination_reason: "completed_ok",
        }),
        expect.objectContaining({
          kind: "terminal_transition",
          status: "completed",
          termination_reason: "completed_ok",
          review_state: "needs_review",
          last_assistant_text: "completed answer",
        }),
      );
    expect(task.status).toBe("completed");
    expect(task.terminationEventRecorded).toBe(true);
    expect(task.terminalEventId).not.toBe(6);
    expect(task.executionActivation).toBeUndefined();
    expect(onResume).not.toHaveBeenCalled();
  });

  it("compensates the durable running transition when execution admission rejects", async () => {
    const task = makeTerminalTask({
      terminationReason: "completed_ok",
      terminationDetail: null,
      terminationEventRecorded: true,
      reviewState: "needs_review",
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "legacy_transition_only",
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });
    const admissionError = new Error("execution generation record rejected");
    let activation!: NonNullable<Task["executionActivation"]>;

    await transition.resume(
      task,
      { text: "retry after restart", user: "agent" },
      (_resumedTask, startedActivation) => {
        activation = startedActivation!;
        activation.reject(admissionError);
      },
    );

    await expect(activation.promise).rejects.toBe(admissionError);
    await vi.waitFor(() => {
      expect(persistenceDouble.enqueueTerminalTransitionAndWaitForApplication)
        .toHaveBeenCalledOnce();
    });
    expect(task.status).toBe("completed");
    expect(task.terminationReason).toBe("completed_ok");
    expect(task.terminationEventRecorded).toBe(true);
    expect(task.executionActivation).toBeUndefined();
  });

  it("records the admission error before restoring the previous terminal", async () => {
    const task = makeTerminalTask({
      terminationReason: "error_aborted",
      terminationDetail: "ISOLATION_POLICY_UNAVAILABLE: earlier failure",
      terminationEventRecorded: true,
    });
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "legacy_transition_only",
    });
    const logger = pino({ level: "silent" });
    const warn = vi.spyOn(logger, "warn");
    const transition = new AutoResumeTransition({
      logger,
      persistence: persistenceDouble.persistence,
    });
    const admissionError = new Error("delivery attempt expired");
    let activation!: NonNullable<Task["executionActivation"]>;

    await transition.resume(
      task,
      { text: "second message", user: "agent" },
      (_resumedTask, startedActivation) => {
        activation = startedActivation!;
        activation.reject(admissionError);
      },
    );

    await expect(activation.promise).rejects.toBe(admissionError);
    // The restored terminal repeats the earlier detail; only the log names this failure.
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: admissionError, sessionId: "s1" }),
      expect.stringContaining("restoring the previous terminal"),
    );
  });

  it("stores resume message context for the executor initial-message path", async () => {
    const task = makeTerminalTask();
    const contextItem = {
      key: "soulstream_session",
      label: "Soulstream session",
      content: { agent_session_id: "s1" },
    };
    const buildResumeContextItems = vi.fn().mockResolvedValue([contextItem]);
    const contextBuilder = {
      buildResumeContextItems,
    } as unknown as ExecutionContextBuilder;
    const agent = {
      id: "codex-default",
      name: "Codex Default",
      backend: "codex",
      workspace_dir: "/tmp/codex",
    };
    const agentRegistry = { get: vi.fn().mockReturnValue(agent) } as unknown as AgentRegistry;
    const persistenceDouble = makeEventPersistenceTestDouble(undefined, [], {
      capabilityProfile: "legacy_transition_only",
    });
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
      contextBuilder,
      agentRegistry,
    });

    await transition.resume(
      task,
      {
        text: "resume",
        user: "u",
        context: [contextItem],
      },
      vi.fn(),
    );

    expect(buildResumeContextItems).not.toHaveBeenCalled();
    expect(persistenceDouble.enqueueEvent).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({
        type: "user_message",
        text: "resume",
        context: [contextItem],
      }),
    );
    expect(persistenceDouble.enqueueRunningTransition).toHaveBeenCalledTimes(1);
    expect(task.contextItems).toEqual([contextItem]);
  });
});

describe("AutoResumeTransition queued resume system abort notice", () => {
  function noticeItems(items: Array<{ key: string }> | undefined) {
    return (items ?? []).filter(
      (item) => item.key === "previous_turn_system_abort",
    );
  }

  it("annotates the queued original message when the terminal reason is a system abort", async () => {
    const task = makeTerminalTask({
      status: "error",
      terminationReason: "error_aborted",
      terminationDetail: "runner process exited before execution completed",
      terminalEventId: 3114,
    });
    const message: InterventionMessage = { text: "밀린 입력", user: "system" };
    task.interventionQueue.push(message);
    const persistenceDouble = makeEventPersistenceTestDouble();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });

    await expect(
      transition.resumeQueuedAfterTerminal(task, vi.fn()),
    ).resolves.toBe(true);

    expect(noticeItems(message.context)).toHaveLength(1);
    expect(noticeItems(task.contextItems)).toHaveLength(1);
    expect(task.prompt).toBe("밀린 입력");
  });

  it("leaves the queued original message untouched after a human stop", async () => {
    const task = makeTerminalTask({
      status: "interrupted",
      terminationReason: "killed",
      terminationDetail: "user_stop",
      terminalEventId: 3115,
    });
    const message: InterventionMessage = { text: "밀린 입력", user: "system" };
    task.interventionQueue.push(message);
    const persistenceDouble = makeEventPersistenceTestDouble();
    const transition = new AutoResumeTransition({
      logger: silentLogger,
      persistence: persistenceDouble.persistence,
    });

    await expect(
      transition.resumeQueuedAfterTerminal(task, vi.fn()),
    ).resolves.toBe(true);

    expect(message.context).toBeUndefined();
    expect(task.contextItems).toEqual([]);
  });
});
