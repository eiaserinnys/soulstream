import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../src/db/session_db.js";
import {
  AppServerRpcError,
  CodexAppServerEngineAdapter,
  type CodexAppServerClientPort,
} from "../../src/engine/codex_app_server/index.js";
import type { EnginePort, SSEEventPayload } from "../../src/engine/protocol.js";
import type { TaskRunnerRuntime } from "../../src/runner/task_runner_runtime.js";
import type { Task } from "../../src/task/task_models.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";
import { makeTaskExecutor } from "../helpers/task_executor_fixture.js";

const silentLogger = pino({ level: "silent" });

const agent: AgentProfile = {
  id: "codex-default",
  name: "Codex Default",
  backend: "codex",
  workspace_dir: "/tmp/codex-default",
};

function makeExecutor(engine: EnginePort) {
  const persistenceDouble = makeEventPersistenceTestDouble();
  const db = {
    updateSession: vi.fn(async () => undefined),
    setClaudeSessionId: vi.fn(async () => undefined),
    getSession: vi.fn(async () => null),
  } as unknown as SessionDB;
  const broadcaster = {
    emitEventEnvelope: vi.fn(async () => undefined),
    emitSessionUpdated: vi.fn(async () => undefined),
  } as unknown as SessionBroadcaster;
  const executor = makeTaskExecutor({
    engineFactory: () => engine,
    db,
    persistence: persistenceDouble.persistence,
    broadcaster,
  });
  return { executor, persistenceDouble };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "sess-silent",
    prompt: "hi",
    status: "running",
    profileId: agent.id,
    createdAt: new Date(),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
    ...overrides,
  };
}

function engineYielding(events: SSEEventPayload[]): EnginePort {
  return {
    backendId: "codex",
    workspaceDir: "/tmp/codex-default",
    async *execute(): AsyncIterable<SSEEventPayload> {
      yield* events;
    },
    async intervene() {
      return { status: "not_delivered", mechanism: "unsupported", reason: "not_supported" } as const;
    },
    async interrupt() { return true; },
    async close() {},
  };
}

function appServerEngineWithMissingRollout() {
  const unsubscribe = () => {};
  const client = {
    initialize: vi.fn(async () => ({})),
    resumeThread: vi.fn(async () => {
      throw new AppServerRpcError(
        "thread/resume failed: no rollout found for thread id thread-missing (code -32600)",
        { code: -32600, requestId: "req-resume" },
      );
    }),
    startTurn: vi.fn(),
    onNotification: () => unsubscribe,
    onServerRequest: () => unsubscribe,
    onError: () => unsubscribe,
    onClose: () => unsubscribe,
    close: vi.fn(async () => {}),
  };
  const engine = new CodexAppServerEngineAdapter(
    {
      workspaceDir: "/tmp/codex-default",
      internalMcpUrl: "http://127.0.0.1:3106/mcp/internal",
      client: client as unknown as CodexAppServerClientPort,
    },
    silentLogger,
  );
  return { engine, client };
}

describe("응답 없이 끝난 턴", () => {
  it("재개한 코덱스 세션이 메시지를 받고 이벤트 없이 끝나면 오류로 끝난다", async () => {
    const { engine, client } = appServerEngineWithMissingRollout();
    const { executor, persistenceDouble } = makeExecutor(engine);
    const task = makeTask({
      codexThreadId: "thread-missing",
      interventionQueue: [{ text: "TODO 커멘트", user: "agent" }],
    });

    await executor.startNewExecution(task, agent);

    expect(client.resumeThread).toHaveBeenCalledOnce();
    expect(client.startTurn).not.toHaveBeenCalled();
    expect(task.status).toBe("error");
    expect(persistenceDouble.enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledWith(
      task.agentSessionId,
      expect.objectContaining({
        type: "session_ended",
        status: "error",
        termination_reason: "error_aborted",
        termination_detail: expect.stringContaining("응답 없이 턴을 끝냈습니다"),
      }),
      expect.anything(),
      expect.any(String),
    );
  });

  it("결과가 빈 complete 하나만 낸 턴은 정상 완료다", async () => {
    const { executor } = makeExecutor(engineYielding([{ type: "complete", timestamp: 1 }]));
    const task = makeTask();

    await executor.startNewExecution(task, agent);

    expect(task.status).toBe("completed");
    expect(task.terminationReason).toBe("completed_ok");
  });

  it("러너 복구로 이어 받은 턴은 새 프레임 없이 끝나도 오류가 아니다", async () => {
    const { executor } = makeExecutor(engineYielding([]));
    const runner = {
      engine: engineYielding([]),
      dispatcher: {
        recoverFrames: vi.fn(() => (async function* () {})()),
        registrationId: vi.fn(() => "registration-a"),
        waitForSessionAck: vi.fn(async () => null),
        close: vi.fn(async () => {}),
      },
      eventPersistence: "runner",
    } as unknown as TaskRunnerRuntime;
    const task = makeTask();

    await executor.recoverRunnerExecution(task, agent, runner, "execute-a", "adopt");

    expect(task.status).toBe("completed");
    expect(task.terminationReason).toBe("completed_ok");
  });
});
