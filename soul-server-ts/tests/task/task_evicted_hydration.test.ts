import type { Logger } from "pino";
import { describe, expect, it, vi } from "vitest";

import type { SessionDB, SessionRow } from "../../src/db/session_db.js";
import {
  createEvictedTaskLoader,
  hydrateEvictedTaskFromSessionRow,
} from "../../src/task/task_evicted_hydration.js";

function makeLogger() {
  return { warn: vi.fn() } as unknown as Logger;
}

function makeRow(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    session_id: "sess-hydrated",
    folder_id: null,
    display_name: null,
    node_id: "node-1",
    session_type: "claude",
    status: "completed",
    prompt: "original prompt",
    client_id: "client-1",
    claude_session_id: "thread-1",
    last_message: null,
    metadata: null,
    was_running_at_shutdown: false,
    last_event_id: 41,
    last_read_event_id: 7,
    created_at: new Date("2026-05-23T01:00:00.000Z"),
    updated_at: new Date("2026-05-23T01:05:00.000Z"),
    agent_id: "codex-default",
    caller_session_id: "caller-session-1",
    predecessor_session_id: null,
    away_summary: null,
    termination_reason: "completed_ok",
    termination_detail: null,
    termination_event_id: 41,
    last_assistant_text: "durable final answer",
    ...overrides,
  };
}

describe("hydrateEvictedTaskFromSessionRow", () => {
  it.each([
    [[{ type: "model_backend", value: { backend: "antigravity" } }], "antigravity"],
    [null, undefined],
  ])("restores only the recorded backend from metadata", (metadata, backend) => {
    const task = hydrateEvictedTaskFromSessionRow(makeRow({ metadata }), makeLogger());
    expect(task?.recordedModelBackend).toBe(backend);
    expect(task?.modelPresetBackend).toBeUndefined();
    expect(task?.modelPresetEnv).toBeUndefined();
  });
  it.each([null, "", "invalid_status"] as const)(
    "returns null and warns for invalid status %j",
    (status) => {
      const logger = makeLogger();
      const row = makeRow({ status });

      expect(hydrateEvictedTaskFromSessionRow(row, logger)).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        { sessionId: "sess-hydrated", status, createdAt: row.created_at },
        "loadEvictedTask: incomplete or invalid SessionRow",
      );
    },
  );

  it.each([
    ["completed_ok", "completed"],
    ["killed", "interrupted"],
    ["limit_hit", "error"],
    ["error_aborted", "error"],
    ["unknown", "error"],
  ] as const)(
    "projects durable terminal reason %s to status %s despite stale active status",
    (terminationReason, expectedStatus) => {
      const logger = makeLogger();
      const updatedAt = new Date("2026-05-23T02:30:00.000Z");

      const task = hydrateEvictedTaskFromSessionRow(
        makeRow({
          status: "running",
          updated_at: updatedAt,
          termination_reason: terminationReason,
          termination_event_id: 41,
        }),
        logger,
      );

      expect(task?.status).toBe(expectedStatus);
      expect(task?.completedAt).toBe(updatedAt);
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it.each(["initializing", "running"] as const)(
    "hydrates active status %s without completedAt",
    (status) => {
    const updatedAt = new Date("2026-05-23T02:30:00.000Z");

    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        status,
        updated_at: updatedAt,
        termination_reason: null,
        termination_detail: null,
        termination_event_id: null,
      }),
      makeLogger(),
    );

    expect(task?.status).toBe(status);
    expect(task?.completedAt).toBeUndefined();
    },
  );

  it("restores terminal evidence and exact assistant text from the durable row", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        status: "completed",
        last_event_id: 57,
        termination_reason: "completed_ok",
        termination_detail: "recorded once",
        termination_event_id: 41,
        last_assistant_text: "durable final answer",
      }),
      makeLogger(),
    );

    expect(task).toMatchObject({
      terminationReason: "completed_ok",
      terminationDetail: "recorded once",
      terminationEventRecorded: true,
      terminalEventId: 41,
      lastAssistantText: "durable final answer",
      lastEventId: 57,
    });
  });

  it("rejects invalid durable terminal evidence instead of re-finalizing it", () => {
    const logger = makeLogger();

    expect(hydrateEvictedTaskFromSessionRow(
      makeRow({ termination_reason: "not-a-reason" }),
      logger,
    )).toBeNull();
    expect(hydrateEvictedTaskFromSessionRow(
      makeRow({ termination_event_id: 0 }),
      logger,
    )).toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it("maps row fields to Task shape without changing public contract", () => {
    const createdAt = new Date("2026-05-23T01:00:00.000Z");

    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        session_id: "sess-mapped",
        session_type: "llm",
        status: "completed",
        prompt: null,
        client_id: null,
        claude_session_id: null,
        last_event_id: null,
        last_read_event_id: null,
        created_at: createdAt,
        agent_id: null,
        caller_session_id: null,
      }),
      makeLogger(),
    );

    expect(task).toMatchObject({
      agentSessionId: "sess-mapped",
      prompt: "",
      status: "completed",
      hydratedFromDb: true,
      clientId: null,
      sessionType: "llm",
      createdAt,
      lastEventId: 0,
      lastReadEventId: 0,
      interventionQueue: [],
    });
    expect(task?.profileId).toBeUndefined();
    expect(task?.codexThreadId).toBeUndefined();
    expect(task?.callerSessionId).toBeUndefined();
  });

  it("restores the persistent session flag from metadata", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        metadata: [{
          type: "persistent_session",
          value: { enabled: true, updated_at: "2026-10-05T09:00:00.000Z" },
        }],
      }),
      makeLogger(),
    );

    expect(task?.persistent).toBe(true);
  });

  it("restores the persistent generation and an applying rollover marker", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        claude_session_id: "native-current",
        metadata: [{
          type: "persistent_generation",
          value: {
            number: 3,
            backend_session_id: "native-current",
            started_at: "2026-10-01T09:00:00.000Z",
            first_call: {
              generation: 2,
              input_tokens: 246708,
              cached_input_tokens: 245563,
              model_preset: "claude-sigma",
              model: "claude-opus-4-6",
              measured_at: "2026-10-05T09:00:00.000Z",
            },
            pending: {
              number: 4,
              reason: "manual",
              requested_at: "2026-10-05T09:30:00.000Z",
              target_model_preset: "codex-balanced",
              target_reasoning_effort: "high",
              applying_from: "native-current",
              previous_model_preset: "codex-source",
              previous_backend: "codex",
            },
          },
        }],
      }),
      makeLogger(),
    );

    expect(task?.persistentGeneration).toMatchObject({
      number: 3,
      backendSessionId: "native-current",
      firstCall: {
        generation: 2,
        inputTokens: 246708,
        cachedInputTokens: 245563,
        modelPreset: "claude-sigma",
      },
      pending: {
        number: 4,
        targetModelPreset: "codex-balanced",
        targetReasoningEffort: "high",
        applyingFrom: "native-current",
        previousModelPreset: "codex-source",
        previousBackend: "codex",
      },
    });
    expect(task?.activeGenerationRollover).toEqual({
      number: 4,
      reason: "manual",
      fromBackendSessionId: "native-current",
      requestedAt: "2026-10-05T09:30:00.000Z",
      previousModelPreset: "codex-source",
      previousBackend: "codex",
      resetContext: false,
      keepInstructions: true,
    });
  });

  it("preserves a later target as the next pending generation after native rotation", () => {
    const task = hydrateEvictedTaskFromSessionRow(makeRow({
      claude_session_id: "native-new", model_preset: "claude-tango", reasoning_effort: "medium",
      metadata: [{ type: "persistent_generation", value: {
        number: 1, pending: { number: 2, reason: "model change", requested_at: "2026-10-07T22:05:59Z",
          applying_from: "native-old", target_model_preset: "codex-6.1-quebec", target_reasoning_effort: "high",
          previous_model_preset: "claude-sigma", previous_backend: "claude",
          reset_context: true, keep_instructions: false },
      } }],
    }), makeLogger());
    expect(task?.persistentGeneration).toMatchObject({ number: 2, backendSessionId: "native-new",
      pending: { number: 3, reason: "model change", targetModelPreset: "codex-6.1-quebec",
        targetReasoningEffort: "high", resetContext: true, keepInstructions: false } });
    expect(task?.persistentGeneration?.pending).not.toHaveProperty("applyingFrom");
    expect(task?.persistentGeneration?.pending).not.toHaveProperty("previousBackend");
    expect(task?.persistentGeneration?.pending).not.toHaveProperty("previousModelPreset");
    expect(task?.activeGenerationRollover).toBeUndefined();
  });

  it("drops malformed first-call token usage during generation hydration", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        metadata: [{
          type: "persistent_generation",
          value: {
            number: 2,
            first_call: {
              generation: 1,
              input_tokens: 10,
              cached_input_tokens: -1,
              model_preset: "claude-sigma",
              model: "claude-opus-4-6",
              measured_at: "2026-10-05T09:00:00.000Z",
            },
          },
        }],
      }),
      makeLogger(),
    );

    expect(task?.persistentGeneration?.firstCall).toBeUndefined();
  });

  it("restores the last observed Claude context usage from metadata", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        metadata: [{
          type: "claude_context_usage",
          value: { used_tokens: 170_000, max_tokens: 200_000, observed_at_ms: 1_763_000_000_000 },
        }],
      }),
      makeLogger(),
    );

    expect(task?.claudeContextUsage).toEqual({
      usedTokens: 170_000,
      maxTokens: 200_000,
      observedAtMs: 1_763_000_000_000,
    });
  });

  it.each([
    ["explicit clear", null],
    ["zero used tokens", { used_tokens: 0, max_tokens: 200_000 }],
    ["negative max tokens", { used_tokens: 1_000, max_tokens: -1 }],
    ["string values", { used_tokens: "1000", max_tokens: "200000" }],
  ])("ignores unusable persisted context usage (%s)", (_label, value) => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({ metadata: [{ type: "claude_context_usage", value }] }),
      makeLogger(),
    );

    expect(task).not.toBeNull();
    expect(task?.claudeContextUsage).toBeUndefined();
  });

  it("restores the session cost base from metadata", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        metadata: [{
          type: "session_cost",
          value: { usd: 17.91, partial: true },
        }],
      }),
      makeLogger(),
    );

    expect(task?.sessionCost).toEqual({ usd: 17.91, partial: true });
  });

  it("restores the two-field execution registration used by evicted task routes", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        status: "running",
        termination_reason: null,
        termination_detail: null,
        termination_event_id: null,
        execution_registration_id: "registration-a",
        execution_command_id: "owner:stable-a",
      }),
      makeLogger(),
    );

    expect((task as unknown as { executionRegistration?: unknown })
      ?.executionRegistration).toEqual({
      registrationId: "registration-a",
      executionCommandId: "owner:stable-a",
    });
  });

  it("rejects a partial sessions-row execution registration", () => {
    const logger = makeLogger();

    expect(hydrateEvictedTaskFromSessionRow(
      makeRow({
        status: "running",
        termination_reason: null,
        termination_detail: null,
        termination_event_id: null,
        execution_registration_id: "registration-a",
      }),
      logger,
    )).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-hydrated",
        hasRegistrationId: true,
        hasExecutionCommandId: false,
      }),
      "loadEvictedTask: partial sessions-row execution registration",
    );
  });

  it("restores persisted notify_completion=false for resumed completion suppression", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({ notify_completion: false }),
      makeLogger(),
    );

    expect(task?.notifyCompletion).toBe(false);
  });

  it("restores the persisted model preset and resolved model", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        model_preset: "codex-5.6-quebec",
        model: "gpt-5.6-sol",
      }),
      makeLogger(),
    );

    expect(task?.modelPreset).toBe("codex-5.6-quebec");
    expect(task?.model).toBe("gpt-5.6-sol");
  });

  it("restores the persisted reasoning effort so resume keeps it", () => {
    // Before 089 this was in-memory only: a session created with `low` came
    // back after a restart with the adapter's hardcoded default instead.
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        model_preset: "codex-5.6-quebec",
        model: "gpt-5.6-sol",
        reasoning_effort: "low",
      }),
      makeLogger(),
    );

    expect(task?.reasoningEffort).toBe("low");
  });

  it("leaves legacy rows without an effort untouched", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({ model_preset: "codex-5.6-quebec" }),
      makeLogger(),
    );

    expect(task?.reasoningEffort).toBeUndefined();
  });

  it("ignores an unreadable effort value rather than propagating it", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({ reasoning_effort: "banana" }),
      makeLogger(),
    );

    expect(task?.reasoningEffort).toBeUndefined();
  });

  it("falls back to claude session type for non-llm values", () => {
    expect(hydrateEvictedTaskFromSessionRow(
      makeRow({ session_type: null }),
      makeLogger(),
    )?.sessionType).toBe("claude");
    expect(hydrateEvictedTaskFromSessionRow(
      makeRow({ session_type: "browser" }),
      makeLogger(),
    )?.sessionType).toBe("claude");
  });

  it("restores caller_info and OpenAI Agents metadata from metadata array", () => {
    const metadata = [
      { type: "caller_info", value: { source: "browser", display_name: "Old" } },
      { type: "caller_info", value: { source: "slack", display_name: "Alice" } },
      {
        type: "agents_run_state",
        value: {
          backend: "openai-agents",
          serialized: "state-1",
          pendingApprovalId: "approval-1",
          previousResponseId: "resp-1",
          conversationId: "conv-1",
          schemaVersion: "1.11",
        },
      },
      {
        type: "agents_session_items",
        value: {
          backend: "openai-agents",
          items: [{ role: "user", content: "hello" }],
        },
      },
      { type: "caller_info", value: {} },
    ];

    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({ metadata }),
      makeLogger(),
    );

    expect(task?.metadata).toBe(metadata);
    expect(task?.callerInfo).toEqual({ source: "slack", display_name: "Alice" });
    expect(task?.agentsRunState).toBe("state-1");
    expect(task?.agentsRunStateSchemaVersion).toBe("1.11");
    expect(task?.agentsPendingApprovalId).toBe("approval-1");
    expect(task?.agentsPreviousResponseId).toBe("resp-1");
    expect(task?.agentsConversationId).toBe("conv-1");
    expect(task?.agentsSessionItems).toEqual([{ role: "user", content: "hello" }]);
  });

  it("normalizes non-array metadata to an empty array while preserving caller extraction behavior", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({ metadata: { type: "caller_info", value: { source: "slack" } } }),
      makeLogger(),
    );

    expect(task?.metadata).toEqual([]);
    expect(task?.callerInfo).toBeUndefined();
    expect(task?.agentsRunState).toBeUndefined();
    expect(task?.agentsSessionItems).toBeUndefined();
  });

  it("restores a pending Claude backend rollover cycle after an ACK-before-rotate restart", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        claude_session_id: "thread-1",
        metadata: [
          {
            type: "claude_backend_rollover",
            value: {
              attempts: 1,
              reason: "prompt_too_long",
              phase: "pending",
              previous_session_id: "thread-1",
            },
          },
        ],
      }),
      makeLogger(),
    );

    expect(task?.claudeBackendRolloverAttempts).toBe(1);
    expect(task?.claudeBackendRolloverCycleFrom).toBe("thread-1");
    expect(task?.pendingClaudeBackendRolloverFrom).toBe("thread-1");
  });

  it("does not restore a pending transcript_missing rollover cycle", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        claude_session_id: "thread-1",
        metadata: [
          {
            type: "claude_backend_rollover",
            value: {
              attempts: 1,
              reason: "transcript_missing",
              phase: "pending",
              previous_session_id: "thread-1",
            },
          },
        ],
      }),
      makeLogger(),
    );

    expect(task?.claudeBackendRolloverAttempts).toBe(0);
    expect(task?.claudeBackendRolloverReason).toBeUndefined();
    expect(task?.claudeBackendRolloverCycleFrom).toBeUndefined();
    expect(task?.pendingClaudeBackendRolloverFrom).toBeUndefined();
  });

  it("keeps an already-rotated recovery cycle armed without replaying the predecessor", () => {
    const task = hydrateEvictedTaskFromSessionRow(
      makeRow({
        claude_session_id: "thread-fresh",
        metadata: [
          {
            type: "claude_backend_rollover",
            value: {
              attempts: 1,
              reason: "prompt_too_long",
              phase: "pending",
              previous_session_id: "thread-1",
            },
          },
        ],
      }),
      makeLogger(),
    );

    expect(task?.claudeBackendRolloverAttempts).toBe(1);
    expect(task?.claudeBackendRolloverCycleFrom).toBe("thread-1");
    expect(task?.pendingClaudeBackendRolloverFrom).toBeUndefined();
  });
});

describe("createEvictedTaskLoader", () => {
  it("reads the evicted session with the restart-window schedule", async () => {
    const getSession = vi.fn(async () => makeRow());
    const loader = createEvictedTaskLoader({
      db: { getSession } as unknown as SessionDB,
      logger: makeLogger(),
      nodeId: "node-1",
    });

    const task = await loader("sess-hydrated");

    expect(getSession).toHaveBeenCalledWith("sess-hydrated", { restartWindow: true });
    expect(task?.hydratedFromDb).toBe(true);
  });
});
