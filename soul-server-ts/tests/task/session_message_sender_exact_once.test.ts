import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventOutbox, type EventOutboxBatch } from "../../src/upstream/event_outbox.js";
import { EventOutboxPump } from "../../src/upstream/event_outbox_pump.js";
import { describe, expect, it, vi } from "vitest";

import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import type { AutoResumeTransition } from
  "../../src/task/task_auto_resume_transition.js";
import { type AddInterventionParams, type AddInterventionResult, TaskInterventionRoute } from "../../src/task/task_intervention_route.js";
import {
  TaskDeliveryLedgerGate,
  type DeliveryLedgerAdmission,
} from "../../src/task/task_delivery_ledger_gate.js";
import { TaskOwnedByAnotherNodeError } from
  "../../src/task/task_hydration_errors.js";
import type { Task } from "../../src/task/task_models.js";
import type { RunningInterventionTransition } from
  "../../src/task/task_running_intervention_transition.js";
import {
  sendMessageToSession,
  type SendMessageToSessionDeps,
} from "../../src/task/session_message_sender.js";
import { buildInterveneAck } from
  "../../src/upstream/task_runtime_commands.js";

const TARGET_SESSION_ID = "target-on-owner-node";
const RETRY_HORIZON_MS = 11 * 60 * 1_000;

type ExecutionObservation = {
  userMessages: number;
  targetInputs: number;
  executions: number;
  assistantMessages: number;
  results: number;
};

type ExactOnceObservation = ExecutionObservation & {
  deliveryTotal: number;
  consumedDeliveries: number;
  retryHorizonAdditionalTurns: number;
};

type StoredDelivery = {
  row: SessionDeliveryRow;
  request: AddInterventionParams;
};

class FakeClock {
  now = Date.parse("2026-08-24T13:29:00.000Z");

  advanceBy(milliseconds: number): void {
    this.now += milliseconds;
  }
}

class SharedDeliveryLedger {
  readonly rows = new Map<string, StoredDelivery>();
  readonly admissions = new Map<string, number>();

  constructor(private readonly clock: FakeClock) {}

  gate(nodeId: string): Pick<
    TaskDeliveryLedgerGate,
    "admit" | "beginDispatch" | "recordResult" | "deferFailureToCoordinator"
      | "recordNotificationPublished" | "recordNotificationFailure"
      | "recordReservationRetry"
  > {
    return {
      admit: async (request) => {
        this.admissions.set(nodeId, (this.admissions.get(nodeId) ?? 0) + 1);
        if (!request.deliveryId || !request.deliveryIntent ||
          !request.relationKey || !request.completionId) {
          throw new Error("test ledger requires the canonical delivery identity");
        }
        let stored = this.rows.get(request.deliveryId);
        if (!stored) {
          stored = {
            request: { ...request },
            row: makeDeliveryRow(request, nodeId, this.clock.now),
          };
          this.rows.set(request.deliveryId, stored);
        } else {
          stored.row.state = "claimed";
          stored.row.aggregate_state = "pending";
          stored.row.attempt_token = `route:${nodeId}`;
          stored.row.attempt_expires_at = new Date(
            this.clock.now + RETRY_HORIZON_MS,
          );
        }
        return admitted(stored.row);
      },
      beginDispatch: async (admission) => {
        if (admission.kind !== "admitted") return admission;
        const stored = this.rows.get(admission.deliveryId);
        if (!stored) throw new Error(`unknown delivery ${admission.deliveryId}`);
        stored.row = {
          ...stored.row,
          state: "dispatching",
          dispatching_at: new Date(this.clock.now),
        };
        return { ...admission, row: stored.row };
      },
      recordResult: async (admission, result) => {
        if (admission.kind !== "admitted") return;
        if ("autoResumed" in result || "queued" in result) {
          const stored = this.rows.get(admission.deliveryId);
          if (!stored) throw new Error(`unknown delivery ${admission.deliveryId}`);
          stored.row.state = "queued";
          stored.row.aggregate_state = "pending";
          stored.row.queued_at = new Date(this.clock.now);
        }
      },
      deferFailureToCoordinator: async (admission) => {
        if (admission.kind !== "admitted") return;
        admission.row.last_error = "NOT_OWNER";
      },
      recordNotificationPublished: async () => {},
      recordNotificationFailure: async () => {},
      recordReservationRetry: async () => "scheduled",
    };
  }

  markConsumed(deliveryId: string): void {
    const stored = this.rows.get(deliveryId);
    if (!stored) throw new Error(`unknown delivery ${deliveryId}`);
    stored.row.state = "consumed";
    stored.row.aggregate_state = "consumed";
    stored.row.consumed_at = new Date(this.clock.now);
    stored.row.target_receipt_id = `event:${deliveryId}`;
  }

  async recoverDue(
    deliver: (request: AddInterventionParams) => Promise<void>,
  ): Promise<void> {
    for (const [, stored] of [...this.rows]) {
      if (stored.row.aggregate_state === "consumed") continue;
      if ((stored.row.attempt_expires_at?.getTime() ?? Infinity) > this.clock.now) {
        continue;
      }
      // resolveTask currently throws before the route's try/catch, so the
      // NOT_OWNER row receives no deferFailureToCoordinator call. It remains claimed until
      // the ordinary stale-attempt recovery horizon makes it eligible again.
      stored.row.attempt_count += 1;
      stored.row.next_attempt_at = new Date(this.clock.now);
      await deliver({
        ...stored.request,
        deliveryAttemptToken: "recovery:owner-node",
        deliveryCreatedAt: stored.row.created_at.toISOString(),
        storedDeliveryPayload: stored.row.payload,
        storedDeliveryPayloadHash: stored.row.payload_hash,
      });
    }
  }

  snapshot(execution: ExecutionObservation, turnsBeforeHorizon: number): ExactOnceObservation {
    const rows = [...this.rows.values()].map(({ row }) => row);
    return {
      deliveryTotal: rows.length,
      consumedDeliveries: rows.filter(
        (row) => row.aggregate_state === "consumed",
      ).length,
      ...execution,
      retryHorizonAdditionalTurns: execution.executions - turnsBeforeHorizon,
    };
  }
}

function makeDeliveryRow(
  request: AddInterventionParams,
  nodeId: string,
  now: number,
): SessionDeliveryRow {
  return {
    delivery_id: request.deliveryId!,
    target_session_id: request.agentSessionId,
    source_session_id: null,
    relation_key: request.relationKey!,
    completion_id: request.completionId!,
    intent: request.deliveryIntent!,
    source: request.source ?? "user_message",
    producer_kind: null,
    producer_id: null,
    producer_terminal_revision: null,
    parent_delivery_id: null,
    caller_turn_id: null,
    payload_hash: `hash:${request.deliveryId}`,
    payload: {
      text: request.text,
      user: request.user,
      attachment_paths: request.attachmentPaths ?? null,
      context: request.context ?? null,
      caller_info: request.callerInfo ?? null,
      followup_key: request.followupKey ?? null,
      followup_attempt: request.followupAttempt ?? null,
      followup_task_ids: request.followupTaskIds ?? null,
    },
    state: "claimed",
    aggregate_state: "pending",
    created_at: new Date(now),
    updated_at: new Date(now),
    claimed_at: new Date(now),
    dispatching_at: null,
    attempt_token: `route:${nodeId}`,
    attempt_expires_at: new Date(now + RETRY_HORIZON_MS),
    attempt_count: 0,
    next_attempt_at: new Date(now),
    last_error: null,
    queued_at: null,
    delivered_at: null,
    consumed_at: null,
    superseded_at: null,
    superseded_terminal_revision: null,
    target_receipt_id: null,
    target_receipt_at: null,
    consumed_reason: null,
    dead_letter_reason: null,
    dead_lettered_at: null,
  };
}

function admitted(row: SessionDeliveryRow): DeliveryLedgerAdmission {
  return { kind: "admitted", deliveryId: row.delivery_id, row };
}

function terminalTask(): Task {
  return {
    agentSessionId: TARGET_SESSION_ID,
    prompt: "probe",
    status: "completed",
    createdAt: new Date("2026-08-24T13:00:00.000Z"),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
  };
}

function forbiddenRunningTransition(): Pick<
  RunningInterventionTransition,
  "deliver" | "queueOnly"
> {
  return {
    deliver: vi.fn(async () => {
      throw new Error("terminal test target must not use live delivery");
    }),
    queueOnly: vi.fn(async () => {
      throw new Error("terminal test target must not use queue-only delivery");
    }),
  } as unknown as Pick<RunningInterventionTransition, "deliver" | "queueOnly">;
}

function makeOwnerNode(
  ledger: SharedDeliveryLedger,
  gate = ledger.gate("owner-node"),
) {
  const task = terminalTask();
  const execution: ExecutionObservation = {
    userMessages: 0,
    targetInputs: 0,
    executions: 0,
    assistantMessages: 0,
    results: 0,
  };
  const pendingDeliveryIds: string[] = [];
  // The durable input dedupe key keeps one logical delivery to one stored
  // user_message, so count the distinct delivery identities that reach resume.
  const userMessageDeliveryIds = new Set<string>();
  const autoResumeTransition = {
    resume: vi.fn(async (
      resumedTask: Task,
      message: { deliveryId?: string },
      onResume: (task: Task) => void,
      options?: { publishUserMessage?: boolean },
    ): Promise<AddInterventionResult> => {
      if (!message.deliveryId) throw new Error("owner received no delivery identity");
      if (options?.publishUserMessage !== false) {
        userMessageDeliveryIds.add(message.deliveryId);
        execution.userMessages = userMessageDeliveryIds.size;
      }
      pendingDeliveryIds.push(message.deliveryId);
      onResume(resumedTask);
      return { autoResumed: true };
    }),
  } as unknown as Pick<AutoResumeTransition, "resume">;
  const route = new TaskInterventionRoute({
    getTask: () => task,
    loadEvictedTask: async () => task,
    rememberTask: () => {},
    runningInterventionTransition: forbiddenRunningTransition(),
    autoResumeTransition,
    deliveryLedgerGate: gate,
  });
  const onResume = () => {
    const deliveryId = pendingDeliveryIds.shift();
    if (!deliveryId) throw new Error("execution started without an admitted input");
    execution.targetInputs += 1;
    execution.executions += 1;
    execution.assistantMessages += 1;
    execution.results += 1;
    ledger.markConsumed(deliveryId);
    task.status = "completed";
  };
  return { route, execution, onResume };
}

function makeNonOwnerRoute(ledger: SharedDeliveryLedger): TaskInterventionRoute {
  return new TaskInterventionRoute({
    getTask: () => undefined,
    loadEvictedTask: async (sessionId) => {
      throw new TaskOwnedByAnotherNodeError(
        sessionId,
        "owner-node",
        "local-node",
      );
    },
    rememberTask: () => {},
    runningInterventionTransition: forbiddenRunningTransition(),
    autoResumeTransition: {
      resume: vi.fn(async () => {
        throw new Error("non-owner must not auto-resume the target");
      }),
    } as unknown as Pick<AutoResumeTransition, "resume">,
    deliveryLedgerGate: ledger.gate("local-node"),
  });
}

function relayFetch(owner: ReturnType<typeof makeOwnerNode>): typeof fetch {
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const result = await owner.route.addIntervention({
      agentSessionId: TARGET_SESSION_ID,
      text: String(body.text),
      user: String(body.user),
      ...(isString(body.delivery_id) ? { deliveryId: body.delivery_id } : {}),
      ...(isString(body.delivery_intent)
        ? { deliveryIntent: body.delivery_intent as AddInterventionParams["deliveryIntent"] }
        : {}),
      ...(isString(body.source) ? { source: body.source } : {}),
      ...(isString(body.completion_id) ? { completionId: body.completion_id } : {}),
      ...(isString(body.relation_key) ? { relationKey: body.relation_key } : {}),
      ...(isString(body.created_at) ? { deliveryCreatedAt: body.created_at } : {}),
      ...(body.caller_info && typeof body.caller_info === "object"
        ? { callerInfo: body.caller_info as AddInterventionParams["callerInfo"] }
        : {}),
    }, owner.onResume);
    return new Response(JSON.stringify(buildInterveneAck({
      requestId: "relay-request",
      agentSessionId: TARGET_SESSION_ID,
      result,
    })), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

function silentLogger(): SendMessageToSessionDeps["logger"] {
  return { warn: () => {} } as unknown as SendMessageToSessionDeps["logger"];
}

function isString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function exactOnceDifferences(observation: ExactOnceObservation): string[] {
  const expected: ExactOnceObservation = {
    deliveryTotal: 1,
    consumedDeliveries: 1,
    userMessages: 1,
    targetInputs: 1,
    executions: 1,
    assistantMessages: 1,
    results: 1,
    retryHorizonAdditionalTurns: 0,
  };
  return Object.entries(expected).flatMap(([key, value]) =>
    observation[key as keyof ExactOnceObservation] === value
      ? []
      : [`${key}: expected ${value}, got ${observation[key as keyof ExactOnceObservation]}`]
  );
}

describe("sendMessageToSession cross-node exact-once", () => {
  it("acknowledges a maintenance claim before the remote route and runs it once", async () => {
    const clock = new FakeClock();
    const ledger = new SharedDeliveryLedger(clock);
    const repository = {
      get: vi.fn(async (id: string) => ledger.rows.get(id)?.row ?? null),
      claimAttemptForTarget: vi.fn(),
      beginDispatch: vi.fn(async (id: string) => {
        const stored = ledger.rows.get(id)!;
        stored.row.state = "dispatching";
        return stored.row;
      }),
      markQueued: vi.fn(async (id: string) => {
        const stored = ledger.rows.get(id)!;
        stored.row.state = "queued";
        return stored.row;
      }),
    };
    const gate = new TaskDeliveryLedgerGate(true, repository as never);
    const owner = makeOwnerNode(ledger, gate);
    const relay = relayFetch(owner);
    let maintenanceRequest: AddInterventionParams | undefined;
    const result = await sendMessageToSession({
      taskManager: { addIntervention: async () => { throw new Error("unexpected local route"); } },
      nodeId: "local-node",
      ownerLookup: { getSessionOwnerNode: async () => ({ node_id: "owner-node" }) },
      onResume: () => {}, logger: silentLogger(),
      orch: { baseUrl: "http://orch.test", headers: {} },
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, string>;
        maintenanceRequest = {
          agentSessionId: TARGET_SESSION_ID, text: body.text!, user: body.user!,
          deliveryId: body.delivery_id!, deliveryIntent: "human_live_steer",
          relationKey: body.relation_key!, completionId: body.completion_id!,
          source: body.source!, deliveryAttemptToken: "maintenance:owner-node",
        };
        const claimed = makeDeliveryRow(maintenanceRequest, "owner-node", clock.now);
        claimed.attempt_token = "maintenance:owner-node";
        ledger.rows.set(claimed.delivery_id, { row: claimed, request: maintenanceRequest });
        return relay(url, init);
      },
    }, { targetSessionId: TARGET_SESSION_ID, message: "single logical message" });

    expect(result).toMatchObject({
      ok: true,
      detail: { relayed: true, delivered: true, outcome: "delivered", reason: "delivery_claimed" },
    });
    expect(owner.execution.executions).toBe(0);
    expect(maintenanceRequest).toBeDefined();
    await owner.route.addIntervention(maintenanceRequest!, owner.onResume);
    expect(owner.execution.executions).toBe(1);
    expect(ledger.rows.size).toBe(1);
    expect(repository.claimAttemptForTarget).not.toHaveBeenCalled();
  });

  it("one cross-node send owns one delivery and one turn after the retry horizon", async () => {
    const clock = new FakeClock();
    const ledger = new SharedDeliveryLedger(clock);
    const owner = makeOwnerNode(ledger);
    const nonOwnerRoute = makeNonOwnerRoute(ledger);

    const result = await sendMessageToSession({
      taskManager: {
        addIntervention: (params, onResume) =>
          nonOwnerRoute.addIntervention(params, onResume),
      },
      nodeId: "local-node",
      ownerLookup: {
        getSessionOwnerNode: async () => ({ node_id: "owner-node" }),
      },
      onResume: () => {
        throw new Error("non-owner resumed the target");
      },
      logger: silentLogger(),
      orch: { baseUrl: "http://orch.test", headers: {} },
      fetchImpl: relayFetch(owner),
    }, {
      targetSessionId: TARGET_SESSION_ID,
      message: "single logical message",
    });

    expect(result).toMatchObject({
      ok: true,
      detail: { relayed: true, outcome: "auto_resumed", delivered: true },
    });
    const turnsBeforeHorizon = owner.execution.executions;
    clock.advanceBy(RETRY_HORIZON_MS - 1);
    await ledger.recoverDue(async (request) => {
      await owner.route.addIntervention(request, owner.onResume);
    });
    expect(owner.execution.executions).toBe(turnsBeforeHorizon);

    clock.advanceBy(1);
    await ledger.recoverDue(async (request) => {
      await owner.route.addIntervention(request, owner.onResume);
    });
    const observation = ledger.snapshot(owner.execution, turnsBeforeHorizon);

    expect(
      exactOnceDifferences(observation),
      JSON.stringify({
        observation,
        localAdmissions: ledger.admissions.get("local-node") ?? 0,
        ownerAdmissions: ledger.admissions.get("owner-node") ?? 0,
      }),
    ).toEqual([]);
    expect(ledger.admissions.get("local-node") ?? 0).toBe(0);
    expect(ledger.admissions.get("owner-node") ?? 0).toBe(1);
  });

  it("keeps the same-node path at one local admission and one turn", async () => {
    const clock = new FakeClock();
    const ledger = new SharedDeliveryLedger(clock);
    const owner = makeOwnerNode(ledger);
    const result = await sendMessageToSession({
      taskManager: {
        addIntervention: (params, onResume) =>
          owner.route.addIntervention(params, onResume),
      },
      nodeId: "owner-node",
      ownerLookup: {
        getSessionOwnerNode: async () => ({ node_id: "owner-node" }),
      },
      onResume: owner.onResume,
      logger: silentLogger(),
      orch: { baseUrl: "http://orch.test", headers: {} },
      fetchImpl: async () => {
        throw new Error("same-node send must not relay");
      },
    }, {
      targetSessionId: TARGET_SESSION_ID,
      message: "same-node logical message",
    });

    expect(result).toMatchObject({ ok: true, detail: { autoResumed: true } });
    const turnsBeforeHorizon = owner.execution.executions;
    clock.advanceBy(RETRY_HORIZON_MS);
    await ledger.recoverDue(async (request) => {
      await owner.route.addIntervention(request, owner.onResume);
    });
    expect(exactOnceDifferences(
      ledger.snapshot(owner.execution, turnsBeforeHorizon),
    )).toEqual([]);
    expect(ledger.admissions.get("owner-node") ?? 0).toBe(1);
  });

  it("reroutes an owner handoff with one identity and no non-owner admission", async () => {
    const clock = new FakeClock();
    const ledger = new SharedDeliveryLedger(clock);
    const owner = makeOwnerNode(ledger);
    const nonOwnerRoute = makeNonOwnerRoute(ledger);
    const ownerSequence = ["local-node", "owner-node"];
    const getSessionOwnerNode = vi.fn(async () => ({
      node_id: ownerSequence.shift() ?? "owner-node",
    }));

    const result = await sendMessageToSession({
      taskManager: {
        // The owner was local at preflight, then moved before the route
        // resolved the task. The former owner must not admit the delivery.
        addIntervention: (params, onResume) =>
          nonOwnerRoute.addIntervention(params, onResume),
      },
      nodeId: "local-node",
      ownerLookup: { getSessionOwnerNode },
      onResume: () => {
        throw new Error("former owner resumed the target");
      },
      logger: silentLogger(),
      orch: { baseUrl: "http://orch.test", headers: {} },
      fetchImpl: relayFetch(owner),
    }, {
      targetSessionId: TARGET_SESSION_ID,
      message: "handoff logical message",
    });

    expect(result).toMatchObject({
      ok: true,
      detail: { relayed: true, outcome: "auto_resumed", delivered: true },
    });
    expect(getSessionOwnerNode).toHaveBeenCalledTimes(2);
    expect(ledger.rows.size).toBe(1);
    expect(ledger.admissions.get("local-node") ?? 0).toBe(0);
    expect(ledger.admissions.get("owner-node") ?? 0).toBe(1);
    expect(owner.execution).toMatchObject({
      targetInputs: 1,
      executions: 1,
      assistantMessages: 1,
      results: 1,
    });
  });

  it("keeps a refused send on disk and delivers it once after restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-message-outbox-"));
    const listener = createServer();
    await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP address");
    await new Promise<void>(resolve => listener.close(() => resolve()));

    const outbox = await EventOutbox.open(directory);
    const ledger = new SharedDeliveryLedger(new FakeClock());
    const owner = makeOwnerNode(ledger);
    const pump = new EventOutboxPump(outbox, error => { throw error; });
    const recovered = createServer(async (request, response) => {
      try {
        let body = "";
        for await (const chunk of request) body += String(chunk);
        const batch = JSON.parse(body) as EventOutboxBatch;
        const events = [];
        for (const record of batch.events) {
          const { delivery_id: id, text } = record.payload as { delivery_id: string; text: string };
          if (!ledger.rows.has(id)) {
            await owner.route.addIntervention({
              agentSessionId: record.session_id,
              user: "agent",
              text,
              source: "user_message",
              deliveryId: id,
              deliveryIntent: "human_live_steer",
              completionId: `message:${id}`,
              relationKey: `user_message:${record.session_id}:${id}`,
            }, owner.onResume);
          }
          events.push({ source_seq: record.source_seq, message_registration: "registered" });
        }
        response.end(JSON.stringify({
          type: "event_append_ack", stream_id: batch.stream_id,
          acked_through: events.at(-1)!.source_seq, events,
        }));
      } catch (error) {
        response.statusCode = 500;
        response.end(String(error));
      }
    });
    try {
      const result = await sendMessageToSession({
        taskManager: { addIntervention: vi.fn() },
        nodeId: "local-node",
        ownerLookup: { getSessionOwnerNode: async () => { throw new Error("orchestrator unavailable"); } },
        onResume: () => {},
        logger: silentLogger(),
        orch: { baseUrl: `http://127.0.0.1:${address.port}`, headers: {} },
        outbox,
      }, {
        targetSessionId: TARGET_SESSION_ID,
        message: "saved during restart",
        callerInfo: { source: "agent", caller_session_id: "sender" },
      });

      expect(result).toMatchObject({ ok: true, detail: { waiting_for_server: true, delivery_id: expect.any(String) } });
      if (!result.ok || !("waiting_for_server" in result.detail)) throw new Error("Expected durable acceptance");
      const id = result.detail.delivery_id;
      await expect((await EventOutbox.open(directory)).readBatch()).resolves.toMatchObject({
        events: [{ payload: { delivery_id: id, text: "saved during restart" } }],
      });

      await new Promise<void>(resolve => recovered.listen(address.port, "127.0.0.1", resolve));
      await pump.connect(async batch => {
        const response = await fetch(`http://127.0.0.1:${address.port}`, {
          method: "POST",
          body: JSON.stringify(batch),
        });
        const ack: unknown = await response.json();
        if (!pump.isAck(ack)) throw new Error("Expected registration acknowledgement");
        await pump.handleAck(ack);
      });
      await vi.waitFor(() => expect(outbox.ackedSeq).toBe(1));
      expect([...ledger.rows.keys()]).toEqual([id]);
      expect(owner.execution.executions).toBe(1);
    } finally {
      pump.disconnect();
      recovered.closeAllConnections();
      await new Promise<void>(resolve => recovered.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["ECONNRESET", "ETIMEDOUT"])("retries an ambiguous relay failure once with the same body (%s)", async (code) => {
    const append = vi.fn();
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
    });
    const result = await sendMessageToSession({
      taskManager: { addIntervention: vi.fn() },
      nodeId: "local-node",
      ownerLookup: { getSessionOwnerNode: async () => ({ node_id: "owner-node" }) },
      onResume: () => {},
      logger: silentLogger(),
      orch: { baseUrl: "http://orch.test", headers: {} },
      fetchImpl,
      outbox: { append },
    }, {
      targetSessionId: TARGET_SESSION_ID,
      message: "possibly received",
    });

    expect(result.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0]![1]?.body).toEqual(expect.any(String));
    expect(fetchImpl.mock.calls[1]![1]?.body).toBe(fetchImpl.mock.calls[0]![1]?.body);
    expect(append).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: "missing",
      lookupNodeId: null,
      failureMessage: `Task not found: ${TARGET_SESSION_ID}`,
      loadEvictedTask: async () => null,
      expectedHint: { hint: expect.stringContaining("list_persistent_sessions") },
    },
    {
      kind: "hydration",
      lookupNodeId: "local-node",
      failureMessage: `Task hydration failed: ${TARGET_SESSION_ID}`,
      loadEvictedTask: async () => {
        throw new Error(`Task hydration failed: ${TARGET_SESSION_ID}`);
      },
      expectedHint: {},
    },
  ])("keeps $kind failures explicit without a local delivery row", async ({
    lookupNodeId,
    failureMessage,
    loadEvictedTask,
    expectedHint,
  }) => {
    const clock = new FakeClock();
    const ledger = new SharedDeliveryLedger(clock);
    const route = new TaskInterventionRoute({
      getTask: () => undefined,
      loadEvictedTask,
      rememberTask: () => {},
      runningInterventionTransition: forbiddenRunningTransition(),
      autoResumeTransition: {
        resume: vi.fn(async () => {
          throw new Error("resolution failure must not resume");
        }),
      } as unknown as Pick<AutoResumeTransition, "resume">,
      deliveryLedgerGate: ledger.gate("local-node"),
    });
    const result = await sendMessageToSession({
      taskManager: {
        addIntervention: (params, onResume) =>
          route.addIntervention(params, onResume),
      },
      nodeId: "local-node",
      ownerLookup: {
        getSessionOwnerNode: async () => lookupNodeId === null
          ? null
          : { node_id: lookupNodeId },
      },
      onResume: () => {},
      logger: silentLogger(),
    }, {
      targetSessionId: TARGET_SESSION_ID,
      message: "failure contract",
    });

    expect(result).toEqual({
      ok: false,
      error: failureMessage,
      fallback_error: "orch relay is reserved for a confirmed remote owner",
      ...expectedHint,
    });
    expect(ledger.rows.size).toBe(0);
    expect(ledger.admissions.get("local-node") ?? 0).toBe(0);
  });

  it("relays through orch once when the owner lookup fails, with no local admission", async () => {
    const clock = new FakeClock();
    const ledger = new SharedDeliveryLedger(clock);
    const owner = makeOwnerNode(ledger);
    const addIntervention = vi.fn(async () => ({ delivered: true as const }));
    const relay = relayFetch(owner);
    const fetchImpl = vi.fn(relay);
    const result = await sendMessageToSession({
      taskManager: { addIntervention },
      nodeId: "local-node",
      ownerLookup: {
        getSessionOwnerNode: async () => {
          throw new Error("session owner store unavailable");
        },
      },
      onResume: () => {},
      logger: silentLogger(),
      orch: { baseUrl: "http://orch.test", headers: {} },
      fetchImpl,
    }, {
      targetSessionId: TARGET_SESSION_ID,
      message: "owner lookup failure relay",
    });

    expect(result).toMatchObject({
      ok: true,
      detail: { relayed: true, delivered: true },
    });
    expect(addIntervention).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(ledger.rows.size).toBe(1);
    expect(ledger.admissions.get("local-node") ?? 0).toBe(0);
    expect(ledger.admissions.get("owner-node") ?? 0).toBe(1);
  });

  it("keeps the owner lookup failure in the result when no orch relay is configured", async () => {
    const addIntervention = vi.fn(async () => ({ delivered: true as const }));
    const result = await sendMessageToSession({
      taskManager: { addIntervention },
      nodeId: "local-node",
      ownerLookup: {
        getSessionOwnerNode: async () => {
          throw new Error("session owner store unavailable");
        },
      },
      onResume: () => {},
      logger: silentLogger(),
    }, {
      targetSessionId: TARGET_SESSION_ID,
      message: "owner lookup failure without orch",
    });

    expect(result).toEqual({
      ok: false,
      error: "session owner store unavailable",
      fallback_error:
        "target owner lookup failed: session owner store unavailable; orch fallback unavailable",
    });
    expect(addIntervention).not.toHaveBeenCalled();
  });

  it("oracle rejects each independently weakened exact-once dimension", () => {
    const valid: ExactOnceObservation = {
      deliveryTotal: 1,
      consumedDeliveries: 1,
      userMessages: 1,
      targetInputs: 1,
      executions: 1,
      assistantMessages: 1,
      results: 1,
      retryHorizonAdditionalTurns: 0,
    };
    expect(exactOnceDifferences(valid)).toEqual([]);
    for (const key of [
      "deliveryTotal",
      "consumedDeliveries",
      "userMessages",
      "targetInputs",
      "executions",
      "assistantMessages",
      "results",
    ] as const) {
      expect(exactOnceDifferences({ ...valid, [key]: 2 }), key).not.toEqual([]);
    }
    expect(exactOnceDifferences({
      ...valid,
      retryHorizonAdditionalTurns: 1,
    })).not.toEqual([]);
  });
});
