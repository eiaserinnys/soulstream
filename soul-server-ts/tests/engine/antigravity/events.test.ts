import { sampleModelCatalog } from "../../helpers/model_catalog.js";

import { describe, expect, it } from "vitest";

import { AntigravityEventMapper, parseAntigravityEvent } from "../../../src/engine/antigravity/events.js";

const MODEL_CATALOG = sampleModelCatalog();

const init = { event: "init", conversation_id: "conversation", init: { model: "antigravity-model-d" } };
const step = (index: number, extra: object) => ({ event: "step_update", step_update: {
  conversation_id: "conversation", step_index: index, state: "DONE", step_type: "agent_response", ...extra,
} });
const field = (event: object | undefined, name: string): unknown =>
  (event as Record<string, unknown> | undefined)?.[name];

describe("AntigravityEventMapper", () => {
  it("counts growth once per positive DONE and excludes decreases", () => {
    const mapper = new AntigravityEventMapper("turn");
    const usage = (index: number, input: number, output: number) =>
      step(index, { usage: { input_tokens: input, output_tokens: output } });
    mapper.accept(usage(1, 100, 10));
    mapper.accept(usage(2, 120, 10));
    mapper.accept(usage(2, 120, 10));
    mapper.accept(usage(3, 120, 10));
    mapper.accept(usage(4, 70, 10));
    mapper.accept(usage(5, 80, 10));
    mapper.accept({ event: "result", result: { status: "SUCCESS" } });
    expect(mapper.terminal({ code: 0, signal: null }, false)).toMatchObject([
      { type: "context_usage" },
      { type: "complete", generation_usage: {
        model_call_count: 5, context_growth_tokens: 30, context_growth_samples: 3,
      } },
    ]);
  });
  it("unwraps only the configured gateway server name", () => {
    const mapper = new AntigravityEventMapper("turn", false, "profile-test");
    const tool = (index: number, server: string, name: string) => step(index, { step_type: "tool",
      tool_info: { name: "call_mcp_tool", parameters: { ServerName: server, ToolName: name, Arguments: { x: 1 } }, output: "ok" } });
    expect(mapper.accept(tool(1, "profile-test", "beta__ping"))).toMatchObject([
      { type: "tool_start", tool_name: "mcp/beta/ping", tool_input: { x: 1 } },
      { type: "tool_result", tool_name: "mcp/beta/ping", result: "ok" },
    ]);
    expect(mapper.accept(tool(2, "other", "beta__ping"))[0]).toMatchObject({ tool_name: "mcp/other/beta__ping" });
    expect(mapper.accept(tool(3, "profile-test", "plain"))[0]).toMatchObject({ tool_name: "mcp/profile-test/plain" });
  });
  it("unwraps an old profile name on a resumed conversation", () => {
    const mapper = new AntigravityEventMapper("turn", true, "p-seosoyo-123456");
    const event = step(1, { step_type: "tool", tool_info: { name: "call_mcp_tool",
      parameters: { ServerName: "profile-agent-s", ToolName: "beta__ping", Arguments: {} }, output: "ok" } });
    expect(mapper.accept(event)).toMatchObject([
      { type: "tool_start", tool_name: "mcp/beta/ping" },
      { type: "tool_result", tool_name: "mcp/beta/ping", result: "ok" },
    ]);
  });
  it("shows the internal server alias under its original name", () => {
    const mapper = new AntigravityEventMapper("turn", false, undefined, undefined, undefined,
      { alias: "s-fixture-abc123", name: "soulstream" });
    const event = step(1, { step_type: "tool", tool_info: { name: "call_mcp_tool",
      parameters: { ServerName: "s-fixture-abc123", ToolName: "set_card_status", Arguments: {} }, output: "ok" } });
    expect(mapper.accept(event)).toMatchObject([
      { type: "tool_start", tool_name: "mcp/soulstream/set_card_status" },
      { type: "tool_result", tool_name: "mcp/soulstream/set_card_status", result: "ok" },
    ]);
  });
  it("emits one error result, preferring output and falling back to the error message", () => {
    const mapper = new AntigravityEventMapper("turn");
    const failed = (index: number, tool_info: object) => step(index, { state: "ERROR", step_type: "tool", tool_info });
    const withOutput = failed(1, { name: "tool", output: "validation failed", error: { message: "fallback" } });
    const events = mapper.accept(withOutput);
    expect(events).toMatchObject([{ type: "tool_start" },
      { type: "tool_result", result: "validation failed", is_error: true }]);
    expect(field(events[0], "tool_use_id")).toBe(field(events[1], "tool_use_id"));
    expect(mapper.accept(withOutput)).toEqual([]);
    expect(mapper.accept(failed(2, { name: "tool", error: { message: "fallback" } })))
      .toMatchObject([{ type: "tool_start" }, { type: "tool_result", result: "fallback", is_error: true }]);
  });
  it("maps init, incremental text including DONE and one final assistant message", () => {
    const mapper = new AntigravityEventMapper("turn-a");
    expect(mapper.accept(init)).toMatchObject([{ type: "session", session_id: "conversation", model: "antigravity-model-d" }]);
    expect(mapper.accept(step(0, { state: "ACTIVE", text_delta: "한" }))).toMatchObject([{ type: "text_start" }, { type: "text_delta", text: "한" }]);
    expect(mapper.accept(step(0, { text_delta: "글" }))).toMatchObject([{ type: "text_delta", text: "글" }, { type: "assistant_message", content: "한글", _final_for_live_stream: true }, { type: "text_end", _live_only: true }]);
  });
  it("identifies every live and final frame by conversation, turn, and step", () => {
    const mapper = new AntigravityEventMapper("turn-a");
    const active = mapper.accept(step(0, { state: "ACTIVE", text_delta: "이미지와 " }));
    const done = mapper.accept(step(0, { text_delta: "상단 HUD" }));
    const identity = { item_id: "0", thread_id: "conversation", turn_id: "turn-a",
      raw_event_type: "antigravity/agent_response" };
    for (const event of [...active, ...done]) {
      expect(event).toMatchObject(identity);
      if (event.type !== "assistant_message") expect(field(event, "_live_only")).toBe(true);
    }
    expect(done[1]).toMatchObject({ content: "이미지와 상단 HUD", _final_for_live_stream: true });
    expect(field(mapper.accept(step(1, { text_delta: "next" }))[0], "item_id")).toBe("1");
    expect(field(new AntigravityEventMapper("turn-b").accept(step(0, { text_delta: "resume" }))[0], "turn_id")).toBe("turn-b");
  });
  it("counts each model DONE once, adds cache to input, keeps thinking inside output, ignores result cumulative usage, and reports first call, last context, and priced cost", () => {
    const mapper = new AntigravityEventMapper("turn-a", false, undefined, () => MODEL_CATALOG);
    mapper.accept(init);
    const done = step(1, { usage: { input_tokens: 10, cache_read_tokens: 100, output_tokens: 20, thinking_tokens: 15, total_tokens: 30 } });
    mapper.accept(done); mapper.accept(done);
    mapper.accept(step(2, { usage: { input_tokens: 5, cache_read_tokens: 50, output_tokens: 10, thinking_tokens: 8 } }));
    mapper.accept({ event: "result", result: { status: "SUCCESS", response: "끝", usage: { input_tokens: 9999 } } });
    expect(mapper.usage).toEqual({ input_tokens: 165, cached_input_tokens: 150, output_tokens: 30, reasoning_output_tokens: 23 });
    expect(mapper.firstCall).toEqual({ input_tokens: 110, cached_input_tokens: 100 });
    expect(mapper.terminal({ code: 0, signal: null }, false)).toMatchObject([
      { type: "context_usage", used_tokens: 65, max_tokens: 1_000_000, percent: 0 },
      {
        type: "complete",
        result: "끝",
        model: "antigravity-model-d",
        usage: mapper.usage,
        first_call: { input_tokens: 110, cached_input_tokens: 100 },
        turn_cost_usd: 0.000575,
      },
    ]);
  });
  it("pairs repeated ACTIVE and DONE-only tools, unwraps MCP to the existing Codex naming, gives resumed turns distinct IDs", () => {
    const call = step(3, { step_type: "tool", tool_info: { name: "call_mcp_tool", parameters: { ServerName: "probe", ToolName: "echo", Arguments: { text: "한글" } }, output: "답" } });
    const first = new AntigravityEventMapper("turn-a");
    const second = new AntigravityEventMapper("turn-b");
    const events = first.accept(call);
    expect(events).toMatchObject([{ type: "tool_start", tool_name: "mcp/probe/echo", tool_input: { text: "한글" } }, { type: "tool_result", result: "답", is_error: false }]);
    expect(field(events[0], "tool_use_id")).toBe(field(events[1], "tool_use_id"));
    expect(field(events[0], "tool_use_id")).not.toBe(field(second.accept(call)[0], "tool_use_id"));
    expect(first.accept(call)).toEqual([]);
    const active = step(4, { state: "ACTIVE", step_type: "tool", tool_info: { name: "view_file", parameters: {} } });
    expect(first.accept(active)).toHaveLength(1);
    expect(first.accept(active)).toEqual([]);
    expect(first.accept(step(4, { step_type: "tool", tool_info: { name: "view_file" } }))[0]).not.toHaveProperty("result");
  });
  it("holds result until close and emits one failure for missing or inconsistent result", () => {
    const mapper = new AntigravityEventMapper("turn");
    expect(mapper.accept({ event: "result", result: { status: "SUCCESS", response: "x" } })).toEqual([]);
    expect(mapper.terminal({ code: 1, signal: null }, false)).toMatchObject([{ type: "error", fatal: true }]);
    expect(new AntigravityEventMapper("turn").terminal({ code: 0, signal: null }, false)).toMatchObject([{ type: "error", fatal: true }]);
  });
  it("completes a resumed response when the CLI repeats a historical error at clean close", () => {
    // agy 1.3.5 replay: old native ERROR_MESSAGE step 3, new streamed steps 10–12.
    const mapper = new AntigravityEventMapper("resumed-turn", true);
    mapper.accept(init);
    mapper.accept(step(10, { step_type: "user_input" }));
    mapper.accept(step(12, { state: "ACTIVE", text_delta: "OK" }));
    mapper.accept(step(12, { text_delta: "\n" }));
    mapper.accept({ event: "result", result: { status: "ERROR", response: "OK\n",
      error: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 6m57s." } });
    expect(mapper.terminal({ code: 0, signal: null }, false)).toMatchObject([{ type: "complete", result: "OK\n" }]);
  });
  it.each(["new-error", "new-turn", "different-response", "bad-exit", "partial-response"])("keeps a real failure after a response (%s)", scenario => {
    const mapper = new AntigravityEventMapper("turn", scenario !== "new-turn");
    mapper.accept(step(12, { state: scenario === "partial-response" ? "ACTIVE" : "DONE", text_delta: "OK\n" }));
    if (scenario === "new-error") mapper.accept(step(13, { step_type: "error_message" }));
    mapper.accept({ event: "result", result: { status: "ERROR",
      response: scenario === "different-response" ? "partial" : "OK\n", error: "current failure" } });
    expect(mapper.terminal({ code: scenario === "bad-exit" ? 3 : 0, signal: null }, false))
      .toMatchObject([{ type: "error", fatal: true, message: "current failure" }]);
  });
  it.each([
    ['conversation "lost" not found', "antigravity_conversation_missing"],
    ['model "lost" not found', undefined],
  ])("classifies a fatal result: %s", (error, code) => {
    const mapper = new AntigravityEventMapper("turn");
    mapper.accept({ event: "result", result: { status: "ERROR", error } });
    const [event] = mapper.terminal({ code: 1, signal: null }, false);
    expect(event).toMatchObject({ type: "error", fatal: true });
    expect(event?.type === "error" && event.error_code).toBe(code);
  });

  it("suppresses expected SIGINT only, carries no success terminal, and gives a short registry failure", () => {
    const mapper = new AntigravityEventMapper("turn");
    mapper.accept({ event: "result", result: { status: "ERROR", error: "interrupted" } });
    expect(mapper.terminal({ code: 1, signal: null }, true)).toEqual([]);
    expect(mapper.terminal({ code: 1, signal: null }, false)).toMatchObject([{ type: "error", message: "interrupted" }]);
    const invalid = new AntigravityEventMapper("turn");
    invalid.accept({ event: "result", result: { status: "ERROR", error: "failed to construct executor: bad_tool not found in registry" } });
    expect(invalid.terminal({ code: 3, signal: null }, false)).toMatchObject([{ type: "error", message: "안티그라비티 도구 구성이 현재 CLI와 맞지 않아 실행을 시작하지 못했습니다." }]);
  });
  it("reports a fatal error when an interrupt was not signalled before exit", () => {
    const mapper = new AntigravityEventMapper("turn");
    expect(mapper.terminal({ code: 1, signal: null }, false))
      .toMatchObject([{ type: "error", fatal: true, message: expect.stringContaining("Antigravity exited") }]);
  });
  it("maps a quota error to a rejected credential alert and a coded error with reset time", () => {
    const startedAt = Date.now();
    const mapper = new AntigravityEventMapper("quota-turn");
    mapper.accept({ event: "result", result: {
      status: "ERROR",
      error: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 54h42m58s.",
    } });

    const events = mapper.terminal({ code: 1, signal: null }, false);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: "credential_alert", status: "rejected", raw_event_type: "antigravity/result" });
    expect(events[1]).toMatchObject({ type: "error", fatal: true, error_code: "antigravity_quota_exceeded" });
    const alert = events[0] as unknown as Record<string, unknown>;
    const error = events[1] as unknown as Record<string, unknown>;
    expect(alert.resets_at).toBe(error.resets_at);
    expect(alert).not.toHaveProperty("rate_limit_type");
    const resetAt = Date.parse(String(alert.resets_at));
    const expectedDelay = (54 * 60 * 60 + 42 * 60 + 58) * 1_000;
    expect(resetAt).toBeGreaterThanOrEqual(startedAt + expectedDelay);
    expect(resetAt).toBeLessThanOrEqual(Date.now() + expectedDelay + 1_000);
  });
  it("rejects malformed external envelopes", () => {
    expect(() => parseAntigravityEvent('{"wrong":1}')).toThrow();
    expect(() => parseAntigravityEvent('bad json')).toThrow();
  });
});
