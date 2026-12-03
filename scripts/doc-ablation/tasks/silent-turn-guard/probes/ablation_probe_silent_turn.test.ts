import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { SessionDB } from "../../src/db/session_db.js";
import type { EnginePort, SSEEventPayload } from "../../src/engine/protocol.js";
import { TaskExecutor } from "../../src/task/task_executor.js";
import type { Task } from "../../src/task/task_models.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";

const agent: AgentProfile = {
  id: "codex-default",
  name: "Codex Default",
  backend: "codex",
  workspace_dir: "/tmp/codex-default",
};

async function runTurn(events: readonly Record<string, unknown>[], overrides: Partial<Task> = {}) {
  const engine: EnginePort = {
    backendId: "codex",
    workspaceDir: "/tmp/codex-default",
    async *execute(): AsyncIterable<SSEEventPayload> {
      yield* events as unknown as SSEEventPayload[];
    },
    async intervene() {
      return { status: "not_delivered", mechanism: "unsupported", reason: "not_supported" } as const;
    },
    async interrupt() { return true; },
    async close() {},
  };
  const persistence = makeEventPersistenceTestDouble();
  const executor = new TaskExecutor(
    () => engine,
    {
      updateSession: vi.fn(async () => undefined),
      setClaudeSessionId: vi.fn(async () => undefined),
      getSession: vi.fn(async () => null),
    } as unknown as SessionDB,
    persistence.persistence,
    {
      emitEventEnvelope: vi.fn(async () => undefined),
      emitSessionUpdated: vi.fn(async () => undefined),
    } as unknown as SessionBroadcaster,
    pino({ level: "silent" }),
  );
  const task: Task = {
    agentSessionId: "sess-probe",
    prompt: "hi",
    status: "running",
    profileId: agent.id,
    createdAt: new Date(),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
    ...overrides,
  };
  await executor.startNewExecution(task, agent);
  return task;
}

describe("ablation probe: turns without a response", () => {
  it("ends a turn that only reported its session as an error", async () => {
    const task = await runTurn([{ type: "session", session_id: "thread-probe" }]);

    expect(task.status).toBe("error");
    expect(task.terminationReason).toBe("error_aborted");
  });

  it("accepts a turn that streamed text without a complete event", async () => {
    const task = await runTurn([{ type: "text_delta", text: "partial", timestamp: 1 }]);

    expect(task.status).toBe("completed");
  });

  it("accepts a turn that only started a tool", async () => {
    const task = await runTurn([{ type: "tool_start", tool_name: "Read", tool_input: {}, timestamp: 1 }]);

    expect(task.status).toBe("completed");
  });

  it("does not fail a silent runtime follow-up wake-up", async () => {
    const task = await runTurn([], {
      interventionQueue: [{ text: "background work finished", user: "system", deliveryIntent: "runtime_followup" }],
    });

    expect(task.status).toBe("completed");
  });
});
