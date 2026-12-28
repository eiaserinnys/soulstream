import { nativeUsageProvider } from "../../src/task/usage_provider.js";
import { finalizeTaskTermination } from "../../src/task/task_termination.js";
import { launchAntigravityProcess } from "../../src/engine/antigravity/process.js";
import { AntigravityEventMapper } from "../../src/engine/antigravity/events.js";
import { mapAppServerNotification } from "../../src/engine/codex_app_server/event_mapper.js";
import type { Logger } from "pino";
import { describe, expect, it, vi } from "vitest";

import type { EventPersistence } from "../../src/db/event_persistence.js";
import { attachClaudeBackgroundProvenance } from
  "../../src/engine/claude_background_provenance.js";
import type { SSEEventPayload } from "../../src/engine/protocol.js";
import { TaskEngineEventPublisher } from "../../src/task/task_engine_event_publisher.js";
import type { Task } from "../../src/task/task_models.js";
import { TransientEventLogAggregator } from
  "../../src/task/transient_event_log_aggregator.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";
import type { EventOutboxSessionEffect } from
  "../../src/upstream/event_outbox_session_effect.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    profileId: "agent-1",
    lastEventId: 7,
    executionRegistration: {
      registrationId: "registration:sess-1",
      executionCommandId: "command:sess-1",
    },
    ...overrides,
  });
}

function makePublisherDeps() {
  const enqueueEvent = vi.fn<(
    sessionId: string,
    event: SSEEventPayload,
    explicitEffect?: EventOutboxSessionEffect,
    registrationId?: string | null,
  ) => Promise<{ source_seq: number }>>(async () => ({ source_seq: 42 }));
  const enqueueMetadataEffect = vi.fn(async () => null);
  const handleSideEffects = vi.fn(async () => undefined);
  const persistence = {
    enqueueEvent,
    enqueueMetadataEffect,
    handleSideEffects,
  } as unknown as EventPersistence;

  const emitEventEnvelope = vi.fn(async () => undefined);
  const broadcaster = {
    emitEventEnvelope,
  } as unknown as SessionBroadcaster;

  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
  } as unknown as Logger;

  return {
    broadcaster,
    emitEventEnvelope,
    handleSideEffects,
    enqueueMetadataEffect,
    logger,
    enqueueEvent,
    persistence,
  };
}

describe("TaskEngineEventPublisher", () => {
  it.each([["en", "Settings"], ["ko", "설정"], ["ja", "設定"], ["zh-Hans", "设置"]] as const)(
    "reports unavailable accounts in %s without limit recovery", async (replyLanguage, text) => {
      const publisher = new TaskEngineEventPublisher(makePublisherDeps());
      const task = makeTask({ replyLanguage, pendingTerminationHint: "limit_hit", rateLimitStopInfo: { resetsAt: "old" } });
      await publisher.publishEngineEvent(task, {
        type: "error", error_code: "claude_account_unavailable", fatal: true,
      } as SSEEventPayload);
      expect(task.pendingTerminationHint).toBe("error_aborted");
      expect(task.pendingTerminationDetail).toContain(text);
      expect(task.rateLimitStopInfo).toBeUndefined();
    },
  );

  it.each([["en", "sign in again"], ["ko", "로그인"], ["ja", "ログイン"], ["zh-Hans", "登录"]] as const)(
    "records sign-in in %s even after a rejected alert", async (replyLanguage, text) => {
      const publisher = new TaskEngineEventPublisher(makePublisherDeps());
      const task = makeTask({ replyLanguage });
      await publisher.publishEngineEvent(task, { type: "credential_alert", status: "rejected" } as SSEEventPayload);
      await publisher.publishEngineEvent(task, {
        type: "error", error_code: "claude_accounts_need_relogin", fatal: true,
      } as SSEEventPayload);
      expect(task.pendingTerminationHint).toBe("error_aborted");
      expect(task.pendingTerminationDetail).toContain(text);
      expect(task.rateLimitStopInfo).toBeUndefined();
    },
  );

  it("captures terminal rate-limit metadata for the completion notification", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "error",
      error_code: "claude_rate_limit_stop_failure",
      rate_limit_type: "seven_day",
      resets_at: "2026-10-01T00:00:00.000Z",
    } as SSEEventPayload);

    expect(task.rateLimitStopInfo).toEqual({
      rateLimitType: "seven_day",
      resetsAt: "2026-10-01T00:00:00.000Z",
    });
  });

  it.each(["claude_rate_limit_stop_failure", "claude_gateway_usage_limit"])(
    "records a limit termination hint from %s without a credential alert", async (errorCode) => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "error",
      error_code: errorCode,
      message: "Claude account pool exhausted",
      fatal: true,
    } as SSEEventPayload);

    expect(task.pendingTerminationHint).toBe("limit_hit");
  });

  it("captures terminal rate-limit metadata from Codex usage-limit errors", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "error",
      error_code: "codex_usage_limit_exceeded",
      rate_limit_type: "seven_day",
      resets_at: "2026-09-26T08:23:50.000Z",
    } as SSEEventPayload);

    expect(task.rateLimitStopInfo).toEqual({
      rateLimitType: "seven_day",
      resetsAt: "2026-09-26T08:23:50.000Z",
    });
  });

  it("captures reset metadata from Antigravity quota errors without a rate-limit type", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "error",
      error_code: "antigravity_quota_exceeded",
      resets_at: "2026-10-31T21:42:58.000Z",
    } as SSEEventPayload);

    expect(task.rateLimitStopInfo).toEqual({
      resetsAt: "2026-10-31T21:42:58.000Z",
    });
  });

  it("enqueues a persistent event without worker broadcast, then runs side effects", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();
    const event = {
      type: "assistant_message",
      content: "hello",
      timestamp: 1,
    } as SSEEventPayload;

    await publisher.publishEngineEvent(task, event);

    expect(deps.enqueueEvent).toHaveBeenCalledWith(
      "sess-1",
      event,
      undefined,
      "registration:sess-1",
    );
    expect(task.lastEventId).toBe(7);
    expect((event as Record<string, unknown>)._event_id).toBeUndefined();
    expect(deps.emitEventEnvelope).not.toHaveBeenCalled();
    expect(deps.handleSideEffects).toHaveBeenCalledWith("sess-1", event, task);
    expect(deps.enqueueEvent.mock.invocationCallOrder[0]!).toBeLessThan(
      deps.handleSideEffects.mock.invocationCallOrder[0]!,
    );
    expect(deps.logger.info).not.toHaveBeenCalled();
  });

  it("carries semantic dedupe through durable ingress and clears the internal field", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({ lastEventId: 99 });
    const event = {
      type: "assistant_message",
      content: "resume replay",
      timestamp: 1,
      _dedupe_key: "claude-sdk:assistant:msg-1:0",
    } as unknown as SSEEventPayload;

    await publisher.publishEngineEvent(task, event);

    expect(task.lastEventId).toBe(99);
    expect((event as Record<string, unknown>)._event_id).toBeUndefined();
    expect((event as Record<string, unknown>)._dedupe_key).toBeUndefined();
    expect(deps.emitEventEnvelope).not.toHaveBeenCalled();
    expect(deps.handleSideEffects).toHaveBeenCalledWith("sess-1", event, task);
  });

  it("captures only the first session id and still publishes every session event", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "session",
      session_id: "thr-first",
    } as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "session",
      session_id: "thr-second",
    } as SSEEventPayload);

    expect(task.codexThreadId).toBe("thr-first");
    expect(deps.enqueueEvent).toHaveBeenCalledTimes(2);
    expect(deps.enqueueEvent.mock.calls.map((call) => call[2])).toEqual([
      { kind: "set_backend_session_id", backend_session_id: "thr-first" },
      undefined,
    ]);
    expect(deps.emitEventEnvelope).not.toHaveBeenCalled();
    expect(deps.handleSideEffects).toHaveBeenCalledTimes(2);
    expect(task.lastEventId).toBe(7);
  });

  it("rotates a lost resume only when its predecessor matches the captured ID", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({ codexThreadId: "old" });
    await publisher.publishEngineEvent(task, { type: "session", session_id: "ignored", resume_lost_from: "other" } as SSEEventPayload);
    expect(task.codexThreadId).toBe("old");
    expect(deps.enqueueEvent.mock.calls[0]?.[2]).toBeUndefined();
    await publisher.publishEngineEvent(task, { type: "session", session_id: "new", resume_lost_from: "old" } as SSEEventPayload);
    expect(task.codexThreadId).toBe("new");
    expect(deps.enqueueEvent.mock.calls[1]?.[2]).toEqual({ kind: "rotate_backend_session_id", expected_backend_session_id: "old", backend_session_id: "new" });
    expect(deps.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "sess-1" }), expect.stringContaining("without its previous context"));
  });

  it("records the replacement Antigravity conversation after resume is lost", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({ codexThreadId: "old", modelPresetBackend: "antigravity",
      metadata: [{ type: "antigravity_default_conversation", value: "old" }] });
    await publisher.publishEngineEvent(task, {
      type: "session", session_id: "new", resume_lost_from: "old",
    } as SSEEventPayload);
    expect(task.codexThreadId).toBe("new");
    expect(task.metadata).toContainEqual({ type: "antigravity_default_conversation", value: "new" });
    expect(deps.enqueueMetadataEffect).toHaveBeenCalledWith("sess-1",
      { type: "antigravity_default_conversation", value: "new" },
      expect.objectContaining({ replaceExistingType: "antigravity_default_conversation", waitForAck: true }));
  });

  it("records a default conversation for a profile backend without a preset", async () => {
    const deps = makePublisherDeps();
    const task = makeTask();
    await new TaskEngineEventPublisher(deps).publishEngineEvent(task,
      { type: "session", session_id: "new" } as SSEEventPayload, { backend: "antigravity" });
    expect(task.metadata).toContainEqual({ type: "antigravity_default_conversation", value: "new" });
  });

  it("updates the in-memory ID from an already persisted runner event", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({ codexThreadId: "old" });
    await publisher.publishEngineEvent(task, {
      type: "session", session_id: "new", resume_lost_from: "old",
    } as SSEEventPayload, { alreadyPersisted: true });
    expect(task.codexThreadId).toBe("new");
    expect(deps.enqueueEvent).not.toHaveBeenCalled();
  });

  it("rotates the active generation native session id", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({
      codexThreadId: "native-old",
      activeGenerationRollover: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
        previousBackend: "claude",
      },
    });

    await publisher.publishEngineEvent(task, {
      type: "session",
      session_id: "native-new",
    } as SSEEventPayload);

    expect(task.codexThreadId).toBe("native-new");
    expect(deps.enqueueEvent).toHaveBeenCalledWith(
      "sess-1",
      expect.objectContaining({ type: "session", session_id: "native-new" }),
      {
        kind: "rotate_backend_session_id",
        expected_backend_session_id: "native-old",
        backend_session_id: "native-new",
      },
      "registration:sess-1",
    );
  });

  it("captures first_call only from the first complete of an active generation", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({
      activeGenerationRollover: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
        previousBackend: "claude",
      },
    });

    await publisher.publishEngineEvent(task, {
      type: "complete",
      first_call: { input_tokens: 246708, cached_input_tokens: 245563 },
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "complete",
      first_call: { input_tokens: 8, cached_input_tokens: 4 },
    } as unknown as SSEEventPayload);

    expect(task.activeGenerationRollover?.firstCall).toEqual({
      inputTokens: 246708,
      cachedInputTokens: 245563,
    });
  });

  it("ignores invalid and non-generation first_call values", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const ordinaryTask = makeTask();
    const activeTask = makeTask({
      activeGenerationRollover: {
        number: 2,
        reason: "context limit",
        requestedAt: "2026-10-05T00:00:00.000Z",
        fromBackendSessionId: "native-old",
      },
    });

    await publisher.publishEngineEvent(ordinaryTask, {
      type: "complete",
      first_call: { input_tokens: 5, cached_input_tokens: 3 },
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(activeTask, {
      type: "complete",
      first_call: { input_tokens: Number.NaN, cached_input_tokens: 3 },
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(activeTask, {
      type: "complete",
      first_call: { input_tokens: 5, cached_input_tokens: 3 },
    } as unknown as SSEEventPayload);

    expect(ordinaryTask.activeGenerationRollover).toBeUndefined();
    expect(activeTask.activeGenerationRollover?.firstCall).toBeUndefined();
    expect(activeTask.activeGenerationRollover?.firstCompleteObserved).toBe(true);
  });

  it("persists the backend session id as an atomic ingress effect", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();
    const event = {
      type: "session",
      session_id: "thr-first",
    } as SSEEventPayload;

    await publisher.publishEngineEvent(task, event);

    expect(task.codexThreadId).toBe("thr-first");
    expect(deps.enqueueEvent).toHaveBeenCalledWith("sess-1", event, {
      kind: "set_backend_session_id",
      backend_session_id: "thr-first",
    }, "registration:sess-1");
    expect(deps.emitEventEnvelope).not.toHaveBeenCalled();
    expect(deps.handleSideEffects).toHaveBeenCalledWith("sess-1", event, task);
    expect(deps.logger.warn).not.toHaveBeenCalled();
  });

  it("persists the session total after complete and skips duplicate metadata writes", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const previousEntry = { type: "session_cost", value: { usd: 17, partial: false } };
    const otherEntry = { type: "caller_info", value: { source: "browser" } };
    const task = makeTask({
      sessionCost: { usd: 17.288251, partial: false },
      metadata: [otherEntry, previousEntry],
    });
    const event = {
      type: "complete",
      turn_cost_usd: 0.621749,
      session_cost_usd: 17.91,
      timestamp: 2,
    } as SSEEventPayload;

    await publisher.publishEngineEvent(task, event);

    const entry = { type: "session_cost", value: { usd: 17.91, partial: false } };
    expect(deps.enqueueMetadataEffect).toHaveBeenCalledWith("sess-1", entry, {
      replaceExistingType: "session_cost",
      registrationId: "registration:sess-1",
    });
    expect(deps.enqueueMetadataEffect.mock.invocationCallOrder[0]!).toBeGreaterThan(
      deps.enqueueEvent.mock.invocationCallOrder[0]!,
    );
    expect(task.sessionCost).toEqual({ usd: 17.91, partial: false });
    expect(task.metadata).toEqual([otherEntry, entry]);

    await publisher.publishEngineEvent(task, event);

    expect(deps.enqueueMetadataEffect).toHaveBeenCalledOnce();
  });

  it("records session cost for an event already persisted by the runner", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "complete",
      session_cost_usd: 3.2,
      session_cost_partial: true,
      timestamp: 2,
    } as SSEEventPayload, { alreadyPersisted: true });

    expect(deps.enqueueEvent).not.toHaveBeenCalled();
    expect(deps.enqueueMetadataEffect).toHaveBeenCalledWith("sess-1", {
      type: "session_cost",
      value: { usd: 3.2, partial: true },
    }, {
      replaceExistingType: "session_cost",
      registrationId: "registration:sess-1",
    });
    expect(task.sessionCost).toEqual({ usd: 3.2, partial: true });
  });

  it("persists in-process numeric usage events without runner reappend", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();
    const usageSnapshot = {
      schema_version: 1,
      backend: "opencode",
      provider: "deepseek",
      preset_id: "opencode-uniform-free",
      requested_model: "opencode/deepseek-v4.1-flash-free",
      provider_attribution: "configured_alias",
    };
    const events = [
      {
        type: "input_material_manifest",
        schema_version: 1,
        timestamp: 1,
        output_command_id: "command-1",
        input_id: "input-1",
        usage_snapshot: usageSnapshot,
        execution_input: {
          schema_version: 1,
          command_id: "command-1",
          input_id: "input-1",
          scope: "newly_observed_material",
          stage: "prepared",
          resumed: false,
          replayed: false,
          scope_match: "unverified",
          non_comparable_reasons: ["hidden_system_or_schema", "missing_source_token_breakdown"],
          estimate_method: "utf16_chars_div4_ceil_v1",
          parts: null,
        },
      },
      {
        type: "usage_observation",
        schema_version: 1,
        timestamp: 2,
        output_command_id: "command-1",
        input_id: "input-1",
        usage_snapshot: usageSnapshot,
        model: "opencode/deepseek-v4.1-flash-free",
        usage_scope: "command_delta",
        accounting_key: "command-1",
        outcome: "interrupted",
        source: "opencode_step_finish",
        usage: {
          input_tokens: null,
          cached_input_tokens: null,
          cache_write_input_tokens: null,
          output_tokens: null,
          reasoning_output_tokens: null,
        },
        raw_usage: {
          input: null,
          output: null,
          reasoning: null,
          cache_read: null,
          cache_write: null,
          total: null,
        },
      },
    ] as SSEEventPayload[];

    for (const event of events) {
      await publisher.publishEngineEvent(task, event);
    }
    expect(deps.enqueueEvent).toHaveBeenCalledTimes(2);
    expect(deps.emitEventEnvelope).not.toHaveBeenCalled();

    for (const event of events) {
      await publisher.publishEngineEvent(task, event, { alreadyPersisted: true });
    }

    expect(deps.enqueueEvent).toHaveBeenCalledTimes(2);
    expect(deps.emitEventEnvelope).not.toHaveBeenCalled();
    expect(deps.enqueueMetadataEffect).not.toHaveBeenCalled();
    expect(task.status).toBe("running");
    expect(task.sessionCost).toBeUndefined();
  });

  it("includes a cache keepalive complete in the session cost total", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({
      interventionQueue: [{
        text: "캐시 유지용 호출입니다. 도구를 쓰지 말고 '[SILENT]'만 답하십시오.",
        user: "Soulstream Scheduler",
        purpose: "cache_keepalive",
      }],
    });

    await publisher.publishEngineEvent(task, {
      type: "complete",
      session_cost_usd: 5.75,
      timestamp: 2,
    } as SSEEventPayload);

    expect(task.sessionCost).toEqual({ usd: 5.75, partial: false });
  });

  it("logs session cost metadata failure and continues publishing", async () => {
    const deps = makePublisherDeps();
    const error = new Error("metadata storage down");
    deps.enqueueMetadataEffect.mockRejectedValueOnce(error);
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await expect(publisher.publishEngineEvent(task, {
      type: "complete",
      session_cost_usd: 17.91,
      timestamp: 2,
    } as SSEEventPayload)).resolves.toBeUndefined();

    expect(task.sessionCost).toEqual({ usd: 17.91, partial: false });
    expect(deps.handleSideEffects).toHaveBeenCalledOnce();
    expect(deps.logger.warn).toHaveBeenCalledWith({
      err: error,
      sessionId: "sess-1",
      eventType: "complete",
    }, "session cost metadata persistence failed");
  });

  it("broadcasts live-only events without persistence or lastEventId changes", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({ lastEventId: 99 });
    const event = {
      type: "text_delta",
      text: "live",
      timestamp: 1,
      _live_only: true,
    } as unknown as SSEEventPayload;

    await publisher.publishEngineEvent(task, event);

    expect(deps.enqueueEvent).not.toHaveBeenCalled();
    expect(task.lastEventId).toBe(99);
    expect((event as Record<string, unknown>)._event_id).toBeUndefined();
    expect(deps.emitEventEnvelope).toHaveBeenCalledWith("sess-1", event);
    expect(deps.handleSideEffects).toHaveBeenCalledWith("sess-1", event, task);
  });

  it("aggregates transient broadcast activity into one periodic info log", async () => {
    vi.useFakeTimers();
    try {
      const deps = makePublisherDeps();
      const transientEventLogAggregator = new TransientEventLogAggregator(deps.logger);
      const publishers = [
        new TaskEngineEventPublisher({ ...deps, transientEventLogAggregator }),
        new TaskEngineEventPublisher({ ...deps, transientEventLogAggregator }),
      ];
      const tasks = [makeTask(), makeTask(), makeTask({ agentSessionId: "sess-2" })];

      for (const [index, task] of tasks.entries()) {
        await publishers[index % publishers.length]!.publishEngineEvent(task, {
          type: "text_delta",
          text: `chunk-${index}`,
          timestamp: index,
          _live_only: true,
        } as unknown as SSEEventPayload);
      }

      expect(deps.logger.info).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(30_000);

      expect(deps.logger.info).toHaveBeenCalledTimes(1);
      expect(deps.logger.info).toHaveBeenCalledWith(
        {
          windowMs: 30_000,
          dispatched: 3,
          completed: 3,
          failed: 0,
          sessionCount: 2,
        },
        "emitEventEnvelope activity summary",
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("propagates durable enqueue failure without broadcasting or side effects", async () => {
    const deps = makePublisherDeps();
    deps.enqueueEvent.mockRejectedValueOnce(new Error("events db down"));
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({ lastEventId: 10 });
    const event = {
      type: "complete",
      usage: { input_tokens: 0, output_tokens: 0 },
      timestamp: 2,
    } as SSEEventPayload;

    await expect(publisher.publishEngineEvent(task, event)).rejects.toThrow("events db down");

    expect(task.lastEventId).toBe(10);
    expect((event as Record<string, unknown>)._event_id).toBeUndefined();
    expect(deps.emitEventEnvelope).not.toHaveBeenCalled();
    expect(deps.handleSideEffects).not.toHaveBeenCalled();
  });


  it("records a rejected credential_alert as a pending limit_hit termination hint only", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "credential_alert",
      status: "rejected",
      message: "rate limit",
      timestamp: 2,
    } as unknown as SSEEventPayload);

    expect(task.status).toBe("running");
    expect(task.pendingTerminationHint).toBe("limit_hit");
    expect(task.pendingTerminationDetail).toBe("rate limit");
    expect(task.terminationReason).toBeUndefined();
  });

  it("preserves rejected credential detail when a usage-limit error follows", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "credential_alert",
      status: "rejected",
      message: "credential alert detail",
      timestamp: 1,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "error",
      error_code: "claude_rate_limit_stop_failure",
      message: "rate limit stop failure",
      fatal: true,
      timestamp: 2,
    } as SSEEventPayload);

    expect(task.pendingTerminationHint).toBe("limit_hit");
    expect(task.pendingTerminationDetail).toBe("credential alert detail");
  });

  it("keeps an allowed credential warning observational", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "credential_alert",
      status: "allowed_warning",
      utilization: 0.94,
      timestamp: 2,
    } as unknown as SSEEventPayload);

    expect(task.status).toBe("running");
    expect(task.pendingTerminationHint).toBeUndefined();
    expect(task.terminationReason).toBeUndefined();
  });

  it("publishes duplicate fatal errors without mutating session failure state", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask({ result: "completed result" });
    const event = {
      type: "error",
      message: "backend died",
      error_code: "provider_shutdown",
      timestamp: 2,
    } as unknown as SSEEventPayload;

    await publisher.publishEngineEvent(task, event);
    await publisher.publishEngineEvent(task, event);

    expect(task.status).toBe("running");
    expect(task.error).toBeUndefined();
    expect(task.result).toBe("completed result");
    expect(task.pendingTerminationHint).toBeUndefined();
    expect(task.pendingTerminationDetail).toBeUndefined();
    expect(task.terminationReason).toBeUndefined();
  });

  it("isolates broadcast failure and still runs side effects", async () => {
    vi.useFakeTimers();
    try {
      const deps = makePublisherDeps();
      deps.emitEventEnvelope.mockRejectedValueOnce(new Error("upstream down"));
      const publisher = new TaskEngineEventPublisher(deps);
      const task = makeTask();
      const event = {
        type: "text_delta",
        text: "hello",
        timestamp: 1,
      } as SSEEventPayload;

      await publisher.publishEngineEvent(task, event);

      expect(deps.handleSideEffects).toHaveBeenCalledWith("sess-1", event, task);
      expect(deps.logger.warn).toHaveBeenCalledWith(
        {
          err: expect.any(Error),
          sessionId: "sess-1",
          eventType: "text_delta",
        },
        "emitEventEnvelope failed",
      );
      expect(deps.logger.info).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(30_000);

      expect(deps.logger.info).toHaveBeenCalledWith(
        {
          windowMs: 30_000,
          dispatched: 1,
          completed: 0,
          failed: 1,
          sessionCount: 1,
        },
        "emitEventEnvelope activity summary",
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("isolates side-effect failure", async () => {
    const deps = makePublisherDeps();
    deps.handleSideEffects.mockRejectedValueOnce(new Error("last_message down"));
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();
    const event = {
      type: "text_delta",
      text: "hello",
      timestamp: 1,
    } as SSEEventPayload;

    await publisher.publishEngineEvent(task, event);

    expect(deps.emitEventEnvelope).toHaveBeenCalledWith("sess-1", event);
    expect(deps.logger.warn).toHaveBeenCalledWith(
      {
        err: expect.any(Error),
        sessionId: "sess-1",
        eventType: "text_delta",
      },
      "handleSideEffects threw",
    );
  });

  it("captures Claude runtime state before durable enqueue", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_session_state",
      state: "running",
      session_id: "claude-sess-runtime",
      timestamp: 10,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_task_started",
      task_id: "task-bg-1",
      tool_use_id: "toolu-bg",
      description: "background bash",
      task_type: "bash",
      timestamp: 11,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_task_created",
      task_id: "sdk-task-1",
      subject: "Investigate queue",
      description: "Check pending queue",
      teammate_name: "analyst",
      team_name: "runtime",
      timestamp: 11.5,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_task_completed",
      task_id: "sdk-task-1",
      subject: "Investigate queue",
      description: "Check pending queue",
      teammate_name: "analyst",
      team_name: "runtime",
      timestamp: 11.6,
    } as unknown as SSEEventPayload);
    const backgroundNotification = {
      type: "claude_runtime_task_notification",
      task_id: "task-bg-1",
      status: "completed",
      output_file: "/tmp/task.out",
      summary: "done",
      timestamp: 12,
    } as unknown as SSEEventPayload;
    attachClaudeBackgroundProvenance(backgroundNotification, "sdk_membership");
    await publisher.publishEngineEvent(task, backgroundNotification);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_mode_state",
      mode: "plan",
      active: true,
      source: "tool_use",
      tool_use_id: "toolu-plan",
      tool_name: "EnterPlanMode",
      timestamp: 12.5,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_notification",
      notification_id: "notif-1",
      source: "system",
      message: "permission prompt waiting",
      key: "permission",
      priority: "high",
      session_id: "claude-sess-runtime",
      timestamp: 12.6,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_remote_trigger",
      trigger_id: "remote-1",
      source: "message_origin",
      origin_kind: "peer",
      origin_from: "ios-device",
      origin_name: "iPhone",
      priority: "now",
      prompt: "continue",
      session_id: "claude-sess-runtime",
      timestamp: 12.7,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_transcript_mirror_error",
      mirror_id: "mirror-1",
      session_id: "claude-sess-runtime",
      project_key: "project-a",
      transcript_session_id: "claude-sess-runtime",
      subpath: "subagents/agent-a",
      error: "db unavailable",
      timestamp: 12.8,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_session_state",
      state: "idle",
      session_id: "claude-sess-runtime",
      timestamp: 13,
    } as unknown as SSEEventPayload);

    expect(task.claudeRuntime).toMatchObject({
      sessionState: "idle",
      sessionId: "claude-sess-runtime",
      tasks: {
        "task-bg-1": {
          taskId: "task-bg-1",
          status: "completed",
          toolUseId: "toolu-bg",
          description: "background bash",
          taskType: "bash",
          isBackgrounded: true,
          outputFile: "/tmp/task.out",
          summary: "done",
        },
        "sdk-task-1": {
          taskId: "sdk-task-1",
          status: "completed",
          subject: "Investigate queue",
          description: "Check pending queue",
          teammateName: "analyst",
          teamName: "runtime",
        },
      },
      planMode: {
        active: true,
        source: "tool_use",
        toolUseId: "toolu-plan",
        toolName: "EnterPlanMode",
      },
      notifications: {
        "notif-1": {
          notificationId: "notif-1",
          source: "system",
          message: "permission prompt waiting",
          key: "permission",
          priority: "high",
        },
      },
      remoteTriggers: {
        "remote-1": {
          triggerId: "remote-1",
          source: "message_origin",
          originKind: "peer",
          originFrom: "ios-device",
          originName: "iPhone",
          priority: "now",
          prompt: "continue",
        },
      },
      transcriptMirror: {
        lastError: "db unavailable",
        errorCount: 1,
        projectKey: "project-a",
        transcriptSessionId: "claude-sess-runtime",
        subpath: "subagents/agent-a",
      },
    });
    expect(deps.enqueueEvent).toHaveBeenCalledTimes(10);
    expect(deps.emitEventEnvelope).not.toHaveBeenCalled();
  });

  it("keeps provenance-less synchronous task notifications out of background state", async () => {
    const deps = makePublisherDeps();
    const publisher = new TaskEngineEventPublisher(deps);
    const task = makeTask();

    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_task_started",
      task_id: "task-sync-1",
      tool_use_id: "toolu-sync",
      description: "foreground bash",
      task_type: "bash",
      timestamp: 20,
    } as unknown as SSEEventPayload);
    await publisher.publishEngineEvent(task, {
      type: "claude_runtime_task_notification",
      task_id: "task-sync-1",
      status: "completed",
      summary: "consumed in the foreground turn",
      timestamp: 21,
    } as unknown as SSEEventPayload);

    expect(task.claudeRuntime?.tasks["task-sync-1"]).toMatchObject({
      taskId: "task-sync-1",
      status: "completed",
      toolUseId: "toolu-sync",
      taskType: "bash",
    });
    expect(task.claudeRuntime?.tasks["task-sync-1"]?.isBackgrounded).not.toBe(true);
  });
});


it.each([
  ["codex", "codex_auth_required"], ["antigravity", "antigravity_auth_required"],
  ["claude", "claude_auth_required"], ["claude", "claude_accounts_need_relogin"],
] as const)("publishes %s %s with the terminal reason", async (provider, error_code) => {
  const deps = makePublisherDeps();
  const task = makeTask({ status: "error", executionProvider: nativeUsageProvider({ backend: provider, provider }) });
  const publisher = new TaskEngineEventPublisher(deps);
  await publisher.publishEngineEvent(task, { type: "error", fatal: true, error_code, message: "expired" } as SSEEventPayload);
  expect(deps.enqueueEvent.mock.calls[0]?.[1]).toMatchObject({ usage_provider: provider, error_code });
  expect(finalizeTaskTermination(task).reason).toBe("auth_required");
});

it("keeps a custom Claude 401 out of provider attribution", async () => {
  const deps = makePublisherDeps();
  const task = makeTask({ status: "error", executionProvider: nativeUsageProvider(
    { backend: "claude", provider: "claude" }, { ANTHROPIC_BASE_URL: "https://custom.invalid" }) });
  await new TaskEngineEventPublisher(deps).publishEngineEvent(task, {
    type: "error", fatal: true, error_code: "claude_auth_required", message: "401",
  } as SSEEventPayload);
  expect(deps.enqueueEvent.mock.calls[0]?.[1]).toMatchObject({ usage_provider: null });
  expect(finalizeTaskTermination(task).reason).toBe("error_aborted");
});

it.each(["turn/completed", "error"])("recognizes structured Codex failures on %s only when final", method => {
  function mapped(codexErrorInfo: unknown, willRetry: boolean) {
    const error = { message: "unauthorized 401", codexErrorInfo };
    return mapAppServerNotification({ method, params: { willRetry, error, turn: { status: "failed", error } } } as never)[0];
  }
  for (const info of ["unauthorized", { httpConnectionFailed: { httpStatusCode: 401 } }, { httpStatusCode: 401 }]) {
    expect(mapped(info, false)).toMatchObject({ fatal: true, error_code: "codex_auth_required" });
    expect(mapped(info, true)).toMatchObject({ fatal: false });
    expect(mapped(info, true)).not.toHaveProperty("error_code");
  }
  expect(mapped(null, false)).not.toHaveProperty("error_code");
  expect(mapped("usageLimitExceeded", false)).toMatchObject({ error_code: "codex_usage_limit_exceeded" });
});

it("classifies failed Antigravity stderr without retaining diagnostics in events or logs", async () => {
  const warn = vi.fn();
  const child = launchAntigravityProcess({
    executablePath: process.execPath, cwd: process.cwd(), env: {}, input: "", logger: { warn },
    args: ["-e", "process.stderr.write('authentication required PRIVATE_FIXTURE'); process.exitCode=1"],
  });
  const events = [];
  for await (const event of child.events) events.push(event);
  const exit = await child.done;
  const terminal = new AntigravityEventMapper("turn").terminal(exit, false);
  expect(terminal).toContainEqual(expect.objectContaining({ fatal: true, error_code: "antigravity_auth_required" }));
  expect(JSON.stringify([events, exit, terminal, warn.mock.calls])).not.toContain("PRIVATE_FIXTURE");
});
