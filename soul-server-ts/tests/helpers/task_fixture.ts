import { vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import type { EnginePort } from "../../src/engine/protocol.js";
import type { TaskExecutor } from "../../src/task/task_executor.js";
import type { Task } from "../../src/task/task_models.js";

export function makeTaskFixture(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "sess-1",
    prompt: "hi",
    status: "running",
    createdAt: new Date(),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
    ...overrides,
  };
}

export async function runExecution(executor: TaskExecutor, task: Task, profile: AgentProfile): Promise<void> {
  executor.startNewExecution(task, profile);
  await task.executionPromise;
}

export function makeCodexEngine<Extra extends object>(
  execute: EnginePort["execute"],
  overrides?: Extra & Partial<EnginePort>,
): EnginePort & Extra {
  return {
    backendId: "codex",
    workspaceDir: "/tmp/codex-default",
    intervene: async () => ({ status: "not_delivered", mechanism: "unsupported", reason: "not_supported" } as const),
    execute,
    interrupt: async () => true,
    close: async () => {},
    ...overrides,
  } as EnginePort & Extra;
}

export function makeClaudeEngine<Extra extends object>(
  execute: EnginePort["execute"],
  overrides?: Extra & Partial<EnginePort>,
): EnginePort & Extra {
  return makeCodexEngine<Extra>(execute, {
    backendId: "claude",
    workspaceDir: "/tmp/claude-agent-q",
    ...overrides,
  } as Extra & Partial<EnginePort>);
}

export function makeDeliveryRecorder<Extra extends object>(overrides?: Extra) {
  return {
    recordRunnerHandoff: vi.fn(async () => undefined),
    recordTurnStarted: vi.fn().mockResolvedValue(undefined),
    recordConsumed: vi.fn().mockResolvedValue(undefined),
    discardIfConsumed: vi.fn().mockResolvedValue(false),
    recordRuntimeFollowupRelationConsumed: vi.fn().mockResolvedValue(false),
    recordConsumptionFailure: vi.fn().mockResolvedValue(undefined),
    recordAdmissionFailure: vi.fn().mockResolvedValue(undefined),
    ...(overrides as Extra),
  };
}
