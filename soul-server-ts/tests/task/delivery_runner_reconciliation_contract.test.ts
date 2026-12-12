import { EventEmitter } from "node:events";
import type { Socket } from "node:net";

import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../src/db/session_db.js";
import type { EngineExecuteParams } from "../../src/engine/protocol.js";
import { buildDeliveryInputUuid } from "@soulstream/wire-schema/delivery";
import {
  engineEventFrame,
  invokeCommandFrame,
} from "../../src/runner/frame_protocol.js";
import { RunnerIpcConnection } from
  "../../src/runner/runner_ipc_connection.js";
import { RunnerProcessEngineProxy } from
  "../../src/runner/runner_process_engine_proxy.js";
import type { TaskRunnerRuntime } from "../../src/runner/task_runner_runtime.js";
import { AutoResumeTransition } from "../../src/task/task_auto_resume_transition.js";
import type {
  DeliveryLedgerAdmission,
  TaskDeliveryLedgerGate,
} from "../../src/task/task_delivery_ledger_gate.js";
import { TaskInterventionRoute } from "../../src/task/task_intervention_route.js";
import type { InterventionMessage, Task } from "../../src/task/task_models.js";
import { RunningInterventionTransition } from
  "../../src/task/task_running_intervention_transition.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";
import { makeTaskExecutor } from "../helpers/task_executor_fixture.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

const silentLogger = pino({ level: "silent" });
const agent: AgentProfile = {
  id: "codex-default",
  name: "Codex Default",
  backend: "codex",
  workspace_dir: "/tmp/codex-default",
};

type TerminalDeliveryState = "consumed" | "delivered" | "dead_letter";

function makeTerminalTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    agentSessionId: "session-d-reconciliation",
    prompt: "previous prompt",
    status: "completed",
    profileId: agent.id,
    createdAt: new Date("2026-08-23T20:00:00.000Z"),
    completedAt: new Date("2026-08-23T20:01:00.000Z"),
    lastEventId: 10,
    terminalEventId: 10,
    lastReadEventId: 10,
    ...overrides,
  });
}

function makeLedgerGate(terminalStates: Map<string, TerminalDeliveryState>) {
  const admit = vi.fn(async (params: {
    deliveryId?: string;
    text: string;
    user: string;
  }): Promise<DeliveryLedgerAdmission> => {
    const deliveryId = params.deliveryId;
    if (!deliveryId) return { kind: "legacy" };
    const terminalState = terminalStates.get(deliveryId);
    if (terminalState) {
      return {
        kind: "suppressed",
        deliveryId,
        reason: terminalState === "dead_letter"
          ? "delivery_dead_letter"
          : `delivery_${terminalState}`,
      };
    }
    return {
      kind: "admitted",
      deliveryId,
      row: {
        delivery_id: deliveryId,
        intent: "durable_next_turn",
        source: "completion_notifier",
        completion_id: `completion:${deliveryId}`,
        relation_key: `relation:${deliveryId}`,
        producer_terminal_revision: null,
        parent_delivery_id: null,
        caller_turn_id: null,
        attempt_token: "route-contract",
        attempt_count: 1,
        created_at: new Date("2026-08-23T20:02:00.000Z"),
        payload: {
          text: params.text,
          user: params.user,
          attachment_paths: null,
          context: null,
          caller_info: null,
          followup_task_ids: null,
        },
        payload_hash: `hash:${deliveryId}`,
      } as never,
    };
  });
  const beginDispatch = vi.fn(async (admission: DeliveryLedgerAdmission) => admission);
  const recordResult = vi.fn(async () => undefined);
  const deferFailureToCoordinator = vi.fn(async () => undefined);
  const recordNotificationPublished = vi.fn(async () => undefined);
  const recordNotificationFailure = vi.fn(async () => undefined);
  const recordConsumptionFailure = vi.fn(async () => undefined);
  const recordAdmissionFailure = vi.fn(async () => undefined);
  const recordRuntimeFollowupRelationConsumed = vi.fn(async () => false);
  const recordConsumed = vi.fn(async (message: InterventionMessage) => {
    if (message.deliveryId) terminalStates.set(message.deliveryId, "consumed");
  });
  const recordTurnStarted = vi.fn(async (
    _message: InterventionMessage,
    _task: Task,
  ) => undefined);
  const discardIfConsumed = vi.fn(async (
    message: InterventionMessage,
    task: Task,
  ) => {
    const deliveryId = message.deliveryId;
    if (!deliveryId || !terminalStates.has(deliveryId)) return false;
    const queuedIndex = task.interventionQueue.findIndex(
      (queued) => queued.deliveryId === deliveryId,
    );
    if (queuedIndex >= 0) task.interventionQueue.splice(queuedIndex, 1);
    return true;
  });
  return {
    admit,
    beginDispatch,
    recordResult,
    deferFailureToCoordinator,
    recordNotificationPublished,
    recordNotificationFailure,
    recordConsumptionFailure,
    recordAdmissionFailure,
    recordRuntimeFollowupRelationConsumed,
    recordConsumed,
    recordTurnStarted,
    recordRunnerHandoff: vi.fn(async () => undefined),
    discardIfConsumed,
  } satisfies Pick<
    TaskDeliveryLedgerGate,
    "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator"
      | "recordNotificationPublished" | "recordNotificationFailure"
      | "recordConsumptionFailure" | "recordAdmissionFailure"
      | "recordRuntimeFollowupRelationConsumed"
      | "recordConsumed" | "recordTurnStarted" | "recordRunnerHandoff" | "discardIfConsumed"
  >;
}

function makeRunner() {
  const executed: EngineExecuteParams[] = [];
  const dispatcher = {
    prepareExecutionIdentity: vi.fn(async () => ({
      registrationId: "registration-d-reconciliation",
      pid: 8_382,
      startIdentity: "start-d-reconciliation",
      executionCommandId: "execute-d-reconciliation",
    })),
    executeFrames: vi.fn((params: EngineExecuteParams) => (async function* () {
      executed.push(params);
      yield engineEventFrame({
        type: "assistant_message",
        content: `handled:${params.prompt}`,
      });
      yield engineEventFrame({ type: "complete", result: "done", timestamp: 1 });
    })()),
    prepareSession: vi.fn(async () => undefined),
    interrupt: vi.fn(async () => true),
    close: vi.fn(async () => undefined),
    detachHost: vi.fn(async () => undefined),
    waitForSessionAck: vi.fn(async () => null),
    invoke: vi.fn(async () => undefined),
  };
  const runner: TaskRunnerRuntime = {
    engine: new RunnerProcessEngineProxy(
      "codex",
      agent.workspace_dir,
      dispatcher as never,
    ),
    dispatcher: dispatcher as never,
    eventPersistence: "runner",
  };
  return { runner, executed, dispatcher };
}

function makeUnansweredInterventionRunner() {
  const socket = new EventEmitter() as EventEmitter & Partial<Socket>;
  const destroy = vi.fn(() => socket as Socket);
  socket.setEncoding = vi.fn(() => socket as Socket) as never;
  socket.write = vi.fn((
    _line: string,
    callback: (error?: Error | null) => void,
  ) => {
    callback();
    return true;
  }) as never;
  socket.destroy = destroy as never;

  const connection = new RunnerIpcConnection(socket as Socket);
  const connectionFailure = vi.fn();
  connection.onFailure(connectionFailure);
  const invoke = vi.fn(async (capability: string, args: unknown[]) =>
    await connection.request(
      invokeCommandFrame("invoke-r33-ambiguous-timeout", capability, args),
      { timeoutMs: 10 },
    )
  );
  const dispatcher = {
    invoke,
    interrupt: vi.fn(async () => true),
    close: vi.fn(async () => undefined),
    hasActiveExecution: vi.fn(() => true),
  };
  const runner: TaskRunnerRuntime = {
    engine: new RunnerProcessEngineProxy(
      "claude",
      agent.workspace_dir,
      dispatcher as never,
    ),
    dispatcher: dispatcher as never,
    eventPersistence: "runner",
  };
  return { runner, dispatcher, connectionFailure, destroy };
}

function deliveryMessage(deliveryId: string, text: string): InterventionMessage {
  return {
    text,
    user: "system",
    source: "completion_notifier",
    deliveryId,
    deliveryIntent: "durable_next_turn",
    completionId: `completion:${deliveryId}`,
    relationKey: `relation:${deliveryId}`,
  };
}

function makeHarness(input: {
  terminalStates?: Map<string, TerminalDeliveryState>;
  task?: Task;
  enforceRunningTransitionFence?: boolean;
  useActualRunningInterventionTransition?: boolean;
}) {
  const task = input.task ?? makeTerminalTask();
  const persistenceDouble = makeEventPersistenceTestDouble();
  if (input.enforceRunningTransitionFence) {
    persistenceDouble.enqueueRunningTransitionAndWaitForApplication
      .mockImplementation(async (_sessionId, transition) => ({
        eventId: 11,
        applied: transition.expectedTerminalEventId === undefined,
        canonicalSession: {
          status: "running",
          termination_reason: null,
          termination_detail: null,
          review_state: transition.reviewState,
          last_assistant_text: null,
          termination_event_id: null,
          updated_at: "2026-09-01T00:00:00.000Z",
          last_event_id: 11,
        },
      }));
  }
  const ledgerGate = makeLedgerGate(input.terminalStates ?? new Map());
  const { runner, executed, dispatcher } = makeRunner();
  const runnerProcessFactory = vi.fn(() => runner);
  const db = {
    updateSession: vi.fn(async () => undefined),
    setClaudeSessionId: vi.fn(async () => undefined),
  } as unknown as SessionDB;
  const broadcaster = {
    emitEventEnvelope: vi.fn(async () => undefined),
    emitSessionUpdated: vi.fn(async () => undefined),
  } as unknown as SessionBroadcaster;
  const executor = makeTaskExecutor({
    engineFactory: () => runner.engine,
    db,
    persistence: persistenceDouble.persistence,
    broadcaster,
    deliveryConsumptionRecorder: ledgerGate,
    runnerProcessFactory,
  });
  const autoResumeTransition = new AutoResumeTransition({
    logger: silentLogger,
    persistence: persistenceDouble.persistence,
  });
  const queued = {
    delivered: false,
    queued: true,
    queuePosition: 1,
    consumeWhen: "next_turn",
    reason: "queue_only_policy",
  } as const;
  const runningInterventionTransition = input.useActualRunningInterventionTransition
    ? new RunningInterventionTransition({
        broadcaster,
        logger: silentLogger,
        persistence: persistenceDouble.persistence,
      })
    : {
        deliver: vi.fn(async () => queued),
        queueOnly: vi.fn(async () => queued),
      } as unknown as Pick<RunningInterventionTransition, "deliver" | "queueOnly">;
  const route = new TaskInterventionRoute({
    getTask: () => task,
    loadEvictedTask: vi.fn(async () => null),
    rememberTask: vi.fn(),
    runningInterventionTransition,
    autoResumeTransition,
    deliveryLedgerGate: ledgerGate,
  });
  const resume = async (message: InterventionMessage) => {
    const result = await route.addIntervention({
      agentSessionId: task.agentSessionId,
      ...message,
    }, (resumedTask, activation) => executor.startNewExecution(resumedTask, agent, activation));
    await task.executionPromise;
    return result;
  };
  return { task, route, resume, executed, dispatcher, ledgerGate };
}

describe("central delivery ↔ runner inbox reconciliation contract", () => {
  it.each([
    "consumed",
    "delivered",
    "dead_letter",
  ] as const)(
    "does not restore a locally pending delivery after central %s suppression",
    async (terminalState) => {
      const staleId = `delivery-${terminalState}`;
      const fresh = deliveryMessage("delivery-fresh", "fresh resume");
      const harness = makeHarness({
        terminalStates: new Map([[staleId, terminalState]]),
      });

      await expect(harness.route.addIntervention({
        agentSessionId: harness.task.agentSessionId,
        ...deliveryMessage(staleId, `stale ${terminalState}`),
      }, vi.fn())).resolves.toMatchObject({
        suppressed: true,
        deliveryId: staleId,
      });

      await expect(harness.resume(fresh)).resolves.toEqual({ autoResumed: true });
      expect(harness.executed.map((input) => input.prompt)).toEqual(["fresh resume"]);
    },
  );

  it("auto-resumes a central delivery when no local inbox row exists", async () => {
    const harness = makeHarness({});

    await expect(harness.resume(
      deliveryMessage("delivery-central-only", "central only"),
    )).resolves.toEqual({ autoResumed: true });

    expect(harness.executed.map((input) => input.prompt)).toEqual(["central only"]);
    expect(harness.task.status).toBe("completed");
  });

  it("consumes and terminates an ownerless running delivery through a fresh execution", async () => {
    const task = makeTerminalTask({
      status: "running",
      completedAt: undefined,
      terminalEventId: undefined,
      result: undefined,
      error: undefined,
    });
    const harness = makeHarness({
      task,
      enforceRunningTransitionFence: true,
    });
    const message = deliveryMessage(
      "delivery-ownerless-running",
      "resume ownerless running",
    );

    await expect(harness.resume(message)).resolves.toEqual({ autoResumed: true });

    expect(harness.executed.map((input) => input.prompt)).toEqual([
      "resume ownerless running",
    ]);
    expect(harness.ledgerGate.recordConsumed).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId: "delivery-ownerless-running" }),
      task,
      expect.any(String),
    );
    expect(task.status).toBe("completed");
  });

  it("leaves an ambiguous IPC timeout unknown instead of queueing it, and never runs it a second time", async () => {
    const terminalStates = new Map<string, TerminalDeliveryState>();
    const timedOut = makeUnansweredInterventionRunner();
    const task = makeTerminalTask({
      status: "running",
      completedAt: undefined,
      terminalEventId: undefined,
      runner: timedOut.runner,
      executionRegistration: {
        registrationId: "registration-d-reconciliation",
        executionCommandId: "execute-d-reconciliation",
      },
    });
    const harness = makeHarness({
      terminalStates,
      task,
      useActualRunningInterventionTransition: true,
    });
    const deliveryId = "delivery-r33-retry";
    const message = deliveryMessage(deliveryId, "deliver exactly once");
    const stableInputUuid = buildDeliveryInputUuid(deliveryId);

    await expect(harness.route.addIntervention({
      agentSessionId: task.agentSessionId,
      ...message,
    }, vi.fn())).resolves.toEqual({
      delivered: null,
      reason: "verdict_unknown",
      consumeWhen: null,
    });

    // The runner could not be asked (this dispatcher has no receipt lookup),
    // so the instruction is unknown: not queued for the next turn.
    expect(task.interventionQueue).toHaveLength(0);
    expect(harness.ledgerGate.recordResult).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId }),
      { delivered: null, reason: "verdict_unknown", consumeWhen: null },
    );
    expect(timedOut.dispatcher.invoke).toHaveBeenCalledWith(
      "injectAtToolBoundary",
      [expect.objectContaining({
        prompt: "deliver exactly once",
        inputUuid: stableInputUuid,
        turnOrigin: { kind: "durable_next_turn", id: deliveryId },
      })],
    );
    expect(timedOut.connectionFailure).toHaveBeenCalledOnce();
    expect(timedOut.destroy).toHaveBeenCalledOnce();
    expect(timedOut.dispatcher.interrupt).not.toHaveBeenCalled();
    expect(timedOut.dispatcher.close).not.toHaveBeenCalled();
    expect(terminalStates.has(deliveryId)).toBe(false);
    expect(harness.ledgerGate.recordConsumed).not.toHaveBeenCalled();

    // The ledger leaves the row dead-lettered as uncertain, so a later resume
    // of the same delivery is suppressed and the content is never run again.
    terminalStates.set(deliveryId, "dead_letter");
    task.status = "completed";
    task.completedAt = new Date("2026-08-23T20:03:00.000Z");
    task.terminalEventId = task.lastEventId;
    task.executionRegistration = undefined;
    task.runner = undefined;

    await expect(harness.resume(message)).resolves.toMatchObject({
      suppressed: true,
      deliveryId,
      reason: "delivery_dead_letter",
    });

    expect(harness.executed).toHaveLength(0);
    expect(harness.ledgerGate.recordConsumed).not.toHaveBeenCalled();
  });
});
