import { describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../soul-server-ts/src/db/session_db.js";
import type {
  RegisterSessionDeliveryParams,
  SessionDeliveryRow,
} from "@soulstream/wire-schema/session-delivery";
import type {
  EngineExecuteParams,
  EnginePort,
  SSEEventPayload,
} from "../../soul-server-ts/src/engine/protocol.js";
import { QueuedDeliveryTranscriptRecovery } from
  "../../soul-server-ts/src/task/queued_delivery_transcript_recovery.js";
import { AutoResumeTransition } from
  "../../soul-server-ts/src/task/task_auto_resume_transition.js";
import { TaskDeliveryLedgerGate } from
  "../../soul-server-ts/src/task/task_delivery_ledger_gate.js";
import { buildCanonicalDeliveryPayload, buildDeliveryInputUuid } from "@soulstream/wire-schema/delivery";
import { redeliverStoredDeliveryContent } from
  "../../soul-server-ts/src/task/delivery_row_intervention.js";
import { hydrateEvictedTaskFromSessionRow } from
  "../../soul-server-ts/src/task/task_evicted_hydration.js";
import { TaskExecutor } from "../../soul-server-ts/src/task/task_executor.js";
import { TaskInterventionRoute } from
  "../../soul-server-ts/src/task/task_intervention_route.js";
import type { Task } from "../../soul-server-ts/src/task/task_models.js";
import { RunningInterventionTransition } from
  "../../soul-server-ts/src/task/task_running_intervention_transition.js";
import { CommandDispatcher } from
  "../../soul-server-ts/src/upstream/dispatcher.js";
import type { SessionBroadcaster } from
  "../../soul-server-ts/src/upstream/session_broadcaster.js";
import { makeEventPersistenceTestDouble } from
  "../../soul-server-ts/tests/task/event_persistence_test_double.js";
import {
  loadContractFixtures,
  type NodeRegistrationPayload,
} from "../src/index.js";
import {
  DELIVERY_MAX_AGE_MS,
  DELIVERY_MAX_ATTEMPTS,
} from "../src/control_plane/repositories/session_delivery_retry_policy.js";
import { createSessionCacheSeedSink } from
  "../src/node/session_cache_seed_sink.js";
import { createHarnessCore } from "./session-action-command-test-helpers.js";
import {
  completedSessionRow,
  interventionBody,
  interventionCommand,
  LIVE_COMPLETED_DELIVERY_IDS,
  LIVE_COMPLETED_NODE_ID as NODE_ID,
  LIVE_COMPLETED_SESSION_ID as SESSION_ID,
  makeDeliveryRow,
} from "./completed-delivery-reconnect-fixture.js";

const DELIVERY_ID = LIVE_COMPLETED_DELIVERY_IDS[1];
const WORKER_ID = "restart-transcript:fake-node:new-connection";
const ATTEMPT_TOKEN = "node-ready:fake-node:new-connection";
const logger = {
  child: () => logger,
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
} as never;

type SessionCacheSeedInputWithNodeReady =
  Parameters<typeof createSessionCacheSeedSink>[0] & {
    onNodeReady?: (
      nodeId: string,
      connectionId?: string,
    ) => Promise<void> | void;
  };

const createSessionCacheSeedSinkWithNodeReady = createSessionCacheSeedSink as (
  input: SessionCacheSeedInputWithNodeReady,
) => ReturnType<typeof createSessionCacheSeedSink>;

describe("terminal queued delivery across node restart", () => {
  it.each([
    { source: "user_message", intent: "human_live_steer" },
    { source: "coordinator_request", intent: "durable_next_turn" },
  ] as const)("redelivers $source content when its transcript identity is absent", async ({ source, intent }) => {
    const ledger = new RestartDeliveryLedger(source, intent);
    const persistedEventTypes: string[] = [];
    const persistence = makeEventPersistenceTestDouble(async (_sessionId, event) => {
      persistedEventTypes.push(event.type);
    });
    const broadcaster = {
      emitEventEnvelope: vi.fn(async () => undefined),
      emitSessionUpdated: vi.fn(async () => undefined),
    } as unknown as SessionBroadcaster;
    const agent: AgentProfile = {
      id: "agent-s",
      name: "새마음",
      backend: "codex",
      workspace_dir: "/workspace/terminal-queued-restart",
    };
    const agentRegistry = {
      get: vi.fn(() => agent),
      list: vi.fn(() => [agent]),
    };
    const tasks = new Map<string, Task>();
    const modelInputs: EngineExecuteParams[] = [];
    const engine: EnginePort = {
      backendId: "codex",
      workspaceDir: agent.workspace_dir,
      async *execute(params): AsyncIterable<SSEEventPayload> {
        modelInputs.push(params);
        yield {
          type: "assistant_message",
          content: "seq5046 recovered after restart",
          timestamp: 1,
        };
        yield {
          type: "complete",
          result: "seq5046 recovery completed",
        };
      },
      async interrupt() { return true; },
      async close() {},
    };
    const db = {
      getSession: vi.fn(async () => null),
      updateSession: vi.fn(async () => undefined),
      setClaudeSessionId: vi.fn(async () => undefined),
    } as unknown as SessionDB;
    const gate = new TaskDeliveryLedgerGate(true, ledger as never);
    const executor = new TaskExecutor({
      engineFactory: () => engine,
      db,
      persistence: persistence.persistence,
      broadcaster,
      logger,
      contextBuilder: {
        build: async () => undefined,
        buildFollowupContext: async () => undefined,
        buildSystemPrompt: async () => undefined,
      } as never,
      completionNotifier: { notify: async () => undefined },
      deliveryConsumptionRecorder: gate,
    });
    const autoResume = new AutoResumeTransition({
      logger,
      persistence: persistence.persistence,
      agentRegistry: agentRegistry as never,
    });
    const running = new RunningInterventionTransition({
      broadcaster,
      logger,
      persistence: persistence.persistence,
      liveRetryDelayMs: 0,
      sleep: async () => undefined,
    });
    const queueOnly = vi.spyOn(running, "queueOnly");
    const autoResumeCall = vi.spyOn(autoResume, "resume");
    const route = new TaskInterventionRoute({
      getTask: (sessionId) => tasks.get(sessionId),
      loadEvictedTask: async (sessionId) => {
        if (sessionId !== SESSION_ID) return null;
        return hydrateEvictedTaskFromSessionRow(
          completedSessionRow("completed") as never,
          logger,
        );
      },
      rememberTask: (task) => tasks.set(task.agentSessionId, task),
      runningInterventionTransition: running,
      autoResumeTransition: autoResume,
      deliveryLedgerGate: gate,
    });
    const taskManager = {
      addIntervention: route.addIntervention.bind(route),
      getTask: (sessionId: string) => tasks.get(sessionId),
      listTasks: () => [...tasks.values()],
    };

    const { registry, transports, router, bridge } = createHarnessCore({
      findSessionOwnerNodeId: async (sessionId) =>
        sessionId === SESSION_ID ? NODE_ID : null,
    });
    let activeConnectionId: string | undefined;
    const dispatcher = new CommandDispatcher({
      send: async (frame) => {
        if (!activeConnectionId) throw new Error("new node connection is missing");
        registry.receiveNodeMessage(
          { nodeId: NODE_ID, connectionId: activeConnectionId },
          frame as Record<string, unknown>,
        );
      },
      logger,
      nodeId: NODE_ID,
      agentRegistry: agentRegistry as never,
      taskManager: taskManager as never,
      taskExecutor: executor,
    });
    const transcriptInspect = vi.fn(async () => ({
      kind: "absent" as const,
      inputUuid: buildDeliveryInputUuid(DELIVERY_ID),
    }));
    const queuedRecovery = new QueuedDeliveryTranscriptRecovery({
      deliveryRepository: ledger as never,
      recoveryRepository: ledger as never,
      transcriptReceipt: { inspect: transcriptInspect },
      redeliverContent: (row: SessionDeliveryRow) =>
        redeliverStoredDeliveryContent(
          row,
          taskManager,
          (resumedTask, activation) =>
            executor.startNewExecution(resumedTask, agent, activation),
        ),
      logger,
    }, WORKER_ID);
    let nodeReadyWork: Promise<void> | undefined;
    const sessionCacheSeed = createSessionCacheSeedSinkWithNodeReady({
      registry,
      repository: {
        listSessionSnapshots: async () => {
          const session = {
            ...completedSessionRow("completed"),
            agent_session_id: SESSION_ID,
            agentSessionId: SESSION_ID,
            nodeId: NODE_ID,
          };
          return {
            sessions: [session],
            sessionList: [session],
            total: 1,
            cursor: null,
            nextCursor: null,
            hasMore: false,
          };
        },
      },
      logError: (error, message) => {
        throw new Error(`${message}: ${String(error)}`);
      },
      onNodeReady: (nodeId, connectionId) => {
        nodeReadyWork = (async () => {
          expect({ nodeId, connectionId }).toEqual({
            nodeId: NODE_ID,
            connectionId: activeConnectionId,
          });
          await queuedRecovery.recoverAfterNodeRestart(nodeId);
          const claimed = await ledger.claimPendingImmediateIntentsForNode(
            nodeId,
            ATTEMPT_TOKEN,
          );
          for (const row of claimed) {
            const routed = await router.routeExistingSessionPendingCommand({
              ...interventionCommand(row.delivery_id),
              delivery_attempt_token: ATTEMPT_TOKEN,
            } as never);
            await bridge.sendPendingCommand(routed);
          }
        })();
        return nodeReadyWork;
      },
    });

    const registration = loadContractFixtures().fakeNodeReconnect.registration as
      NodeRegistrationPayload;
    const oldNode = registry.registerNode({ ...registration, node_id: NODE_ID });
    const oldDispatches: string[] = [];
    transports.attach({
      nodeId: NODE_ID,
      connectionId: oldNode.node.connectionId,
      transport: {
        send: async (data) => {
          oldDispatches.push(data);
        },
      },
    });

    const newNode = registry.registerNode({ ...registration, node_id: NODE_ID });
    activeConnectionId = newNode.node.connectionId;
    const newDispatches: string[] = [];
    transports.attach({
      nodeId: NODE_ID,
      connectionId: activeConnectionId,
      transport: {
        send: async (data) => {
          newDispatches.push(data);
          await dispatcher.dispatch(JSON.parse(data));
        },
      },
    });
    sessionCacheSeed(newNode.events);
    await Promise.resolve();
    await nodeReadyWork;
    await tasks.get(SESSION_ID)?.executionPromise;

    const task = tasks.get(SESSION_ID);
    const row = await ledger.get(DELIVERY_ID);

    expect(oldNode.node.connectionId).not.toBe(activeConnectionId);
    expect(oldDispatches).toHaveLength(0);
    expect(newDispatches).toHaveLength(0);
    expect(transcriptInspect).toHaveBeenCalledOnce();
    expect(ledger.retryDeliveryAttempt).toHaveBeenCalledWith(
      DELIVERY_ID,
      WORKER_ID,
      "queued_transcript_redelivery_expired",
      0,
    );
    expect(ledger.claimAttemptForTarget).toHaveBeenCalledWith(
      DELIVERY_ID,
      SESSION_ID,
      expect.stringMatching(/^route:/),
    );
    expect(ledger.claimPendingImmediateIntentsForNode).toHaveBeenCalledOnce();
    expect(ledger.claimPendingImmediateIntentsForNode).toHaveBeenCalledWith(
      NODE_ID,
      ATTEMPT_TOKEN,
    );
    expect(ledger.trace).toEqual([
      "queued",
      "transcript_claimed",
      "pending",
      "redelivery_claimed",
      "dispatching",
      "queued_after_route",
      "consumed",
    ]);
    expect(queueOnly).not.toHaveBeenCalled();
    expect(autoResumeCall).toHaveBeenCalledOnce();
    expect(persistence.recordExecutionRegistrationAndWaitForApplication)
      .toHaveBeenCalledOnce();
    expect(persistence.recordExecutionRegistrationAndWaitForApplication)
      .toHaveBeenCalledWith(
        SESSION_ID,
        expect.objectContaining({
          registrationId: expect.stringMatching(/\S/),
          executionCommandId: expect.stringMatching(/\S/),
        }),
      );
    expect(modelInputs).toHaveLength(1);
    expect(modelInputs[0]?.prompt).toContain(interventionBody(DELIVERY_ID).text);
    if (source === "coordinator_request") {
      expect(modelInputs[0]?.prompt).toContain("<coordinator_request>");
      expect(modelInputs[0]?.prompt).toContain(JSON.stringify(DELIVERY_ID));
      expect(modelInputs[0]?.prompt).toContain('"card_id": "example-card"');
      expect(modelInputs[0]?.prompt).toContain('"sender": "request-sender"');
    }
    expect(persistedEventTypes.filter((type) => type === "assistant_message"))
      .toHaveLength(1);
    expect(persistedEventTypes.filter((type) => type === "complete")).toHaveLength(1);
    expect(ledger.consumeCount).toBe(1);
    expect(row).toMatchObject({
      state: "consumed",
      aggregate_state: "consumed",
      attempt_count: 1,
      target_receipt_id: expect.stringMatching(/^event:/),
    });
    expect(task).toMatchObject({ status: "completed" });
  });
});

class RestartDeliveryLedger {
  private row: SessionDeliveryRow;
  readonly trace = ["queued"];
  consumeCount = 0;

  readonly notifications = {
    stageWithQueuedDelivery: vi.fn(),
    get: vi.fn(),
    markPublished: vi.fn(),
    retry: vi.fn(),
  };

  constructor(source: string, intent: SessionDeliveryRow["intent"]) {
    const body = interventionBody(DELIVERY_ID);
    const recoverableCreatedAt = new Date(Date.now() - 1_000);
    const canonical = buildCanonicalDeliveryPayload({
      text: String(body.text),
      user: String(body.user),
      source,
      completionId: String(body.completion_id),
      relationKey: String(body.relation_key),
      context: source === "coordinator_request" ? [{
        key: source,
        content: { delivery_id: DELIVERY_ID, card_id: "example-card", sender: "request-sender" },
      }] : undefined,
    });
    this.row = {
      ...makeDeliveryRow({
        deliveryId: DELIVERY_ID,
        targetSessionId: SESSION_ID,
        relationKey: String(body.relation_key),
        completionId: String(body.completion_id),
        intent,
        source,
        payloadHash: canonical.payloadHash,
        payload: canonical.payload,
        createdAt: recoverableCreatedAt,
      }),
      state: "queued",
      aggregate_state: "pending",
      attempt_count: 0,
      claimed_at: new Date("2026-08-28T15:09:01.000Z"),
      dispatching_at: new Date("2026-08-28T15:09:02.000Z"),
      queued_at: new Date("2026-08-28T15:09:03.000Z"),
      last_error: "queued_transcript_input_absent",
    };
  }

  readonly get = vi.fn(async (deliveryId: string) =>
    deliveryId === DELIVERY_ID ? structuredClone(this.row) : null);

  readonly register = vi.fn(async (_params: RegisterSessionDeliveryParams) => ({
    row: structuredClone(this.row),
    inserted: false,
    conflict: false,
  }));

  readonly claimQueuedAfterNodeRestart = vi.fn(async (
    _nodeId: string,
    workerId: string,
  ) => {
    if (this.row.state !== "queued") return [];
    this.row.state = "claimed";
    this.row.attempt_token = workerId;
    this.row.attempt_expires_at = new Date(Date.now() + 60_000);
    this.trace.push("transcript_claimed");
    return [structuredClone(this.row)];
  });

  readonly retryDeliveryAttempt = vi.fn(async (
    deliveryId: string,
    attemptToken: string,
    error: string,
  ) => {
    if (deliveryId !== DELIVERY_ID || this.row.attempt_token !== attemptToken) return null;
    const now = Date.now();
    this.row.attempt_count += 1;
    const retryExhausted =
      this.row.attempt_count >= DELIVERY_MAX_ATTEMPTS
      || this.row.created_at.getTime() <= now - DELIVERY_MAX_AGE_MS;
    this.row.state = retryExhausted ? "uncertain" : "pending";
    this.row.aggregate_state = retryExhausted ? "dead_letter" : "pending";
    this.row.attempt_token = null;
    this.row.attempt_expires_at = null;
    this.row.last_error = error;
    if (retryExhausted) {
      this.row.dead_letter_reason = error;
      this.row.dead_lettered_at = new Date(now);
      this.trace.push("dead_letter");
    } else {
      this.row.next_attempt_at = new Date(now);
      this.trace.push("pending");
    }
    return structuredClone(this.row);
  });

  readonly claimPendingImmediateIntentsForNode = vi.fn(async (
    _nodeId: string,
    attemptToken: string,
  ) => {
    if (this.row.state !== "pending") return [];
    this.row.state = "claimed";
    this.row.attempt_token = attemptToken;
    this.row.attempt_expires_at = new Date(Date.now() + 30_000);
    this.row.claimed_at = new Date();
    this.row.attempt_count += 1;
    this.trace.push("node_ready_claimed");
    return [structuredClone(this.row)];
  });

  readonly claimAttemptForTarget = vi.fn(async (
    deliveryId: string,
    targetSessionId: string,
    attemptToken: string,
  ) => {
    if (
      deliveryId !== DELIVERY_ID
      || targetSessionId !== SESSION_ID
      || this.row.state !== "pending"
    ) return null;
    this.row.target_session_id = targetSessionId;
    this.row.state = "claimed";
    this.row.claimed_at = new Date();
    this.row.attempt_token = attemptToken;
    this.row.attempt_expires_at = new Date(Date.now() + 30_000);
    this.trace.push("redelivery_claimed");
    return structuredClone(this.row);
  });

  readonly beginDispatch = vi.fn(async (
    deliveryId: string,
    attemptToken?: string,
  ) => {
    if (
      deliveryId !== DELIVERY_ID
      || this.row.state !== "claimed"
      || this.row.attempt_token !== attemptToken
    ) return null;
    this.row.state = "dispatching";
    this.trace.push("dispatching");
    return structuredClone(this.row);
  });

  readonly markRunnerHandoff = vi.fn(async (deliveryIds: string[]) => {
    if (
      !deliveryIds.includes(DELIVERY_ID)
      || (this.row.state !== "dispatching" && this.row.state !== "queued")
    ) return 0;
    this.row.dispatching_at ??= new Date();
    return 1;
  });

  readonly markQueued = vi.fn(async (
    deliveryId: string,
    attemptToken?: string,
  ) => {
    if (
      deliveryId !== DELIVERY_ID
      || this.row.state !== "dispatching"
      || this.row.attempt_token !== attemptToken
    ) return null;
    this.row.state = "queued";
    this.row.aggregate_state = "pending";
    this.row.queued_at = new Date();
    this.row.attempt_token = null;
    this.row.attempt_expires_at = null;
    this.trace.push("queued_after_route");
    return structuredClone(this.row);
  });

  readonly markConsumed = vi.fn(async (deliveryId: string, receiptId: string) => {
    if (deliveryId !== DELIVERY_ID || this.row.state === "consumed") {
      return this.row.state === "consumed" ? structuredClone(this.row) : null;
    }
    if (this.row.state !== "queued" && this.row.state !== "delivered") return null;
    this.consumeCount += 1;
    this.row.state = "consumed";
    this.row.aggregate_state = "consumed";
    this.row.target_receipt_id = receiptId;
    this.row.target_receipt_at = new Date();
    this.row.consumed_at = new Date();
    this.row.consumed_reason = "foreground turn result";
    this.trace.push("consumed");
    return structuredClone(this.row);
  });

  readonly markDeliveredFromTranscript = vi.fn(async () => null);
  readonly deferQueuedTranscriptCheck = vi.fn(async () => null);
  readonly markDelivered = vi.fn(async () => null);
  readonly markUncertain = vi.fn(async (
    deliveryId: string,
    attemptToken?: string,
    error?: string,
  ) => {
    if (
      deliveryId !== DELIVERY_ID
      || this.row.state !== "queued"
      || this.row.attempt_token !== attemptToken
    ) return null;
    this.row.state = "uncertain";
    this.row.aggregate_state = "dead_letter";
    this.row.attempt_token = null;
    this.row.attempt_expires_at = null;
    this.row.last_error = error ?? "delivery result rejected";
    this.row.dead_letter_reason = this.row.last_error;
    this.row.dead_lettered_at = new Date();
    this.trace.push("uncertain");
    return structuredClone(this.row);
  });
  readonly markConsumedByRelation = vi.fn(async () => null);
  readonly recordRelationConsumed = vi.fn(async () => null);
  readonly markPendingSuperseded = vi.fn(async () => null);
}
