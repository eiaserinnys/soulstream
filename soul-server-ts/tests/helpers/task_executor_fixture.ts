import pino from "pino";
import { vi } from "vitest";

import type { ExecutionContextBuilder } from "../../src/context/context_builder.js";
import type { SessionDB } from "../../src/db/session_db.js";
import type { CompletionNotifier } from "../../src/task/completion_notifier.js";
import { TaskExecutor, type TaskExecutorOptions } from "../../src/task/task_executor.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";
import { makeEventPersistenceTestDouble } from "../task/event_persistence_test_double.js";

export function makeTaskExecutor(overrides: Partial<TaskExecutorOptions> = {}): TaskExecutor {
  return new TaskExecutor({
    ...overrides,
    engineFactory: overrides.engineFactory ?? (() => {
      throw new Error("no engine in this test");
    }),
    db: overrides.db ?? {
      updateSession: vi.fn(async () => undefined),
      setClaudeSessionId: vi.fn(async () => undefined),
      getSession: vi.fn(async () => null),
    } as unknown as SessionDB,
    persistence: overrides.persistence ?? makeEventPersistenceTestDouble().persistence,
    broadcaster: overrides.broadcaster ?? {
      emitEventEnvelope: vi.fn(async () => undefined),
      emitSessionUpdated: vi.fn(async () => undefined),
    } as unknown as SessionBroadcaster,
    logger: overrides.logger ?? pino({ level: "silent" }),
    contextBuilder: overrides.contextBuilder ?? makeInertContextBuilder(),
    completionNotifier: overrides.completionNotifier ?? makeInertCompletionNotifier(),
  });
}

function makeInertContextBuilder(): ExecutionContextBuilder {
  return {
    build: async () => undefined,
    buildFollowupContext: async () => undefined,
    buildSystemPrompt: async () => undefined,
    buildBackendRolloverContext: async () => ({ contextItems: [] }),
    buildGenerationContext: async () => {
      throw new Error("Execution context builder is required for generation rollover");
    },
  } as unknown as ExecutionContextBuilder;
}

function makeInertCompletionNotifier(): CompletionNotifier {
  return { notify: async () => undefined, notifyForDelete: async () => true };
}
