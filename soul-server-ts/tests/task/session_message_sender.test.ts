import { describe, expect, it, vi } from "vitest";

import {
  sendMessageToSession,
  type SendMessageToSessionDeps,
} from "../../src/task/session_message_sender.js";
import { prepareTaskForAutoResume } from
  "../../src/task/task_auto_resume_transition.js";
import { ExecutionAdmissionInFlightError } from
  "../../src/task/execution_admission_errors.js";
import { TaskInterventionRoute } from "../../src/task/task_intervention_route.js";
import type { Task } from "../../src/task/task_models.js";

const ORCH = { baseUrl: "http://orch.test", headers: {} };

function silentLogger() {
  // The relay path always warns once about the local failure that caused the
  // fallback; only the missing-verdict warning is under test here.
  const warnings: string[] = [];
  const logger = {
    warn: (_context: Record<string, unknown>, message: string) => {
      warnings.push(message);
    },
  };
  return { warnings, logger: logger as unknown as SendMessageToSessionDeps["logger"] };
}

function verdictWarnings(warnings: string[]): string[] {
  return warnings.filter((message) => message.includes("without a delivery verdict"));
}

function relayingDeps(
  responder: () => Response,
): SendMessageToSessionDeps & { warnings: string[] } {
  const { warnings, logger } = silentLogger();
  return {
    warnings,
    logger,
    orch: ORCH,
    onResume: () => {},
    nodeId: "self",
    ownerLookup: { getSessionOwnerNode: async () => ({ node_id: "other" }) },
    // Forces the orch relay path: the target session lives on another node.
    taskManager: {
      addIntervention: async () => {
        throw new Error("remote delivery must not attempt local admission");
      },
    },
    fetchImpl: async () => responder(),
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("sendMessageToSession relay verdict", () => {
  it("surfaces a delivered verdict from the owning node", async () => {
    const deps = relayingDeps(() => jsonResponse({
      type: "intervene_ack",
      status: "ok",
      outcome: "delivered",
      delivered: true,
    }));

    const result = await sendMessageToSession(deps, {
      targetSessionId: "session-1",
      message: "steer",
    });

    expect(result.ok).toBe(true);
    expect(result).toMatchObject({
      detail: { relayed: true, delivered: true, outcome: "delivered" },
    });
    expect(verdictWarnings(deps.warnings)).toHaveLength(0);
  });

  it("relays every delivery identity field with a request deadline", async () => {
    let requestBody: Record<string, unknown> | undefined;
    let requestSignal: AbortSignal | null | undefined;
    const deps = relayingDeps(() => jsonResponse({
      type: "intervene_ack",
      status: "ok",
      outcome: "delivered",
      delivered: true,
    }));
    deps.fetchImpl = async (_url, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requestSignal = init?.signal;
      return jsonResponse({
        type: "intervene_ack",
        status: "ok",
        outcome: "delivered",
        delivered: true,
      });
    };

    await sendMessageToSession(deps, {
      targetSessionId: "session-1",
      message: "handoff",
      deliveryId: "delivery-1",
      deliveryIntent: "durable_next_turn",
      source: "task_handoff",
      completionId: "completion-1",
      relationKey: "task_handoff:operation-1:session-1",
      producerTerminalRevision: "44",
      parentDeliveryId: "parent-delivery-1",
      callerTurnId: "turn-1",
      deliveryCreatedAt: "2026-09-26T00:00:00.000Z",
      deliveryAttemptToken: "attempt-1",
    });

    expect(requestSignal).toBeInstanceOf(AbortSignal);
    expect(requestBody).toMatchObject({
      delivery_id: "delivery-1",
      delivery_intent: "durable_next_turn",
      completion_id: "completion-1",
      relation_key: "task_handoff:operation-1:session-1",
      producer_terminal_revision: "44",
      parent_delivery_id: "parent-delivery-1",
      caller_turn_id: "turn-1",
      delivery_attempt_token: "attempt-1",
    });
  });

  it("does not relay a local failure unless it is a confirmed ownership handoff", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ delivered: true }));
    const { logger } = silentLogger();
    const result = await sendMessageToSession({
      logger,
      orch: ORCH,
      onResume: () => {},
      nodeId: "self",
      ownerLookup: { getSessionOwnerNode: async () => ({ node_id: "self" }) },
      taskManager: {
        addIntervention: async () => { throw new Error("local route failed"); },
      },
      fetchImpl,
    }, {
      targetSessionId: "session-1",
      message: "steer",
    });

    expect(result).toMatchObject({ ok: false, error: "local route failed" });
    expect(result).not.toHaveProperty("hint");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("points at list_persistent_sessions when the target session does not exist", async () => {
    const { logger } = silentLogger();
    const result = await sendMessageToSession({
      logger,
      orch: ORCH,
      onResume: () => {},
      nodeId: "self",
      ownerLookup: { getSessionOwnerNode: async () => null },
      taskManager: {
        addIntervention: async () => { throw new Error("Task not found"); },
      },
      fetchImpl: async () => { throw new Error("relay must not be attempted"); },
    }, {
      targetSessionId: "20e4dae9",
      message: "전달",
    });

    expect(result).toMatchObject({
      ok: false,
      error: "Task not found",
      fallback_error: "orch relay is reserved for a confirmed remote owner",
      hint: expect.stringContaining("list_persistent_sessions"),
    });
  });

  it("surfaces a queued verdict with its consumption point", async () => {
    const deps = relayingDeps(() => jsonResponse({
      type: "intervene_ack",
      status: "ok",
      outcome: "queued",
      delivered: false,
      queuePosition: 2,
      consumeWhen: "next_turn",
      reason: "engine_busy",
    }));

    const result = await sendMessageToSession(deps, {
      targetSessionId: "session-1",
      message: "steer",
    });

    // The caller must be able to tell "the agent has it" from "it is waiting
    // behind two others" — collapsing both into ok:true is the defect.
    expect(result).toMatchObject({
      detail: {
        relayed: true,
        delivered: false,
        outcome: "queued",
        queue_position: 2,
        consume_when: "next_turn",
        reason: "engine_busy",
      },
    });
  });

  it("reports an unknown verdict as null rather than inventing one", async () => {
    const deps = relayingDeps(() => jsonResponse({ ok: true }));

    const result = await sendMessageToSession(deps, {
      targetSessionId: "session-1",
      message: "steer",
    });

    expect(result).toMatchObject({ detail: { relayed: true, delivered: null } });
    // Unknown is not failure. Fabricating `false` would make callers re-send an
    // intervention the agent already consumed.
    expect(result).not.toMatchObject({ detail: { delivered: false } });
    expect(verdictWarnings(deps.warnings)).toHaveLength(1);
  });

  it("preserves an explicit unknown verdict from the orchestrator", async () => {
    const deps = relayingDeps(() => jsonResponse({
      type: "intervene_ack",
      status: "ok",
      outcome: "unknown",
      delivered: null,
      consumeWhen: null,
      reason: "verdict_unknown",
    }));

    const result = await sendMessageToSession(deps, {
      targetSessionId: "session-1",
      message: "steer",
    });

    expect(result).toMatchObject({
      detail: {
        relayed: true,
        delivered: null,
        outcome: "unknown",
        reason: "verdict_unknown",
        consume_when: null,
      },
    });
    expect(verdictWarnings(deps.warnings)).toHaveLength(1);
  });

  it("treats an unreadable body as unknown, not as a relay failure", async () => {
    const deps = relayingDeps(() => new Response("not json", { status: 200 }));

    const result = await sendMessageToSession(deps, {
      targetSessionId: "session-1",
      message: "steer",
    });

    expect(result.ok).toBe(true);
    expect(result).toMatchObject({ detail: { relayed: true, delivered: null } });
  });

  it.each([502, 503, 504])("queues a message after two HTTP %i responses", async status => {
    const callerInfo = { source: "agent", caller_session_id: "sender", steering_turn_id: "sender-turn" };
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response("restart", { status }));
    const append = vi.fn();
    const addIntervention = vi.fn();
    const result = await sendMessageToSession(
      { ...relayingDeps(() => new Response()), taskManager: { addIntervention }, fetchImpl, outbox: { append } },
      { targetSessionId: "session-1", message: "steer", callerInfo, centralOnly: true },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const body = fetchImpl.mock.calls[0]![1]?.body as string;
    expect(fetchImpl.mock.calls[1]![1]?.body).toBe(body);
    const { delivery_id, completion_id, relation_key } = JSON.parse(body);
    expect(result).toEqual({ ok: true, detail: { delivered: false, delivery_id, waiting_for_server: true } });
    expect(append).toHaveBeenCalledWith(expect.objectContaining({
      payload: { delivery_id, completion_id, relation_key, text: "steer", caller_info: callerInfo },
    }));
    expect(addIntervention).not.toHaveBeenCalled();
  });

  it.each([
    { code: "PROFILE_USE_DENIED", status: 403 },
    { code: "SESSION_ISOLATION_UNAVAILABLE", status: 503 },
  ])("preserves a forwarded resume refusal without queuing it ($code)", async ({ code, status }) => {
    const append = vi.fn();
    const deps = relayingDeps(() => Response.json({ error: {
      code, message: "Resume unavailable",
    } }, { status }));
    expect(await sendMessageToSession({ ...deps, outbox: { append } }, {
      centralOnly: true, targetSessionId: "session-1", message: "continue",
      callerInfo: { source: "agent", caller_session_id: "sender" },
    })).toMatchObject({ ok: false, code, error: "Resume unavailable" });
    expect(append).not.toHaveBeenCalled();
  });

  it("forwards a worktree-busy refusal without queuing it", async () => {
    const append = vi.fn();
    const message =
      "같은 워크트리를 다른 세션이 쓰는 중이라 이 세션을 깨우지 못했습니다. 메시지는 전달되지 않았습니다. 그 세션이 끝난 뒤 다시 보내세요.";
    const fetchImpl = vi.fn(async () => Response.json({ error: {
      code: "WORKTREE_BUSY", message,
    } }, { status: 422 }));
    const result = await sendMessageToSession({
      ...relayingDeps(() => new Response()),
      outbox: { append },
      fetchImpl,
    }, {
      centralOnly: true, targetSessionId: "session-1", message: "continue",
      callerInfo: { source: "agent", caller_session_id: "sender" },
    });

    expect(result).toMatchObject({ ok: false, code: "WORKTREE_BUSY", error: message });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(append).not.toHaveBeenCalled();
  });

  it("forwards a removed-worktree refusal without queuing it", async () => {
    const append = vi.fn();
    const message =
      "이 세션이 쓰던 워크트리가 정리되어 세션을 다시 깨울 수 없습니다. 메시지는 전달되지 않았습니다. 같은 일을 맡은 다른 세션에 보내거나 새 세션을 만들어 보내세요.";
    const fetchImpl = vi.fn(async () => Response.json({ error: {
      code: "WORKTREE_REMOVED", message,
    } }, { status: 422 }));
    const result = await sendMessageToSession({
      ...relayingDeps(() => new Response()),
      outbox: { append },
      fetchImpl,
    }, {
      centralOnly: true, targetSessionId: "session-1", message: "continue",
      callerInfo: { source: "agent", caller_session_id: "sender" },
    });

    expect(result).toMatchObject({ ok: false, code: "WORKTREE_REMOVED", error: message });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(append).not.toHaveBeenCalled();
  });

  it.each([undefined, {}])("does not queue a proxy failure without caller attribution (%j)", async callerInfo => {
    const append = vi.fn();
    const result = await sendMessageToSession(
      { ...relayingDeps(() => new Response("restart", { status: 502 })), outbox: { append } },
      { targetSessionId: "session-1", message: "steer", callerInfo },
    );
    expect(result.ok).toBe(false);
    expect(append).not.toHaveBeenCalled();
  });

  it("still fails loudly when orch rejects the relay", async () => {
    const deps = relayingDeps(() => new Response("nope", { status: 502 }));

    const result = await sendMessageToSession(deps, {
      targetSessionId: "session-1",
      message: "steer",
    });

    expect(result.ok).toBe(false);
  });

  it("leaves the local delivery path untouched", async () => {
    const { logger } = silentLogger();
    const result = await sendMessageToSession({
      logger,
      orch: ORCH,
      onResume: () => {},
      nodeId: "self",
      ownerLookup: {
        getSessionOwnerNode: async () => ({ node_id: "self" }),
      },
      taskManager: {
        addIntervention: async () => ({ delivered: true as const }),
      },
      fetchImpl: async () => { throw new Error("relay must not be attempted"); },
    } as unknown as SendMessageToSessionDeps, {
      targetSessionId: "session-1",
      message: "steer",
    });

    expect(result).toEqual({ ok: true, detail: { delivered: true, delivery_id: expect.any(String) } });
  });

  it("reports an execution admission race as an accepted queue entry", async () => {
    const task: Task = {
      agentSessionId: "session-admission-race",
      prompt: "original",
      status: "completed",
      createdAt: new Date("2026-11-20T00:00:00.000Z"),
      lastEventId: 7,
      lastReadEventId: 3,
      interventionQueue: [],
    };
    const route = new TaskInterventionRoute({
      getTask: () => task,
      loadEvictedTask: async () => null,
      rememberTask: () => undefined,
      runningInterventionTransition: {
        deliver: vi.fn(),
        queueOnly: vi.fn(),
      } as unknown as ConstructorParameters<typeof TaskInterventionRoute>[0]["runningInterventionTransition"],
      autoResumeTransition: {
        resume: async (resumedTask, message, onResume) => {
          prepareTaskForAutoResume(resumedTask, message, "initializing");
          try {
            onResume(resumedTask);
            return { autoResumed: true as const };
          } catch (error) {
            resumedTask.status = "completed";
            throw error;
          }
        },
      },
    });
    const { logger } = silentLogger();

    const result = await sendMessageToSession({
      logger,
      onResume: () => {
        throw new ExecutionAdmissionInFlightError(task.agentSessionId);
      },
      nodeId: "self",
      ownerLookup: {
        getSessionOwnerNode: async () => ({ node_id: "self" }),
      },
      taskManager: {
        addIntervention: (params, onResume) => route.addIntervention(params, onResume),
      },
    }, {
      targetSessionId: task.agentSessionId,
      message: "delivery that raced an execution admission",
    });

    expect(result).toEqual({
      ok: true,
      detail: {
        delivered: false,
        queued: true,
        queuePosition: 1,
        consumeWhen: "next_turn",
        reason: "execution_admission_in_flight",
        delivery_id: task.interventionQueue[0]?.deliveryId,
      },
    });
    expect(task.interventionQueue).toHaveLength(1);
  });

  it("returns the delivery number of the message from the local and relay paths", async () => {
    const { logger } = silentLogger();
    const addIntervention = vi.fn(async () => ({ delivered: true as const, reason: "live" }));
    const local = await sendMessageToSession({
      logger,
      onResume: () => {},
      nodeId: "self",
      ownerLookup: { getSessionOwnerNode: async () => ({ node_id: "self" }) },
      taskManager: { addIntervention },
    }, { targetSessionId: "session-1", message: "steer" });
    const localDeliveryId = (addIntervention.mock.calls[0] as unknown[])[0] as { deliveryId?: string };
    expect(localDeliveryId.deliveryId).toEqual(expect.any(String));
    expect(local).toMatchObject({ ok: true, detail: { delivery_id: localDeliveryId.deliveryId } });

    let relayedBody: Record<string, unknown> | undefined;
    const deps = relayingDeps(() => jsonResponse({ delivered: true }));
    deps.fetchImpl = async (_url, init) => {
      relayedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({ type: "intervene_ack", status: "ok", outcome: "delivered", delivered: true });
    };
    const relayed = await sendMessageToSession(deps, { targetSessionId: "session-1", message: "steer" });
    expect(relayedBody?.delivery_id).toEqual(expect.any(String));
    expect(relayed).toMatchObject({ ok: true, detail: { relayed: true, delivery_id: relayedBody?.delivery_id } });
  });
});
