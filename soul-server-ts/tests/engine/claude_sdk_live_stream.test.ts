import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";

import { ClaudeSdkEventMapper } from
  "../../src/engine/claude_sdk_event_mapper.js";
import { mapClaudeClientEvent } from "../../src/engine/claude_event_mapper.js";
import { ClaudeRuntimeState } from
  "../../src/engine/claude_sdk_runtime_state.js";

type Payload = Record<string, unknown>;

const LIVE_TYPES = new Set(["text_start", "text_delta", "text_end", "assistant_message"]);

let uuidCounter = 0;

function asSdkMessage(message: Record<string, unknown>): SDKMessage {
  return message as unknown as SDKMessage;
}

function streamEvent(
  event: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  uuidCounter += 1;
  return {
    type: "stream_event",
    event,
    parent_tool_use_id: null,
    uuid: `stream-uuid-${uuidCounter}`,
    session_id: "claude-sess-1",
    ...overrides,
  };
}

function textDelta(index: number, text: string): Record<string, unknown> {
  return streamEvent({
    type: "content_block_delta",
    index,
    delta: { type: "text_delta", text },
  });
}

function assistantMessage(
  content: unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  uuidCounter += 1;
  return {
    type: "assistant",
    uuid: `assistant-uuid-${uuidCounter}`,
    session_id: "claude-sess-1",
    message: { role: "assistant", content },
    ...overrides,
  };
}

function textStream(messages: Record<string, unknown>[]): Payload[] {
  const mapper = new ClaudeSdkEventMapper(new ClaudeRuntimeState());
  return messages.flatMap((message) =>
    mapper.mapSdkMessage(asSdkMessage(message))
      .flatMap((event) => mapClaudeClientEvent(event))
      .map((payload) => payload as unknown as Payload),
  );
}

function livePayloads(payloads: Payload[]): Payload[] {
  return payloads.filter((payload) => LIVE_TYPES.has(String(payload.type)));
}

function summarizeItems(live: Payload[]): string[] {
  const keyById = new Map<string, string>();
  return live.map((payload) => {
    const itemId = String(payload.item_id);
    if (!keyById.has(itemId)) keyById.set(itemId, `item${keyById.size}`);
    const key = keyById.get(itemId);
    const text = payload.content ?? payload.text;
    return `${String(payload.type)}:${key}${text ? `:${String(text)}` : ""}`;
  });
}

describe("Claude SDK live text streaming", () => {
  it("streams text blocks in order and pairs each final assistant message with its live item", () => {
    const messages = [
      streamEvent({ type: "message_start", message: { id: "msg-1" } }),
      streamEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      textDelta(0, "안녕"),
      textDelta(0, "하세요"),
      streamEvent({ type: "content_block_stop", index: 0 }),
      streamEvent({ type: "message_stop" }),
      assistantMessage([{ type: "text", text: "안녕하세요" }]),
      streamEvent({ type: "message_start", message: { id: "msg-2" } }),
      streamEvent({
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "tool-1", name: "Bash", input: {} },
      }),
      streamEvent({
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: "{\"command\":\"ls\"}" },
      }),
      streamEvent({ type: "content_block_stop", index: 0 }),
      streamEvent({ type: "message_stop" }),
      assistantMessage([{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "ls" } }]),
      streamEvent({ type: "message_start", message: { id: "msg-3" } }),
      streamEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      textDelta(0, "다시 "),
      textDelta(0, "쓰기"),
      streamEvent({ type: "content_block_stop", index: 0 }),
      streamEvent({ type: "message_stop" }),
      assistantMessage([{ type: "text", text: "다시 쓰기" }]),
      { type: "result", subtype: "success", result: "다시 쓰기", session_id: "claude-sess-1" },
    ];

    const payloads = textStream(messages);
    const live = livePayloads(payloads);

    expect(live.map((payload) => payload.type)).toEqual([
      "text_start", "text_delta", "text_delta", "assistant_message", "text_end",
      "text_start", "text_delta", "text_delta", "assistant_message", "text_end",
    ]);

    const firstItem = live[0]!.item_id;
    expect(typeof firstItem).toBe("string");
    for (const payload of live.slice(0, 5)) {
      expect(payload.item_id).toBe(firstItem);
      expect(String(payload.raw_event_type)).toMatch(/^claude\//);
    }
    expect(live[0]).toMatchObject({ type: "text_start", _live_only: true });
    expect(live[1]).toMatchObject({ type: "text_delta", _live_only: true, text: "안녕" });
    expect(live[2]).toMatchObject({ type: "text_delta", _live_only: true, text: "하세요" });
    expect(live[3]).toMatchObject({
      type: "assistant_message",
      content: "안녕하세요",
      _final_for_live_stream: true,
    });
    expect(live[3]!._live_only).toBeUndefined();
    expect(live[4]).toMatchObject({ type: "text_end", _live_only: true });

    const secondItem = live[5]!.item_id;
    expect(secondItem).not.toBe(firstItem);
    for (const payload of live.slice(5)) {
      expect(payload.item_id).toBe(secondItem);
      expect(String(payload.raw_event_type)).toMatch(/^claude\//);
    }
    expect(live[8]).toMatchObject({
      type: "assistant_message",
      content: "다시 쓰기",
      _final_for_live_stream: true,
    });
    expect(live[9]).toMatchObject({ type: "text_end", _live_only: true });

    expect(payloads).toContainEqual(expect.objectContaining({
      type: "tool_start",
      tool_name: "Bash",
      tool_use_id: "tool-1",
    }));
  });

  it("pairs blocks in FIFO order whether the completed assistant carries all blocks or one per message", () => {
    const stream = [
      streamEvent({ type: "message_start", message: { id: "msg-multi" } }),
      streamEvent({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      textDelta(0, "첫"),
      streamEvent({ type: "content_block_stop", index: 0 }),
      streamEvent({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      textDelta(1, "둘"),
      streamEvent({ type: "content_block_stop", index: 1 }),
      streamEvent({ type: "message_stop" }),
    ];
    const result = { type: "result", subtype: "success", result: "첫둘", session_id: "claude-sess-1" };
    const combined = textStream([
      ...stream,
      assistantMessage([
        { type: "text", text: "첫" },
        { type: "text", text: "둘" },
      ]),
      result,
    ]);
    const split = textStream([
      ...stream,
      assistantMessage([{ type: "text", text: "첫" }]),
      assistantMessage([{ type: "text", text: "둘" }]),
      result,
    ]);

    expect(summarizeItems(livePayloads(combined))).toEqual([
      "text_start:item0",
      "text_delta:item0:첫",
      "text_start:item1",
      "text_delta:item1:둘",
      "assistant_message:item0:첫",
      "text_end:item0",
      "assistant_message:item1:둘",
      "text_end:item1",
    ]);
    expect(summarizeItems(livePayloads(split))).toEqual(summarizeItems(livePayloads(combined)));
  });

  it("ignores thinking deltas, subagent stream events, and empty text blocks without breaking pairing", () => {
    const mapper = new ClaudeSdkEventMapper(new ClaudeRuntimeState());
    const call = (message: Record<string, unknown>): Payload[] =>
      mapper.mapSdkMessage(asSdkMessage(message))
        .flatMap((event) => mapClaudeClientEvent(event))
        .map((payload) => payload as unknown as Payload);

    const ignored = [
      streamEvent({ type: "message_start", message: { id: "msg-ignored" } }),
      streamEvent({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
      streamEvent({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "생각" } }),
      streamEvent({ type: "content_block_stop", index: 0 }),
      streamEvent({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      streamEvent({ type: "content_block_stop", index: 1 }),
    ];
    expect(livePayloads(ignored.flatMap(call))).toEqual([]);

    const subagentEvent = streamEvent(
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "하위" } },
      { parent_tool_use_id: "agent-1" },
    );
    expect(livePayloads(call(subagentEvent))).toEqual([]);

    const streamed = livePayloads([
      streamEvent({ type: "content_block_start", index: 2, content_block: { type: "text", text: "" } }),
      textDelta(2, "본문"),
      streamEvent({ type: "content_block_stop", index: 2 }),
    ].flatMap(call));
    expect(streamed.map((payload) => payload.type)).toEqual(["text_start", "text_delta"]);
    const itemId = streamed[0]!.item_id;

    const completed = [
      assistantMessage([
        { type: "text", text: "" },
        { type: "text", text: "본문" },
      ]),
    ].flatMap(call);
    expect(completed.map((payload) => payload.type)).toEqual(["assistant_message", "text_end"]);
    expect(completed[0]).toMatchObject({
      content: "본문",
      item_id: itemId,
      _final_for_live_stream: true,
      raw_event_type: expect.stringMatching(/^claude\//),
    });
    expect(completed[1]).toMatchObject({ type: "text_end", item_id: itemId });
  });

  it("closes open live blocks on result and starts the next turn with a new identifier", () => {
    const mapper = new ClaudeSdkEventMapper(new ClaudeRuntimeState());
    const call = (message: Record<string, unknown>): Payload[] =>
      mapper.mapSdkMessage(asSdkMessage(message))
        .flatMap((event) => mapClaudeClientEvent(event))
        .map((payload) => payload as unknown as Payload);

    const opened = livePayloads([
      streamEvent({ type: "message_start", message: { id: "msg-open" } }),
      textDelta(0, "열린 글"),
    ].flatMap(call));
    expect(opened.map((payload) => payload.type)).toEqual(["text_start", "text_delta"]);
    const openItemId = opened[0]!.item_id;

    const resultPayloads = call({
      type: "result",
      subtype: "success",
      result: "열린 글",
      session_id: "claude-sess-1",
    });
    expect(resultPayloads).toContainEqual(expect.objectContaining({
      type: "text_end",
      item_id: openItemId,
      raw_event_type: expect.stringMatching(/^claude\//),
    }));

    const unpaired = call(assistantMessage([{ type: "text", text: "짝 없는 완성" }]));
    expect(unpaired.map((payload) => payload.type)).toEqual(["assistant_message"]);
    expect(unpaired[0]).not.toHaveProperty("_final_for_live_stream");

    const nextTurn = livePayloads([textDelta(0, "다음 턴")].flatMap(call));
    expect(nextTurn.map((payload) => payload.type)).toEqual(["text_start", "text_delta"]);
    expect(nextTurn[0]!.item_id).not.toBe(openItemId);
  });

  it("keeps durable dedupe keys stable when a paired text block adds a live text_end", () => {
    const assistantUuid = "assistant-dedupe-uuid-1";
    const content = [
      { type: "text", text: "본문" },
      { type: "tool_use", id: "tool-dedupe-1", name: "Bash", input: { command: "ls" } },
    ];
    const streamed = textStream([
      streamEvent({ type: "message_start", message: { id: "msg-dedupe" } }),
      textDelta(0, "본문"),
      assistantMessage(content, { uuid: assistantUuid }),
    ]);
    const plain = textStream([
      assistantMessage(content, { uuid: assistantUuid }),
    ]);
    const durableKeys = (payloads: Payload[]) => payloads
      .filter((payload) => payload._live_only !== true)
      .map((payload) => payload._dedupe_key);

    expect(durableKeys(streamed)).toEqual([
      `claude-sdk:assistant:${assistantUuid}:0`,
      `claude-sdk:assistant:${assistantUuid}:1`,
    ]);
    expect(durableKeys(streamed)).toEqual(durableKeys(plain));
  });
});
