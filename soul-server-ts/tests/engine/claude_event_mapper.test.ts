import { describe, expect, it } from "vitest";

import { mapClaudeClientEvent } from "../../src/engine/claude_event_mapper.js";
import type { ClaudeClientEvent } from "../../src/engine/claude_client_event.js";

function eventTypes(events: ReturnType<typeof mapClaudeClientEvent>): string[] {
  return events.map((event) => event.type);
}

describe("Claude event mapper semantic history contract", () => {
  it("session carries backend session id without timestamp", () => {
    expect(mapClaudeClientEvent({ type: "session", sessionId: "claude-sess-1" })).toEqual([
      { type: "session", session_id: "claude-sess-1" },
    ]);
  });

  it("debug maps Python DebugEvent fields for SDK Notification hooks", () => {
    expect(
      mapClaudeClientEvent({
        type: "debug",
        message: "[info] notification",
        timestamp: 122,
      })[0],
    ).toEqual({
      type: "debug",
      message: "[info] notification",
      timestamp: 122,
    });
  });

  it("text client event emits durable assistant_message", () => {
    const events = mapClaudeClientEvent({
      type: "text",
      text: "Hello Claude",
      timestamp: 123,
    });

    expect(eventTypes(events)).toEqual(["assistant_message"]);
    expect(events[0]).toEqual({
      type: "assistant_message",
      content: "Hello Claude",
      timestamp: 123,
    });
  });

  it("carries SDK dedupe key as an internal persistence field", () => {
    const events = mapClaudeClientEvent({
      type: "text",
      text: "Hello Claude",
      timestamp: 123,
      sdkDedupeKey: "claude-sdk:assistant:msg-1:0",
    } as ClaudeClientEvent);

    expect(events[0]).toMatchObject({
      type: "assistant_message",
      _dedupe_key: "claude-sdk:assistant:msg-1:0",
    });
  });

  it("thinking preserves thinking text and signature", () => {
    expect(
      mapClaudeClientEvent({
        type: "thinking",
        thinking: "considering",
        signature: "sig",
        timestamp: 124,
      })[0],
    ).toEqual({
      type: "thinking",
      thinking: "considering",
      signature: "sig",
      timestamp: 124,
    });
  });

  it("tool_start and tool_result use Python wire keys and stringify non-string tool results", () => {
    expect(
      mapClaudeClientEvent({
        type: "tool_start",
        toolName: "Read",
        toolInput: { file_path: "a.ts" },
        toolUseId: "toolu_1",
        timestamp: 125,
      })[0],
    ).toEqual({
      type: "tool_start",
      tool_name: "Read",
      tool_input: { file_path: "a.ts" },
      tool_use_id: "toolu_1",
      timestamp: 125,
    });

    expect(
      mapClaudeClientEvent({
        type: "tool_result",
        toolName: "Read",
        result: { ok: true },
        isError: false,
        toolUseId: "toolu_1",
        timestamp: 126,
      })[0],
    ).toEqual({
      type: "tool_result",
      tool_name: "Read",
      result: "{\"ok\":true}",
      is_error: false,
      tool_use_id: "toolu_1",
      timestamp: 126,
    });
  });

  it("result maps Python ResultEngineEvent fields without collapsing into complete", () => {
    expect(
      mapClaudeClientEvent({
        type: "result",
        success: true,
        output: "final answer",
        usage: { input_tokens: 1, output_tokens: 2 },
        totalCostUsd: 0.01,
        stopReason: "end_turn",
        terminalReason: "aborted_streaming",
        errors: ["warn"],
        modelUsage: { opus: 1 },
        permissionDenials: ["Bash"],
        timestamp: 127,
      })[0],
    ).toEqual({
      type: "result",
      success: true,
      output: "final answer",
      usage: { input_tokens: 1, output_tokens: 2 },
      total_cost_usd: 0.01,
      stop_reason: "end_turn",
      terminal_reason: "aborted_streaming",
      errors: ["warn"],
      model_usage: { opus: 1 },
      permission_denials: ["Bash"],
      timestamp: 127,
    });
  });

  it("result omits every optional wire key the client event does not carry", () => {
    expect(
      mapClaudeClientEvent({ type: "result", success: true, output: "o", timestamp: 1 })[0],
    ).toEqual({ type: "result", success: true, output: "o", timestamp: 1 });
  });

  it("context_usage emits the shared canonical payload calculation", () => {
    expect(
      mapClaudeClientEvent({
        type: "context_usage",
        usedTokens: 418_042,
        maxTokens: 1_000_000,
        percent: 0,
      })[0],
    ).toEqual({
      type: "context_usage",
      used_tokens: 418_042,
      max_tokens: 1_000_000,
      percent: 41.8,
    });
  });

  it("complete uses explicit result first and fallback text only when result is absent", () => {
    expect(
      mapClaudeClientEvent(
        {
          type: "complete",
          result: "explicit",
          model: "claude-opus-5-5",
          turnCostUsd: 1.548342,
          firstCall: { inputTokens: 246_708, cachedInputTokens: 245_563 },
          timestamp: 128,
        },
        { fallbackResult: "fallback" },
      )[0],
    ).toEqual({
      type: "complete",
      result: "explicit",
      model: "claude-opus-5-5",
      turn_cost_usd: 1.548342,
      first_call: { input_tokens: 246_708, cached_input_tokens: 245_563 },
      timestamp: 128,
    });

    expect(
      mapClaudeClientEvent(
        { type: "complete", usage: { input_tokens: 1 }, timestamp: 129 },
        { fallbackResult: "fallback" },
      )[0],
    ).toEqual({
      type: "complete",
      result: "fallback",
      usage: { input_tokens: 1 },
      timestamp: 129,
    });
  });

  it("error maps fatal flag and does not synthesize complete", () => {
    expect(
      mapClaudeClientEvent({
        type: "error",
        message: "boom",
        fatal: true,
        timestamp: 130,
      }),
    ).toEqual([{ type: "error", message: "boom", fatal: true, timestamp: 130 }]);
  });

  it("prompt_suggestion is persisted as its own SSE event for chip state", () => {
    expect(
      mapClaudeClientEvent({
        type: "prompt_suggestion",
        text: "Try a follow-up",
        timestamp: 131,
      })[0],
    ).toEqual({
      type: "prompt_suggestion",
      text: "Try a follow-up",
      timestamp: 131,
    });
  });

  it("input_request family preserves Python AskUserQuestion wire keys", () => {
    expect(
      mapClaudeClientEvent({
        type: "input_request",
        requestId: "req-ask-1",
        toolUseId: "toolu_ask",
        questions: [
          {
            question: "배포할까요?",
            header: "확인",
            options: [{ label: "진행", description: "deploy" }],
            multiSelect: false,
          },
        ],
        startedAt: 1779264000,
        timeoutSec: 300,
        timestamp: 136,
      })[0],
    ).toEqual({
      type: "input_request",
      request_id: "req-ask-1",
      tool_use_id: "toolu_ask",
      questions: [
        {
          question: "배포할까요?",
          header: "확인",
          options: [{ label: "진행", description: "deploy" }],
          multiSelect: false,
        },
      ],
      started_at: 1779264000,
      timeout_sec: 300,
      timestamp: 136,
    });

    expect(
      mapClaudeClientEvent({
        type: "input_request_expired",
        requestId: "req-ask-1",
        timestamp: 137,
      })[0],
    ).toEqual({
      type: "input_request_expired",
      request_id: "req-ask-1",
      timestamp: 137,
    });

    expect(
      mapClaudeClientEvent({
        type: "input_request_responded",
        requestId: "req-ask-1",
        timestamp: 138,
      })[0],
    ).toEqual({
      type: "input_request_responded",
      request_id: "req-ask-1",
      timestamp: 138,
    });
  });

  it("rate_limit maps to existing credential_alert SSE wire", () => {
    expect(
      mapClaudeClientEvent({
        type: "rate_limit",
        status: "rate_limited",
        resetsAt: "2026-05-20T09:00:00Z",
        rateLimitType: "five_hour",
        utilization: 0.98,
        timestamp: 132,
      })[0],
    ).toEqual({
      type: "credential_alert",
      status: "rate_limited",
      resets_at: "2026-05-20T09:00:00Z",
      rate_limit_type: "five_hour",
      utilization: 0.98,
      timestamp: 132,
    });
  });

  it("rate-limit StopFailure metadata maps to structured error SSE fields", () => {
    expect(mapClaudeClientEvent({
      type: "error",
      message: "The request stopped at a rate limit.",
      fatal: true,
      errorCode: "claude_rate_limit_stop_failure",
      rateLimitType: "seven_day",
      resetsAt: "2026-10-01T00:00:00.000Z",
    } as never)).toEqual([expect.objectContaining({
      type: "error",
      error_code: "claude_rate_limit_stop_failure",
      rate_limit_type: "seven_day",
      resets_at: "2026-10-01T00:00:00.000Z",
    })]);
  });

  it("compact is an explicit SSE event, not a silent no-op", () => {
    expect(
      mapClaudeClientEvent({
        type: "compact_completed",
        trigger: "auto",
        message: "context compacted",
        timestamp: 133,
      })[0],
    ).toEqual({
      type: "compact",
      trigger: "auto",
      message: "context compacted",
      timestamp: 133,
    });
  });

  it("assistant_error preserves Python wire keys for dashboard classification (auth/billing/rate_limit)", () => {
    // Python `message_processor._handle_assistant_message` L172-187 + `AssistantErrorEngineEvent`
    // emit `assistant_error` SSE with error_type / model / message_id keys.
    expect(
      mapClaudeClientEvent({
        type: "assistant_error",
        errorType: "authentication_failed",
        model: "claude-sonnet-4-5",
        messageId: "msg_01ABC",
        timestamp: 140,
      })[0],
    ).toEqual({
      type: "assistant_error",
      error_type: "authentication_failed",
      model: "claude-sonnet-4-5",
      message_id: "msg_01ABC",
      timestamp: 140,
    });
  });

  it("assistant_error omits optional model/message_id when not provided", () => {
    expect(
      mapClaudeClientEvent({
        type: "assistant_error",
        errorType: "billing_error",
        timestamp: 141,
      })[0],
    ).toEqual({
      type: "assistant_error",
      error_type: "billing_error",
      timestamp: 141,
    });
  });

  it("away_summary carries content for session-resume UX (Python AwaySummaryEngineEvent parity)", () => {
    expect(
      mapClaudeClientEvent({
        type: "away_summary",
        content: "이전 세션에서 X 작업을 진행했습니다.",
        timestamp: 142,
      })[0],
    ).toEqual({
      type: "away_summary",
      content: "이전 세션에서 X 작업을 진행했습니다.",
      timestamp: 142,
    });
  });

  it("subagent events carry agent_id, not session_id", () => {
    const events = [
      ...mapClaudeClientEvent({
        type: "subagent_start",
        agentId: "sub-1",
        agentType: "explorer",
        timestamp: 134,
      }),
      ...mapClaudeClientEvent({
        type: "subagent_stop",
        agentId: "sub-1",
        timestamp: 135,
      }),
    ];

    expect(events).toEqual([
      {
        type: "subagent_start",
        agent_id: "sub-1",
        agent_type: "explorer",
        timestamp: 134,
      },
      {
        type: "subagent_stop",
        agent_id: "sub-1",
        timestamp: 135,
      },
    ]);
    for (const event of events) {
      expect(event as Record<string, unknown>).not.toHaveProperty("session_id");
    }
  });

  it("Claude runtime events use claude_runtime_* wire keys", () => {
    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_session_state",
        state: "idle",
        sessionId: "claude-sess-runtime",
        timestamp: 143,
      })[0],
    ).toEqual({
      type: "claude_runtime_session_state",
      state: "idle",
      session_id: "claude-sess-runtime",
      timestamp: 143,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_task_started",
        taskId: "task-1",
        sessionId: "claude-sess-runtime",
        toolUseId: "toolu-bg",
        description: "background bash",
        taskType: "bash",
        skipTranscript: true,
        timestamp: 144,
      })[0],
    ).toEqual({
      type: "claude_runtime_task_started",
      task_id: "task-1",
      session_id: "claude-sess-runtime",
      tool_use_id: "toolu-bg",
      description: "background bash",
      task_type: "bash",
      skip_transcript: true,
      timestamp: 144,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_task_notification",
        taskId: "task-1",
        status: "completed",
        outputFile: "/tmp/task.out",
        summary: "done",
        usage: { total_tokens: 10 },
        timestamp: 145,
      })[0],
    ).toEqual({
      type: "claude_runtime_task_notification",
      task_id: "task-1",
      status: "completed",
      output_file: "/tmp/task.out",
      summary: "done",
      usage: { total_tokens: 10 },
      timestamp: 145,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_task_created",
        taskId: "task-2",
        subject: "Investigate queue",
        description: "Check pending queue",
        teammateName: "analyst",
        teamName: "runtime",
        timestamp: 146,
      })[0],
    ).toEqual({
      type: "claude_runtime_task_created",
      task_id: "task-2",
      subject: "Investigate queue",
      description: "Check pending queue",
      teammate_name: "analyst",
      team_name: "runtime",
      timestamp: 146,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_task_completed",
        taskId: "task-2",
        subject: "Investigate queue",
        timestamp: 147,
      })[0],
    ).toEqual({
      type: "claude_runtime_task_completed",
      task_id: "task-2",
      subject: "Investigate queue",
      timestamp: 147,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_hook_event",
        hookEventName: "PermissionDenied",
        sessionId: "claude-sess-runtime",
        toolName: "Bash",
        toolUseId: "toolu-denied",
        hookInput: { reason: "policy" },
        timestamp: 148,
      })[0],
    ).toEqual({
      type: "claude_runtime_hook_event",
      hook_event_name: "PermissionDenied",
      session_id: "claude-sess-runtime",
      tool_name: "Bash",
      tool_use_id: "toolu-denied",
      hook_input: { reason: "policy" },
      timestamp: 148,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_mode_state",
        mode: "worktree",
        active: true,
        source: "tool_use",
        toolUseId: "toolu-wt",
        toolName: "EnterWorktree",
        worktreeName: "feature-x",
        timestamp: 149,
      })[0],
    ).toEqual({
      type: "claude_runtime_mode_state",
      mode: "worktree",
      active: true,
      source: "tool_use",
      tool_use_id: "toolu-wt",
      tool_name: "EnterWorktree",
      worktree_name: "feature-x",
      timestamp: 149,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_notification",
        notificationId: "notif-1",
        source: "system",
        title: "Heads up",
        message: "permission prompt waiting",
        notificationType: "permission",
        key: "permission",
        priority: "high",
        sessionId: "claude-sess-runtime",
        timestamp: 150,
      })[0],
    ).toEqual({
      type: "claude_runtime_notification",
      notification_id: "notif-1",
      source: "system",
      title: "Heads up",
      message: "permission prompt waiting",
      notification_type: "permission",
      key: "permission",
      priority: "high",
      session_id: "claude-sess-runtime",
      timestamp: 150,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_remote_trigger",
        triggerId: "remote-1",
        source: "message_origin",
        originKind: "peer",
        originFrom: "ios-device",
        originName: "iPhone",
        priority: "now",
        prompt: "continue",
        sessionId: "claude-sess-runtime",
        timestamp: 151,
      })[0],
    ).toEqual({
      type: "claude_runtime_remote_trigger",
      trigger_id: "remote-1",
      source: "message_origin",
      origin_kind: "peer",
      origin_from: "ios-device",
      origin_name: "iPhone",
      priority: "now",
      prompt: "continue",
      session_id: "claude-sess-runtime",
      timestamp: 151,
    });

    expect(
      mapClaudeClientEvent({
        type: "claude_runtime_transcript_mirror_error",
        mirrorId: "mirror-1",
        sessionId: "claude-sess-runtime",
        projectKey: "project-a",
        transcriptSessionId: "claude-sess-runtime",
        subpath: "subagents/agent-a",
        error: "db unavailable",
        timestamp: 152,
      })[0],
    ).toEqual({
      type: "claude_runtime_transcript_mirror_error",
      mirror_id: "mirror-1",
      session_id: "claude-sess-runtime",
      project_key: "project-a",
      transcript_session_id: "claude-sess-runtime",
      subpath: "subagents/agent-a",
      error: "db unavailable",
      timestamp: 152,
    });
  });

  it("progress preserves a foreground Agent tool use id as a stored snake_case key", () => {
    const [payload] = mapClaudeClientEvent({
      type: "progress",
      text: "Running subagent",
      foregroundToolUseId: "toolu-agent-1",
    });

    expect(payload).toEqual({
      type: "progress",
      text: "Running subagent",
      foreground_tool_use_id: "toolu-agent-1",
    });
    expect(JSON.parse(JSON.stringify(payload))).toMatchObject({
      type: "progress",
      foreground_tool_use_id: "toolu-agent-1",
    });
  });

  it("progress omits the foreground tool use key when the client event has none", () => {
    const [payload] = mapClaudeClientEvent({ type: "progress", text: "host is alive" });

    expect(payload).toEqual({ type: "progress", text: "host is alive" });
    expect(payload).not.toHaveProperty("foreground_tool_use_id");
  });

  it("golden fixture covers all P3 parity event families", () => {
    const fixture: ClaudeClientEvent[] = [
      { type: "session", sessionId: "claude-sess-1" },
      { type: "debug", message: "notification", timestamp: 0.5 },
      { type: "text", text: "A", timestamp: 1 },
      { type: "tool_start", toolName: "Bash", toolInput: {}, timestamp: 2 },
      { type: "tool_result", toolName: "Bash", result: "ok", timestamp: 3 },
      { type: "thinking", thinking: "hmm", timestamp: 4 },
      { type: "result", success: true, output: "A", timestamp: 5 },
      { type: "input_request", requestId: "ask-1", questions: [], startedAt: 10, timeoutSec: 300, timestamp: 5.5 },
      { type: "input_request_expired", requestId: "ask-1", timestamp: 5.6 },
      { type: "input_request_responded", requestId: "ask-1", timestamp: 5.7 },
      { type: "prompt_suggestion", text: "next", timestamp: 6 },
      { type: "rate_limit", status: "allowed_warning", utilization: 0.9, timestamp: 7 },
      { type: "compact_completed", trigger: "manual", message: "compacted", timestamp: 8 },
      { type: "subagent_start", agentId: "sub", agentType: "worker", timestamp: 9 },
      { type: "subagent_stop", agentId: "sub", timestamp: 10 },
      { type: "complete", result: "A", timestamp: 11 },
      { type: "error", message: "late nonfatal", fatal: false, timestamp: 12 },
    ];

    expect(fixture.flatMap((event) => mapClaudeClientEvent(event)).map((event) => event.type)).toEqual([
      "session",
      "debug",
      "assistant_message",
      "tool_start",
      "tool_result",
      "thinking",
      "result",
      "input_request",
      "input_request_expired",
      "input_request_responded",
      "prompt_suggestion",
      "credential_alert",
      "compact",
      "subagent_start",
      "subagent_stop",
      "complete",
      "error",
    ]);
  });

  it("maps every non-runtime ClaudeClientEvent variant to at least one wire payload", () => {
    type NonRuntimeType = Exclude<ClaudeClientEvent["type"], `claude_runtime_${string}`>;
    const samples: Record<NonRuntimeType, ClaudeClientEvent> = {
      session: { type: "session", sessionId: "s" },
      debug: { type: "debug", message: "d", timestamp: 1 },
      progress: { type: "progress", text: "p", timestamp: 1 },
      text: { type: "text", text: "t", timestamp: 1 },
      text_start: { type: "text_start", itemId: "live-1", rawEventType: "claude/stream_event", timestamp: 1 },
      text_delta: { type: "text_delta", itemId: "live-1", rawEventType: "claude/stream_event", text: "t", timestamp: 1 },
      text_end: { type: "text_end", itemId: "live-1", rawEventType: "claude/stream_event", timestamp: 1 },
      thinking: { type: "thinking", thinking: "th", timestamp: 1 },
      tool_start: { type: "tool_start", toolName: "T", toolInput: {}, timestamp: 1 },
      tool_result: { type: "tool_result", toolName: "T", result: "ok", timestamp: 1 },
      result: { type: "result", success: true, output: "o", timestamp: 1 },
      context_usage: { type: "context_usage", usedTokens: 1, maxTokens: 2, percent: 0, timestamp: 1 },
      complete: { type: "complete", timestamp: 1 },
      error: { type: "error", message: "e", timestamp: 1 },
      prompt_suggestion: { type: "prompt_suggestion", text: "p", timestamp: 1 },
      rate_limit: { type: "rate_limit", status: "allowed", timestamp: 1 },
      input_request: { type: "input_request", requestId: "r", questions: [], startedAt: 1, timeoutSec: 1, timestamp: 1 },
      input_request_expired: { type: "input_request_expired", requestId: "r", timestamp: 1 },
      input_request_responded: { type: "input_request_responded", requestId: "r", timestamp: 1 },
      compact_completed: { type: "compact_completed", trigger: "auto", message: "m", timestamp: 1 },
      assistant_error: { type: "assistant_error", errorType: "e", timestamp: 1 },
      away_summary: { type: "away_summary", content: "c", timestamp: 1 },
      subagent_start: { type: "subagent_start", agentId: "a", agentType: "x", timestamp: 1 },
      subagent_stop: { type: "subagent_stop", agentId: "a", timestamp: 1 },
    };

    for (const [type, sample] of Object.entries(samples)) {
      expect(mapClaudeClientEvent(sample), `${type} produced no wire payload`).not.toHaveLength(0);
    }
  });
});
