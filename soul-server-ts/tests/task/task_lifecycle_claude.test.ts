import pino, { type Logger } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../src/db/session_db.js";
import {
  ClaudeEngineAdapter,
  type ClaudeClient,
  type ClaudeRunOptions,
} from "../../src/engine/claude_adapter.js";
import type { ClaudeClientEvent } from "../../src/engine/claude_client_event.js";
import type { Task } from "../../src/task/task_models.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";
import {
  makeClaudeResumeTranscriptFixture,
  removeClaudeResumeTranscriptFixture,
} from "./claude_resume_transcript_fixture.js";
import { makeTaskExecutor } from "../helpers/task_executor_fixture.js";
import { makeTaskFixture, runExecution } from "../helpers/task_fixture.js";

const silentLogger: Logger = pino({ level: "silent" });
const resumeTranscriptRoots: string[] = [];

afterEach(() => {
  for (const root of resumeTranscriptRoots.splice(0)) removeClaudeResumeTranscriptFixture(root);
});

const claudeAgent: AgentProfile = {
  id: "claude-agent-q",
  name: "라온빈",
  backend: "claude",
  workspace_dir: "/tmp/claude-agent-q",
};

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    agentSessionId: "sess-lc",
    prompt: "첫 발화",
    profileId: claudeAgent.id,
    ...overrides,
  });
}

function makeMocks() {
  const persistenceDouble = makeEventPersistenceTestDouble();
  const { persistence, enqueueEvent: persistEvent } = persistenceDouble;

  const updateSession = vi.fn().mockResolvedValue(undefined);
  const setClaudeSessionId = vi.fn().mockResolvedValue(undefined);
  const db = { updateSession, setClaudeSessionId } as unknown as SessionDB;

  const emitEventEnvelope = vi.fn().mockResolvedValue(undefined);
  const emitSessionUpdated = vi.fn().mockResolvedValue(undefined);
  const broadcaster = { emitEventEnvelope, emitSessionUpdated } as unknown as SessionBroadcaster;

  return {
    persistence,
    db,
    broadcaster,
    persistEvent,
    enqueueEventAndWaitForSessionAck:
      persistenceDouble.enqueueEventAndWaitForSessionAck,
    enqueueTerminalTransitionAndWaitForApplication:
      persistenceDouble.enqueueTerminalTransitionAndWaitForApplication,
    emitEventEnvelope,
    emitSessionUpdated,
  };
}

/** ClaudeClientEvent 시퀀스를 yield하는 mock ClaudeClient. turn별로 event 배열을 받음. */
function makeFakeClaudeClient(turnEvents: ClaudeClientEvent[][]): ClaudeClient {
  let turnIdx = 0;
  return {
    async *runPersistent(_opts: ClaudeRunOptions, _signal: AbortSignal): AsyncIterable<ClaudeClientEvent> {
      const events = turnEvents[turnIdx] ?? [];
      turnIdx += 1;
      for (const event of events) yield event;
    },
    async close() {},
  };
}

describe("Claude lifecycle: full integration (Phase C parity 회귀)", () => {
  it("첫 turn 정상 종료 → complete 1회 + status completed", async () => {
    const mocks = makeMocks();
    const client = makeFakeClaudeClient([
      [
        { type: "session", sessionId: "claude-sess-x" },
        { type: "text", text: "응답입니다", timestamp: 1 },
        { type: "result", success: true, output: "응답입니다", timestamp: 2 },
        { type: "complete", result: "응답입니다", claudeSessionId: "claude-sess-x", timestamp: 3 },
      ],
    ]);
    const adapter = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-agent-q", client, processEnv: {} },
      silentLogger,
    );
    const executor = makeTaskExecutor({ engineFactory: () => adapter, ...mocks });
    const task = makeTask();
    await runExecution(executor, task, claudeAgent);

    expect(task.status).toBe("completed");
    expect(task.codexThreadId).toBe("claude-sess-x");

    const completeCalls = mocks.persistEvent.mock.calls.filter(
      (c) => (c[1] as { type: string }).type === "complete",
    );
    expect(completeCalls).toHaveLength(1);

    expect(mocks.emitSessionUpdated).not.toHaveBeenCalled();
    expect(mocks.enqueueTerminalTransitionAndWaitForApplication).toHaveBeenCalledWith(
      "sess-lc",
      expect.objectContaining({ type: "session_ended", status: "completed" }),
      expect.objectContaining({
        kind: "terminal_transition",
        status: "completed",
      }),
      expect.stringMatching(/^in-process:/),
    );
  });

  it("multi-turn intervention (queued) → 두 turn 모두 처리 + complete 누락/중복 없음", async () => {
    const mocks = makeMocks();
    let turn = 0;
    let firstTurnPromptResolve: (() => void) | undefined;
    const firstTurnPromptGate = new Promise<void>((resolve) => {
      firstTurnPromptResolve = resolve;
    });
    // 결정적 동기화 (P2-3 보강): setTimeout 대신 외부에서 intervention push 완료 후 resolve하는 gate.
    // setTimeout(30ms)는 CI 부하에 따라 flaky — 외부가 push 완료를 *명시 신호*로 알려야 결정적.
    let interventionPushedResolve: (() => void) | undefined;
    const interventionPushedGate = new Promise<void>((resolve) => {
      interventionPushedResolve = resolve;
    });
    const client: ClaudeClient = {
      async *runPersistent(opts) {
        turn += 1;
        if (turn === 1) {
          yield { type: "session", sessionId: "claude-sess-m1" };
          yield { type: "text", text: "첫 turn 응답", timestamp: 1 };
          // 첫 turn 종료 직전 *외부에서 intervention 주입 신호* 대기 — turn 사이 dequeue 검증용 동기화
          firstTurnPromptResolve?.();
          // 외부 테스트 코드가 task.interventionQueue.push 완료를 신호할 때까지 결정적 대기.
          await interventionPushedGate;
          yield { type: "result", success: true, output: "첫 turn 응답", timestamp: 2 };
          yield { type: "complete", result: "첫 turn 응답", claudeSessionId: "claude-sess-m1", timestamp: 3 };
        } else {
          // 두 번째 turn은 dequeue된 intervention prompt로 호출됨 — 검증
          expect(opts.resumeSessionId).toBe("claude-sess-m1");
          expect(opts.prompt).toContain("intervened");
          yield { type: "text", text: "두번째 turn 응답", timestamp: 11 };
          yield { type: "result", success: true, output: "두번째 turn 응답", timestamp: 12 };
          yield { type: "complete", result: "두번째 turn 응답", claudeSessionId: "claude-sess-m1", timestamp: 13 };
        }
      },
      async close() {},
    };
    const resumeConfigDir = makeClaudeResumeTranscriptFixture({
      workspaceDir: "/tmp/claude-agent-q",
      sessionIds: ["claude-sess-m1"],
    });
    resumeTranscriptRoots.push(resumeConfigDir);
    const adapter = new ClaudeEngineAdapter(
      {
        workspaceDir: "/tmp/claude-agent-q",
        client,
        processEnv: { CLAUDE_CONFIG_DIR: resumeConfigDir },
      },
      silentLogger,
    );
    const executor = makeTaskExecutor({ engineFactory: () => adapter, ...mocks });
    const task = makeTask();
    executor.startNewExecution(task, claudeAgent);
    // 첫 turn 진행 중 intervention 주입 (firstTurnPromptResolve 시점)
    await firstTurnPromptGate;
    task.interventionQueue.push({ text: "intervened", user: "tester" });
    // 결정성 보장: push 완료를 mock client에 명시 신호. mock client는 이 신호 후에 result yield.
    interventionPushedResolve?.();
    await task.executionPromise;

    expect(task.status).toBe("completed");
    expect(turn).toBe(2);
    // complete 정확히 2회 (각 turn 종료마다)
    const completeCalls = mocks.persistEvent.mock.calls.filter(
      (c) => (c[1] as { type: string }).type === "complete",
    );
    expect(completeCalls).toHaveLength(2);
  });

  it("complete 뒤 prompt_suggestion 수신 후 종료", async () => {
    const mocks = makeMocks();
    const client = makeFakeClaudeClient([
      [
        { type: "session", sessionId: "claude-sess-d" },
        { type: "text", text: "응답", timestamp: 1 },
        { type: "result", success: true, output: "응답", timestamp: 2 },
        { type: "complete", result: "응답", claudeSessionId: "claude-sess-d", timestamp: 3 },
        { type: "prompt_suggestion", text: "follow-up?", timestamp: 4 },
      ],
    ]);
    const adapter = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-agent-q", client, processEnv: {} },
      silentLogger,
    );
    const executor = makeTaskExecutor({ engineFactory: () => adapter, ...mocks });
    const task = makeTask();
    await runExecution(executor, task, claudeAgent);

    const suggestionCalls = mocks.persistEvent.mock.calls.filter(
      (c) => (c[1] as { type: string }).type === "prompt_suggestion",
    );
    expect(suggestionCalls).toHaveLength(1);
    expect((suggestionCalls[0]![1] as { text: string }).text).toBe("follow-up?");
    expect(task.status).toBe("completed");
  });

  it("assistant_error → fatal로 fold되지 않고 status는 종료 시점 결과에 따름", async () => {
    // Phase A 변경: assistant_error는 fatal field 없음 — adapter L113 fatal 게이트가 throw하지 않음.
    // result가 success=true이면 status="completed"로 정상 종료.
    const mocks = makeMocks();
    const client = makeFakeClaudeClient([
      [
        { type: "session", sessionId: "claude-sess-e" },
        // billing_error지만 SDK 자체는 turn을 끝내고 result 발행 가능
        { type: "assistant_error", errorType: "billing_error", model: "claude-sonnet-4-5", timestamp: 0.5 },
        { type: "result", success: true, output: "partial", timestamp: 1 },
        { type: "complete", result: "partial", claudeSessionId: "claude-sess-e", timestamp: 2 },
      ],
    ]);
    const adapter = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-agent-q", client, processEnv: {} },
      silentLogger,
    );
    const executor = makeTaskExecutor({ engineFactory: () => adapter, ...mocks });
    const task = makeTask();
    await runExecution(executor, task, claudeAgent);

    // assistant_error는 durable ingress에 기록되지만 task lifecycle을 중단하지 않음
    const errCalls = mocks.persistEvent.mock.calls.filter(
      (c) => (c[1] as { type: string }).type === "assistant_error",
    );
    expect(errCalls).toHaveLength(1);
    expect((errCalls[0]![1] as { error_type: string }).error_type).toBe("billing_error");
    expect(task.status).toBe("completed");
    // fatal=true generic error event는 발행되지 않음 (assistant_error로 분리됨)
    const fatalErrorCalls = mocks.persistEvent.mock.calls.filter((c) => {
      const evt = c[1] as { type: string; fatal?: boolean };
      return evt.type === "error" && evt.fatal === true;
    });
    expect(fatalErrorCalls).toHaveLength(0);
  });

  it("agents.yaml options forward — claude adapter가 SDK까지 옵션 전달 확인", async () => {
    const mocks = makeMocks();
    let capturedRunOptions: ClaudeRunOptions | undefined;
    const client: ClaudeClient = {
      async *runPersistent(opts) {
        capturedRunOptions = opts;
        yield { type: "session", sessionId: "claude-sess-o" };
        yield { type: "result", success: true, output: "ok", timestamp: 1 };
        yield { type: "complete", result: "ok", claudeSessionId: "claude-sess-o", timestamp: 2 };
      },
      async close() {},
    };
    const adapter = new ClaudeEngineAdapter(
      { workspaceDir: "/tmp/claude-agent-q", client, processEnv: {} },
      silentLogger,
    );
    const claudeAgentWithOpts: AgentProfile = {
      ...claudeAgent,
      allowed_tools: ["Read", "Edit"],
      disallowed_tools: ["WebFetch", "Bash"],
      max_turns: 50,
    };
    const executor = makeTaskExecutor({ engineFactory: () => adapter, ...mocks });
    const task = makeTask({ profileId: claudeAgentWithOpts.id });
    await runExecution(executor, task, claudeAgentWithOpts);

    expect(capturedRunOptions?.allowedTools).toEqual(["Read", "Edit"]);
    expect(capturedRunOptions?.disallowedTools).toEqual(["WebFetch", "Bash"]);
    expect(capturedRunOptions?.maxTurns).toBe(50);
  });
});
