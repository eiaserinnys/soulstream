/**
 * event-processor — dedup 동작 테스트.
 *
 * Phase 2-A 평탄화 후 (atom 260507.01.fe-tree-flattening):
 *   historyMode 분기 폐기로 모든 배치에서 lastEventId 이하 이벤트는 일관 dedup 차단된다.
 *   배치 내 중복 eventId는 placeInTree의 nodeMap.has 가드가 silent skip한다.
 */

import { describe, it, expect } from "vitest";
import { processEventsBatch } from "./event-processor";
import { createProcessingContext } from "./processing-context";
import type { EventTreeNode, SoulSSEEvent } from "@shared/types";
import { flattenTree } from "../lib/flatten-tree";
import { groupManuscriptMessages, groupMessages } from "../lib/grouping";
import { buildChatTimelineItems } from "../components/chat/ChatView.thinking-indicator";
import { createI18n } from "@soulstream/i18n";
import { at, jevCandidatesEvent, publishedUi, reportTimelineEvent, wire } from "./event-fixtures.test-fixture";

const koText = { t: createI18n("ko").t, language: "ko" as const };

const project = (root: EventTreeNode | null) => flattenTree(root, { text: koText });
const rowTypes = (root: EventTreeNode | null) => project(root).map((message) => message.treeNodeType);
const textRows = (root: EventTreeNode | null) => project(root).filter((message) => message.treeNodeType === "text");
const textContents = (root: EventTreeNode | null) => textRows(root).map((message) => message.content);

function runBatch(
  events: Parameters<typeof processEventsBatch>[0],
  ctx = createProcessingContext(),
  root: EventTreeNode | null = null,
  lastEventId = 0,
  ...skipDedup: [boolean?]
) {
  return processEventsBatch(events, ctx, root, "sess-1", null, lastEventId, ...skipDedup);
}

const makeUserMessageEvent = (eventId: number) =>
  at(eventId, wire("user_message", { text: `msg-${eventId}`, timestamp: 0 }));
const makePromptSuggestionEvent = (eventId: number, text: string) =>
  at(eventId, wire("prompt_suggestion", { timestamp: 0, text }));
const makeTextStartEvent = (eventId: number) => at(eventId, wire("text_start", { timestamp: 0 }));
const makeAssistantMessageEvent = (eventId: number, content: string) =>
  at(eventId, wire("assistant_message", { content, timestamp: eventId }));
const makeCompleteEvent = (eventId: number) =>
  at(eventId, wire("complete", { result: "Turn completed", attachments: [] }));
const makeToolStartEvent = (eventId: number, toolUseId: string) =>
  at(eventId, wire("tool_start", {
    timestamp: eventId, tool_use_id: toolUseId, tool_name: "Read", tool_input: { file_path: toolUseId + ".ts" },
  }));
const makeTurnSummaryEvent = (eventId: number, finalResponseEventId: number, content = "턴에서 결정한 내용을 요약했다.") =>
  at(eventId, wire("turn_summary", {
    content,
    turn_start_event_id: 101,
    final_response_event_id: finalResponseEventId,
    parent_event_id: finalResponseEventId,
    model: "gpt-5.6-terra",
    latency_ms: 800,
    attempts: 1,
    timestamp: eventId,
    unexpected_future_field: { safe: true },
  }));

describe("processEventsBatch — dedup", () => {
  it("accepts liveSeq=0 as the first exact live text event", () => {
    const ctx = createProcessingContext();
    const result = runBatch([
      at(0, wire("text_start", { timestamp: 0, streamIdentity: "stream-zero", liveSeq: 0, liveTextMode: "replace" })),
      at(0, wire("text_delta", { timestamp: 1, text: "first chunk", streamIdentity: "stream-zero", liveSeq: 1, liveTextMode: "append" })),
    ], ctx);

    expect(result.root?.children).toEqual([
      expect.objectContaining({ type: "text", content: "first chunk" }),
    ]);
    expect(ctx.liveTextLastSeqByIdentity.get("stream-zero")).toBe(1);
  });

  it("context_manifest는 이벤트 ID만 전진시키고 채팅 트리는 바꾸지 않음", () => {
    const ctx = createProcessingContext();
    const event: SoulSSEEvent = {
      type: "context_manifest",
      compiler_version: "phase-a.v1",
      spec_hash: "a".repeat(64),
      source_count: 0,
      total_chars: 0,
      total_token_estimate: 0,
      sources: [],
    };

    const result = runBatch([at(12, event)], ctx);

    expect(result.updated).toBe(false);
    expect(result.root).toBeNull();
    expect(result.maxEventId).toBe(12);
    expect(result.notifications).toEqual([]);
  });

  it("context_usage가 빈 트리에서도 context_usage node를 만든다", () => {
    const ctx = createProcessingContext();
    const usage = wire("context_usage", { used_tokens: 6_300, max_tokens: 10_000, percent: 63, estimated: true });
    const result = runBatch([at(14, usage)], ctx);

    expect(result.root?.children).toEqual([
      expect.objectContaining({
        id: "context-usage-14",
        type: "context_usage",
        contextUsageData: {
          usedTokens: 6_300,
          maxTokens: 10_000,
          percent: 63,
          estimated: true,
        },
      }),
    ]);
  });

  it("generation_started 행을 보존하고 커서가 전진한다", () => {
    const ctx = createProcessingContext();
    const event = wire("generation_started", { generation: 2, timestamp: 1731700000 });

    const result = runBatch([at(13, event)], ctx);

    expect(result.updated).toBe(true);
    expect(rowTypes(result.root)).toEqual(["generation_started"]);
    expect(result.maxEventId).toBe(13);
    expect(ctx.nodeMap.has("generation-started-13")).toBe(true);
    expect(result.notifications).toEqual([]);
  });

  it("report_timeline 이벤트를 실제 store 경로에서 채팅 시스템 행으로 만든다", () => {
    const ctx = createProcessingContext();
    const event = reportTimelineEvent("card-1");

    const result = runBatch([at(14, event)], ctx);

    expect(project(result.root)).toEqual([
      expect.objectContaining({
        role: "system",
        content: "",
        treeNodeType: "report_timeline",
        reportTimeline: expect.objectContaining({ line_key: "card-1", title: "검수 요청" }),
      }),
    ]);
    expect(result.maxEventId).toBe(14);
  });

  it("raw Jev 기록을 입력 아래에 투영하고 늦게 온 입력에 재배치한다", () => {
    const ctx = createProcessingContext();
    const jevEvent = jevCandidatesEvent("input-late");
    const first = runBatch([at(15, jevEvent)], ctx, null, 0, true);
    expect(project(first.root)).toEqual([]);
    const laterInput = wire("user_message", { text: "내 입력", timestamp: 16, input_id: "input-late" });
    const second = runBatch([at(16, laterInput)], ctx, first.root, 0, true);
    expect(project(second.root).map((message) => [message.treeNodeType, message.inputId ?? message.preparedInputId])).toEqual([
      ["user_message", "input-late"], ["persistent_jev_candidates", "input-late"],
    ]);
  });

  it("lastEventId 이하 이벤트를 차단 (모든 배치 일관 적용)", () => {
    const ctx = createProcessingContext();

    const events = [
      makeUserMessageEvent(5),  // <= lastEventId(10) → 차단
      makeUserMessageEvent(11), // > lastEventId(10) → 처리
    ];

    const result = runBatch(events, ctx, null, 10);

    // 11만 트리에 추가됨, 5는 dedup으로 차단
    expect(result.updated).toBe(true);
    expect(result.maxEventId).toBe(11);
    expect(ctx.nodeMap.has("11")).toBe(true);
    expect(ctx.nodeMap.has("5")).toBe(false);
  });

  it("같은 배치 내 중복 eventId는 placeInTree silent skip 가드가 차단", () => {
    const ctx = createProcessingContext();

    const events = [
      makeUserMessageEvent(5),
      makeUserMessageEvent(5), // 같은 id 중복 — skip 가드가 두 번째 차단
    ];

    const result = runBatch(events, ctx);

    expect(result.updated).toBe(true);
    // 첫 번째만 등록, 두 번째는 placeInTree에서 skip
    expect(ctx.nodeMap.has("5")).toBe(true);
    // root.children에 user_message가 1개만 있어야 함 (평면 push)
    const root = result.root;
    expect(root).not.toBeNull();
    const userMsgChildren = (root?.children ?? []).filter(
      (c) => c.type === "user_message",
    );
    expect(userMsgChildren.length).toBe(1);
  });

  it("eventId 없는 live-only 이벤트는 lastEventId 커서를 되돌리지 않는다", () => {
    const ctx = createProcessingContext();

    const liveOnlyStart = wire("text_start", { timestamp: 0, tool_use_id: "item-live", _live_only: true });
    const result = runBatch([at(0, liveOnlyStart)], ctx, null, 42);

    expect(result.updated).toBe(true);
    expect(result.maxEventId).toBe(42);
  });
});

describe("processEventsBatch — prompt_suggestion", () => {
  it("배치에 prompt_suggestion 1건: BatchResult.promptSuggestion에 sessionId+text", () => {
    const ctx = createProcessingContext();
    const result = runBatch([makePromptSuggestionEvent(11, "first")], ctx);

    expect(result.promptSuggestion).toEqual({ sessionId: "sess-1", text: "first" });
    expect(result.clearPromptSuggestionFor).toBeNull();
  });

  it("배치에 prompt_suggestion 여러 건: later wins (마지막 값이 정본)", () => {
    const ctx = createProcessingContext();
    const result = runBatch([
      makePromptSuggestionEvent(11, "first"),
      makePromptSuggestionEvent(12, "second"),
      makePromptSuggestionEvent(13, "third"),
    ], ctx);

    expect(result.promptSuggestion).toEqual({ sessionId: "sess-1", text: "third" });
  });

  it("배치에 text_start가 포함되면 clearPromptSuggestionFor에 sessionId", () => {
    const ctx = createProcessingContext();
    const result = runBatch([makeTextStartEvent(11)], ctx);

    expect(result.clearPromptSuggestionFor).toBe("sess-1");
  });

  it("배치에 text_start와 prompt_suggestion이 모두 있으면 둘 다 BatchResult에 담긴다 (dispatcher가 clear→set 순서로 적용)", () => {
    const ctx = createProcessingContext();
    const result = runBatch([
      makeTextStartEvent(10),               // clear 신호
      makePromptSuggestionEvent(20, "new"), // set 신호 (새 turn 직후)
    ], ctx);

    expect(result.clearPromptSuggestionFor).toBe("sess-1");
    expect(result.promptSuggestion).toEqual({ sessionId: "sess-1", text: "new" });
  });

  it("activeSessionKey가 null이면 promptSuggestion/clearPromptSuggestionFor 둘 다 null", () => {
    const ctx = createProcessingContext();
    const result = processEventsBatch(
      [
        makePromptSuggestionEvent(11, "hello"),
        makeTextStartEvent(12),
      ],
      ctx,
      null,
      null,
      null,
      0,
    );

    expect(result.promptSuggestion).toBeNull();
    expect(result.clearPromptSuggestionFor).toBeNull();
  });
});

describe("processEventsBatch — app-server final assistant message", () => {
  it("live final assistant_message replaces the streaming text node instead of creating a duplicate bubble", () => {
    const ctx = createProcessingContext();
    const ui = publishedUi("Hello final");
    const result = runBatch([
      at(0, wire("text_start", { timestamp: 1, tool_use_id: "item-1", _live_only: true })),
      at(0, wire("text_delta", { timestamp: 2, text: "Hel", tool_use_id: "item-1", _live_only: true })),
      at(9, wire("assistant_message", { timestamp: 3, content: "Hello final", tool_use_id: "item-1", ui })),
      at(0, wire("text_delta", { timestamp: 4, text: "lo", tool_use_id: "item-1", _live_only: true })),
      at(10, wire("assistant_message", {
        timestamp: 5,
        content: "Hello final",
        tool_use_id: "item-1",
        _final_for_live_stream: true,
        truncation: { original_bytes: 700_000, attachment: null },
      })),
      at(0, wire("text_end", { timestamp: 5, tool_use_id: "item-1", _live_only: true })),
    ], ctx);

    const messages = project(result.root);
    expect(messages).toHaveLength(2);
    const uiMessage = messages.find((message) => message.treeNodeType === "assistant_message");
    const finalText = messages.find((message) => message.treeNodeType === "text");
    expect(uiMessage).toMatchObject({
      role: "assistant",
      content: "Hello final",
      treeNodeType: "assistant_message",
    });
    expect(uiMessage?.ui).toBe(ui);
    expect(finalText).toMatchObject({
      role: "assistant",
      content: "Hello final",
      isStreaming: false,
      treeNodeType: "text",
      truncation: { original_bytes: 700_000, attachment: null },
    });
    expect((result.root?.children ?? [])).toHaveLength(2);
  });

  it("keeps same-content UI and ordinary assistant messages as separate nodes", () => {
    const document = { schema_version: 1, title: "Answer" };
    const ui = { schema_version: 1, revision: 1, ui_id: "ui_same-content", hash: "same-content-hash", document };
    const result = runBatch([
      at(20, wire("assistant_message", { content: "Answer", ui })),
      at(21, wire("assistant_message", { content: "Answer" })),
    ]);

    const messages = project(result.root);
    expect(messages).toHaveLength(2);
    expect(messages.map((message) => message.content)).toEqual(["Answer", "Answer"]);
    expect(messages[0].id).not.toBe(messages[1].id);
    expect(messages[0].ui).toBe(ui);
    expect(messages[1].ui).toBeUndefined();
  });

  it("id 없는 live-only text_start는 과거 이벤트보다 뒤에 붙는다", () => {
    const ctx = createProcessingContext();
    const base = runBatch([
      makeUserMessageEvent(10),
      at(11, wire("assistant_message", { timestamp: 1, content: "Stored answer" })),
    ], ctx);

    const live = runBatch([
      at(0, wire("text_start", { timestamp: 2, tool_use_id: "item-live", _live_only: true })),
      at(0, wire("text_delta", { timestamp: 3, text: "Streaming", tool_use_id: "item-live", _live_only: true })),
    ], ctx, base.root, 11);

    const children = live.root?.children ?? [];
    expect(children.map((child) => child.type)).toEqual([
      "user_message",
      "assistant_message",
      "text",
    ]);
    expect(children.at(-1)).toMatchObject({
      type: "text",
      content: "Streaming",
    });
    expect(live.maxEventId).toBe(11);
  });

  it("history final assistant_message without a live stream creates one assistant message", () => {
    const ctx = createProcessingContext();
    const result = runBatch([
      at(10, wire("assistant_message", {
        timestamp: 4,
        content: "Hello final",
        tool_use_id: "item-1",
        _final_for_live_stream: true,
        truncation: { original_bytes: 900_000, attachment: null },
        attachment_ids: ["history-final-output"],
      })),
    ], ctx);

    const messages = project(result.root);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: "assistant",
      content: "Hello final",
      treeNodeType: "assistant_message",
      truncation: { original_bytes: 900_000, attachment: null },
      attachmentIds: ["history-final-output"],
    });
  });

  it("history stream fragments loaded after the final assistant_message do not create a duplicate bubble", () => {
    const ctx = createProcessingContext();
    const first = runBatch([
      at(10, wire("assistant_message", {
        timestamp: 4,
        content: "Hello final",
        tool_use_id: "item-1",
        _final_for_live_stream: true,
      })),
    ], ctx, null, 0, true);

    const second = runBatch([
      at(1, wire("text_start", { timestamp: 1, tool_use_id: "item-1", _live_only: true })),
      at(2, wire("text_delta", { timestamp: 2, text: "Hello", tool_use_id: "item-1", _live_only: true })),
      at(3, wire("text_end", { timestamp: 3, tool_use_id: "item-1", _live_only: true })),
    ], ctx, first.root, 10, true);

    const messages = project(second.root);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: "assistant",
      content: "Hello final",
      treeNodeType: "assistant_message",
    });
  });
});

describe("processEventsBatch — 빈 live text 투영", () => {
  it("빈 start/end 다섯 개를 숨기고 응답·완료와 인접 도구 묶음을 보존한다", () => {
    const ctx = createProcessingContext();
    const emptyStreamStarts = Array.from({ length: 5 }, (_, index) => {
      const streamIdentity = "argon-empty-" + (index + 1);
      return at(0, wire("text_start", { timestamp: index * 2, streamIdentity, liveSeq: 0, liveTextMode: "replace" }));
    });
    const emptyStreamEnds = Array.from({ length: 5 }, (_, index) => at(0, wire("text_end", {
      timestamp: index * 2 + 1, streamIdentity: "argon-empty-" + (index + 1), liveSeq: 1, liveTextMode: "append",
    })));

    const startPhase = runBatch([makeToolStartEvent(1, "tool-before"), ...emptyStreamStarts], ctx);
    const startMessages = project(startPhase.root);
    expect(startMessages.filter((message) => message.treeNodeType === "text")).toHaveLength(0);
    expect(buildChatTimelineItems(groupMessages(startMessages), startMessages, "running").at(-1)).toEqual({
      type: "thinking-indicator",
    });

    const emptyPhase = runBatch([...emptyStreamEnds, makeToolStartEvent(2, "tool-after")], ctx, startPhase.root, startPhase.maxEventId);
    const emptyMessages = project(emptyPhase.root);
    const defaultGrouped = groupMessages(emptyMessages);
    const manuscriptGrouped = groupManuscriptMessages(emptyMessages);

    expect(emptyMessages.filter((message) => message.treeNodeType === "text")).toHaveLength(0);
    expect(defaultGrouped.find((item) => item.type === "tool-group")).toMatchObject({
      type: "tool-group",
      messages: [{ toolName: "Read" }, { toolName: "Read" }],
    });
    expect(manuscriptGrouped.find((item) => item.type === "activity-group")).toMatchObject({
      type: "activity-group",
      messages: [{ toolName: "Read" }, { toolName: "Read" }],
    });
    const orderedHistory = runBatch([
      makeToolStartEvent(10, "history-tool-before"),
      at(11, wire("text_start", { timestamp: 11 })),
      at(12, wire("text_end", { timestamp: 12 })),
      makeToolStartEvent(13, "history-tool-after"),
    ], createProcessingContext(), null, 0, true);
    const orderedHistoryMessages = project(orderedHistory.root);
    expect(groupMessages(orderedHistoryMessages).find((item) => item.type === "tool-group")).toMatchObject({
      type: "tool-group",
      messages: [{ toolName: "Read" }, { toolName: "Read" }],
    });
    expect(groupManuscriptMessages(orderedHistoryMessages).find((item) => item.type === "activity-group")).toMatchObject({
      type: "activity-group",
      messages: [{ toolName: "Read" }, { toolName: "Read" }],
    });
    expect(buildChatTimelineItems(defaultGrouped, emptyMessages, "running").at(-1)).toEqual({
      type: "thinking-indicator",
    });

    const normalText = runBatch([
      at(0, wire("text_start", {
        timestamp: 20,
        streamIdentity: "argon-normal",
        liveSeq: 0,
        liveTextMode: "replace",
      })),
      at(0, wire("text_delta", {
        timestamp: 21,
        streamIdentity: "argon-normal",
        liveSeq: 1,
        liveTextMode: "append",
        text: "  Argon response ✨  ",
      })),
    ], ctx, emptyPhase.root, emptyPhase.maxEventId);
    const streamingMessages = project(normalText.root);
    expect(streamingMessages.filter((message) => message.treeNodeType === "text")).toMatchObject([
      { content: "  Argon response ✨  ", isStreaming: true },
    ]);
    expect(buildChatTimelineItems(groupMessages(streamingMessages), streamingMessages, "running")
      .some((item) => item.type === "thinking-indicator")).toBe(false);

    const normalEnd = wire("text_end", { timestamp: 22, streamIdentity: "argon-normal", liveSeq: 2, liveTextMode: "append" });
    const endedText = runBatch([at(0, normalEnd)], ctx, normalText.root, normalText.maxEventId);
    const endedMessages = project(endedText.root);
    expect(endedMessages.filter((message) => message.treeNodeType === "text")).toMatchObject([
      { content: "  Argon response ✨  ", isStreaming: false },
    ]);
    expect(buildChatTimelineItems(groupMessages(endedMessages), endedMessages, "running").at(-1)).toEqual({
      type: "thinking-indicator",
    });

    const complete = runBatch([
      at(3, wire("assistant_message", {
        content: "  Argon response ✨  ",
        timestamp: 23,
        streamIdentity: "argon-normal",
        _final_for_live_stream: true,
      })),
      makeCompleteEvent(4),
    ], ctx, endedText.root, endedText.maxEventId);
    const completedMessages = project(complete.root);
    expect(completedMessages.filter((message) => message.treeNodeType === "text")).toMatchObject([
      { content: "  Argon response ✨  ", isStreaming: false },
    ]);
    expect(completedMessages.filter((message) => message.treeNodeType === "complete")).toHaveLength(1);
    expect(buildChatTimelineItems(groupMessages(completedMessages), completedMessages, "completed")
      .some((item) => item.type === "thinking-indicator")).toBe(false);
  });

  it("빈 snapshot은 투영하지 않고, 비공백 snapshot과 durable history의 완료를 보존한다", () => {
    const snapshot = runBatch([at(0, wire("text_snapshot", {
      throughLiveSeq: 5,
      streams: [
        { streamIdentity: "snapshot-empty", text: "  \n", updatedAt: "2026-10-15T00:00:00Z" },
        { streamIdentity: "snapshot-visible", text: " Snapshot response ✨ ", updatedAt: "2026-10-15T00:00:01Z" },
      ],
    }))]);

    expect(textContents(snapshot.root)).toEqual([
      " Snapshot response ✨ ",
    ]);

    const stored = [makeAssistantMessageEvent(10, "Stored response"), makeCompleteEvent(11)];
    const history = runBatch(stored, createProcessingContext(), null, 0, true);
    expect(project(history.root).map((message) => [message.treeNodeType, message.content])).toEqual([
      ["assistant_message", "Stored response"],
      ["complete", "턴 완료"],
    ]);
  });
});

describe("processEventsBatch — skipDedup (history prepend 경로)", () => {
  it("skipDedup=true: lastEventId 이하 과거 이벤트도 처리 (history prepend 의도)", () => {
    const ctx = createProcessingContext();

    const events = [
      makeUserMessageEvent(3),  // <= lastEventId(10), 차단되어선 안 됨
      makeUserMessageEvent(7),  // <= lastEventId(10), 차단되어선 안 됨
    ];

    const result = runBatch(events, ctx, null, 10, true);

    expect(result.updated).toBe(true);
    // 두 이벤트 모두 nodeMap에 등록됨 (dedup 우회)
    expect(ctx.nodeMap.has("3")).toBe(true);
    expect(ctx.nodeMap.has("7")).toBe(true);
    // skipDedup이라도 maxEventId는 비교 ASC 갱신만 — caller(processHistoryEvents)가 Math.max로 보호
    expect(result.maxEventId).toBe(10);
  });

  it("skipDedup=true에서도 같은 배치 내 중복 eventId는 placeInTree 가드가 차단", () => {
    const ctx = createProcessingContext();

    const events = [
      makeUserMessageEvent(5),
      makeUserMessageEvent(5),
    ];

    const result = runBatch(events, ctx, null, 0, true);

    expect(result.updated).toBe(true);
    expect(ctx.nodeMap.has("5")).toBe(true);
    const root = result.root;
    expect(root).not.toBeNull();
    const userMsgChildren = (root?.children ?? []).filter(
      (c) => c.type === "user_message",
    );
    expect(userMsgChildren.length).toBe(1);
  });

  it("skipDedup 기본값 false (라이브 SSE 경로)", () => {
    const ctx = createProcessingContext();

    const events = [
      makeUserMessageEvent(3),  // <= lastEventId(10) → 차단 (기본 동작)
      makeUserMessageEvent(11), // > lastEventId(10) → 처리
    ];

    // skipDedup 인자 미전달 — 기본값 false
    const result = runBatch(events, ctx, null, 10);

    expect(result.updated).toBe(true);
    expect(ctx.nodeMap.has("11")).toBe(true);
    expect(ctx.nodeMap.has("3")).toBe(false); // dedup 차단
  });
});

describe("live text lifecycle fences", () => {
  const liveText = (type: "text_start" | "text_delta" | "text_end", streamIdentity: string, text?: string) =>
    wire(type, {
      streamIdentity,
      liveSeq: type === "text_start" ? 1 : type === "text_delta" ? 2 : 3,
      liveTextMode: "append",
      ...(text === undefined ? {} : { text }),
    });

  it.each(["intervention_sent", "user_message", "complete", "session_ended"] as const)(
    "단건 %s는 미완료 transient만 지우고 완료 텍스트는 보존한다",
    (type) => {
      const ctx = createProcessingContext();
      const started = runBatch([
        at(0, liveText("text_start", "stream-a")),
        at(0, liveText("text_delta", "stream-a", "stale A")),
        at(0, liveText("text_start", "stream-complete")),
        at(0, liveText("text_delta", "stream-complete", "finished")),
        at(0, liveText("text_end", "stream-complete")),
      ], ctx);
      const result = runBatch([at(2, wire(type, { liveSeq: 2 }))], ctx, started.root, started.maxEventId);

      expect(result.updated).toBe(true);
      expect(textContents(result.root)).toEqual(["finished"]);
    },
  );

  it("배치 경계는 transient A를 제거하고 다음 assistant B를 새 preview로 받는다", () => {
    const ctx = createProcessingContext();
    const result = runBatch([
      at(0, liveText("text_start", "stream-a")),
      at(0, liveText("text_delta", "stream-a", "stale A")),
      at(2, wire("complete", { result: "done" })),
      at(0, liveText("text_start", "stream-b")),
      at(0, liveText("text_delta", "stream-b", "fresh B")),
    ], ctx);

    expect(textContents(result.root)).toEqual(["fresh B"]);
    expect(ctx.activeTextTarget?.content).toBe("fresh B");
  });

  it("경계 뒤 늦은 A text_end는 새 B를 완료시키지 않는다", () => {
    const ctx = createProcessingContext();
    const started = runBatch([
      at(0, liveText("text_start", "stream-a")),
      at(0, liveText("text_delta", "stream-a", "stale A")),
      at(2, wire("intervention_sent", { text: "next" })),
      at(0, liveText("text_start", "stream-b")),
      at(0, liveText("text_delta", "stream-b", "fresh B")),
    ], ctx);

    const ended = runBatch([at(0, liveText("text_end", "stream-a"))], ctx, started.root, started.maxEventId);

    expect(ctx.activeTextTarget?.content).toBe("fresh B");
    expect(ctx.activeTextTarget?.textCompleted).not.toBe(true);
    expect(textContents(ended.root)).toEqual(["fresh B"]);
  });

  it("snapshot 이후 재주장된 durable 경계는 cursor 이하라도 transient를 지우고 DB 노드는 중복하지 않는다", () => {
    const ctx = createProcessingContext();
    const snapshot = runBatch([at(0, wire("text_snapshot", {
      throughLiveSeq: 10,
      streams: [{ streamIdentity: "stream-a", text: "stale A", updatedAt: "2026-10-31T00:00:00Z" }],
    }))], ctx);

    const replayed = runBatch([at(7, wire("intervention_sent", { text: "next", liveSeq: 11 }))], ctx, snapshot.root, 20);

    expect(replayed.updated).toBe(true);
    expect(ctx.liveTextThroughSeq).toBe(11);
    expect(textRows(replayed.root)).toHaveLength(0);
    expect(project(replayed.root).filter((message) => message.treeNodeType === "intervention")).toHaveLength(0);
  });

  it("history prepend의 과거 user_message는 현재 transient preview를 지우지 않는다", () => {
    const ctx = createProcessingContext();
    const live = runBatch([
      at(0, liveText("text_start", "stream-b")),
      at(0, liveText("text_delta", "stream-b", "current B")),
    ], ctx);

    const history = runBatch([at(1, wire("user_message", { text: "old turn" }))], ctx, live.root, 0, true);

    expect(textContents(history.root)).toEqual(["current B"]);
  });
});

describe("turn_summary — 응답 anchor 직접 캡션 투영", () => {
  it("뒤 이벤트가 표시된 후 늦게 도착해도 final response 바로 뒤에 삽입한다", () => {
    const ctx = createProcessingContext();
    const initial = runBatch([
      makeAssistantMessageEvent(119, "최종 응답"),
      makeCompleteEvent(120),
      makeUserMessageEvent(130),
    ], ctx);
    const before = project(initial.root);

    const late = runBatch([at(140, makeTurnSummaryEvent(140, 119).event)], ctx, initial.root, 130);
    const after = project(late.root);

    expect(after.map((message) => message.treeNodeType)).toEqual([
      "assistant_message",
      "turn_summary",
      "complete",
      "user_message",
    ]);
    expect(after[1]).toMatchObject({
      role: "system",
      content: "턴에서 결정한 내용을 요약했다.",
      eventId: 140,
    });
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[1]);
    expect(after[3]).toBe(before[2]);
  });

  it("summary가 먼저 로드되면 숨고 anchor가 pagination으로 오면 같은 stable key로 결합한다", () => {
    const ctx = createProcessingContext();
    const latestPage = runBatch([makeUserMessageEvent(130), makeTurnSummaryEvent(140, 119)], ctx);

    expect(rowTypes(latestPage.root)).toEqual([
      "user_message",
    ]);

    const olderPage = runBatch([
      makeAssistantMessageEvent(119, "최종 응답"),
      makeCompleteEvent(120),
    ], ctx, latestPage.root, 140, true);

    expect(rowTypes(olderPage.root)).toEqual([
      "assistant_message",
      "turn_summary",
      "complete",
      "user_message",
    ]);
  });

  it.each([
    {
      label: "intervention_sent",
      event: {
        type: "intervention_sent",
        user: "operator",
        text: "다음 턴 개입",
      },
      expectedType: "intervention",
    },
    {
      label: "session_notification",
      event: {
        type: "session_notification",
        delivery_id: "delivery-next",
        delivery_intent: "runtime_followup",
        source: "agent",
        text: "다음 턴 알림",
        disposition: "auto_resume",
      },
      expectedType: "session_notification",
    },
  ])("$label이 뒤에 있어도 summary는 final response 바로 뒤다", ({ event, expectedType }) => {
    const ctx = createProcessingContext();
    const result = runBatch([
      makeAssistantMessageEvent(119, "최종 응답"),
      makeCompleteEvent(120),
      at(130, event as unknown as SoulSSEEvent),
      makeTurnSummaryEvent(140, 119),
    ], ctx);

    expect(rowTypes(result.root)).toEqual([
      "assistant_message",
      "turn_summary",
      "complete",
      expectedType,
    ]);
  });

  it("final이 미로딩이고 parent가 로딩됐으면 parent 바로 뒤에 렌더한다", () => {
    const ctx = createProcessingContext();
    const result = runBatch([
      makeAssistantMessageEvent(118, "parent 응답"),
      at(140, wire("turn_summary", {
        content: "parent fallback 요약",
        final_response_event_id: 119,
        parent_event_id: 118,
      })),
    ], ctx);

    expect(project(result.root)).toEqual([
      expect.objectContaining({
        treeNodeType: "assistant_message",
        eventId: 118,
      }),
      expect.objectContaining({
        treeNodeType: "turn_summary",
        content: "parent fallback 요약",
      }),
    ]);
  });

  it("유효 anchor 후보가 없는 legacy만 자기 event ID 위치로 fail-open한다", () => {
    const ctx = createProcessingContext();
    const result = runBatch([
      makeUserMessageEvent(100),
      at(110, wire("turn_summary", { content: "legacy 요약" })),
      makeAssistantMessageEvent(120, "후속 응답"),
    ], ctx);

    expect(rowTypes(result.root)).toEqual([
      "user_message",
      "turn_summary",
      "assistant_message",
    ]);
  });

  it("숫자 문자열 anchor는 유효한 safe integer가 아니므로 legacy 위치로 fail-open한다", () => {
    const ctx = createProcessingContext();
    const result = runBatch([
      makeAssistantMessageEvent(100, "앞 응답"),
      at(110, wire("turn_summary", {
        content: "문자열 anchor 요약",
        final_response_event_id: "130",
        parent_event_id: "130",
      })),
      makeCompleteEvent(120),
      makeAssistantMessageEvent(130, "문자열이 가리킨 응답"),
    ], ctx);

    expect(rowTypes(result.root)).toEqual([
      "assistant_message",
      "turn_summary",
      "complete",
      "assistant_message",
    ]);
  });

  it("필수 필드가 없는 payload는 건너뛰고 같은 배치의 다음 이벤트를 처리한다", () => {
    const ctx = createProcessingContext();
    const result = runBatch([at(140, wire("turn_summary", { model: "gpt-5.6-terra" })), makeUserMessageEvent(141)], ctx);

    expect(ctx.nodeMap.has("140")).toBe(false);
    expect(rowTypes(result.root)).toEqual([
      "user_message",
    ]);
    expect(result.maxEventId).toBe(141);
  });
});
