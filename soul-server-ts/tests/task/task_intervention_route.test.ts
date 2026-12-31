import { describe, expect, it, vi } from "vitest";
import pino from "pino";

import { createNotificationScopeResolver } from "../../src/runtime/worker_composition.js";
import * as transport from "../../src/control_plane/persistence_host_transport.js";
import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import {
  TaskInterventionRoute,
  type TaskInterventionRouteDeps,
} from "../../src/task/task_intervention_route.js";
import {
  AutoResumeTransition,
  prepareTaskForAutoResume,
} from "../../src/task/task_auto_resume_transition.js";
import { ExecutionAdmissionInFlightError } from
  "../../src/task/execution_admission_errors.js";
import type { Task } from "../../src/task/task_models.js";
import type { RunningInterventionTransition } from "../../src/task/task_running_intervention_transition.js";
import {
  TaskDeliveryLedgerGate,
  type DeliveryLedgerAdmission,
} from "../../src/task/task_delivery_ledger_gate.js";
import { ResumeRejectedError } from "../../src/task/resume_rejected_error.js";
import type { SessionNotificationPublisher } from "../../src/task/task_session_notification.js";
import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";
import { isolationSpec, launchInput } from "../helpers/session_isolation_fixtures.js";
import { withRecoveredRunnerIsolation } from "../../src/runner/runner_process_isolation.js";
import { executionPolicyDigest } from "../../src/security/session_isolation_contract.js";

function activeRunner(): NonNullable<Task["runner"]> {
  return {
    dispatcher: {
      hasActiveExecution: () => true,
    },
  } as NonNullable<Task["runner"]>;
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    agentSessionId: "sess-intervention",
    prompt: "original prompt",
    createdAt: new Date("2026-05-23T01:00:00.000Z"),
    lastEventId: 7,
    lastReadEventId: 3,
    runner: activeRunner(),
    ...overrides,
  });
}

function activationBarrier(promise: Promise<void>): NonNullable<Task["executionActivation"]> {
  return {
    promise,
    resolve: () => undefined,
    reject: () => undefined,
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function makeSubject(
  initialTasks: Task[] = [],
  deliveryLedgerGate?: Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">,
  overrides: Partial<TaskInterventionRouteDeps> = {},
) {
  const tasks = new Map(initialTasks.map((task) => [task.agentSessionId, task]));
  const loadEvictedTask = vi.fn(async (_sessionId: string): Promise<Task | null> => null);
  const queuedResult = {
    delivered: false,
    queued: true,
    queuePosition: 1,
    consumeWhen: "next_turn",
    reason: "queue_only_policy",
  } as const;
  const runningInterventionTransition = {
    deliver: vi.fn().mockResolvedValue(queuedResult),
    queueOnly: vi.fn().mockResolvedValue(queuedResult),
  } as unknown as Pick<RunningInterventionTransition, "deliver" | "queueOnly">;
  const autoResumeTransition = {
    resume: vi.fn().mockResolvedValue({ autoResumed: true }),
  } as unknown as Pick<AutoResumeTransition, "resume">;
  const sessionNotificationPublisher = {
    publish: vi.fn().mockResolvedValue({
      published: true,
      targetReceiptId: "event:notification",
    }),
  } as unknown as Pick<SessionNotificationPublisher, "publish">;
  const route = new TaskInterventionRoute({
    getTask: (sessionId) => tasks.get(sessionId),
    loadEvictedTask,
    rememberTask: (task) => {
      tasks.set(task.agentSessionId, task);
    },
    runningInterventionTransition,
    autoResumeTransition,
    deliveryLedgerGate,
    sessionNotificationPublisher,
    ...overrides,
  });

  return {
    route,
    tasks,
    loadEvictedTask,
    runningInterventionTransition,
    autoResumeTransition,
    sessionNotificationPublisher,
  };
}

function admitted(
  deliveryId: string,
  intent: "human_live_steer" | "durable_next_turn" | "completion_notification" | "runtime_followup" =
    "completion_notification",
): Extract<DeliveryLedgerAdmission, { kind: "admitted" }> {
  return {
    kind: "admitted",
    deliveryId,
    row: {
      delivery_id: deliveryId,
      intent,
      source: intent === "runtime_followup"
        ? "claude_runtime_task_followup"
        : intent === "human_live_steer"
          ? "user_message"
          : "completion_notifier",
      completion_id: `completion:${deliveryId}`,
      relation_key: `relation:${deliveryId}`,
      producer_terminal_revision: null,
      parent_delivery_id: null,
      caller_turn_id: null,
      attempt_token: "test-route",
      created_at: new Date("2026-07-26T00:00:00.000Z"),
      payload: {
        text: "stored delivery text",
        user: "system",
        attachment_paths: null,
        context: null,
        caller_info: null,
        followup_task_ids: null,
      },
      payload_hash: `hash:${deliveryId}`,
    } as never,
  };
}

function makeDeliveryGate(admission: ReturnType<typeof admitted>) {
  return {
    admit: vi.fn().mockResolvedValue(admission),
    beginDispatch: vi.fn((candidate) => Promise.resolve(candidate)),
    recordResult: vi.fn().mockResolvedValue(undefined),
    deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
    recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
    recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
    recordReservationRetry: vi.fn().mockResolvedValue(undefined),
  };
}

describe("TaskInterventionRoute.addIntervention", () => {
  it.each([undefined, "untrusted-preset", "effective-permission", "recovered"] as const)(
    "requires effective-permission isolation for restricted direct input (%s)",
    async (reason) => {
      const task = makeTask({ status: "running" });
      if (reason) {
        const decision = {
          sessionId: task.agentSessionId,
          tier: "restricted",
          policyVersion: 1,
          reason: reason === "recovered" ? "effective-permission" : reason,
          presetId: null,
        } as const;
        const policyDigest = executionPolicyDigest("test-policy", decision);
        if (reason === "recovered") {
          task.runner = withRecoveredRunnerIsolation(activeRunner(), {
            spec: isolationSpec({ policyDigest }),
            resolvConfPath: launchInput().resolvConfPath,
            tools: launchInput().tools,
            wsl: false,
            envKeys: [],
            contextNotice: "",
            attachedWorktreeIds: [],
          });
          expect(task.executionSecurity).toBeUndefined();
        } else {
          task.executionSecurity = decision;
          task.runner = {
            ...activeRunner(),
            isolation: { tier: "restricted", policyDigest, attachedWorktreeIds: [] },
          };
        }
      }
      const { route, runningInterventionTransition } = makeSubject([task]);
      const result = route.addIntervention({
        agentSessionId: task.agentSessionId,
        requiredExecutionTier: "restricted",
        text: "continue",
        user: "test",
      }, vi.fn());

      if (reason === "effective-permission" || reason === "recovered") {
        await expect(result).resolves.toMatchObject({ queued: true });
        expect(runningInterventionTransition.deliver).toHaveBeenCalledOnce();
      } else {
        await expect(result).rejects.toMatchObject({ code: "SESSION_ISOLATION_UNAVAILABLE" });
        expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
        expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
      }
    },
  );

  it("queues cross-owner steering without sending it to the live full runner", async () => {
    const task = makeTask({
      status: "running",
      runner: { ...activeRunner(), engine: { backendId: "claude" } as NonNullable<Task["runner"]>["engine"] },
    });
    const { route, runningInterventionTransition } = makeSubject([task]);
    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      requiredExecutionTier: "restricted",
      steeringNextTurn: true,
      deliveryId: "steering-delivery",
      text: "continue",
      user: "editor",
    }, vi.fn())).resolves.toMatchObject({ queued: true, consumeWhen: "next_turn" });
    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
    expect(runningInterventionTransition.queueOnly).toHaveBeenCalledWith(
      task, expect.objectContaining({ deliveryId: "steering-delivery" }),
    );
  });

  it("delivers coordinator requests into the active turn", async () => {
    const task = makeTask({ status: "running", persistent: true });
    const { route, runningInterventionTransition } = makeSubject([task]);
    const result = await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "요청 본문",
      user: "agent",
      source: "coordinator_request",
      deliveryIntent: "durable_next_turn",
    }, vi.fn());

    expect(result).toMatchObject({ queued: true, consumeWhen: "next_turn" });
    expect(runningInterventionTransition.deliver).toHaveBeenCalledWith(
      task, expect.objectContaining({ text: "요청 본문" }), expect.any(Object),
    );
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
  });

  it.each(["running", "completed"] as const)(
    "delivers stored Slack messages with an empty user to %s sessions",
    async (status) => {
      const deliveryId = "79797979-7979-4797-8797-797979797979";
      const task = makeTask({ status, persistent: true });
      const callerInfo = { source: "slack", display_name: "Director" };
      const canonical = buildCanonicalDeliveryPayload({
        text: "앞에 이거 뭐야?",
        user: "",
        callerInfo,
        source: "user_message",
        completionId: `message:${deliveryId}`,
        relationKey: `user_message:${task.agentSessionId}:${deliveryId}`,
      });
      const admission = admitted(deliveryId, "human_live_steer");
      admission.row.payload = canonical.payload;
      admission.row.payload_hash = canonical.payloadHash;
      const gate = {
        admit: vi.fn().mockResolvedValue(admission),
        beginDispatch: vi.fn((candidate) => Promise.resolve(candidate)),
        recordResult: vi.fn().mockResolvedValue(undefined),
        deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
        recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
        recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
        recordReservationRetry: vi.fn().mockResolvedValue(undefined),
      };
      const { route, runningInterventionTransition, autoResumeTransition } =
        makeSubject([task], gate);

      await route.addIntervention({
        agentSessionId: task.agentSessionId,
        text: "retry must retain the stored message",
        user: "",
        deliveryId,
        deliveryIntent: "human_live_steer",
        source: "user_message",
      }, vi.fn());

      const transition = status === "running"
        ? runningInterventionTransition.deliver
        : autoResumeTransition.resume;
      expect(transition).toHaveBeenCalledOnce();
      if (status === "running") {
        expect(autoResumeTransition.resume).not.toHaveBeenCalled();
      }
      expect(vi.mocked(transition).mock.calls[0]?.[1]).toMatchObject({
        text: "앞에 이거 뭐야?",
        user: "",
        callerInfo,
        deliveryId,
      });
    },
  );

  it("keeps admitted human live steering on the existing live-delivery path", async () => {
    const deliveryId = "77777777-7777-4777-8777-777777777777";
    const gate = makeDeliveryGate(admitted(deliveryId, "human_live_steer"));
    const task = makeTask({ status: "running" });
    const { route, runningInterventionTransition } = makeSubject([task], gate);

    await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "look here",
      user: "alice",
      deliveryId,
      deliveryIntent: "human_live_steer",
      completionId: `message:${deliveryId}`,
      relationKey: `user_message:${task.agentSessionId}:${deliveryId}`,
      source: "user_message",
    }, vi.fn());

    expect(runningInterventionTransition.deliver).toHaveBeenCalledWith(
      task,
      expect.objectContaining({ deliveryId, deliveryIntent: "human_live_steer" }),
      { queueIfUndelivered: true },
    );
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
  });

  it("routes admitted human steering from the task state at durable dispatch", async () => {
    const deliveryId = "78787878-7878-4787-8787-787878787878";
    const task = makeTask({ status: "running" });
    const admission = admitted(deliveryId, "human_live_steer");
    const gate = {
      admit: vi.fn().mockResolvedValue(admission),
      beginDispatch: vi.fn(async (candidate) => {
        task.status = "completed";
        return candidate;
      }),
      recordResult: vi.fn().mockResolvedValue(undefined),
      deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn().mockResolvedValue(undefined),
    } as Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const {
      route,
      autoResumeTransition,
      runningInterventionTransition,
    } = makeSubject([task], gate);

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "continue after restart",
      user: "alice",
      deliveryId,
      deliveryIntent: "human_live_steer",
      completionId: `message:${deliveryId}`,
      relationKey: `user_message:${task.agentSessionId}:${deliveryId}`,
      source: "user_message",
    }, vi.fn())).resolves.toEqual({ autoResumed: true });

    expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
    expect(autoResumeTransition.resume).toHaveBeenCalledWith(
      task,
      expect.objectContaining({ deliveryId, deliveryIntent: "human_live_steer" }),
      expect.any(Function),
      expect.objectContaining({ afterRunningTransition: expect.any(Function) }),
    );
    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
  });

  it("routes memory-hit running tasks to the running transition and preserves public result shape", async () => {
    const task = makeTask();
    const { route, loadEvictedTask, runningInterventionTransition, autoResumeTransition } =
      makeSubject([task]);
    const onResume = vi.fn();
    const context = [
      { key: "review", label: "Review", content: "fresh context" },
    ];

    await expect(route.addIntervention({
      agentSessionId: "sess-intervention",
      text: "focus on the failing test",
      user: "alice",
      callerInfo: { source: "slack", display_name: "Alice" },
      attachmentPaths: ["/tmp/a.png"],
      context,
    }, onResume)).resolves.toEqual({
      delivered: false,
      queued: true,
      queuePosition: 1,
      consumeWhen: "next_turn",
      reason: "queue_only_policy",
    });

    expect(loadEvictedTask).not.toHaveBeenCalled();
    expect(runningInterventionTransition.deliver).toHaveBeenCalledWith(task, {
      text: "focus on the failing test",
      user: "alice",
      callerInfo: { source: "slack", display_name: "Alice" },
      attachmentPaths: ["/tmp/a.png"],
      context,
    }, {
      queueIfUndelivered: true,
    });
    expect(autoResumeTransition.resume).not.toHaveBeenCalled();
    expect(onResume).not.toHaveBeenCalled();
  });

  it("routes memory-hit terminal tasks to auto-resume and forwards onResume only there", async () => {
    const task = makeTask({
      status: "completed",
      completedAt: new Date("2026-05-23T01:05:00.000Z"),
    });
    const { route, runningInterventionTransition, autoResumeTransition } = makeSubject([task]);
    const onResume = vi.fn();

    await expect(route.addIntervention({
      agentSessionId: "sess-intervention",
      text: "resume",
      user: "alice",
      source: "claude_runtime_task_followup",
      followupAttempt: 2,
      followupKey: "sess-intervention:agent-task",
      followupTaskIds: ["agent-task"],
    }, onResume)).resolves.toEqual({ autoResumed: true });

    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
    expect(autoResumeTransition.resume).toHaveBeenCalledWith(task, expect.objectContaining({
      text: "resume",
      user: "alice",
      source: "claude_runtime_task_followup",
      followupAttempt: 2,
      followupKey: "sess-intervention:agent-task",
      followupTaskIds: ["agent-task"],
    }), expect.any(Function));
  });

  it("does not return auto-resume success before execution ownership activation", async () => {
    const task = makeTask({ status: "completed" });
    const { route, autoResumeTransition } = makeSubject([task]);
    let resolveActivation!: () => void;
    const activation = new Promise<void>((resolve) => {
      resolveActivation = resolve;
    });
    vi.mocked(autoResumeTransition.resume).mockImplementation(async (
      resumedTask,
      _message,
      onResume,
    ) => {
      resumedTask.status = "initializing";
      onResume(resumedTask);
      return { autoResumed: true };
    });
    const onResume = vi.fn((resumedTask: Task) => {
      resumedTask.executionActivation = activationBarrier(activation);
    });

    let settled = false;
    const request = route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "resume",
      user: "alice",
    }, onResume).finally(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    resolveActivation();
    await expect(request).resolves.toEqual({ autoResumed: true });
  });

  it("holds a second admitted intervention through projected running until activation", async () => {
    const task = makeTask({
      status: "completed",
      runner: undefined,
      terminationReason: "completed_ok",
      terminationEventRecorded: true,
      terminalEventId: 7,
    });
    const persistenceDouble = makeEventPersistenceTestDouble();
    const firstSideEffectStarted = deferred<void>();
    const releaseFirstSideEffect = deferred<void>();
    let sideEffectCalls = 0;
    persistenceDouble.handleSideEffects.mockImplementation(async () => {
      sideEffectCalls += 1;
      if (sideEffectCalls === 1) {
        firstSideEffectStarted.resolve();
        await releaseFirstSideEffect.promise;
      }
    });
    const autoResumeTransition = new AutoResumeTransition({
      logger: pino({ level: "silent" }),
      persistence: persistenceDouble.persistence,
    });
    const firstDispatch = deferred<void>();
    let dispatchCalls = 0;
    const secondAdmission = admitted(
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      "human_live_steer",
    ) as Extract<DeliveryLedgerAdmission, { kind: "admitted" }>;
    secondAdmission.row.payload = {
      ...secondAdmission.row.payload,
      text: "second message",
      user: "alice",
    };
    const admissions = [
      admitted("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "human_live_steer"),
      secondAdmission,
    ];
    const deliveryLedgerGate = {
      admit: vi.fn(async () => admissions.shift()!),
      beginDispatch: vi.fn(async (candidate: DeliveryLedgerAdmission) => {
        dispatchCalls += 1;
        if (dispatchCalls === 2) firstDispatch.resolve();
        return candidate;
      }),
      recordResult: vi.fn(async () => {}),
      deferFailureToCoordinator: vi.fn(async () => {}),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn().mockResolvedValue(undefined),
    } as Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const delivered: string[] = [];
    const runningInterventionTransition = {
      deliver: vi.fn(async (_owned: Task, message: { text: string }) => {
        delivered.push(message.text);
        return { delivered: true as const };
      }),
      queueOnly: vi.fn(async () => ({ delivered: true as const })),
    } as unknown as Pick<RunningInterventionTransition, "deliver" | "queueOnly">;
    const route = new TaskInterventionRoute({
      getTask: (sessionId) => sessionId === task.agentSessionId ? task : undefined,
      loadEvictedTask: async () => null,
      rememberTask: () => {},
      runningInterventionTransition,
      autoResumeTransition,
      deliveryLedgerGate,
    });
    const onResume = vi.fn((resumedTask: Task, activation?: Task["executionActivation"]) => {
      resumedTask.status = "running";
      resumedTask.runner = activeRunner();
      resumedTask.executionActivation = undefined;
      activation?.resolve();
    });
    const first = route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "first message",
      user: "alice",
      deliveryId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      deliveryIntent: "human_live_steer",
      completionId: "first-message",
      relationKey: "first-message",
    }, onResume);
    let second: ReturnType<typeof route.addIntervention> | undefined;
    let callbacksInProjectedRunningWindow = -1;
    let transitionsInProjectedRunningWindow = -1;
    let outcomes: PromiseSettledResult<Awaited<typeof first>>[] = [];
    try {
      await firstSideEffectStarted.promise;
      expect(task.status).toBe("running");
      expect(task.executionActivation).toBeDefined();
      expect(onResume).not.toHaveBeenCalled();

      second = route.addIntervention({
        agentSessionId: task.agentSessionId,
        text: "second message",
        user: "alice",
        deliveryId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        deliveryIntent: "human_live_steer",
        completionId: "second-message",
        relationKey: "second-message",
      }, onResume);
      await firstDispatch.promise;
      await new Promise<void>((resolve) => setImmediate(resolve));
      callbacksInProjectedRunningWindow = onResume.mock.calls.length;
      transitionsInProjectedRunningWindow =
        persistenceDouble.enqueueRunningTransitionAndWaitForApplication.mock.calls.length;
    } finally {
      releaseFirstSideEffect.resolve();
      outcomes = await Promise.allSettled(second ? [first, second] : [first]);
    }

    expect(callbacksInProjectedRunningWindow).toBe(0);
    expect(transitionsInProjectedRunningWindow).toBe(1);
    expect(outcomes).toEqual([
      { status: "fulfilled", value: { autoResumed: true } },
      { status: "fulfilled", value: { delivered: true } },
    ]);
    expect(onResume).toHaveBeenCalledOnce();
    expect(persistenceDouble.enqueueRunningTransitionAndWaitForApplication)
      .toHaveBeenCalledOnce();
    expect(delivered).toEqual(["second message"]);
  });

  it("keeps an unlabelled human intervention human while assigning durable identity", async () => {
    const task = makeTask({ status: "completed" });
    const admit = vi.fn<Pick<TaskDeliveryLedgerGate, "admit">["admit"]>()
      .mockImplementation(async (params) => ({
        kind: "suppressed",
        deliveryId: params.deliveryId!,
        reason: "captured",
      }));
    const gate = {
      admit,
      beginDispatch: vi.fn(),
      recordResult: vi.fn(),
      deferFailureToCoordinator: vi.fn(),
      recordReservationRetry: vi.fn(),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
    } satisfies Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const { route } = makeSubject([task], gate);

    await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "durable user message",
      user: "alice",
    }, vi.fn());

    expect(admit).toHaveBeenCalledWith(expect.objectContaining({
      deliveryIntent: "human_live_steer",
      source: "user_message",
      deliveryId: expect.any(String),
      completionId: expect.stringMatching(/^message:/),
      relationKey: expect.stringMatching(/^user_message:sess-intervention:/),
      deliveryCreatedAt: expect.any(String),
    }));
  });

  it("preserves live steering for a human intervention on an already running task", async () => {
    const task = makeTask({ status: "running" });
    const admit = vi.fn().mockResolvedValue({ kind: "legacy" });
    const gate = {
      admit,
      beginDispatch: vi.fn((candidate) => Promise.resolve(candidate)),
      recordResult: vi.fn(),
      deferFailureToCoordinator: vi.fn(),
      recordReservationRetry: vi.fn(),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
    } satisfies Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const { route, runningInterventionTransition } = makeSubject([task], gate);

    await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "steer now",
      user: "alice",
    }, vi.fn());

    expect(admit).toHaveBeenCalledWith(expect.not.objectContaining({
      deliveryIntent: "durable_next_turn",
    }));
    expect(runningInterventionTransition.deliver).toHaveBeenCalledOnce();
  });

  it("redelivers proven-unseen human content instead of holding its prior attempt", async () => {
    const task = makeTask({ status: "running" });
    const deliveryId = "61616161-6161-4161-8161-616161616161";
    const recovered = admitted(deliveryId, "human_live_steer");
    if (recovered.kind !== "admitted") throw new Error("admission fixture mismatch");
    recovered.row.attempt_count = 1;
    const gate = {
      admit: vi.fn().mockResolvedValue(recovered),
      beginDispatch: vi.fn((candidate) => Promise.resolve(candidate)),
      recordResult: vi.fn().mockResolvedValue(undefined),
      deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn(),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
    } satisfies Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const { route, runningInterventionTransition } = makeSubject([task], gate);

    await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "the ledger remains canonical",
      user: "alice",
      deliveryId,
      deliveryIntent: "human_live_steer",
      completionId: `message:${deliveryId}`,
      relationKey: `user_message:${task.agentSessionId}:${deliveryId}`,
      deliveryAttemptToken: "test-route",
      targetContentReceiptAbsent: true,
    }, vi.fn());

    expect(runningInterventionTransition.deliver).toHaveBeenCalledOnce();
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
  });

  it("does not suppress the user event when auto-resuming a recovered delivery", async () => {
    const task = makeTask({ status: "completed" });
    const deliveryId = "65656565-6565-4565-8565-656565656565";
    const recovered = admitted(deliveryId, "durable_next_turn");
    if (recovered.kind !== "admitted") throw new Error("admission fixture mismatch");
    recovered.row.attempt_count = 1;
    const gate = {
      admit: vi.fn().mockResolvedValue(recovered),
      beginDispatch: vi.fn((candidate) => Promise.resolve(candidate)),
      recordResult: vi.fn().mockResolvedValue(undefined),
      deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn(),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
    } satisfies Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const { route, autoResumeTransition } = makeSubject([task], gate);

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "retry",
      user: "alice",
      deliveryId,
      deliveryIntent: "durable_next_turn",
      completionId: `message:${deliveryId}`,
      relationKey: `user_message:${task.agentSessionId}:${deliveryId}`,
      deliveryAttemptToken: "recovery-worker",
    }, vi.fn())).resolves.toEqual({ autoResumed: true });

    expect(autoResumeTransition.resume).toHaveBeenCalledWith(
      task,
      expect.objectContaining({ deliveryId, deliveryIntent: "durable_next_turn" }),
      expect.any(Function),
      expect.objectContaining({
        afterRunningTransition: expect.any(Function),
      }),
    );
    const resumeOptions = vi.mocked(autoResumeTransition.resume).mock.calls[0]?.[3];
    expect(resumeOptions).not.toHaveProperty("publishUserMessage", false);
  });

  it.each([
    ["error", { status: "error", runner: undefined } as Partial<Task>],
    ["running without a live execution", { status: "running", runner: undefined } as Partial<Task>],
  ])(
    "auto-resumes a human retry that was never accepted in a %s session",
    async (_label, overrides) => {
      const task = makeTask(overrides);
      const deliveryId = "62626262-6262-4262-8262-626262626262";
      const recovered = admitted(deliveryId, "human_live_steer");
      recovered.row.attempt_count = 1;
      recovered.row.queued_at = null;
      recovered.row.dispatching_at = null;
      const gate = makeDeliveryGate(recovered);
      const { route, autoResumeTransition, runningInterventionTransition } =
        makeSubject([task], gate);

      await expect(route.addIntervention({
        agentSessionId: task.agentSessionId,
        text: "retry the message that was never accepted",
        user: "alice",
        deliveryId,
        deliveryIntent: "human_live_steer",
        completionId: `message:${deliveryId}`,
        relationKey: `user_message:${task.agentSessionId}:${deliveryId}`,
        deliveryAttemptToken: "coordinator-attempt-token",
      }, vi.fn())).resolves.toEqual({ autoResumed: true });

      expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
      expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
      expect(gate.recordResult).toHaveBeenCalledWith(recovered, { autoResumed: true });
    },
  );

  it.each([
    ["queued", new Date("2026-07-26T00:00:01.000Z"), null],
    ["dispatched", null, new Date("2026-07-26T00:00:01.000Z")],
  ] as const)(
    "keeps an already accepted (%s) human retry queued instead of re-executing it",
    async (_label, queuedAt, dispatchingAt) => {
      const task = makeTask({ status: "error", runner: undefined });
      const deliveryId = "63636363-6363-4363-8363-636363636363";
      const recovered = admitted(deliveryId, "human_live_steer");
      recovered.row.attempt_count = 1;
      recovered.row.queued_at = queuedAt;
      recovered.row.dispatching_at = dispatchingAt;
      const gate = makeDeliveryGate(recovered);
      const { route, autoResumeTransition, runningInterventionTransition } =
        makeSubject([task], gate);

      await expect(route.addIntervention({
        agentSessionId: task.agentSessionId,
        text: "do not run the accepted message twice",
        user: "alice",
        deliveryId,
        deliveryIntent: "human_live_steer",
        completionId: `message:${deliveryId}`,
        relationKey: `user_message:${task.agentSessionId}:${deliveryId}`,
        deliveryAttemptToken: "coordinator-attempt-token",
      }, vi.fn())).resolves.toMatchObject({
        delivered: false,
        queued: true,
        reason: "queue_only_policy",
      });

      expect(runningInterventionTransition.queueOnly).toHaveBeenCalledOnce();
      expect(autoResumeTransition.resume).not.toHaveBeenCalled();
    },
  );

  it("queues a denied same-node completion even when the remaining session is unscoped", async () => {
    const deliveryId = "71828df1-b53a-4728-bd40-70051447c40c";
    const access = vi.spyOn(transport, "fetchOrchResponse").mockResolvedValueOnce(Response.json({
      nonAdminOwner: false, profileAllowListed: true, scopedSteering: false, deniedDeliveryIds: [deliveryId],
    }));
    try {
      const task = makeTask({
        status: "running",
        runner: { ...activeRunner(), engine: { backendId: "claude" } } as NonNullable<Task["runner"]>,
      });
      const gate = makeDeliveryGate(admitted(deliveryId, "completion_notification"));
      const { route, runningInterventionTransition } = makeSubject([task], gate, {
        resolveNotificationScope: createNotificationScopeResolver(
          { baseUrl: "http://localhost:5200", headers: {} },
          pino({ level: "silent" }),
        ),
      });
      const result = await route.addIntervention({
        agentSessionId: task.agentSessionId, text: "completion", user: "system",
        deliveryId, deliveryIntent: "completion_notification", completionId: "completion:" + deliveryId,
        relationKey: "delivery:" + deliveryId,
      }, vi.fn());

      expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
      expect(runningInterventionTransition.queueOnly).toHaveBeenCalledExactlyOnceWith(
        task, expect.objectContaining({ deliveryId }),
      );
      expect(result).toMatchObject({ queued: true, consumeWhen: "next_turn" });
    } finally {
      access.mockRestore();
    }
  });

  it.each([
    { intent: "completion_notification", scoped: true },
    { intent: "completion_notification", scoped: false },
    { intent: "runtime_followup", scoped: true },
    { intent: "runtime_followup", scoped: false },
  ] as const)("routes local $intent to an active runner (scoped: $scoped)", async ({ intent, scoped }) => {
    const deliveryId = "71828df1-b53a-4728-bd40-70051447c40c";
    const gate = makeDeliveryGate(admitted(deliveryId, intent));
    const resolveNotificationScope = vi.fn(async () => scoped);
    const task = makeTask({
      status: "running",
      runner: { ...activeRunner(), engine: { backendId: "claude" } } as NonNullable<Task["runner"]>,
    });
    const { route, runningInterventionTransition, sessionNotificationPublisher } =
      makeSubject([task], gate, { resolveNotificationScope });
    const result = { delivered: true, reason: "accepted" } as const;
    vi.mocked(runningInterventionTransition.deliver).mockResolvedValue(result);

    const delivered = await route.addIntervention({
      agentSessionId: task.agentSessionId, text: "automatic follow-up", user: "system",
      deliveryId, deliveryIntent: intent, completionId: `completion:${deliveryId}`,
      relationKey: `delivery:${deliveryId}`,
    }, vi.fn());

    expect(resolveNotificationScope).toHaveBeenCalledExactlyOnceWith(task.agentSessionId, deliveryId);
    expect(gate.admit).toHaveBeenCalledBefore(resolveNotificationScope);
    if (scoped) {
      expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
      expect(runningInterventionTransition.queueOnly).toHaveBeenCalledExactlyOnceWith(
        task, expect.objectContaining({ deliveryId }),
      );
      expect(delivered).toMatchObject({ queued: true, consumeWhen: "next_turn" });
      expect(sessionNotificationPublisher.publish).toHaveBeenCalledWith(
        task, expect.objectContaining({ deliveryId }), "queued",
      );
    } else {
      expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
      expect(runningInterventionTransition.deliver).toHaveBeenCalledOnce();
      expect(delivered).toEqual(result);
    }
  });

  it.each([
    "human_live_steer",
    "durable_next_turn",
    "completion_notification",
    "runtime_followup",
  ] as const)(
    "routes a completed %s delivery through its existing attempt boundary",
    async (intent) => {
      const deliveryId = `73737373-7373-4737-8737-${intent.length.toString().padStart(12, "0")}`;
      const gate = makeDeliveryGate(admitted(deliveryId, intent));
      const task = makeTask({ status: "completed" });
      const {
        route,
        autoResumeTransition,
        sessionNotificationPublisher,
      } = makeSubject([task], gate);
      if (intent === "runtime_followup" || intent === "completion_notification") {
        vi.mocked(autoResumeTransition.resume).mockImplementation(
          async (resumedTask, _message, onResume) => {
            onResume(resumedTask);
            return { autoResumed: true };
          },
        );
      }
      const onResume = vi.fn();

      const result = await route.addIntervention({
        agentSessionId: task.agentSessionId,
        text: "first idle delivery",
        user: "agent",
        deliveryId,
        deliveryIntent: intent,
        completionId: `completion:${deliveryId}`,
        relationKey: `delivery:${deliveryId}`,
        source: "test",
      }, onResume);

      expect(result).toEqual({ autoResumed: true });
      expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
      expect(vi.mocked(autoResumeTransition.resume).mock.calls[0]).toHaveLength(4);
      if (intent === "runtime_followup" || intent === "completion_notification") {
        expect(sessionNotificationPublisher.publish).toHaveBeenCalledWith(
          task,
          expect.objectContaining({ deliveryId }),
          "auto_resume",
        );
        expect(onResume).toHaveBeenCalledOnce();
      } else {
        expect(sessionNotificationPublisher.publish).not.toHaveBeenCalled();
        expect(onResume).not.toHaveBeenCalled();
      }
    },
  );

  it("auto-resumes a terminal notification after projecting its publication", async () => {
    const deliveryId = "61616161-6161-4161-8161-616161616161";
    const gate = makeDeliveryGate(admitted(deliveryId));
    const task = makeTask({ status: "completed" });
    const {
      route,
      runningInterventionTransition,
      autoResumeTransition,
      sessionNotificationPublisher,
    } = makeSubject([task], gate);
    vi.mocked(autoResumeTransition.resume).mockImplementation(
      async (resumedTask, _message, resume) => {
        resumedTask.status = "running";
        resume(resumedTask);
        return { autoResumed: true };
      },
    );
    const onResume = vi.fn();
    const result = await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "child completed",
      user: "agent",
      deliveryId,
      deliveryIntent: "completion_notification",
      completionId: "completion-activation",
      relationKey: "child_session:activation:1",
      source: "completion_notifier",
    }, onResume);

    expect(result).toEqual({ autoResumed: true });
    expect(gate.recordResult).toHaveBeenCalledOnce();
    expect(gate.recordNotificationPublished).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId }),
      "event:notification",
    );
    expect(gate.recordNotificationFailure).not.toHaveBeenCalled();
    expect(sessionNotificationPublisher.publish).toHaveBeenCalledOnce();
    expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
    expect(onResume).toHaveBeenCalledWith(task);
    expect(task.status).toBe("running");
  });

  it("routes a staged terminal notification through the common idle resume path", async () => {
    const deliveryId = "62626262-6262-4262-8262-626262626262";
    const gate = makeDeliveryGate(admitted(deliveryId));
    const task = makeTask({ status: "completed" });
    const { route, runningInterventionTransition, autoResumeTransition } =
      makeSubject([task], gate);

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "child completed",
      user: "agent",
      deliveryId,
      deliveryIntent: "completion_notification",
      completionId: "completion-activation-failed",
      relationKey: "child_session:activation:2",
      source: "completion_notifier",
    }, vi.fn())).resolves.toEqual({ autoResumed: true });

    expect(gate.recordNotificationPublished).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId }),
      "event:notification",
    );
    expect(gate.recordNotificationFailure).not.toHaveBeenCalled();
    expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
  });

  it("waits for an initializing execution before admitting a concurrent delivery", async () => {
    const deliveryId = "63636363-6363-4363-8363-636363636363";
    let resolveActivation!: () => void;
    const task = makeTask({ status: "initializing" });
    task.executionActivation = activationBarrier(new Promise<void>((resolve) => {
      resolveActivation = () => {
        task.status = "running";
        resolve();
      };
    }));
    const gate = makeDeliveryGate(admitted(deliveryId, "durable_next_turn"));
    const { route, runningInterventionTransition } = makeSubject([task], gate);
    const request = route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "second delivery",
      user: "agent",
      deliveryId,
      deliveryIntent: "durable_next_turn",
      completionId: "completion-concurrent",
      relationKey: "delivery:concurrent:1",
    }, vi.fn());

    await vi.waitFor(() => expect(gate.beginDispatch).toHaveBeenCalledOnce());
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();

    resolveActivation();
    await expect(request).resolves.toMatchObject({ queued: true });
    expect(gate.beginDispatch).toHaveBeenCalledOnce();
  });

  it("waits for a concurrent activation that starts while durable dispatch is in flight", async () => {
    const firstId = "64646464-6464-4464-8464-646464646464";
    const secondId = "65656565-6565-4565-8565-656565656565";
    const task = makeTask({ status: "completed" });
    const firstDispatch = deferred<DeliveryLedgerAdmission>();
    const secondDispatch = deferred<DeliveryLedgerAdmission>();
    let dispatchCount = 0;
    const gate = {
      admit: vi.fn(async (params) => admitted(
        params.deliveryId!,
        "durable_next_turn",
      )),
      beginDispatch: vi.fn((_candidate: DeliveryLedgerAdmission) => {
        dispatchCount += 1;
        return dispatchCount === 1 ? firstDispatch.promise : secondDispatch.promise;
      }),
      recordResult: vi.fn().mockResolvedValue(undefined),
      deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn().mockResolvedValue(undefined),
    } as Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const { route, autoResumeTransition, runningInterventionTransition } =
      makeSubject([task], gate);
    const activation = deferred<void>();
    const executionActivation = {
      promise: activation.promise,
      resolve: activation.resolve,
      reject: vi.fn(),
    } as NonNullable<Task["executionActivation"]>;
    const onResume = vi.fn((resumedTask: Task) => {
      resumedTask.executionActivation = executionActivation;
    });
    vi.mocked(autoResumeTransition.resume).mockImplementationOnce(async (
      resumedTask,
      _message,
      deferResume,
    ) => {
      resumedTask.status = "initializing";
      resumedTask.executionActivation = executionActivation;
      deferResume(resumedTask, executionActivation);
      return { autoResumed: true };
    });

    const first = route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "first child completion",
      user: "agent",
      deliveryId: firstId,
      deliveryIntent: "durable_next_turn",
      completionId: `completion:${firstId}`,
      relationKey: `relation:${firstId}`,
    }, onResume);
    let secondSettled = false;
    const second = route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "second child completion",
      user: "agent",
      deliveryId: secondId,
      deliveryIntent: "durable_next_turn",
      completionId: `completion:${secondId}`,
      relationKey: `relation:${secondId}`,
    }, onResume).finally(() => {
      secondSettled = true;
    });

    await vi.waitFor(() => expect(gate.beginDispatch).toHaveBeenCalledTimes(2));
    firstDispatch.resolve(vi.mocked(gate.beginDispatch).mock.calls[0]![0]);
    await vi.waitFor(() => expect(task.status).toBe("initializing"));
    secondDispatch.resolve(vi.mocked(gate.beginDispatch).mock.calls[1]![0]);
    await Promise.resolve();
    await Promise.resolve();

    expect(secondSettled).toBe(false);
    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();

    task.status = "running";
    task.executionActivation = undefined;
    activation.resolve();
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { autoResumed: true },
      { queued: true },
    ]);
    expect(runningInterventionTransition.deliver).toHaveBeenCalledOnce();
  });

  it.each(["running"] as const)(
    "runtime follow-up uses the same first-class %s intervention entry",
    async (status) => {
    const task = makeTask({ status });
    const { route, runningInterventionTransition, autoResumeTransition } = makeSubject([task]);

    await expect(route.addIntervention({
      agentSessionId: "sess-intervention",
      text: "delayed background follow-up retry",
      user: "system",
      source: "claude_runtime_task_followup",
    }, vi.fn())).resolves.toEqual({
      delivered: false,
      queued: true,
      queuePosition: 1,
      consumeWhen: "next_turn",
      reason: "queue_only_policy",
    });

    expect(runningInterventionTransition.deliver).toHaveBeenCalledOnce();
    expect(autoResumeTransition.resume).not.toHaveBeenCalled();
    },
  );

  it("loads and remembers evicted terminal tasks before auto-resume route selection", async () => {
    const hydrated = makeTask({
      agentSessionId: "sess-evicted",
      status: "completed",
      hydratedFromDb: true,
      codexThreadId: "thr-1",
      profileId: "codex-default",
    });
    const { route, tasks, loadEvictedTask, autoResumeTransition } = makeSubject();
    loadEvictedTask.mockResolvedValueOnce(hydrated);
    const onResume = vi.fn();

    await expect(route.addIntervention({
      agentSessionId: "sess-evicted",
      text: "resume from DB",
      user: "alice",
    }, onResume)).resolves.toEqual({ autoResumed: true });

    expect(loadEvictedTask).toHaveBeenCalledWith("sess-evicted");
    expect(tasks.get("sess-evicted")).toBe(hydrated);
    expect(autoResumeTransition.resume).toHaveBeenCalledWith(hydrated, expect.objectContaining({
      text: "resume from DB",
    }), expect.any(Function));
  });

  it("auto-resumes a reconciled ownerless running task", async () => {
    const hydrated = makeTask({
      agentSessionId: "sess-stale-running",
      status: "running",
      hydratedFromDb: true,
      codexThreadId: "thr-stale",
      runner: undefined,
    });
    const { route, tasks, loadEvictedTask, runningInterventionTransition, autoResumeTransition } =
      makeSubject();
    loadEvictedTask.mockResolvedValueOnce(hydrated);

    await expect(route.addIntervention({
      agentSessionId: "sess-stale-running",
      text: "resume stale running",
      user: "alice",
    }, vi.fn())).resolves.toEqual({ autoResumed: true });

    expect(tasks.get("sess-stale-running")).toBe(hydrated);
    expect(hydrated.status).toBe("running");
    expect(autoResumeTransition.resume).toHaveBeenCalledWith(
      hydrated,
      expect.objectContaining({
        text: "resume stale running",
      }),
      expect.any(Function),
    );
    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
  });

  it("closes a hydrated initializing task that lost its barrier and auto-resumes the delivery", async () => {
    const hydrated = makeTask({
      agentSessionId: "sess-stale-initializing",
      status: "initializing",
      hydratedFromDb: true,
      runner: undefined,
    });
    const projectClosedRunner = vi.fn(async (task: Task) => {
      task.status = "interrupted";
      return true;
    });
    const { route, tasks, loadEvictedTask, runningInterventionTransition, autoResumeTransition } =
      makeSubject([], undefined, { projectClosedRunner });
    loadEvictedTask.mockResolvedValueOnce(hydrated);

    await expect(route.addIntervention({
      agentSessionId: "sess-stale-initializing",
      text: "resume after restart",
      user: "alice",
    }, vi.fn())).resolves.toEqual({ autoResumed: true });

    expect(projectClosedRunner).toHaveBeenCalledOnce();
    expect(projectClosedRunner.mock.calls[0]?.[0]).toBe(hydrated);
    expect(tasks.get("sess-stale-initializing")).toBe(hydrated);
    expect(hydrated.status).toBe("interrupted");
    expect(autoResumeTransition.resume).toHaveBeenCalledWith(
      hydrated,
      expect.objectContaining({ text: "resume after restart" }),
      expect.any(Function),
    );
    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
  });

  it.each([
    {
      state: "attached live runner",
      task: makeTask({ agentSessionId: "sess-live-runner" }),
    },
    {
      state: "durable adoption owner before runner attachment",
      task: makeTask({
        agentSessionId: "sess-adopting-runner",
        runner: undefined,
        executionRegistration: {
          registrationId: "registration-adopting",
          executionCommandId: "command-adopting",
        },
      }),
    },
  ])("keeps $state on one running intervention owner", async ({ task }) => {
    const { route, runningInterventionTransition, autoResumeTransition } =
      makeSubject([task]);

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "delivery during restart convergence",
      user: "agent",
      source: "claude_runtime_task_followup",
    }, vi.fn())).resolves.toMatchObject({ queued: true });

    const routeOwners = vi.mocked(runningInterventionTransition.deliver).mock.calls.length
      + vi.mocked(autoResumeTransition.resume).mock.calls.length;
    expect(routeOwners).toBe(1);
    expect(runningInterventionTransition.deliver).toHaveBeenCalledOnce();
    expect(autoResumeTransition.resume).not.toHaveBeenCalled();
  });

  it("normalizes unresolved task lookup to the existing Task not found error shape", async () => {
    const { route, loadEvictedTask, runningInterventionTransition, autoResumeTransition } =
      makeSubject();
    loadEvictedTask.mockResolvedValueOnce(null);

    await expect(route.addIntervention({
      agentSessionId: "missing",
      text: "x",
      user: "alice",
    }, vi.fn())).rejects.toThrow("Task not found: missing");

    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
    expect(autoResumeTransition.resume).not.toHaveBeenCalled();
  });

  it("terminal completion을 auto-resume하고 재시도는 suppress한다", async () => {
    const deliveryId = "44444444-4444-4444-8444-444444444444";
    const gate = {
      admit: vi.fn()
        .mockResolvedValueOnce(admitted(deliveryId))
        .mockResolvedValueOnce({
          kind: "suppressed",
          deliveryId,
          reason: "delivery_consumed",
        }),
      recordResult: vi.fn().mockResolvedValue(undefined),
      deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
      beginDispatch: vi.fn((admission) => Promise.resolve(admission)),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn().mockResolvedValue(undefined),
    } as Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const task = makeTask({ status: "completed" });
    const {
      route,
      autoResumeTransition,
      runningInterventionTransition,
      sessionNotificationPublisher,
    } = makeSubject([task], gate);
    vi.mocked(autoResumeTransition.resume).mockImplementation(
      async (resumedTask, _message, callback) => {
        callback(resumedTask);
        return { autoResumed: true };
      },
    );
    const onResume = vi.fn();
    const params = {
      agentSessionId: task.agentSessionId,
      text: "child completed",
      user: "agent",
      deliveryId,
      deliveryIntent: "completion_notification" as const,
      completionId: "completion-1",
      relationKey: "child_session:child-1:42",
      source: "completion_notifier",
    };

    await expect(route.addIntervention(params, onResume)).resolves.toEqual({
      autoResumed: true,
    });
    await expect(route.addIntervention(params, vi.fn())).resolves.toEqual({
      suppressed: true,
      deliveryId,
      reason: "delivery_consumed",
    });

    expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
    expect(sessionNotificationPublisher.publish).toHaveBeenCalledTimes(1);
    expect(vi.mocked(gate.recordResult).mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(sessionNotificationPublisher.publish).mock.invocationCallOrder[0]!,
    );
    expect(onResume).toHaveBeenCalledWith(task);
    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
  });

  it("running runtime follow-up keeps the shared live-delivery route", async () => {
    const deliveryId = "55555555-5555-4555-8555-555555555555";
    const admission = admitted(deliveryId, "runtime_followup");
    const gate = {
      admit: vi.fn().mockResolvedValue(admission),
      recordResult: vi.fn().mockResolvedValue(undefined),
      deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
      beginDispatch: vi.fn((candidate) => Promise.resolve(candidate)),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn().mockResolvedValue(undefined),
    } as Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const task = makeTask({ status: "running" });
    const {
      route,
      autoResumeTransition,
      runningInterventionTransition,
      sessionNotificationPublisher,
    } = makeSubject([task], gate);
    vi.mocked(runningInterventionTransition.deliver).mockResolvedValueOnce({
      delivered: true,
    });

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "background result",
      user: "system",
      deliveryId,
      deliveryIntent: "runtime_followup",
      completionId: "completion-2",
      relationKey: "runtime_task:task-1:99",
      source: "runtime_followup",
    }, vi.fn())).resolves.toEqual({ delivered: true });

    expect(runningInterventionTransition.deliver).toHaveBeenCalledWith(
      task,
      expect.objectContaining({ deliveryId, deliveryIntent: "runtime_followup" }),
      { queueIfUndelivered: true },
    );
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
    expect(sessionNotificationPublisher.publish).not.toHaveBeenCalled();
    expect(gate.recordResult).toHaveBeenCalledWith(admission, { delivered: true });
    expect(autoResumeTransition.resume).not.toHaveBeenCalled();
  });

  it("dispatch 직전 consumed로 바뀐 완료는 resume·queue·중복표시를 모두 suppress한다", async () => {
    const deliveryId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const gate = {
      admit: vi.fn().mockResolvedValue(admitted(deliveryId)),
      beginDispatch: vi.fn().mockResolvedValue({
        kind: "suppressed",
        deliveryId,
        reason: "delivery_consumed_before_dispatch",
      }),
      recordResult: vi.fn().mockResolvedValue(undefined),
      deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn().mockResolvedValue(undefined),
    } as Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const task = makeTask({ status: "completed" });
    const {
      route,
      autoResumeTransition,
      runningInterventionTransition,
      sessionNotificationPublisher,
    } = makeSubject([task], gate);

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "already consumed child result",
      user: "agent",
      deliveryId,
      deliveryIntent: "completion_notification",
      completionId: "completion-inline-1",
      relationKey: "child_session:child-inline:109",
      source: "completion_notifier",
    }, vi.fn())).resolves.toEqual({
      suppressed: true,
      deliveryId,
      reason: "delivery_consumed_before_dispatch",
    });

    expect(autoResumeTransition.resume).not.toHaveBeenCalled();
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
    expect(runningInterventionTransition.deliver).not.toHaveBeenCalled();
    expect(sessionNotificationPublisher.publish).not.toHaveBeenCalled();
    expect(gate.recordResult).not.toHaveBeenCalled();
  });

  it("does not publish completion UI when running delivery fails", async () => {
    const deliveryId = "77777777-7777-4777-8777-777777777777";
    const gate = makeDeliveryGate(admitted(deliveryId, "runtime_followup"));
    const task = makeTask({ status: "running" });
    const {
      route,
      runningInterventionTransition,
      sessionNotificationPublisher,
    } = makeSubject([task], gate);
    vi.mocked(runningInterventionTransition.deliver).mockRejectedValueOnce(
      new Error("queue unavailable"),
    );

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "background result",
      user: "system",
      deliveryId,
      deliveryIntent: "runtime_followup",
      completionId: "completion-3",
      relationKey: "runtime_task:task-3:100",
      source: "runtime_followup",
    }, vi.fn())).rejects.toThrow("queue unavailable");

    expect(sessionNotificationPublisher.publish).not.toHaveBeenCalled();
    expect(gate.deferFailureToCoordinator).toHaveBeenCalledTimes(1);
  });

  it("propagates terminal completion auto-resume failure before publishing", async () => {
    const deliveryId = "88888888-8888-4888-8888-888888888888";
    const gate = makeDeliveryGate(admitted(deliveryId));
    const task = makeTask({ status: "completed" });
    const {
      route,
      autoResumeTransition,
      sessionNotificationPublisher,
    } = makeSubject([task], gate);
    vi.mocked(autoResumeTransition.resume).mockRejectedValueOnce(
      new Error("resume unavailable"),
    );

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "child completed",
      user: "agent",
      deliveryId,
      deliveryIntent: "completion_notification",
      completionId: "completion-4",
      relationKey: "child_session:child-4:101",
      source: "completion_notifier",
    }, vi.fn())).rejects.toThrow("resume unavailable");

    expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
    expect(sessionNotificationPublisher.publish).not.toHaveBeenCalled();
    expect(gate.deferFailureToCoordinator).toHaveBeenCalledOnce();
  });

  it("does not start a resumed terminal task when post-transition ledger staging fails", async () => {
    const deliveryId = "89898989-8989-4898-8989-898989898989";
    const stageError = new Error("notification staging attempt expired");
    const gate = {
      admit: vi.fn().mockResolvedValue(admitted(deliveryId)),
      beginDispatch: vi.fn((candidate) => Promise.resolve(candidate)),
      recordResult: vi.fn().mockRejectedValue(stageError),
      deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
      recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
      recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
      recordReservationRetry: vi.fn().mockResolvedValue(undefined),
    } as Pick<TaskDeliveryLedgerGate, "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator" | "recordNotificationPublished" | "recordNotificationFailure" | "recordReservationRetry">;
    const task = makeTask({ status: "completed" });
    const { route, autoResumeTransition, sessionNotificationPublisher } =
      makeSubject([task], gate);
    vi.mocked(autoResumeTransition.resume).mockImplementation(
      async (_resumedTask, _message, _callback, options) => {
        await options?.afterRunningTransition?.();
        return { autoResumed: true };
      },
    );
    const onResume = vi.fn();

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "runtime result",
      user: "system",
      deliveryId,
      deliveryIntent: "runtime_followup",
      completionId: "completion-stage-failure",
      relationKey: "runtime_task:stage-failure",
      source: "claude_runtime_task_followup",
    }, onResume)).rejects.toBe(stageError);

    expect(onResume).not.toHaveBeenCalled();
    expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
    expect(gate.deferFailureToCoordinator).toHaveBeenCalledTimes(1);
    expect(sessionNotificationPublisher.publish).not.toHaveBeenCalled();
  });

  it("retries a durable delivery after rejected startup compensation", async () => {
    const deliveryId = "91919191-9191-4919-8919-919191919192";
    const admission = admitted(deliveryId, "human_live_steer");
    const gate = makeDeliveryGate({ ...admission, row: { ...admission.row, source: "external" } });
    const task = makeTask({ status: "completed", runner: undefined, terminalEventId: 7 });
    const persistence = makeEventPersistenceTestDouble();
    persistence.enqueueTerminalTransitionAndWaitForApplication.mockRejectedValueOnce(
      new Error("termination marker differed"),
    );
    const { route } = makeSubject([task], gate, {
      autoResumeTransition: new AutoResumeTransition({
        logger: pino({ level: "silent" }),
        persistence: persistence.persistence,
      }),
    });
    const request = {
      agentSessionId: task.agentSessionId,
      text: "retry after startup recovery",
      user: "agent",
      deliveryId,
      deliveryIntent: "human_live_steer" as const,
      completionId: `message:${deliveryId}`,
      relationKey: `delivery:${deliveryId}`,
      source: "external",
    };
    await expect(route.addIntervention(request, () => {
      throw new ExecutionAdmissionInFlightError(task.agentSessionId);
    })).resolves.toMatchObject({ queued: true });

    await expect(route.addIntervention(request, (_task, activation) => {
      activation?.resolve();
    })).resolves.toMatchObject({ autoResumed: true });
    expect(task.interventionQueue.filter(message => message.deliveryId === deliveryId))
      .toHaveLength(1);
  });

  it("keeps a staged delivery queued when the deferred execution admission rejects", async () => {
    const deliveryId = "91919191-9191-4919-8919-919191919191";
    const admissionError = new Error("execution generation record rejected");
    const gate = makeDeliveryGate(admitted(deliveryId, "durable_next_turn"));
    const task = makeTask({ status: "completed" });
    const { route, autoResumeTransition } = makeSubject([task], gate);
    let rejectActivation!: (error: unknown) => void;
    const activation = activationBarrier(new Promise<void>((_resolve, reject) => {
      rejectActivation = reject;
    }));
    vi.mocked(autoResumeTransition.resume).mockImplementation(
      async (resumedTask, _message, deferResume, options) => {
        await options?.afterRunningTransition?.();
        deferResume(resumedTask, activation);
        return { autoResumed: true };
      },
    );
    const onResume = vi.fn(() => {
      rejectActivation(admissionError);
    });

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "retry after startup recovery",
      user: "agent",
      deliveryId,
      deliveryIntent: "durable_next_turn",
      completionId: `message:${deliveryId}`,
      relationKey: `delivery:${deliveryId}`,
      source: "test",
    }, onResume)).rejects.toBe(admissionError);

    expect(gate.recordResult).toHaveBeenCalledOnce();
    expect(gate.deferFailureToCoordinator).not.toHaveBeenCalled();
    expect(onResume).toHaveBeenCalledOnce();
  });

  it("does not start a resumed terminal task when notification publishing throws", async () => {
    const deliveryId = "90909090-9090-4909-8909-909090909090";
    const publishError = new Error("notification publish unavailable");
    const gate = makeDeliveryGate(admitted(deliveryId));
    const task = makeTask({ status: "completed" });
    const { route, autoResumeTransition, sessionNotificationPublisher } =
      makeSubject([task], gate);
    vi.mocked(autoResumeTransition.resume).mockImplementation(
      async (resumedTask, _message, callback) => {
        callback(resumedTask);
        return { autoResumed: true };
      },
    );
    vi.mocked(sessionNotificationPublisher.publish).mockRejectedValueOnce(publishError);
    const onResume = vi.fn();

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "child completed",
      user: "agent",
      deliveryId,
      deliveryIntent: "completion_notification",
      completionId: "completion-publish-failure",
      relationKey: "child_session:publish-failure:1",
      source: "completion_notifier",
    }, onResume)).rejects.toBe(publishError);

    expect(onResume).not.toHaveBeenCalled();
    expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
    expect(gate.deferFailureToCoordinator).not.toHaveBeenCalled();
  });

  it("propagates the executor callback failure for a terminal notification", async () => {
    const deliveryId = "91919191-9191-4919-8919-919191919191";
    const callbackError = new Error("executor already owns a runner");
    const gate = makeDeliveryGate(admitted(deliveryId));
    const task = makeTask({ status: "completed" });
    const { route, autoResumeTransition } = makeSubject([task], gate);
    vi.mocked(autoResumeTransition.resume).mockImplementation(
      async (resumedTask, _message, callback) => {
        callback(resumedTask);
        return { autoResumed: true };
      },
    );
    const onResume = vi.fn(() => {
      throw callbackError;
    });

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "runtime result",
      user: "system",
      deliveryId,
      deliveryIntent: "runtime_followup",
      completionId: "completion-callback-failure",
      relationKey: "runtime_task:callback-failure",
      source: "claude_runtime_task_followup",
    }, onResume)).rejects.toBe(callbackError);

    expect(onResume).toHaveBeenCalledOnce();
    expect(autoResumeTransition.resume).toHaveBeenCalledOnce();
  });

  it.each(["schedule_dispatcher", "coordinator_request", "card_link_unbound"])(
    "durable_next_turn %s는 running deliver를 사용하고 알림을 발행하지 않는다", async (source) => {
    const deliveryId = "66666666-6666-4666-8666-666666666666";
    const gate = makeDeliveryGate(admitted(deliveryId, "durable_next_turn"));
    const task = makeTask({ status: "running" });
    const {
      route,
      runningInterventionTransition,
      sessionNotificationPublisher,
    } = makeSubject([task], gate);

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "run this on the next turn",
      user: "scheduler",
      deliveryId,
      deliveryIntent: "durable_next_turn",
      completionId: "schedule-1",
      relationKey: "schedule:schedule-1:run-1",
      source,
    }, vi.fn())).resolves.toEqual({
      delivered: false,
      queued: true,
      queuePosition: 1,
      consumeWhen: "next_turn",
      reason: "queue_only_policy",
    });

    expect(runningInterventionTransition.deliver).toHaveBeenCalledWith(
      task,
      expect.objectContaining({ deliveryId, deliveryIntent: "durable_next_turn" }),
      { queueIfUndelivered: true },
    );
    expect(runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
    expect(sessionNotificationPublisher.publish).not.toHaveBeenCalled();
  });
});


describe("explicit ensure running", () => {
  const params = {agentSessionId:"sess-intervention",text:"카드를 이어서 수행하세요.",user:"upstream",deliveryId:"ensure-request",deliveryIntent:"durable_next_turn" as const,source:"card_execution"};
  it("live execution receives no message or new execution", async () => {
    const task=makeTask({executionRegistration:{registrationId:"reg",executionCommandId:"cmd"}});
    const subject=makeSubject([task]);
    const start=vi.fn();
    const result=await subject.route.ensureRunning(params,start);
    expect(result).toMatchObject({state:"already_running",execution:{registrationId:"reg",executionCommandId:"cmd"}});
    expect(subject.runningInterventionTransition.deliver).not.toHaveBeenCalled();
    expect(subject.runningInterventionTransition.queueOnly).not.toHaveBeenCalled();
    expect(subject.autoResumeTransition.resume).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
  it.each(["completed","running"] as const)("resumes stopped/stale %s once across concurrent calls",async status=>{
    const task=makeTask({status,runner:undefined});
    const subject=makeSubject([task]);
    const resume=vi.mocked(subject.autoResumeTransition.resume);
    resume.mockImplementation(async()=>{task.status="running";task.executionRegistration={registrationId:"new",executionCommandId:"new-cmd"};return {autoResumed:true};});
    const results=await Promise.all([subject.route.ensureRunning(params,vi.fn()),subject.route.ensureRunning({...params,deliveryId:"second"},vi.fn())]);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(results.map(r=>r.state)).toEqual(["started","already_running"]);
    expect(subject.runningInterventionTransition.deliver).not.toHaveBeenCalled();
  });
  it("does not call activation success without execution registration",async()=>{
    const subject=makeSubject([makeTask({status:"completed",runner:undefined})]);
    await expect(subject.route.ensureRunning(params,vi.fn())).rejects.toThrow("등록");
  });
});

describe("TaskInterventionRoute previous-turn system abort notice", () => {
  function noticeItems(message: { context?: Array<{ key: string }> } | undefined) {
    return (message?.context ?? []).filter(
      (item) => item.key === "previous_turn_system_abort",
    );
  }

  it("carries one notice into a terminal auto-resume message", async () => {
    const task = makeTask({
      status: "error",
      runner: undefined,
      terminationReason: "error_aborted",
      terminationDetail: "runner process exited before execution completed",
      terminalEventId: 3114,
    });
    const { route, autoResumeTransition } = makeSubject([task]);

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "[카드 상태 확인] 이어서 진행하세요",
      user: "system",
    }, vi.fn())).resolves.toEqual({ autoResumed: true });

    const message = vi.mocked(autoResumeTransition.resume).mock.calls[0]?.[1];
    expect(noticeItems(message)).toHaveLength(1);
    expect(JSON.stringify(message?.context)).toContain(
      "사용자 지시를 기다리며 멈추지 말고",
    );
  });

  it("does not carry a notice when the terminal reason is a human stop", async () => {
    const task = makeTask({
      status: "error",
      runner: undefined,
      terminationReason: "killed",
      terminationDetail: "user_stop",
      terminalEventId: 3115,
    });
    const { route, autoResumeTransition } = makeSubject([task]);

    await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "이어서 진행하세요",
      user: "alice",
    }, vi.fn());

    const message = vi.mocked(autoResumeTransition.resume).mock.calls[0]?.[1];
    expect(noticeItems(message)).toHaveLength(0);
  });

  it("reads the stored termination for a task that still looks running and adds the notice once", async () => {
    const task = makeTask();
    const readSessionTermination = vi.fn().mockResolvedValue({
      termination_reason: "killed",
      termination_detail: "node_disconnect_timeout",
      termination_event_id: 744,
    });
    const { route, runningInterventionTransition } = makeSubject(
      [task],
      undefined,
      { readSessionTermination },
    );

    await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "첫 입력",
      user: "system",
    }, vi.fn());
    const first = vi.mocked(runningInterventionTransition.deliver).mock.calls[0]?.[1];
    expect(noticeItems(first)).toHaveLength(1);

    await route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "두 번째 입력",
      user: "system",
    }, vi.fn());
    const second = vi.mocked(runningInterventionTransition.deliver).mock.calls[1]?.[1];
    expect(noticeItems(second)).toHaveLength(0);
  });

  it("delivers without a notice when the session termination read fails", async () => {
    const task = makeTask();
    const logger = pino({ level: "silent" });
    const warn = vi.spyOn(logger, "warn");
    const { route, runningInterventionTransition } = makeSubject(
      [task],
      undefined,
      {
        readSessionTermination: vi.fn().mockRejectedValue(new Error("sessions read failed")),
        logger,
      },
    );

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "첫 입력",
      user: "system",
    }, vi.fn())).resolves.toEqual({
      delivered: false,
      queued: true,
      queuePosition: 1,
      consumeWhen: "next_turn",
      reason: "queue_only_policy",
    });

    const message = vi.mocked(runningInterventionTransition.deliver).mock.calls[0]?.[1];
    expect(noticeItems(message)).toHaveLength(0);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("reports a competing execution admission as queued instead of failed", async () => {
    const task = makeTask({
      status: "completed",
      terminalEventId: 7,
      terminationEventRecorded: true,
    });
    const { route, autoResumeTransition } = makeSubject([task], undefined, {
      resumeQueuedAfterStop: vi.fn(async () => false),
    });
    vi.mocked(autoResumeTransition.resume).mockImplementation(async (
      resumedTask,
      message,
      onResume,
    ) => {
      prepareTaskForAutoResume(resumedTask, message, "initializing");
      try {
        onResume(resumedTask);
        return { autoResumed: true };
      } catch (error) {
        resumedTask.status = "completed";
        throw error;
      }
    });
    const competingExecution = deferred<void>();
    task.executionPromise = competingExecution.promise;
    const onResume = vi.fn(() => {
      throw new ExecutionAdmissionInFlightError(task.agentSessionId);
    });

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "delivery that raced an execution admission",
      user: "alice",
    }, onResume)).resolves.toEqual({
      delivered: false,
      queued: true,
      queuePosition: 1,
      consumeWhen: "next_turn",
      reason: "execution_admission_in_flight",
    });
    expect(onResume).toHaveBeenCalledOnce();
    expect(task.interventionQueue).toHaveLength(1);
    expect(task.interventionQueue[0]?.text).toBe(
      "delivery that raced an execution admission",
    );
    competingExecution.resolve();
  });

  it("re-drives the queued message when the competing execution ends without a terminal event", async () => {
    const task = makeTask({
      status: "completed",
      profileId: "codex-default",
      terminalEventId: 7,
      terminationEventRecorded: true,
      terminationReason: "completed_ok",
    });
    const persistenceDouble = makeEventPersistenceTestDouble();
    const transition = new AutoResumeTransition({
      logger: pino({ level: "silent" }),
      persistence: persistenceDouble.persistence,
    });
    const tasks = new Map([[task.agentSessionId, task]]);
    const route = new TaskInterventionRoute({
      getTask: (sessionId) => tasks.get(sessionId),
      loadEvictedTask: async () => null,
      rememberTask: (remembered) => {
        tasks.set(remembered.agentSessionId, remembered);
      },
      runningInterventionTransition: {
        deliver: vi.fn(),
        queueOnly: vi.fn(),
      } as unknown as TaskInterventionRouteDeps["runningInterventionTransition"],
      autoResumeTransition: transition,
      resumeQueuedAfterStop: (queuedTask, onResume) =>
        transition.resumeQueuedAfterTerminal(queuedTask, onResume),
    });
    const competingExecution = deferred<void>();
    let resumeCalls = 0;
    const onResume = vi.fn(() => {
      resumeCalls += 1;
      if (resumeCalls === 1) {
        task.executionPromise = competingExecution.promise;
        throw new ExecutionAdmissionInFlightError(task.agentSessionId);
      }
    });

    await expect(route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "queued across the admission race",
      user: "alice",
    }, onResume)).resolves.toMatchObject({
      queued: true,
      consumeWhen: "next_turn",
      reason: "execution_admission_in_flight",
    });
    expect(task.interventionQueue).toHaveLength(1);

    competingExecution.resolve();
    task.executionPromise = undefined;
    await vi.waitFor(() => expect(onResume).toHaveBeenCalledTimes(2));
    expect(task.interventionQueue).toHaveLength(1);
    expect(task.interventionQueue[0]?.text).toBe("queued across the admission race");
  });
});

describe("TaskInterventionRoute 영구 resume 거절", () => {
  const deliveryId = "66666666-6666-4666-8666-666666666666";
  const rejection = "이 노드에 openai 키가 없어 이어 쓸 수 없습니다.";

  function makeRejectingSubject(attemptToken: string, error: Error) {
    const markUncertain = vi.fn().mockResolvedValue({ state: "uncertain" });
    const gate = new TaskDeliveryLedgerGate(true, { markUncertain } as never);
    const admission = admitted(deliveryId, "human_live_steer");
    (admission.row as { attempt_token: string }).attempt_token = attemptToken;
    vi.spyOn(gate, "admit").mockResolvedValue(admission);
    vi.spyOn(gate, "beginDispatch").mockImplementation(async (candidate) => candidate);
    const task = makeTask({ status: "completed", runner: undefined });
    const subject = makeSubject([task], gate);
    vi.mocked(subject.autoResumeTransition.resume).mockRejectedValue(error);
    const send = () => subject.route.addIntervention({
      agentSessionId: task.agentSessionId,
      text: "다시",
      user: "browser",
      deliveryId,
      deliveryIntent: "human_live_steer",
      completionId: `message:${deliveryId}`,
      relationKey: `user_message:${task.agentSessionId}:${deliveryId}`,
      source: "user_message",
    }, vi.fn());
    return { markUncertain, send };
  }

  it.each([
    ["HTTP 경로의 route 토큰", "route:11111111-1111-4111-8111-111111111111"],
    ["coordinator 재시도의 attempt 토큰", "coordinator-attempt-token"],
  ])("%s로 claim된 attempt를 markUncertain으로 닫고 오류를 그대로 던진다", async (_name, token) => {
    const error = new ResumeRejectedError(rejection);
    const { markUncertain, send } = makeRejectingSubject(token, error);

    await expect(send()).rejects.toBe(error);

    expect(markUncertain).toHaveBeenCalledOnce();
    expect(markUncertain).toHaveBeenCalledWith(
      deliveryId,
      token,
      `RESUME_REJECTED: ${rejection}`,
    );
  });

  it.each([
    ["unknown agent profile", new Error("Cannot auto-resume sess: unknown agent profile ghost")],
    ["일시 오류", new Error("ECONNRESET")],
  ])("%s는 종결하지 않고 coordinator 재시도에 맡긴다", async (_name, error) => {
    const { markUncertain, send } = makeRejectingSubject("route:retry", error);

    await expect(send()).rejects.toBe(error);

    expect(markUncertain).not.toHaveBeenCalled();
  });
});
