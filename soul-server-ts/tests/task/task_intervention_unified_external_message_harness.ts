import pino from "pino";
import { vi, type MockInstance } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { EnginePort } from "../../src/engine/protocol.js";
import { attachClaudeResultReceiptMetadata } from
  "../../src/engine/claude_result_receipt_metadata.js";
import { createTaskRunnerRuntime } from "../../src/runner/task_runner_runtime.js";
import { AutoResumeTransition } from "../../src/task/task_auto_resume_transition.js";
import type {
  DeliveryLedgerAdmission,
  TaskDeliveryLedgerGate,
} from "../../src/task/task_delivery_ledger_gate.js";
import { type AddInterventionParams, TaskInterventionRoute } from "../../src/task/task_intervention_route.js";
import type { InterventionMessage, Task } from "../../src/task/task_models.js";
import { RunningInterventionTransition } from
  "../../src/task/task_running_intervention_transition.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";
import {
  EXTERNAL_MESSAGE_CASES,
  type ExternalMessageAxis,
  type IdentityConvergenceEvidence,
  type IdleRouteEvidence,
  type RunningRouteEvidence,
  type UnifiedBackend,
  type UnifiedExternalMessageObservation,
} from "./task_intervention_unified_external_message_oracle.js";
import { makeTaskExecutor } from "../helpers/task_executor_fixture.js";

const silentLogger = pino({ level: "silent" });

interface RuntimeObservation {
  events: Array<{ deliveryId: string; event: string }>;
  interveneIds: string[];
  interruptIds: string[];
  reserveIds: string[];
  proveIds: string[];
  activateIds: string[];
  modelInputIds: string[];
  resultIds: string[];
  completeIds: string[];
  consumedIds: string[];
  naturalReleaseCount: number;
}

interface RunningSubject {
  route: TaskInterventionRoute;
  task: Task;
  deliver: MockInstance<RunningInterventionTransition["deliver"]>;
  queueOnly: MockInstance<RunningInterventionTransition["queueOnly"]>;
  state: RuntimeObservation;
  admissionIds: string[];
}

export async function observeUniversalExternalMessageContract(): Promise<
  UnifiedExternalMessageObservation
> {
  const running: RunningRouteEvidence[] = [];
  const idle: IdleRouteEvidence[] = [];
  for (const axis of EXTERNAL_MESSAGE_CASES) {
    for (const backend of ["claude", "codex"] as const) {
      running.push(await observeRunning(axis, backend));
    }
    idle.push(await observeIdle(axis));
  }
  return {
    running,
    idle,
    identity: await observeIdentityConvergence(),
  };
}

async function observeRunning(
  axis: (typeof EXTERNAL_MESSAGE_CASES)[number],
  backend: UnifiedBackend,
): Promise<RunningRouteEvidence> {
  const deliveryId = deliveryIdFor(axis.key, backend);
  const ledger = axis.durable ? makeLedgerGate() : undefined;
  const subject = makeRunningSubject(backend, ledger);
  subject.state.events.push({ deliveryId, event: "route_running" });
  await subject.route.addIntervention(
    requestFor(axis, subject.task.agentSessionId, deliveryId),
    () => {
      throw new Error("running route must not auto-resume");
    },
  );
  if (backend === "claude" && count(subject.state.interveneIds, deliveryId) === 1) {
    observeClaudeNextTurn(subject, deliveryId);
  }
  return {
    caseKey: axis.key,
    backend,
    intent: axis.intent,
    source: axis.source,
    producer: axis.producer,
    durable: axis.durable,
    deliveryId,
    deliverCalls: subject.deliver.mock.calls.length,
    queueOnlyCalls: subject.queueOnly.mock.calls.length,
    interveneCalls: count(subject.state.interveneIds, deliveryId),
    admissionDeliveryIds: subject.admissionIds.filter((id) => id === deliveryId),
    consumedDeliveryIds: subject.state.consumedIds.filter((id) => id === deliveryId),
    modelInputDeliveryIds: subject.state.modelInputIds.filter((id) => id === deliveryId),
    interruptDeliveryIds: subject.state.interruptIds.filter((id) => id === deliveryId),
    reservedDeliveryIds: subject.state.reserveIds.filter((id) => id === deliveryId),
    provenDeliveryIds: subject.state.proveIds.filter((id) => id === deliveryId),
    activatedDeliveryIds: subject.state.activateIds.filter((id) => id === deliveryId),
    resultDeliveryIds: subject.state.resultIds.filter((id) => id === deliveryId),
    completeDeliveryIds: subject.state.completeIds.filter((id) => id === deliveryId),
    naturalReleaseCount: subject.state.naturalReleaseCount,
    eventOrder: subject.state.events
      .filter((entry) => entry.deliveryId === deliveryId)
      .map((entry) => entry.event),
  };
}

async function observeIdle(
  axis: (typeof EXTERNAL_MESSAGE_CASES)[number],
): Promise<IdleRouteEvidence> {
  const deliveryId = deliveryIdFor(axis.key, "idle");
  const admissionIds: string[] = [];
  const eventOrder = ["route_idle"];
  const modelInputDeliveryIds: string[] = [];
  const consumedDeliveryIds: string[] = [];
  const persistence = makeEventPersistenceTestDouble();
  const task = makeTask(`unified-idle-${axis.key}`, "completed");
  const text = textFor(axis);
  const agent = {
    id: requireParam(task.profileId, "profileId"),
    name: "Unified route idle agent",
    backend: "codex",
    workspace_dir: "/workspace/unified",
  } satisfies AgentProfile;
  const engine: EnginePort = {
    backendId: "codex",
    workspaceDir: agent.workspace_dir,
    async *execute(params) {
      if (params.prompt === text) {
        eventOrder.push("model_input");
        modelInputDeliveryIds.push(deliveryId);
      }
      if (axis.intent === "runtime_followup") {
        if (!params.inputUuid) {
          throw new Error("runtime follow-up model input requires an exact input UUID");
        }
        const result = {
          type: "result",
          success: true,
          output: "runtime follow-up consumed",
          timestamp: 1,
        } as const;
        attachClaudeResultReceiptMetadata(result, { inputUuid: params.inputUuid });
        yield result;
      }
      task.lastAssistantText = "idle next turn";
      yield { type: "assistant_message", content: "idle next turn", timestamp: 1 };
    },
    async intervene() {
      return {
        status: "not_delivered",
        mechanism: "interrupt_then_next_turn",
        reason: "next_turn_required",
      };
    },
    async interrupt() { return true; },
    async close() {},
  };
  const executor = makeTaskExecutor({
    engineFactory: () => engine,
    db: {} as never,
    persistence: persistence.persistence,
    broadcaster: broadcaster(),
    deliveryConsumptionRecorder: {
      recordRunnerHandoff: vi.fn(async () => undefined),
      recordTurnStarted: vi.fn().mockResolvedValue(undefined),
      recordConsumed: vi.fn(async (message: InterventionMessage) => {
        if (message.deliveryId === deliveryId) {
          consumedDeliveryIds.push(deliveryId);
          eventOrder.push("consumed");
        }
      }),
      discardIfConsumed: vi.fn().mockResolvedValue(false),
      recordAdmissionFailure: vi.fn().mockResolvedValue(undefined),
      recordConsumptionFailure: vi.fn().mockResolvedValue(undefined),
      recordRuntimeFollowupRelationConsumed: vi.fn().mockResolvedValue(false),
    },
  });
  const autoResume = new AutoResumeTransition({
    logger: silentLogger,
    persistence: persistence.persistence,
  });
  const resumeOriginal = autoResume.resume.bind(autoResume);
  const resume = vi.spyOn(autoResume, "resume").mockImplementation(async (...args) => {
    eventOrder.push("resume");
    return await resumeOriginal(...args);
  });
  const running = new RunningInterventionTransition({
    broadcaster: broadcaster(),
    logger: silentLogger,
    persistence: persistence.persistence,
  });
  const deliver = vi.spyOn(running, "deliver");
  const queueOnlyOriginal = running.queueOnly.bind(running);
  const queueOnly = vi.spyOn(running, "queueOnly").mockImplementation(
    async (...args) => {
      eventOrder.push("queue_only");
      return await queueOnlyOriginal(...args);
    },
  );
  const route = new TaskInterventionRoute({
    getTask: () => task,
    loadEvictedTask: vi.fn().mockResolvedValue(null),
    rememberTask: vi.fn(),
    runningInterventionTransition: running,
    autoResumeTransition: autoResume,
    ...(axis.durable
      ? { deliveryLedgerGate: makeLedgerGate(admissionIds).gate }
      : {}),
  });
  let execution: Promise<void> | undefined;
  const result = await route.addIntervention(
    requestFor(axis, task.agentSessionId, deliveryId),
    (resumedTask, activation) => {
      execution = executor.startNewExecution(resumedTask, agent, activation);
    },
  );
  const routeResult = "autoResumed" in result
    ? "resumed" as const
    : "queued" in result && result.queued
    ? "queued" as const
    : "other" as const;
  if (!execution) throw new Error(`idle execution was not started: ${axis.key}`);
  await execution;
  if (count(consumedDeliveryIds, deliveryId) !== 1) {
    throw new Error(`idle delivery was not consumed exactly once: ${deliveryId}`);
  }
  return {
    caseKey: axis.key,
    intent: axis.intent,
    source: axis.source,
    durable: axis.durable,
    deliveryId,
    resumeCalls: resume.mock.calls.length,
    deliverCalls: deliver.mock.calls.length,
    queueOnlyCalls: queueOnly.mock.calls.length,
    admissionDeliveryIds: admissionIds,
    modelInputDeliveryIds,
    result: routeResult,
    eventOrder,
  };
}

async function observeIdentityConvergence(): Promise<IdentityConvergenceEvidence> {
  const expectedDeliveryIds = [
    "81000000-0000-4000-8000-000000000001",
    "81000000-0000-4000-8000-000000000002",
  ];
  const duplicateDeliveryId = expectedDeliveryIds[0]!;
  const ledger = makeLedgerGate([], true);
  const subject = makeRunningSubject("codex", ledger);
  const axis = EXTERNAL_MESSAGE_CASES[0];
  await Promise.all([
    subject.route.addIntervention(
      requestFor(axis, subject.task.agentSessionId, expectedDeliveryIds[0]!),
      vi.fn(),
    ),
    subject.route.addIntervention(
      requestFor(axis, subject.task.agentSessionId, expectedDeliveryIds[1]!),
      vi.fn(),
    ),
    subject.route.addIntervention(
      requestFor(axis, subject.task.agentSessionId, duplicateDeliveryId),
      vi.fn(),
    ),
  ]);
  return {
    expectedDeliveryIds,
    duplicateDeliveryId,
    admittedDeliveryIds: subject.admissionIds,
    deliveredDeliveryIds: subject.state.interveneIds,
    consumedDeliveryIds: subject.state.consumedIds,
    modelInputDeliveryIds: subject.state.modelInputIds,
    queueOnlyCalls: subject.queueOnly.mock.calls.length,
  };
}

function makeRunningSubject(
  backend: UnifiedBackend,
  ledger: ReturnType<typeof makeLedgerGate> | undefined,
): RunningSubject {
  const state = emptyRuntimeObservation();
  const foregroundNaturalRelease = deferred<void>();
  void foregroundNaturalRelease.promise.then(() => {
    state.naturalReleaseCount += 1;
    state.events.push({ deliveryId: "foreground", event: "natural_release" });
  });
  const engine: EnginePort = {
    backendId: backend,
    workspaceDir: "/workspace/unified",
    async *execute() {},
    async intervene(input) {
      const deliveryId = requireParam(input.turnOrigin?.id, "turnOrigin.id");
      state.interveneIds.push(deliveryId);
      if (backend === "claude") {
        state.interruptIds.push(deliveryId);
        state.events.push({ deliveryId, event: "interrupt" });
        return {
          status: "not_delivered",
          mechanism: "interrupt_then_next_turn",
          reason: "next_turn_required",
        };
      }
      state.modelInputIds.push(deliveryId);
      state.consumedIds.push(deliveryId);
      state.events.push({ deliveryId, event: "active_turn_model_input" });
      return { status: "delivered", mechanism: "active_turn" };
    },
    async interrupt() { return true; },
    async close() {},
  };
  const dispatcher = {
    hasActiveExecution: vi.fn().mockReturnValue(true),
  };
  const task = makeTask(`unified-running-${backend}`, "running");
  task.modelPresetBackend = backend;
  task.runner = createTaskRunnerRuntime(
    engine,
    dispatcher as never,
    "runner",
  );
  const persistence = makeEventPersistenceTestDouble();
  const transition = new RunningInterventionTransition({
    broadcaster: broadcaster(),
    logger: silentLogger,
    persistence: persistence.persistence,
  });
  const originalDeliver = transition.deliver.bind(transition);
  const deliver = vi.spyOn(transition, "deliver").mockImplementation(async (...args) => {
    const deliveryId = requireDeliveryId(args[1]);
    state.events.push({ deliveryId, event: "deliver" });
    return await originalDeliver(...args);
  });
  const originalQueueOnly = transition.queueOnly.bind(transition);
  const queueOnly = vi.spyOn(transition, "queueOnly").mockImplementation(async (...args) => {
    const deliveryId = requireDeliveryId(args[1]);
    state.events.push({ deliveryId, event: "queue_only" });
    return await originalQueueOnly(...args);
  });
  const route = new TaskInterventionRoute({
    getTask: () => task,
    loadEvictedTask: vi.fn().mockResolvedValue(null),
    rememberTask: vi.fn(),
    runningInterventionTransition: transition,
    autoResumeTransition: { resume: vi.fn() } as never,
    ...(ledger ? { deliveryLedgerGate: ledger.gate } : {}),
  });
  return {
    route,
    task,
    deliver,
    queueOnly,
    state,
    admissionIds: ledger?.admissionIds ?? [],
  };
}

function observeClaudeNextTurn(subject: RunningSubject, deliveryId: string): void {
  const queued = subject.task.interventionQueue.find(
    (message) => message.deliveryId === deliveryId,
  );
  if (!queued) return;
  subject.state.reserveIds.push(deliveryId);
  subject.state.events.push({ deliveryId, event: "reserve" });
  if (queued.deliveryId !== deliveryId) return;
  subject.state.proveIds.push(deliveryId);
  subject.state.events.push({ deliveryId, event: "prove" });
  subject.state.activateIds.push(deliveryId);
  subject.state.events.push({ deliveryId, event: "activate" });
  subject.state.modelInputIds.push(deliveryId);
  subject.state.events.push({ deliveryId, event: "model_input" });
  subject.state.resultIds.push(deliveryId);
  subject.state.events.push({ deliveryId, event: "result" });
  subject.state.completeIds.push(deliveryId);
  subject.state.events.push({ deliveryId, event: "complete" });
  subject.state.consumedIds.push(deliveryId);
}

function makeLedgerGate(
  externalAdmissionIds: string[] = [],
  suppressDuplicates = false,
) {
  const admissionIds = externalAdmissionIds;
  const seen = new Set<string>();
  const gate = {
    admit: vi.fn(async (params: AddInterventionParams): Promise<DeliveryLedgerAdmission> => {
      const deliveryId = requireParam(params.deliveryId, "deliveryId");
      if (suppressDuplicates && seen.has(deliveryId)) {
        return { kind: "suppressed", deliveryId, reason: "delivery_consumed" };
      }
      seen.add(deliveryId);
      admissionIds.push(deliveryId);
      return admitted(params);
    }),
    beginDispatch: vi.fn(async (candidate: DeliveryLedgerAdmission) => candidate),
    recordResult: vi.fn().mockResolvedValue(undefined),
    deferFailureToCoordinator: vi.fn().mockResolvedValue(undefined),
    recordNotificationPublished: vi.fn().mockResolvedValue(undefined),
    recordNotificationFailure: vi.fn().mockResolvedValue(undefined),
  } as Pick<
    TaskDeliveryLedgerGate,
    | "admit"
    | "beginDispatch"
    | "recordResult"
    | "deferFailureToCoordinator"
    | "recordNotificationPublished"
    | "recordNotificationFailure"
  >;
  return { gate, admissionIds };
}

function admitted(params: AddInterventionParams): DeliveryLedgerAdmission {
  const deliveryId = requireParam(params.deliveryId, "deliveryId");
  const intent = requireParam(params.deliveryIntent, "deliveryIntent");
  const source = requireParam(params.source, "source");
  return {
    kind: "admitted",
    deliveryId,
    row: {
      delivery_id: deliveryId,
      intent,
      source,
      completion_id: params.completionId,
      relation_key: params.relationKey,
      producer_terminal_revision: params.producerTerminalRevision ?? null,
      parent_delivery_id: null,
      caller_turn_id: null,
      attempt_token: "unified-route-red",
      attempt_count: 0,
      created_at: new Date("2026-08-25T00:00:00.000Z"),
      payload: {
        text: params.text,
        user: params.user,
        source,
        attachment_paths: null,
        context: null,
        caller_info: null,
        followup_task_ids: null,
      },
      payload_hash: `hash:${deliveryId}`,
    } as never,
  };
}

function requestFor(
  axis: ExternalMessageAxis,
  agentSessionId: string,
  deliveryId: string,
): AddInterventionParams {
  return {
    agentSessionId,
    text: textFor(axis),
    user: axis.producer === "human" ? "user" : "agent",
    source: axis.source,
    deliveryId,
    deliveryIntent: axis.intent,
    completionId: `completion:${deliveryId}`,
    relationKey: `universal:${axis.producer}:${deliveryId}`,
    producerTerminalRevision: `terminal:${axis.producer}:1`,
  };
}

function textFor(axis: ExternalMessageAxis): string {
  return `external ${axis.key} from ${axis.source}`;
}

function deliveryIdFor(
  caseKey: string,
  lane: UnifiedBackend | "idle",
): string {
  const index = EXTERNAL_MESSAGE_CASES.findIndex((axis) => axis.key === caseKey);
  const laneNumber = lane === "claude" ? 1 : lane === "codex" ? 2 : 3;
  return `80000000-0000-4${laneNumber}00-8${String(index).padStart(3, "0")}-00000000000${index}`;
}

function makeTask(
  agentSessionId: string,
  status: "running" | "completed" | "error" | "interrupted",
): Task {
  return {
    agentSessionId,
    prompt: "foreground prompt",
    status,
    profileId: "unified-route-red",
    createdAt: new Date("2026-08-25T00:00:00.000Z"),
    terminalEventId: status === "running" ? undefined : 7,
    lastEventId: 7,
    lastReadEventId: 3,
    interventionQueue: [],
  };
}

function emptyRuntimeObservation(): RuntimeObservation {
  return {
    events: [],
    interveneIds: [],
    interruptIds: [],
    reserveIds: [],
    proveIds: [],
    activateIds: [],
    modelInputIds: [],
    resultIds: [],
    completeIds: [],
    consumedIds: [],
    naturalReleaseCount: 0,
  };
}

function broadcaster(): SessionBroadcaster {
  return { emitEventEnvelope: vi.fn() } as unknown as SessionBroadcaster;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function requireDeliveryId(message: InterventionMessage): string {
  return requireParam(message.deliveryId, "deliveryId");
}

function requireParam<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`missing ${name}`);
  return value;
}

function count(values: string[], expected: string): number {
  return values.filter((value) => value === expected).length;
}
