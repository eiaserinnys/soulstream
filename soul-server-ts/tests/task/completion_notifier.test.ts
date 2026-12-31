/**
 * TaskCompletionNotifier — 피위임 완료 회송 (단계 2 TDD).
 *
 * 분석 캐시 `agent-q/.local/artifacts/analysis/20260518-2125-ts-delegation-return.md` §5.
 *
 * 6개 unit:
 *   1. local 우선 — caller가 같은 노드에 있으면 taskManager.addIntervention만 호출
 *   2. orch fallback — local throw 시 orch /intervene HTTP POST (caller_info snake_case)
 *   3. callerSessionId 없음 — no-op
 *   4. 오류 완료 — `❌ 에이전트 세션 오류` 메시지 형식
 *   5. resultText 정본 — lastAssistantText 정합 (있음/없음/error 빈 본문)
 *   6. 양쪽 실패 격리 — local throw + orch throw → notify() resolve
 */
import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { AgentRegistry } from "../../src/agent_registry.js";
import type { OrchProxyConfig } from "../../src/mcp/runtime.js";
import { TaskCompletionNotifier } from "../../src/task/completion_notifier.js";
import type {
  AddInterventionParams,
  AddInterventionResult,
  StartExecutionCallback,
  TaskManager,
} from "../../src/task/task_manager.js";
import type { Task } from "../../src/task/task_models.js";
import { createInterventionCommandFamily } from
  "../../src/upstream/intervention_command_family.js";
import { TaskRuntimeCommands } from "../../src/upstream/task_runtime_commands.js";

const silentLogger = pino({ level: "silent" });

const NODE_ID = "node-test";

function makeChild(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "child-sess-1",
    prompt: "child prompt",
    status: "completed",
    profileId: "codex-default",
    callerSessionId: "parent-sess-1",
    createdAt: new Date(),
    lastEventId: 5,
    terminalEventId: 5,
    lastReadEventId: 0,
    lastAssistantText: "hello world from child",
    interventionQueue: [],
    ...overrides,
  };
}

function makeAgentRegistry(): AgentRegistry {
  const get = vi.fn((id: string) => {
    if (id === "codex-default") {
      return {
        id: "codex-default",
        name: "Codex Default",
        backend: "codex" as const,
        workspace_dir: "/tmp/codex",
      };
    }
    return undefined;
  });
  return { get, hasPortrait: () => true } as unknown as AgentRegistry;
}

interface TaskManagerStub {
  taskManager: TaskManager;
  addIntervention: ReturnType<typeof vi.fn>;
}

function makeTaskManagerStub(
  result: AddInterventionResult | Error = {
    delivered: false,
    queued: true,
    queuePosition: 1,
    consumeWhen: "next_turn",
    reason: "execution_admission_in_flight",
  },
): TaskManagerStub {
  const addIntervention = vi.fn(
    async (_p: AddInterventionParams, _r: StartExecutionCallback) => {
      if (result instanceof Error) throw result;
      return result;
    },
  );
  const taskManager = { addIntervention } as unknown as TaskManager;
  return { taskManager, addIntervention };
}

function makeOrch(): OrchProxyConfig {
  return {
    baseUrl: "https://orch.example.com",
    headers: { authorization: "Bearer test-token" },
  };
}

describe("TaskCompletionNotifier.notify", () => {
  it("withholds a legacy notice when the child’s terminal revision has a steering cap", async () => {
    const tm = makeTaskManagerStub();
    const isScopedCompletion = vi.fn(async () => true);
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger, undefined, undefined,
      undefined, false, undefined, undefined, isScopedCompletion,
    );
    await expect(notifier.notifyForDelete({ ...makeChild(), terminalEventId: 47 })).resolves.toBe(true);
    expect(isScopedCompletion).toHaveBeenCalledExactlyOnceWith("child-sess-1", 47);
    expect(tm.addIntervention).not.toHaveBeenCalled();
  });

  it.each([true, false])("checks profile use before local completion can resume (allowed: %s)", async allowed => {
    const tm = makeTaskManagerStub();
    const fetchImpl = vi.fn().mockResolvedValue(allowed ? new Response(null, { status: 204 }) :
      Response.json({ error: { code: "PROFILE_USE_DENIED", message: "Profile use denied: restricted" } }, { status: 403 }));
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger, makeOrch(), fetchImpl,
      {
        getSession: vi.fn(async (id: string) => id === "parent-sess-1"
          ? { agent_id: "restricted", status: "completed" } : {}),
        getSessionOwnerNode: vi.fn(), readEvents: vi.fn(async () => []),
      } as never,
    );
    await notifier.notify(makeChild());
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith("https://orch.example.com/api/agent-profiles/restricted/use",
      expect.objectContaining({ headers: expect.objectContaining({
        "x-soulstream-agent-session-id": "child-sess-1", "x-soulstream-node-id": NODE_ID,
      }) }));
    expect(tm.addIntervention).toHaveBeenCalledTimes(allowed ? 1 : 0);
  });

  it("terminalizes a denied durable completion without retrying or resuming the parent", async () => {
    const tm = makeTaskManagerStub();
    let row: Record<string, unknown> | undefined;
    const repository = {
      get: vi.fn(async () => row),
      register: vi.fn(async (params: Record<string, unknown>) => {
        row = {
          delivery_id: params.deliveryId, target_session_id: params.targetSessionId,
          source_session_id: params.sourceSessionId, relation_key: params.relationKey,
          completion_id: params.completionId, intent: params.intent, source: params.source,
          payload: params.payload, created_at: params.createdAt, state: "pending",
        };
        return { row, conflict: false };
      }),
      claimAttemptForTarget: vi.fn(async (_id: string, _target: string, token: string) =>
        ({ ...row, state: "claimed", attempt_token: token })),
      markUncertain: vi.fn(async () => { row = { ...row, state: "uncertain", aggregate_state: "dead_letter" }; }),
      retryDeliveryAttempt: vi.fn(),
    };
    const fetchImpl = vi.fn(async () => Response.json({
      error: { code: "PROFILE_USE_DENIED", message: "Profile use denied: restricted" },
    }, { status: 403 }));
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger, makeOrch(), fetchImpl,
      {
        getSession: vi.fn(async (id: string) => id === "parent-sess-1"
          ? { agent_id: "restricted", status: "completed" } : {}),
        getSessionOwnerNode: vi.fn(async () => ({ node_id: NODE_ID })),
        readEvents: vi.fn(async () => []),
      } as never,
      true, repository as never,
    );
    const child = makeChild();
    await notifier.notify(child);
    await notifier.notify(child);
    expect(repository.markUncertain).toHaveBeenCalledExactlyOnceWith(
      row?.delivery_id, expect.any(String), "Profile use denied: restricted",
    );
    expect(repository.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(tm.addIntervention).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each(["database unavailable", "HTTP 503", "network unavailable"])(
    "logs and withholds a legacy completion when profile verification fails (%s)",
    async failure => {
      const tm = makeTaskManagerStub();
      const warn = vi.fn();
      const logger = { warn, info: vi.fn(), error: vi.fn() } as never;
      const fetchImpl = vi.fn(async () => {
        if (failure === "network unavailable") throw new Error(failure);
        return new Response(null, { status: 503 });
      });
      const getSession = vi.fn(async () => {
        if (failure === "database unavailable") throw new Error(failure);
        return { agent_id: "restricted", status: "completed" };
      });
      const notifier = new TaskCompletionNotifier(
        NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), logger, makeOrch(), fetchImpl,
        { getSession, readEvents: vi.fn(async () => []) } as never,
      );

      await expect(notifier.notify(makeChild())).resolves.toBeUndefined();
      expect(tm.addIntervention).not.toHaveBeenCalled();
      expect(fetchImpl).toHaveBeenCalledTimes(failure === "database unavailable" ? 0 : 1);
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({
        childId: "child-sess-1", callerSessionId: "parent-sess-1", reason: expect.stringContaining(failure),
      }), expect.stringContaining("will not retry"));
    },
  );

  it("1. local 우선 — caller가 같은 노드에 있으면 addIntervention만 호출", async () => {
    const tm = makeTaskManagerStub();
    const registry = makeAgentRegistry();
    const fetchImpl = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const onResume = vi.fn();

    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      registry,
      onResume,
      silentLogger,
      makeOrch(),
      fetchImpl,
    );

    const child = makeChild({
      rateLimitStopInfo: {
        rateLimitType: "five_hour",
        resetsAt: "2026-09-26T03:12:00.000Z",
      },
    });
    await notifier.notify(child);

    // local addIntervention 1회
    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
    const [params, resumeCb] = tm.addIntervention.mock.calls[0]!;
    expect(params.agentSessionId).toBe("parent-sess-1");
    expect(params.user).toBe("agent");
    expect(params.text).toMatch(/^✅ 에이전트 세션 완료/);
    expect(params.text).toContain("child-sess-1");
    expect(params.text).toContain("hello world from child");
    expect(params).toMatchObject({
      rateLimitType: "five_hour",
      resetsAt: "2026-09-26T03:12:00.000Z",
    });
    // callerInfo 신원 박힘 검증
    expect(params.callerInfo?.source).toBe("agent");
    expect(params.callerInfo?.agent_node).toBe(NODE_ID);
    expect(params.callerInfo?.agent_id).toBe("codex-default");
    expect(params.callerInfo?.agent_name).toBe("Codex Default");
    // onResume이 콜백으로 전달됨
    expect(resumeCb).toBe(onResume);

    // orch fetch 호출 0건
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("gate OFF도 child caller를 읽고 legacy local-first delivery를 유지한다", async () => {
    const tm = makeTaskManagerStub();
    const getSession = vi.fn(async (id: string) => {
      if (id === "child-sess-1") throw new Error("child lookup failed");
      return { agent_id: "codex-default", status: "running" };
    });
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      vi.fn(),
      {
        getSession,
      } as never,
      false,
    );

    await notifier.notify(makeChild());

    expect(getSession).toHaveBeenCalledWith("child-sess-1");
    expect(getSession).toHaveBeenCalledWith("parent-sess-1");
    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
  });

  it("local unknown 판정은 성공이나 orch 재시도로 접지 않는다", async () => {
    const tm = makeTaskManagerStub({
      delivered: null,
      reason: "verdict_unknown",
      consumeWhen: null,
    });
    const fetchImpl = vi.fn();
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      fetchImpl,
    );

    await expect(notifier.notify(makeChild())).resolves.toBeUndefined();

    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("v2는 durable identity를 등록한 뒤 직접 지정된 target에 전달한다", async () => {
    const tm = makeTaskManagerStub();
    let stored: Record<string, unknown> | undefined;
    const calls: string[] = [];
    const repository = {
      register: vi.fn(async (params: Record<string, unknown>) => {
        calls.push("register");
        stored = {
          delivery_id: params.deliveryId,
          target_session_id: params.targetSessionId,
          source_session_id: params.sourceSessionId,
          relation_key: params.relationKey,
          completion_id: params.completionId,
          intent: params.intent,
          source: params.source,
          producer_kind: params.producerKind,
          producer_id: params.producerId,
          producer_terminal_revision: params.producerTerminalRevision,
          parent_delivery_id: null,
          caller_turn_id: null,
          payload_hash: params.payloadHash,
          payload: params.payload,
          state: "pending",
          attempt_count: 0,
          next_attempt_at: params.createdAt,
          last_error: null,
          attempt_token: null,
          attempt_expires_at: null,
          created_at: params.createdAt,
          updated_at: params.createdAt,
          claimed_at: null,
          dispatching_at: null,
          queued_at: null,
          delivered_at: null,
          consumed_at: null,
        };
        return { row: stored, inserted: true, conflict: false };
      }),
      get: vi.fn(async () => stored),
      claimAttemptForTarget: vi.fn(async (
        _deliveryId: string,
        targetSessionId: string,
        attemptToken: string,
      ) => {
        calls.push("claim-target");
        stored = {
          ...stored,
          target_session_id: targetSessionId,
          state: "claimed",
          attempt_token: attemptToken,
        };
        return stored;
      }),
      claimRecoverableCompletionDeliveries: vi.fn().mockResolvedValue([]),
      deferPending: vi.fn(),
      retryDeliveryAttempt: vi.fn(),
      expireStaleDeliveryAttempts: vi.fn().mockResolvedValue(0),
    };
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      vi.fn(),
      {
        getSession: vi.fn(async () => ({
          card_id: "card-1",
          caller_session_id: "caller-db-current",
        })),
        getSessionOwnerNode: vi.fn(async () => ({ node_id: NODE_ID })),
      } as never,
      true,
      repository as never,
    );

    await notifier.notify(makeChild({
      lastEventId: 57,
      terminalEventId: 42,
      callerSessionId: "caller-memory-old",
      callerInfo: {
        source: "agent",
        agent_id: "agent-s-opus",
      },
      rateLimitStopInfo: {
        rateLimitType: "seven_day",
        resetsAt: "2026-10-01T00:00:00.000Z",
      },
    }));
    const params = tm.addIntervention.mock.calls[0]![0] as AddInterventionParams;

    expect(params).toMatchObject({
      agentSessionId: "caller-db-current",
      deliveryIntent: "completion_notification",
      source: "completion_notifier",
      rateLimitType: "seven_day",
      resetsAt: "2026-10-01T00:00:00.000Z",
      producerTerminalRevision: "42",
      relationKey: "child_session:child-sess-1:42",
    });
    expect(stored?.payload).toMatchObject({
      rate_limit_type: "seven_day",
      resets_at: "2026-10-01T00:00:00.000Z",
    });
    expect(params.deliveryId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(params.completionId).toMatch(/^completion:/);
    expect(calls).toEqual(["register", "claim-target"]);
  });

  it("v2 일반 agent caller는 실제 caller에 1회 전달한다", async () => {
    const tm = makeTaskManagerStub();
    let stored: Record<string, unknown> | undefined;
    const repository = {
      register: vi.fn(async (params: Record<string, unknown>) => {
        stored = {
          delivery_id: params.deliveryId,
          target_session_id: params.targetSessionId,
          source_session_id: params.sourceSessionId,
          relation_key: params.relationKey,
          completion_id: params.completionId,
          intent: params.intent,
          source: params.source,
          producer_kind: params.producerKind,
          producer_id: params.producerId,
          producer_terminal_revision: params.producerTerminalRevision,
          parent_delivery_id: null,
          caller_turn_id: null,
          payload_hash: params.payloadHash,
          payload: params.payload,
          state: "pending",
          created_at: params.createdAt,
          updated_at: params.createdAt,
          claimed_at: null,
          dispatching_at: null,
          queued_at: null,
          delivered_at: null,
          consumed_at: null,
        };
        return { row: stored, inserted: true, conflict: false };
      }),
      get: vi.fn(async () => stored),
      claimAttemptForTarget: vi.fn(async (
        _deliveryId: string,
        targetSessionId: string,
        attemptToken: string,
      ) => {
        stored = {
          ...stored,
          target_session_id: targetSessionId,
          state: "claimed",
          attempt_token: attemptToken,
        };
        return stored;
      }),
      claimRecoverableCompletionDeliveries: vi.fn().mockResolvedValue([]),
      deferPending: vi.fn(),
      retryDeliveryAttempt: vi.fn(),
      expireStaleDeliveryAttempts: vi.fn().mockResolvedValue(0),
    };
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      vi.fn(),
      {
        getSession: vi.fn().mockResolvedValue({ card_id: null, caller_session_id: null }),
        getSessionOwnerNode: vi.fn().mockResolvedValue({ node_id: NODE_ID }),
      } as never,
      true,
      repository as never,
    );

    await notifier.notify(makeChild({
      lastEventId: 43,
      terminalEventId: 43,
      callerSessionId: "ordinary-agent-caller",
      callerInfo: {
        source: "agent",
        agent_id: "agent-s-opus",
      },
    }));

    expect(repository.claimAttemptForTarget).toHaveBeenCalledWith(
      expect.any(String),
      "ordinary-agent-caller",
      expect.any(String),
      expect.any(Number),
    );
    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
    expect(tm.addIntervention.mock.calls[0]![0]).toMatchObject({
      agentSessionId: "ordinary-agent-caller",
      deliveryIntent: "completion_notification",
    });
  });

  it("v2 일반 agent caller의 cross-node relay가 metadata를 보존하고 중복 retry를 1회만 수용한다", async () => {
    let stored: Record<string, unknown> | undefined;
    const repository = {
      register: vi.fn(async (params: Record<string, unknown>) => {
        if (stored) {
          return { row: stored, inserted: false, conflict: false };
        }
        stored = {
          delivery_id: params.deliveryId,
          target_session_id: params.targetSessionId,
          source_session_id: params.sourceSessionId,
          relation_key: params.relationKey,
          completion_id: params.completionId,
          intent: params.intent,
          source: params.source,
          producer_kind: params.producerKind,
          producer_id: params.producerId,
          producer_terminal_revision: params.producerTerminalRevision,
          parent_delivery_id: null,
          caller_turn_id: null,
          payload_hash: params.payloadHash,
          payload: params.payload,
          state: "pending",
          created_at: params.createdAt,
          updated_at: params.createdAt,
          claimed_at: null,
          dispatching_at: null,
          queued_at: null,
          delivered_at: null,
          consumed_at: null,
        };
        return { row: stored, inserted: true, conflict: false };
      }),
      get: vi.fn(async () => stored),
      claimAttemptForTarget: vi.fn(async (
        _deliveryId: string,
        targetSessionId: string,
        attemptToken: string,
      ) => {
        stored = {
          ...stored,
          target_session_id: targetSessionId,
          state: "claimed",
          attempt_token: attemptToken,
        };
        return stored;
      }),
      claimRecoverableCompletionDeliveries: vi.fn().mockResolvedValue([]),
      deferPending: vi.fn(),
      retryDeliveryAttempt: vi.fn(),
      expireStaleDeliveryAttempts: vi.fn().mockResolvedValue(0),
    };
    const accepted: AddInterventionParams[] = [];
    const seenDeliveryIds = new Set<string>();
    const receiverAddIntervention = vi.fn(async (params: AddInterventionParams) => {
      if (params.deliveryId && seenDeliveryIds.has(params.deliveryId)) {
        return {
          suppressed: true,
          deliveryId: params.deliveryId,
          reason: "duplicate",
        } as const;
      }
      if (params.deliveryId) seenDeliveryIds.add(params.deliveryId);
      accepted.push(params);
      return { autoResumed: true } as const;
    });
    const receiverRuntime = new TaskRuntimeCommands({
      agentRegistry: makeAgentRegistry(),
      taskManager: {
        createTask: vi.fn(),
        addIntervention: receiverAddIntervention,
      } as unknown as TaskManager,
      taskExecutor: { startNewExecution: vi.fn() } as never,
      logger: silentLogger,
    });
    const receiverCommands = createInterventionCommandFamily({
      send: vi.fn(),
      deliveryCommands: {} as never,
      taskRuntimeCommands: receiverRuntime,
    });
    const relayedBodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      relayedBodies.push(body);
      const sessionId = new URL(String(url)).pathname.split("/").at(-2);
      await receiverCommands.intervene?.({
        type: "intervene",
        agentSessionId: sessionId,
        ...body,
      });
      return new Response(JSON.stringify({ delivered: true }), { status: 200 });
    });
    const sourceTaskManager = makeTaskManagerStub();
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      sourceTaskManager.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      fetchImpl as typeof fetch,
      {
        getSession: vi.fn(async () => ({
          card_id: "card-1",
          caller_session_id: "ordinary-agent-caller-new",
        })),
        getSessionOwnerNode: vi.fn(async () => ({ node_id: "node-remote" })),
      } as never,
      true,
      repository as never,
    );
    const child = makeChild({
      lastEventId: 44,
      terminalEventId: 44,
      callerSessionId: "ordinary-agent-caller-old",
      callerInfo: {
        source: "agent",
        agent_id: "agent-s-opus",
      },
    });

    await notifier.notify(child);
    await notifier.notify(child);

    expect(sourceTaskManager.addIntervention).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(receiverAddIntervention).toHaveBeenCalledTimes(2);
    expect(accepted).toHaveLength(1);
    expect(relayedBodies[0]).toEqual(relayedBodies[1]);
    expect(relayedBodies[0]).toMatchObject({ completion_source_session_id: "child-sess-1" });
    expect(accepted[0]).toMatchObject({
      agentSessionId: "ordinary-agent-caller-new",
      user: "agent",
      deliveryId: relayedBodies[0]?.delivery_id,
      deliveryIntent: "completion_notification",
      source: "completion_notifier",
      completionId: relayedBodies[0]?.completion_id,
      relationKey: "child_session:child-sess-1:44",
      producerTerminalRevision: "44",
      deliveryAttemptToken: relayedBodies[0]?.delivery_attempt_token,
      callerInfo: {
        source: "agent",
        agent_node: NODE_ID,
        agent_id: "codex-default",
      },
    });
  });

  it("v2 cross-node unknown 판정은 pending으로 보존하고 periodic 재시도하지 않는다", async () => {
    let stored: Record<string, unknown> | undefined;
    const markUncertain = vi.fn();
    const retryDeliveryAttempt = vi.fn(async (deliveryId: string) => {
      stored = {
        ...stored,
        delivery_id: deliveryId,
        state: "pending",
        attempt_token: null,
      };
      return stored;
    });
    const claimRecoverableCompletionDeliveries = vi.fn().mockResolvedValue([]);
    const repository = {
      register: vi.fn(async (params: Record<string, unknown>) => {
        stored = {
          delivery_id: params.deliveryId,
          target_session_id: params.targetSessionId,
          source_session_id: params.sourceSessionId,
          relation_key: params.relationKey,
          completion_id: params.completionId,
          intent: params.intent,
          source: params.source,
          producer_kind: params.producerKind,
          producer_id: params.producerId,
          producer_terminal_revision: params.producerTerminalRevision,
          parent_delivery_id: null,
          caller_turn_id: null,
          payload_hash: params.payloadHash,
          payload: params.payload,
          state: "pending",
          created_at: params.createdAt,
          updated_at: params.createdAt,
          claimed_at: null,
          dispatching_at: null,
          queued_at: null,
          delivered_at: null,
          consumed_at: null,
        };
        return { row: stored, inserted: true, conflict: false };
      }),
      get: vi.fn(async () => stored),
      claimAttemptForTarget: vi.fn(async (
        _deliveryId: string,
        targetSessionId: string,
        attemptToken: string,
      ) => {
        stored = {
          ...stored,
          target_session_id: targetSessionId,
          state: "claimed",
          attempt_token: attemptToken,
        };
        return stored;
      }),
      claimRecoverableCompletionDeliveries,
      deferPending: vi.fn(),
      retryDeliveryAttempt,
      expireStaleDeliveryAttempts: vi.fn().mockResolvedValue(0),
      markUncertain,
    };
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      delivered: null,
      outcome: "unknown",
      reason: "verdict_unknown",
      consumeWhen: null,
    }), { status: 200 }));
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      makeTaskManagerStub().taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      fetchImpl,
      {
        getSession: vi.fn().mockResolvedValue({ card_id: null, caller_session_id: null }),
        getSessionOwnerNode: vi.fn().mockResolvedValue({ node_id: "node-remote" }),
      } as never,
      true,
      repository as never,
    );

    await notifier.notify(makeChild({ terminalEventId: 45 }));
    await notifier.recoverPending();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(retryDeliveryAttempt).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "Completion delivery verdict is unknown and must retry: verdict_unknown",
      expect.any(Number),
    );
    expect(markUncertain).not.toHaveBeenCalled();
    expect(stored).toMatchObject({ state: "pending" });
    expect(claimRecoverableCompletionDeliveries).not.toHaveBeenCalled();
  });

  it("1c. notifyCompletion=false면 callerSessionId가 있어도 완료통지를 보내지 않는다", async () => {
    const tm = makeTaskManagerStub();
    const registry = makeAgentRegistry();
    const fetchImpl = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const onResume = vi.fn();

    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      registry,
      onResume,
      silentLogger,
      makeOrch(),
      fetchImpl,
    );

    await notifier.notify(makeChild({ notifyCompletion: false }));

    expect(tm.addIntervention).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("1b. gate OFF도 기존 caller로 그대로 보낸다", async () => {
    const tm = makeTaskManagerStub();
    const registry = makeAgentRegistry();
    const fetchImpl = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const onResume = vi.fn();

    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      registry,
      onResume,
      silentLogger,
      makeOrch(),
      fetchImpl,
    );

    await notifier.notify(makeChild({
      callerSessionId: "caller-old",
      callerInfo: {
        source: "agent",
        agent_id: "agent-s-opus",
      },
    }));

    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
    expect(tm.addIntervention.mock.calls[0]![0].agentSessionId).toBe("caller-old");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("card child completion follows the caller read from the current session row", async () => {
    const tm = makeTaskManagerStub();
    const getSession = vi.fn(async (sessionId: string) => sessionId === "child-sess-1"
      ? { card_id: "card-1", caller_session_id: "caller-new" }
      : null);
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      vi.fn(),
      { getSession } as never,
    );

    await notifier.notify(makeChild({ callerSessionId: "caller-old" }));

    expect(getSession).toHaveBeenCalledWith("child-sess-1");
    expect(tm.addIntervention.mock.calls[0]![0].agentSessionId).toBe("caller-new");
  });

  it("cardless completion keeps the in-memory caller", async () => {
    const tm = makeTaskManagerStub();
    const getSession = vi.fn().mockResolvedValue({ card_id: null, caller_session_id: "caller-db" });
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      vi.fn(),
      { getSession } as never,
    );

    await notifier.notify(makeChild({ callerSessionId: "caller-memory" }));

    expect(tm.addIntervention.mock.calls[0]![0].agentSessionId).toBe("caller-memory");
  });

  it("a failed child lookup warns and keeps the in-memory caller", async () => {
    const tm = makeTaskManagerStub();
    const warn = vi.fn();
    const logger = { warn, info: vi.fn(), error: vi.fn() } as never;
    const getSession = vi.fn(async (id: string) => {
      if (id === "child-sess-1") throw new Error("child lookup failed");
      return { agent_id: "codex-default", status: "running" };
    });
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      logger,
      makeOrch(),
      vi.fn(),
      { getSession } as never,
    );

    await notifier.notify(makeChild({ callerSessionId: "caller-memory" }));

    expect(tm.addIntervention.mock.calls[0]![0].agentSessionId).toBe("caller-memory");
    expect(getSession).toHaveBeenCalledWith("caller-memory");
    expect(warn).toHaveBeenCalled();
  });

  it("v2 target claim 실패는 pending을 남기고 같은 explicit identity만 재시도한다", async () => {
    const tm = makeTaskManagerStub();
    let stored: Record<string, unknown> | undefined;
    const claimAttemptForTarget = vi.fn()
      .mockRejectedValueOnce(new Error("temporary target claim failure"))
      .mockImplementation(async (
        _deliveryId: string,
        targetSessionId: string,
        attemptToken: string,
      ) => {
        stored = {
          ...stored,
          target_session_id: targetSessionId,
          state: "claimed",
          attempt_token: attemptToken,
        };
        return stored;
      });
    const repository = {
      register: vi.fn(async (params: Record<string, unknown>) => {
        stored = {
          delivery_id: params.deliveryId,
          target_session_id: params.targetSessionId,
          source_session_id: params.sourceSessionId,
          relation_key: params.relationKey,
          completion_id: params.completionId,
          intent: params.intent,
          source: params.source,
          producer_kind: params.producerKind,
          producer_id: params.producerId,
          producer_terminal_revision: params.producerTerminalRevision,
          parent_delivery_id: null,
          caller_turn_id: null,
          payload_hash: params.payloadHash,
          payload: params.payload,
          state: "pending",
          created_at: params.createdAt,
          updated_at: params.createdAt,
          claimed_at: null,
          dispatching_at: null,
          queued_at: null,
          delivered_at: null,
          consumed_at: null,
        };
        return { row: stored, inserted: true, conflict: false };
      }),
      get: vi.fn(async () => stored),
      claimAttemptForTarget,
      claimRecoverableCompletionDeliveries: vi.fn(async (attemptToken: string) => {
        stored = {
          ...stored,
          target_session_id: "caller-old",
          state: "claimed",
          attempt_token: attemptToken,
        };
        return [stored];
      }),
      deferPending: vi.fn(),
      retryDeliveryAttempt: vi.fn(),
      expireStaleDeliveryAttempts: vi.fn().mockResolvedValue(0),
    };
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      vi.fn(),
      {
        getSession: vi.fn().mockResolvedValue({ card_id: null, caller_session_id: null }),
        getSessionOwnerNode: vi.fn().mockResolvedValue({ node_id: NODE_ID }),
      } as never,
      true,
      repository as never,
    );

    await notifier.notify(makeChild({
      callerSessionId: "caller-old",
      callerInfo: {
        source: "agent",
        agent_id: "agent-s-opus",
      },
    }));

    expect(tm.addIntervention).not.toHaveBeenCalled();
    const deliveryId = stored?.delivery_id;
    await notifier.recoverPending();
    expect(tm.addIntervention).not.toHaveBeenCalled();
    await notifier.notify(makeChild({
      callerSessionId: "caller-old",
      callerInfo: {
        source: "agent",
        agent_id: "agent-s-opus",
      },
    }));
    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
    expect(tm.addIntervention.mock.calls[0]![0].deliveryId).toBe(deliveryId);
  });

  it("2. orch fallback — local throw 시 /api/sessions/{caller}/intervene POST", async () => {
    const tm = makeTaskManagerStub(new Error("Task not found: parent-sess-1"));
    const registry = makeAgentRegistry();
    const fetchImpl = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const onResume = vi.fn();

    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      registry,
      onResume,
      silentLogger,
      makeOrch(),
      fetchImpl,
    );

    await notifier.notify(makeChild({
      callerInfo: {
        source: "browser",
        email: "owner@example.com",
      },
      rateLimitStopInfo: {
        rateLimitType: "five_hour",
        resetsAt: "2026-09-26T03:12:00.000Z",
      },
    }));

    // local 1회 시도 (throw)
    expect(tm.addIntervention).toHaveBeenCalledTimes(1);

    // orch fallback 1회
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://orch.example.com/api/sessions/parent-sess-1/intervene");
    expect((init as RequestInit).method).toBe("POST");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer test-token");
    expect(headers["content-type"]).toBe("application/json");

    // body: snake_case caller_info — orch Pydantic InterveneRequest 정합
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.text).toMatch(/^✅ 에이전트 세션 완료/);
    expect(body.user).toBe("agent");
    expect(body.caller_info).toBeDefined();
    expect(body.caller_info.source).toBe("agent");
    expect(body.caller_info.agent_node).toBe(NODE_ID);
    expect(body.caller_info.email).toBe("owner@example.com");
    expect(body.rate_limit_type).toBe("five_hour");
    expect(body.resets_at).toBe("2026-09-26T03:12:00.000Z");
    // camelCase callerInfo 키는 *박히지 않는다*
    expect(body.callerInfo).toBeUndefined();
  });

  it("3. callerSessionId 없음 — no-op (addIntervention·fetch 0건)", async () => {
    const tm = makeTaskManagerStub();
    const registry = makeAgentRegistry();
    const fetchImpl = vi.fn();
    const onResume = vi.fn();

    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      registry,
      onResume,
      silentLogger,
      makeOrch(),
      fetchImpl,
    );

    await notifier.notify(makeChild({ callerSessionId: undefined }));

    expect(tm.addIntervention).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("3b. 자기 자신을 caller로 가리키는 완료 통지는 재개하지 않는다", async () => {
    const tm = makeTaskManagerStub();
    const fetchImpl = vi.fn();
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      fetchImpl,
    );

    await notifier.notify(makeChild({ callerSessionId: "child-sess-1" }));

    expect(tm.addIntervention).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("4b. interrupted 완료 — `⚠️ 에이전트 세션 중단` 메시지 형식 (code-reviewer P1)", async () => {
    // TS는 cancelTask가 task.status='interrupted'만 박고 task.error는 채우지 않는다
    // (task_manager.ts:240). Python lifecycle과 비대칭 — interrupted 분기 의무.
    const tm = makeTaskManagerStub();
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger,
    );
    await notifier.notify(makeChild({
      status: "interrupted",
      error: undefined,
      lastAssistantText: "lingering partial response",  // 잔존해도 사용되지 않아야
    }));
    const params = tm.addIntervention.mock.calls[0]![0] as AddInterventionParams;
    expect(params.text).toMatch(/^⚠️ 에이전트 세션 중단/);
    expect(params.text).toContain("child-sess-1");
    // interrupted는 lastAssistantText를 의도적으로 노출하지 않는다 (사용자가 cancel한 결과를
    // "✅ 완료"로 잘못 인지하는 회로 차단)
    expect(params.text).not.toContain("lingering partial response");
    expect(params.text).not.toMatch(/^✅/);
    expect(params.text).not.toMatch(/^❌/);
  });

  it("4. 오류 완료 — `❌ 에이전트 세션 오류` 메시지 형식", async () => {
    const tm = makeTaskManagerStub();
    const registry = makeAgentRegistry();
    const fetchImpl = vi.fn();
    const onResume = vi.fn();

    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      registry,
      onResume,
      silentLogger,
      undefined,
      fetchImpl,
    );

    const child = makeChild({
      status: "error",
      error: "engine crash",
      lastAssistantText: undefined,
    });
    await notifier.notify(child);

    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
    const params = tm.addIntervention.mock.calls[0]![0] as AddInterventionParams;
    expect(params.text).toMatch(/^❌ 에이전트 세션 오류/);
    expect(params.text).toContain("child-sess-1");
    expect(params.text).toContain("engine crash");
  });

  it("5a. resultText 정본 — lastAssistantText가 본문에 포함", async () => {
    const tm = makeTaskManagerStub();
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger,
    );
    await notifier.notify(makeChild({ lastAssistantText: "actual result text" }));
    const params = tm.addIntervention.mock.calls[0]![0] as AddInterventionParams;
    expect(params.text).toContain("actual result text");
    expect(params.text).not.toContain("(빈 응답)");
  });

  it("5b. resultText 정본 — lastAssistantText 부재 시 `(빈 응답)` fallback", async () => {
    const tm = makeTaskManagerStub();
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger,
    );
    await notifier.notify(makeChild({ lastAssistantText: undefined }));
    const params = tm.addIntervention.mock.calls[0]![0] as AddInterventionParams;
    expect(params.text).toMatch(/^✅ 에이전트 세션 완료/);
    expect(params.text).toContain("(빈 응답)");
  });

  it("5c. resultText 정본 — error path에서 error 없으면 빈 본문 prefix만", async () => {
    const tm = makeTaskManagerStub();
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger,
    );
    await notifier.notify(makeChild({
      status: "error",
      error: undefined,
      lastAssistantText: undefined,
    }));
    const params = tm.addIntervention.mock.calls[0]![0] as AddInterventionParams;
    expect(params.text).toMatch(/^❌ 에이전트 세션 오류/);
    // error 본문이 비어도 prefix는 박힘, "(빈 응답)" fallback은 *성공 경로 전용*이라 박히지 않는다
    expect(params.text).not.toContain("(빈 응답)");
  });

  it("6. 양쪽 실패 격리 — local throw + orch throw → notify() resolve, throw 0건", async () => {
    const tm = makeTaskManagerStub(new Error("Task not found"));
    const registry = makeAgentRegistry();
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"));
    const onResume = vi.fn();

    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      registry,
      onResume,
      silentLogger,
      makeOrch(),
      fetchImpl,
    );

    // notify가 reject되지 않고 resolve해야 한다
    await expect(notifier.notify(makeChild())).resolves.toBeUndefined();

    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("6b. orch 미주입 + local throw — notify() resolve (single-node 환경)", async () => {
    const tm = makeTaskManagerStub(new Error("Task not found"));
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      undefined,  // orch 미주입
    );
    await expect(notifier.notify(makeChild())).resolves.toBeUndefined();
    expect(tm.addIntervention).toHaveBeenCalledTimes(1);
  });

  it("6c. orch HTTP non-2xx 응답 → cross-node 실패로 격리 (throw 0건)", async () => {
    const tm = makeTaskManagerStub(new Error("Task not found"));
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response("upstream error", { status: 503 }),
    );
    const notifier = new TaskCompletionNotifier(
      NODE_ID,
      tm.taskManager,
      makeAgentRegistry(),
      vi.fn(),
      silentLogger,
      makeOrch(),
      fetchImpl,
    );
    await expect(notifier.notify(makeChild())).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("R4. 남은 백그라운드가 있는데 보유가 서지 않은 종료 — 멈췄습니다 줄", async () => {
    const tm = makeTaskManagerStub();
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger,
    );

    await notifier.notify(makeChild({
      backgroundRuntimeAtTurnEnd: 2,
      runnerRetainedForDetachedWork: undefined,
    }));

    const params = tm.addIntervention.mock.calls[0]![0] as AddInterventionParams;
    expect(params.text).toContain("hello world from child");
    expect(params.text).toContain(
      "백그라운드 작업이 남은 채 끝났고 그 작업은 멈췄습니다. "
      + "이 세션은 더 보고하지 않습니다.",
    );
    expect(params.text).not.toContain("이어서 다시 보고합니다");
  });
});

describe("completion seal summaries", () => {
  const marker = "__SOULSTREAM_SEAL_SUMMARY__ ";
  const summary = {
    schema: 1,
    unit: "card2108-x",
    card: "#2108",
    mode: "review",
    seal_id: "seal-new",
    exit_code: 0,
    label: "기계 통과",
    commit: "1234567890abcdef",
    dir: "/tmp/card2108-x",
    pages: ["review-packet.md", "review-packet-2.md"],
    sealed_at: "2026-12-02T12:00:00Z",
  };
  const event = (result: unknown) => ({ event_type: "tool_result", payload: { type: "tool_result", result } });
  const line = (value: object) => `${marker}${JSON.stringify(value)}`;

  async function notifyWithEvents(events: ReturnType<typeof event>[], child = makeChild()) {
    const tm = makeTaskManagerStub();
    const readEvents = vi.fn().mockResolvedValue(events);
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger, undefined, undefined,
      { getSession: vi.fn().mockResolvedValue(null), readEvents } as never,
    );
    await notifier.notify(child);
    return { text: tm.addIntervention.mock.calls[0]![0].text as string, readEvents };
  }

  it("keeps the newest seal per unit and mode and removes wait reprints", async () => {
    const old = { ...summary, seal_id: "seal-old", exit_code: 1, label: "미통과", sealed_at: "2026-12-02T11:00:00Z" };
    const { text, readEvents } = await notifyWithEvents([
      event(line(old)), event(line(summary)), event(line(summary)),
    ]);
    expect(readEvents).toHaveBeenCalledWith("child-sess-1", 0, 300, ["tool_result"], undefined, undefined, "desc");
    expect(text).toBe(
      "✅ 에이전트 세션 완료 (ID: `child-sess-1`)\n\nhello world from child\n\n" +
      "## 봉인 꾸러미\n" +
      "card2108-x review: 기계 통과 (종료 0), 커밋 1234567890ab, 봉인 식별값 seal-new\n" +
      "폴더: /tmp/card2108-x\n쪽 2개: review-packet.md, review-packet-2.md",
    );
  });

  it("reads a Claude text block and includes summaries for distinct modes", async () => {
    const deploy = { ...summary, mode: "deploy", seal_id: "seal-deploy", pages: ["deploy-packet.md"] };
    const encoded = JSON.stringify([{ type: "text", text: `output\n${line(summary)}` }]);
    const { text } = await notifyWithEvents([event(encoded), event(line(deploy))], makeChild({ status: "interrupted" }));
    expect(text).toContain("⚠️ 에이전트 세션 중단");
    expect(text).toContain("card2108-x review: 기계 통과");
    expect(text).toContain("card2108-x deploy: 기계 통과");
  });

  it("finds summaries in nested object and array results", async () => {
    const { text } = await notifyWithEvents([
      event({ output: `output\n${line(summary)}` }),
      event({ detail: [{ nested: line({ ...summary, mode: "deploy", seal_id: "seal-deploy" }) }] }),
    ]);
    expect(text).toContain("## 봉인 꾸러미");
    expect(text).toContain("card2108-x review: 기계 통과");
    expect(text).toContain("card2108-x deploy: 기계 통과");
  });

  it("leaves the existing completion body unchanged when there is no marker", async () => {
    const { text } = await notifyWithEvents([event("ordinary tool output")]);
    expect(text).toBe("✅ 에이전트 세션 완료 (ID: `child-sess-1`)\n\nhello world from child");
  });

  it("reports malformed JSON while retaining the original completion body", async () => {
    const { text } = await notifyWithEvents([event(`${marker}{broken`)]);
    expect(text).toBe(
      "✅ 에이전트 세션 완료 (ID: `child-sess-1`)\n\nhello world from child\n\n" +
      "## 봉인 꾸러미\n판정을 읽지 못함, 꾸러미를 볼 것",
    );
  });

  it("reports a summary missing a required field", async () => {
    const { text } = await notifyWithEvents([event(line({ ...summary, exit_code: undefined }))]);
    expect(text).toContain("판정을 읽지 못함, 꾸러미를 볼 것");
  });

  it("appends the summary to a user-stopped completion", async () => {
    const { text } = await notifyWithEvents([event(line(summary))], makeChild({ terminationDetail: "user_stop" }));
    expect(text).toContain("⏹️ 에이전트 세션을 사람이 멈춤");
    expect(text).toContain("## 봉인 꾸러미");
  });

  it.each(["owner disabled", "owner access changed"])("retains the last response and seal after %s", async reason => {
    const child = makeChild({ status: "interrupted", terminationReason: "killed", terminationDetail: reason });
    const { text } = await notifyWithEvents([event(line(summary))], child);
    expect(text).toContain(`⏹️ 에이전트 세션 중단 (${reason})`);
    expect(text).toContain("hello world from child");
    expect(text).toContain("## 봉인 꾸러미");
  });

  it("reports a lookup failure without dropping the notification", async () => {
    const tm = makeTaskManagerStub();
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger, undefined, undefined,
      { getSession: vi.fn().mockResolvedValue(null), readEvents: vi.fn().mockRejectedValue(new Error("조회 실패")) } as never,
    );
    await notifier.notify(makeChild({ status: "error", error: "실행 오류" }));
    expect(tm.addIntervention.mock.calls[0]![0].text).toBe(
      "❌ 에이전트 세션 오류 (ID: `child-sess-1`)\n\n실행 오류\n\n## 봉인 꾸러미\n봉인 요약을 찾지 못함: 조회 실패",
    );
  });

  it("includes the seal summary when the first event read fails", async () => {
    const tm = makeTaskManagerStub();
    const readEvents = vi.fn().mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValue([event(line(summary))]);
    const notifier = new TaskCompletionNotifier(
      NODE_ID, tm.taskManager, makeAgentRegistry(), vi.fn(), silentLogger, undefined, undefined,
      { getSession: vi.fn().mockResolvedValue(null), readEvents } as never,
    );
    await notifier.notify(makeChild());
    expect(readEvents).toHaveBeenCalledTimes(2);
    expect(tm.addIntervention.mock.calls[0]![0].text).toContain("card2108-x review: 기계 통과");
  });

  it("caps the section at 3000 characters", async () => {
    const { text } = await notifyWithEvents([event(line({ ...summary, dir: "/" + "x".repeat(4000) }))]);
    expect(text.slice(text.indexOf("## 봉인 꾸러미")).length).toBe(3000);
  });

  it("uses the first and last page names when there are at least 13 pages", async () => {
    const pages = Array.from({ length: 13 }, (_, index) => index === 0 ? "review-packet.md" : `review-packet-${index + 1}.md`);
    const { text } = await notifyWithEvents([event(line({ ...summary, pages }))]);
    expect(text).toContain("쪽 13개: review-packet.md부터 review-packet-13.md까지(이름 규칙 review-packet-<번호>.md)");
  });
});
