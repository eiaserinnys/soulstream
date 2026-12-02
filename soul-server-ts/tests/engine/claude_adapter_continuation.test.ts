import { describe, expect, it, vi } from "vitest";
import pino from "pino";

import {
  ClaudeEngineAdapter,
  type ClaudeClient,
  type ClaudeClientEvent,
  type ClaudeRunOptions,
} from "../../src/engine/claude_adapter.js";

const continuation = "계정 한도로 직전 응답이 끊겼습니다. 이미 끝낸 도구 작업은 반복하지 말고 남은 작업을 이어서 하세요.";
const writeEvents: ClaudeClientEvent[] = [
  { type: "tool_start", toolName: "mcp__soulstream__create_agent_session", toolUseId: "create", toolInput: { agent_id: "worker" } },
  { type: "tool_result", toolUseId: "create", result: [{ type: "text", text: '{"agent_session_id":"child-123"}' }] },
  { type: "tool_start", toolName: "mcp__soulstream__update_card_now", toolUseId: "update", toolInput: { now: "작업 중" } },
  { type: "tool_result", toolUseId: "update", result: "저장됨" },
  { type: "tool_start", toolName: "Read", toolUseId: "read", toolInput: { file_path: "private.txt" } },
  { type: "tool_result", toolUseId: "read", result: "읽기 결과" },
  { type: "tool_start", toolName: "mcp__soulstream__send_message_to_session", toolUseId: "send", toolInput: { text: "안녕" } },
];

function makeHarness(events: ClaudeClientEvent[], resume: boolean) {
  const attempts: ClaudeRunOptions[] = [];
  let execution = 0;
  const client: ClaudeClient = {
    async *run() {},
    async *runPersistent(options, signal) {
      execution += 1;
      if (execution === 1) {
        yield { type: "tool_start", toolName: "Write", toolUseId: "old", toolInput: { file_path: "old.txt" } };
        yield { type: "tool_result", toolUseId: "old", result: "old result" };
        yield { type: "complete", result: "done" };
        return;
      }
      for (const event of events) yield event;
      options.onAccountQueryStarted?.();
      await options.onAccountQueryClosed?.("account_switch");
      const decision = await options.onAccountRateLimit!({
        info: { rateLimitType: "five_hour" },
        ...(resume ? { sessionId: "backend-session" } : {}),
        inputUuid: "turn-2",
        inputDelivery: resume ? "delivered" : "not_sent",
      }, signal);
      if (decision.kind !== "switch") throw new Error("expected switch");
      attempts.push({ ...options, ...decision.options });
      await attempts[0]!.onAccountQueryClosed?.();
      yield { type: "complete", result: "done" };
    },
    async close() {},
  };
  const accountPort = {
    select: vi.fn(async (input: { exclude_ids: string[] }) => ({
      account_id: input.exclude_ids.length ? "account-b" : "account-a",
      config_dir: "/tmp/account",
      available_count: input.exclude_ids.length ? 1 : 2,
    })),
    reject: vi.fn(async () => undefined),
    reportAuthFailure: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
  };
  const engine = new ClaudeEngineAdapter({
    workspaceDir: "/tmp/claude-work",
    processEnv: { PATH: "/usr/bin" },
    claudeAccountPoolEnabled: true,
    claudeAccountTurnPort: accountPort as never,
    persistentSessionRegistry: { acquire: () => client, close: vi.fn(), release: vi.fn(), reserve: vi.fn() } as never,
  }, pino({ level: "silent" }));
  const run = async (inputUuid: string) => {
    for await (const _ of engine.execute({
      agentSessionId: "session-a", inputUuid, prompt: "원래 입력", model: "test-model",
      claudeAccountPoolTarget: true,
    })) {}
  };
  return { attempts, run };
}

function expectWrites(prompt: string) {
  expect(prompt).toContain("## 끊기기 전 이 턴의 쓰기");
  const create = prompt.indexOf("결과 받음: mcp__soulstream__create_agent_session");
  const update = prompt.indexOf("결과 받음: mcp__soulstream__update_card_now");
  const send = prompt.indexOf("결과 못 받음: mcp__soulstream__send_message_to_session");
  expect(create).toBeGreaterThan(-1);
  expect(update).toBeGreaterThan(create);
  expect(send).toBeGreaterThan(update);
  expect(prompt).toContain("agent_session_id=child-123");
  expect(prompt).toContain("저장됨");
  expect(prompt).toContain("다시 부르기 전에 반영됐는지 먼저 확인한다");
  expect(prompt).not.toContain("private.txt");
  expect(prompt).not.toContain("old.txt");
}

describe("account switch continuation receipt", () => {
  it("keeps the parent Agent and excludes sidechain calls and results from the receipt", async () => {
    const events: ClaudeClientEvent[] = [
      { type: "tool_start", toolName: "mcp__soulstream__create_agent_session", toolUseId: "create", toolInput: {} },
      { type: "tool_result", toolUseId: "create", result: '{"agent_session_id":"child-123"}' },
      { type: "tool_start", toolName: "Agent", toolUseId: "agent-1", toolInput: { prompt: "조사" } },
      ...Array.from({ length: 25 }, (_, index): ClaudeClientEvent[] => [
        { type: "tool_start", toolName: "Bash", toolUseId: `child-${index}`, parentToolUseId: "agent-1", toolInput: { command: `child-command-${index}` } },
        { type: "tool_result", toolUseId: `child-${index}`, result: `child-result-${index}` },
      ]).flat(),
      { type: "tool_result", toolUseId: "agent-1", result: "조사 완료" },
    ];
    const harness = makeHarness(events, true);
    await harness.run("turn-1");
    await harness.run("turn-2");
    const prompt = harness.attempts[0]!.prompt;
    expect(prompt).toContain("agent_session_id=child-123");
    expect(prompt).toContain("결과 받음: Agent");
    expect(prompt).toContain("조사 완료");
    expect(prompt).not.toContain("child-command");
    expect(prompt).not.toContain("child-result");
    expect(prompt).not.toContain("생략");
  });

  it("includes this execution's writes on resume, excluding reads and earlier executions", async () => {
    const harness = makeHarness(writeEvents, true);
    await harness.run("turn-1");
    await harness.run("turn-2");
    expect(harness.attempts[0]?.prompt.startsWith(continuation)).toBe(true);
    expectWrites(harness.attempts[0]!.prompt);
    expect(harness.attempts[0]?.resumeSessionId).toBe("backend-session");
  });

  it("keeps the existing continuation unchanged when there are only reads", async () => {
    const harness = makeHarness(writeEvents.filter((event) => "toolUseId" in event && event.toolUseId === "read"), true);
    await harness.run("turn-1");
    await harness.run("turn-2");
    expect(harness.attempts[0]?.prompt).toBe(continuation);
  });

  it("includes the same receipt when switching without a resume session", async () => {
    const harness = makeHarness(writeEvents, false);
    await harness.run("turn-1");
    await harness.run("turn-2");
    expect(harness.attempts[0]?.prompt.startsWith("원래 입력")).toBe(true);
    expectWrites(harness.attempts[0]!.prompt);
    expect(harness.attempts[0]?.resumeSessionId).toBeUndefined();
  });
});
