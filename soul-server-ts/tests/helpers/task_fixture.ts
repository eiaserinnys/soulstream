import type { EnginePort } from "../../src/engine/protocol.js";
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
