/**
 * flatten-tree 테스트
 *
 * 트리 → flat ChatMessage 리스트 변환의 정확성을 검증합니다.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import * as publicStatus from "../hooks/useAtomPublicUrl";
import { flattenTree, clearFlattenTreeCache, extractEventId } from "./flatten-tree";
import type {
  AssistantMessageNode,
  CompactNode,
  CompleteNode,
  ErrorNode,
  EventTreeNode,
  ResultNode,
  SessionNode,
  SessionNotificationNode,
  SystemMessageNode,
  TextNode,
  ThinkingNode,
  TokenUsage,
  ToolNode,
  TurnSummaryNode,
  UserMessageNode,
} from "@shared/types";
import { createI18n } from "@soulstream/i18n";

const koText = { t: createI18n("ko").t, language: "ko" as const };

const CHAT_MESSAGE_EVENT_ID_INVENTORY = {
  session: "synthetic",
  user_message: "render",
  system_message: "render",
  session_notification: "render",
  intervention: "render",
  thinking: "render",
  text: "render",
  tool: "render",
  tool_use: "render",
  result: "hidden",
  compact: "render",
  complete: "render",
  error: "render",
  input_request: "render",
  tool_approval: "render",
  assistant_message: "render",
  assistant_error: "hidden",
  away_summary: "render",
  turn_summary: "render",
  assigned_card_context: "render",
  generation_started: "render",
  report_timeline: "render",
  report_timeline_question_closed: "render",
  persistent_jev_candidates: "render",
  persistent_instruction_recorded: "conditional",
  context_usage: "hidden",
} as const satisfies Record<
  EventTreeNode["type"],
  "render" | "hidden" | "synthetic" | "conditional"
>;

function makeSession(children: EventTreeNode[] = []): SessionNode {
  return { type: "session", id: "session-root", content: "", completed: false, children };
}

function makeUserMessage(id: string, text: string, children: EventTreeNode[] = []): UserMessageNode {
  return { type: "user_message", id, content: text, completed: true, user: "dashboard", children };
}

function makeThinking(id: string, thinking: string): ThinkingNode {
  return {
    type: "thinking", id, content: thinking, completed: true, children: [],
  };
}

function makeText(id: string, text: string, opts?: { textCompleted?: boolean }): TextNode {
  return {
    type: "text", id, content: text, completed: opts?.textCompleted ?? true, children: [],
    textCompleted: opts?.textCompleted ?? true,
  };
}

function makeTool(id: string, name: string, opts?: { completed?: boolean; isError?: boolean; durationMs?: number }): ToolNode {
  return {
    type: "tool", id, content: "", completed: opts?.completed ?? true, children: [],
    toolName: name, toolInput: {}, isError: opts?.isError, durationMs: opts?.durationMs,
  };
}

function makeResult(id: string, opts?: { usage?: TokenUsage; totalCostUsd?: number }): ResultNode {
  return {
    type: "result", id, content: "done", completed: true, children: [],
    usage: opts?.usage, totalCostUsd: opts?.totalCostUsd,
  };
}

function makeError(id: string, message: string): ErrorNode {
  return { type: "error", id, content: message, completed: true, children: [], isError: true };
}

function makeCompact(id: string, message: string): CompactNode {
  return { type: "compact", id, content: message, completed: true, children: [] };
}

function makeComplete(
  id: string,
  message: string,
  opts?: {
    usage?: TokenUsage;
    totalCostUsd?: number;
    turnCostUsd?: number;
    sessionCostUsd?: number;
    sessionCostPartial?: boolean;
  },
): CompleteNode {
  return {
    type: "complete",
    id,
    content: message,
    completed: true,
    children: [],
    usage: opts?.usage,
    totalCostUsd: opts?.totalCostUsd,
    turnCostUsd: opts?.turnCostUsd,
    sessionCostUsd: opts?.sessionCostUsd,
    sessionCostPartial: opts?.sessionCostPartial,
  };
}

function makeSystemMessage(id: string, text: string): SystemMessageNode {
  return { type: "system_message", id, content: text, completed: true, children: [] };
}

function makeSessionNotification(id: string, text: string): SessionNotificationNode {
  return {
    type: "session_notification",
    id,
    content: text,
    completed: true,
    children: [],
    deliveryId: "22222222-2222-4222-8222-222222222222",
    deliveryIntent: "completion_notification",
    source: "completion_notifier",
    disposition: "auto_resume",
  };
}

function makeAssistantMessage(eventId: number): AssistantMessageNode {
  return {
    type: "assistant_message",
    id: `asst-msg-${eventId}`,
    content: `assistant-${eventId}`,
    completed: true,
    children: [],
  };
}

function makeLegacyTurnSummary(eventId: number): TurnSummaryNode {
  return {
    type: "turn_summary",
    id: `turn-summary-${eventId}`,
    content: `summary-${eventId}`,
    completed: true,
    children: [],
  };
}

function makeRawEventNode(
  type: EventTreeNode["type"],
  eventId: number,
  fields: Record<string, unknown> = {},
): EventTreeNode {
  return {
    type,
    id: `${type.replaceAll("_", "-")}-${eventId}`,
    content: type,
    completed: true,
    children: [],
    ...fields,
  } as EventTreeNode;
}

function makeAgentUserMessage(
  id: string,
  text: string,
  agentInfo: { agent_node: string; agent_id: string | null; agent_name: string | null },
): UserMessageNode {
  return {
    type: "user_message",
    id,
    content: text,
    completed: true,
    user: "agent",
    children: [],
    agentInfo: { source: "agent", ...agentInfo },
  };
}

// === Tests ===

describe("flattenTree", () => {
  it("null 트리 → 빈 배열", () => {
    expect(flattenTree(null, { text: koText })).toEqual([]);
  });

  it("session 루트만 있으면 빈 배열", () => {
    expect(flattenTree(makeSession(), { text: koText })).toEqual([]);
  });

  it("session_notification을 exactly-once 식별자와 함께 표시한다", () => {
    const [message] = flattenTree(
      makeSession([makeSessionNotification("session-notification-1", "완료 결과")]), { text: koText }
    );

    expect(message.role).toBe("notification");
    expect(message.content).toBe("완료 결과");
    expect(message.deliveryId).toBe("22222222-2222-4222-8222-222222222222");
    expect(message.deliveryIntent).toBe("completion_notification");
    expect(message.source).toBe("completion_notifier");
    expect(message.deliveryDisposition).toBe("auto_resume");
  });

  it("session_notification의 rate-limit 정보는 채팅 투영 시 계산한다", () => {
    const timezone = vi.spyOn(publicStatus, "getSystemTimezone").mockReturnValue("America/New_York");
    const notification = makeSessionNotification("rate-limited-completion", "Child task stopped.");
    notification.rateLimitType = "five_hour";
    notification.resetsAt = "2999-09-26T03:12:00.000Z";

    const [message] = flattenTree(makeSession([notification]), { text: koText });

    expect(message.content).toContain("5시간 한도");
    expect(message.content).toContain("해제 시각");
    expect(message.content).toContain("GMT-4");
    expect(message.content).toContain("남음");
    timezone.mockRestore();
  });

  it("rate-limit 종료 오류는 구조화 필드가 있을 때만 채팅에 해제 정보를 표시한다", () => {
    const error: ErrorNode = {
      type: "error",
      id: "rate-limit-error",
      content: "Session stopped.",
      completed: true,
      children: [],
      errorCode: "claude_rate_limit_stop_failure",
      rateLimitType: "seven_day",
    };

    const [message] = flattenTree(makeSession([error]), { text: koText });

    expect(message.content).toBe("Session stopped.\n\n주간 한도");
  });

  it("Codex rate-limit error nodes show metadata while plain error nodes keep their message", () => {
    const error: ErrorNode = {
      type: "error",
      id: "codex-rate-limit-error",
      content: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 26th, 2026 5:23 PM.",
      completed: true,
      children: [],
      isError: true,
      errorCode: "codex_usage_limit_exceeded",
      rateLimitType: "seven_day",
      resetsAt: "2026-09-26T08:23:50.000Z",
    };

    const [message] = flattenTree(makeSession([error]), { text: koText });
    expect(message.content).toContain("주간 한도");
    expect(message.content).toContain("해제 시각");
    expect(message.content).toContain("이미 해제됨");

    const withoutRateLimitFields = { ...error };
    delete withoutRateLimitFields.rateLimitType;
    delete withoutRateLimitFields.resetsAt;
    const [plainMessage] = flattenTree(makeSession([withoutRateLimitFields]), { text: koText });
    expect(plainMessage.content).toBe(error.content);
  });

  it("모든 raw-event ChatMessage 생성 경로가 eventId를 한 번씩 전달한다", () => {
    const notification = makeSessionNotification("delivery-notification", "완료 결과");
    notification.eventId = 30;
    const user = makeUserMessage("user-msg-10", "user");
    user.inputId = "prepared-input";
    const fixtures: Array<{
      node: EventTreeNode;
      type: EventTreeNode["type"];
      eventId: number;
    }> = [
      { node: user, type: "user_message", eventId: 10 },
      { node: makeSystemMessage("system-message-20", "system"), type: "system_message", eventId: 20 },
      { node: notification, type: "session_notification", eventId: 30 },
      { node: makeRawEventNode("intervention", 40), type: "intervention", eventId: 40 },
      { node: makeThinking("thinking-50", "thinking"), type: "thinking", eventId: 50 },
      { node: { ...makeText("text-60", "text"), eventId: 60 }, type: "text", eventId: 60 },
      { node: makeTool("tool-70", "Read"), type: "tool", eventId: 70 },
      {
        node: { ...makeTool("tool-use-80", "Bash"), type: "tool_use" },
        type: "tool_use",
        eventId: 80,
      },
      { node: makeError("error-90", "error"), type: "error", eventId: 90 },
      { node: makeCompact("compact-100", "compact"), type: "compact", eventId: 100 },
      { node: makeComplete("complete-110", "complete"), type: "complete", eventId: 110 },
      { node: makeAssistantMessage(120), type: "assistant_message", eventId: 120 },
      { node: makeRawEventNode("away_summary", 130), type: "away_summary", eventId: 130 },
      { node: makeLegacyTurnSummary(140), type: "turn_summary", eventId: 140 },
      { node: makeRawEventNode("assigned_card_context",180,{preparedInputId:"prepared-input"}),
        type:"assigned_card_context",eventId:180 },
      {
        node: makeRawEventNode("input_request", 150, {
          requestId: "request-150",
          questions: [{ question: "Continue?", header: "Confirm", options: [] }],
        }),
        type: "input_request",
        eventId: 150,
      },
      {
        node: makeRawEventNode("tool_approval", 160, {
          approvalId: "approval-160",
          toolName: "Bash",
          toolInput: {},
        }),
        type: "tool_approval",
        eventId: 160,
      },
      { node: makeRawEventNode("generation_started", 170), type: "generation_started", eventId: 170 },
      {
        node: makeRawEventNode("report_timeline", 200, {
          line: { line_key: "card-812", status: "review", title: "검수 요청", detail: "완료", card_id: "card-812", card_number: 812 },
        }),
        type: "report_timeline",
        eventId: 200,
      },
      {
        node: makeRawEventNode("report_timeline_question_closed", 210, {
          closures: [{ question_id: "question-812", line_key: "card-812", detail: "완료", status: "answered" }],
        }),
        type: "report_timeline_question_closed",
        eventId: 210,
      },
      {
        node: makeRawEventNode("persistent_jev_candidates", 190, { preparedInputId: "prepared-input", candidates: [] }),
        type: "persistent_jev_candidates",
        eventId: 190,
      },
    ];

    const inventoryRenderTypes = Object.entries(CHAT_MESSAGE_EVENT_ID_INVENTORY)
      .filter(([, disposition]) => disposition === "render")
      .map(([type]) => type)
      .sort();
    expect(fixtures.map((fixture) => fixture.type).sort()).toEqual(inventoryRenderTypes);

    const byType = new Map(
      flattenTree(makeSession(fixtures.map(({ node }) => node)), { text: koText })
        .map((message) => [message.treeNodeType, message.eventId]),
    );
    for (const fixture of fixtures) {
      expect(byType.get(fixture.type), fixture.type).toBe(fixture.eventId);
    }
  });

  it("비표시 raw event와 synthetic session 행을 eventId inventory에서 명시적으로 제외한다", () => {
    const messages = flattenTree(makeSession([
      makeResult("result-170", { totalCostUsd: 1 }),
      makeRawEventNode("assistant_error", 180, { errorType: "billing_error" }),
    ]), { text: koText });

    expect(messages).toEqual([]);
    expect(CHAT_MESSAGE_EVENT_ID_INVENTORY.result).toBe("hidden");
    expect(CHAT_MESSAGE_EVENT_ID_INVENTORY.assistant_error).toBe("hidden");
    expect(CHAT_MESSAGE_EVENT_ID_INVENTORY.session).toBe("synthetic");
  });

  it("places persistent instruction records after the anchored turn end and hides an unmatched anchor", () => {
    const anchor = { ...makeUserMessage("user-message-10", "질문"), inputId: "input-10" };
    const answer = makeAssistantMessage(20);
    const complete = makeComplete("complete-30", "complete");
    const record = makeRawEventNode("persistent_instruction_recorded" as EventTreeNode["type"], 40, {
      preparedInputId: "input-10",
      instructions: [{ id: "instruction-1", text: "간결하게 답합니다.", source_turns: ["T195"], action: "added" }],
      capReached: false,
    });
    const unrelated = makeRawEventNode("persistent_instruction_recorded" as EventTreeNode["type"], 50, {
      preparedInputId: "missing-input",
      instructions: [{ id: "instruction-2", text: "근거를 밝힙니다.", source_turns: ["T210"], action: "updated" }],
      capReached: false,
    });

    const messages = flattenTree(makeSession([anchor, record, answer, complete, unrelated]), { text: koText });

    expect(messages.map(message => message.treeNodeType)).toEqual([
      "user_message", "assistant_message", "complete", "persistent_instruction_recorded",
    ]);
    expect(messages.at(-1)).toMatchObject({
      preparedInputId: "input-10",
      persistentInstructionRecorded: {
        instructions: [{ id: "instruction-1", source_turns: ["T195"] }],
        capReached: false,
      },
    });
  });

  it("keeps context usage out of default rows and exposes it with complete details for manuscript projection", () => {
    const contextUsage = {
      type: "context_usage",
      id: "context-usage-1",
      content: "",
      completed: true,
      children: [],
      contextUsageData: {
        usedTokens: 6_300,
        maxTokens: 10_000,
        percent: 63,
        estimated: true,
      },
    } as unknown as EventTreeNode;
    const complete = makeComplete("complete-2", "done", {
      usage: { input_tokens: 1_200, output_tokens: 340 },
      turnCostUsd: 1.4,
      sessionCostUsd: 1.4,
      sessionCostPartial: true,
    });
    const tree = makeSession([contextUsage, complete]);

    const defaultMessages = flattenTree(tree, { text: koText });
    const manuscriptMessages = flattenTree(tree, { includePersistentTurnUsage: true, text: koText });

    expect(defaultMessages.map((message) => message.treeNodeType)).toEqual(["complete"]);
    expect(defaultMessages[0]).not.toHaveProperty("turnCostUsd");
    expect(defaultMessages[0]).not.toHaveProperty("sessionCostUsd");
    expect(defaultMessages[0]).not.toHaveProperty("sessionCostPartial");
    expect(manuscriptMessages.map((message) => message.treeNodeType)).toEqual([
      "context_usage",
      "complete",
    ]);
    expect(manuscriptMessages[0]).toMatchObject({
      contextUsageData: { usedTokens: 6_300, maxTokens: 10_000, percent: 63, estimated: true },
      eventId: 1,
    });
    expect(manuscriptMessages[1]).toMatchObject({
      turnCostUsd: 1.4,
      sessionCostUsd: 1.4,
      sessionCostPartial: true,
      eventId: 2,
    });
  });

  it("실제 flattenTree에서 legacy summary를 complete보다 앞의 raw event ID 위치에 둔다", () => {
    const messages = flattenTree(makeSession([
      makeAssistantMessage(100),
      makeLegacyTurnSummary(110),
      makeComplete("complete-120", "complete"),
      makeUserMessage("user-msg-130", "next"),
    ]), { text: koText });

    expect(messages.map((message) => message.treeNodeType)).toEqual([
      "assistant_message",
      "turn_summary",
      "complete",
      "user_message",
    ]);
  });

  it.each([
    ["error", makeError("error-120", "error")],
    ["compact", makeCompact("compact-120", "compact")],
  ] as const)(
    "legacy summary가 %s보다 앞의 raw event ID 위치에 남는다",
    (_type, boundary) => {
      const messages = flattenTree(makeSession([
        makeAssistantMessage(100),
        makeLegacyTurnSummary(110),
        boundary,
        makeUserMessage("user-msg-130", "next"),
      ]), { text: koText });

      expect(messages.map((message) => message.treeNodeId)).toEqual([
        "asst-msg-100",
        "turn-summary-110",
        boundary.id,
        "user-msg-130",
      ]);
    },
  );

  it("user_message + thinking + text + tool 조합", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hello", [
        makeThinking("t1", "내면 사고"),
        makeText("txt1", "응답 텍스트", { textCompleted: true }),
        makeTool("tool1", "Read", { completed: true, durationMs: 300 }),
      ]),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs).toHaveLength(4);

    // user
    expect(msgs[0].role).toBe("user");
    expect(msgs[0].content).toBe("hello");

    // thinking
    expect(msgs[1].role).toBe("assistant");
    expect(msgs[1].content).toBe("내면 사고");
    expect(msgs[1].thinkingContent).toBe("내면 사고");

    // text (independent)
    expect(msgs[2].role).toBe("assistant");
    expect(msgs[2].content).toBe("응답 텍스트");

    // tool
    expect(msgs[3].role).toBe("tool");
    expect(msgs[3].toolName).toBe("Read");
    expect(msgs[3].content).toContain("Read");
    expect(msgs[3].content).toContain("0.3s");
  });

  it("thinking만 단독 → content를 직접 표시", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hi", [
        makeThinking("t1", "사고 내용만"),
      ]),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[1].content).toBe("사고 내용만");
    expect(msgs[1].thinkingContent).toBe("사고 내용만");
  });

  it("독립 text 노드", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hi", [
        makeText("txt1", "독립 응답", { textCompleted: true }),
      ]),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[1].role).toBe("assistant");
    expect(msgs[1].content).toBe("독립 응답");
    expect(msgs[1].isStreaming).toBe(false);
  });

  it("빈 text는 완료 여부와 관계없이 표시하지 않고, 내용 도착 후 원문을 보존한다", () => {
    const pendingEmpty = makeText("txt-pending-empty", " \t\n", { textCompleted: false });
    const completedEmpty = makeText("txt-completed-empty", "  \n", { textCompleted: true });
    const visible = makeText("txt-visible", "  응답 ✨!  ", { textCompleted: true });
    const tree = makeSession([pendingEmpty, completedEmpty, visible]);

    expect(flattenTree(tree, { text: koText }).map((message) => message.content)).toEqual(["  응답 ✨!  "]);

    expect(tree.children).toEqual([pendingEmpty, completedEmpty, visible]);
    pendingEmpty.content = "  늦게 도착한 응답 ✨  ";
    expect(flattenTree(tree, { text: koText }).map((message) => message.content)).toEqual([
      "  늦게 도착한 응답 ✨  ",
      "  응답 ✨!  ",
    ]);
  });

  it("빈 text만 숨기며 구조화 assistant_message는 유지한다", () => {
    const ui = {
      schema_version: 1,
      revision: 1,
      ui_id: "ui-empty-content",
      hash: "empty-content-hash",
      document: { schema_version: 1, title: "Structured response", body: [], fields: {}, computed: {}, data: {}, sources: {}, assumptions: [], units: {} },
    };
    const assistantMessage: AssistantMessageNode = {
      type: "assistant_message",
      id: "assistant-ui-empty",
      content: "",
      completed: true,
      children: [],
      ui,
    };
    const [message] = flattenTree(makeSession([
      makeText("txt-empty", " \n"),
      assistantMessage,
    ]), { text: koText });

    expect(message).toMatchObject({
      id: "assistant-ui-empty",
      content: "",
      treeNodeType: "assistant_message",
      ui,
    });
  });

  it("스트리밍 중인 text 노드", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hi", [
        makeText("txt1", "스트리밍 중...", { textCompleted: false }),
      ]),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[1].isStreaming).toBe(true);
  });

  it("서브에이전트 children도 flat하게 포함", () => {
    const subTool = makeTool("sub-tool1", "Bash", { completed: true });
    const parentTool = makeTool("tool1", "Task", { completed: true });
    parentTool.children = [subTool];

    const tree = makeSession([
      makeUserMessage("u1", "hi", [parentTool]),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    // user + Task + Bash = 3
    expect(msgs).toHaveLength(3);
    expect(msgs[1].toolName).toBe("Task");
    expect(msgs[2].toolName).toBe("Bash");
  });

  it("intervention 경로처럼 result만 오면 비용 캡션을 표시하지 않는다", () => {
    const tree = makeSession([
      makeResult("r1", {
        usage: { input_tokens: 1000, output_tokens: 500 },
        totalCostUsd: 0.0234,
      }),
    ]);

    expect(flattenTree(tree, { text: koText })).toEqual([]);
  });

  it("complete만 턴 완료로 투영하고 result 비용을 사용하지 않는다", () => {
    const tree = makeSession([
      makeResult("result-10", { totalCostUsd: 2.08 }),
      makeComplete("complete-11", "Turn done"),
      makeUserMessage("user-12", "second"),
      makeResult("result-20", { totalCostUsd: 3.31 }),
      makeComplete("complete-21", "Turn done", {
        usage: {
          input_tokens: 6,
          output_tokens: 6_139,
          cache_read_input_tokens: 637_594,
          cache_creation_input_tokens: 7_767,
        },
        totalCostUsd: 3.31,
        turnCostUsd: 0.621749,
        sessionCostUsd: 17.91,
      }),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    const completionCaptions = msgs.filter((message) =>
      message.treeNodeType === "complete" || message.treeNodeType === "result"
    );
    expect(completionCaptions).toHaveLength(2);
    expect(completionCaptions[0]).toMatchObject({
      content: "턴 완료",
    });
    expect(completionCaptions[1]).toMatchObject({
      content: "턴 완료",
      captionStats: "입력 645,367 (캐시 645,361) · 출력 6,139 · 정가 $0.62 (세션 $17.91)",
    });
  });

  it("비용 없이 토큰 사용량만 있어도 한국어 수치 블록을 만든다", () => {
    const tree = makeSession([
      makeComplete("cmp1", "Turn done", {
        usage: {
          input_tokens: 8,
          output_tokens: 5300,
          cache_read_input_tokens: 2_838_895,
          cache_creation_input_tokens: 7_387,
        },
      }),
    ]);

    expect(flattenTree(tree, { text: koText })[0]).toMatchObject({
      content: "턴 완료",
      captionStats: "입력 2,846,290 (캐시 2,846,282) · 출력 5,300",
    });
  });

  it("V5 complete 필드를 구조화된 완료 캡션으로 보존한다", () => {
    const tree = makeSession([
      makeComplete("cmp1", "Turn done", {
        usage: {
          input_tokens: 6,
          output_tokens: 6_139,
          cache_read_input_tokens: 637_594,
          cache_creation_input_tokens: 7_767,
        },
        totalCostUsd: 17.91,
        turnCostUsd: 0.621749,
        sessionCostUsd: 17.91,
      }),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[0].role).toBe("system");
    expect(msgs[0]).toMatchObject({
      content: "턴 완료",
      captionStats: "입력 645,367 (캐시 645,361) · 출력 6,139 · 정가 $0.62 (세션 $17.91)",
      usage: {
        input_tokens: 6,
        output_tokens: 6_139,
        cache_read_input_tokens: 637_594,
        cache_creation_input_tokens: 7_767,
      },
      totalCostUsd: 17.91,
    });
  });

  it("옛 complete의 totalCostUsd는 숨기고 토큰 수치만 표시한다", () => {
    const tree = makeSession([
      makeComplete("cmp1", "Turn done", {
        usage: { input_tokens: 1_000, output_tokens: 500 },
        totalCostUsd: 0.0123,
      }),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[0].role).toBe("system");
    expect(msgs[0]).toMatchObject({
      content: "턴 완료",
      captionStats: "입력 1,000 · 출력 500",
      totalCostUsd: 0.0123,
    });
  });

  it("턴 완료의 표시 문자열에는 영문 토큰 라벨을 남기지 않는다", () => {
    const tree = makeSession([
      makeComplete("cmp1", "Turn done", {
        usage: {
          input_tokens: 1000,
          output_tokens: 500,
          cached_input_tokens: 300,
        },
        totalCostUsd: 0.0123,
      }),
    ]);

    expect(flattenTree(tree, { text: koText })[0].captionStats).not.toMatch(
      /\bin\b|\bout\b|tokens|cache/i,
    );
  });

  it("error 노드", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hi", [
        makeError("e1", "Something went wrong"),
      ]),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    const err = msgs.find((m) => m.treeNodeType === "error")!;
    expect(err.role).toBe("system");
    expect(err.isError).toBe(true);
    expect(err.content).toBe("Something went wrong");
  });

  it("retryable error 노드의 재연결 이력을 warning 표시 정보로 보존한다", () => {
    const retryingError = {
      ...makeError("e1", "Reconnecting... 2/2"),
      isError: false,
      isRetrying: true,
    } as ErrorNode;
    const msgs = flattenTree(makeSession([retryingError]), { text: koText });
    const retry = msgs.find((message) => message.treeNodeType === "error")!;

    expect(retry.isError).toBe(false);
    expect(retry.isRetrying).toBe(true);
    expect(retry.content).toBe("응답 연결이 끊겨 같은 작업에 자동 재연결이 발생했습니다. Reconnecting... 2/2");
  });

  it("intervention 노드", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hi", []),
      { type: "intervention" as const, id: "int1", content: "잠깐만", completed: true, children: [] },
    ]);

    const msgs = flattenTree(tree, { text: koText });
    const intervention = msgs.find((m) => m.role === "intervention")!;
    expect(intervention.content).toBe("잠깐만");
  });

  it("intervention 노드 callerInfo·agentInfo forward (F-9 fix)", () => {
    // F-9 fix(2026-05-08): 2차+ 메시지의 발신자 신원이 ChatMessage까지 전파되는지 검증.
    // InterventionMessage가 메시지-단위 caller_info로 발신자 아바타를 표시하려면
    // flatten-tree가 InterventionNode의 callerInfo·agentInfo를 ChatMessage에 forward해야 한다.
    const slackCaller = {
      source: "slack" as const,
      display_name: "동료",
      avatar_url: "https://example.com/avatar.png",
      user_id: "U123",
    };
    const agentCaller = {
      source: "agent" as const,
      agent_node: "node-a",
      agent_id: "agent-x",
      agent_name: "Rowan",
    };
    const tree = makeSession([
      {
        type: "intervention" as const,
        id: "int-slack",
        content: "슬랙 2차 메시지",
        completed: true,
        children: [],
        callerInfo: slackCaller,
      },
      {
        type: "intervention" as const,
        id: "int-agent",
        content: "위임 메시지",
        completed: true,
        children: [],
        callerInfo: agentCaller,
        agentInfo: agentCaller,
      },
    ]);

    const msgs = flattenTree(tree, { text: koText });
    const slack = msgs.find((m) => m.id === "int-slack")!;
    const agent = msgs.find((m) => m.id === "int-agent")!;

    expect(slack.callerInfo).toEqual(slackCaller);
    expect(slack.agentInfo).toBeUndefined();

    expect(agent.callerInfo).toEqual(agentCaller);
    expect(agent.agentInfo).toEqual(agentCaller);
  });

  it("T-4 (Phase A): intervention 노드 context를 ChatMessage.contextItems로 forward (atom d7a1ad86 차단)", () => {
    // Phase A context 정본 (Y-8): UserMessage와 대칭으로 InterventionMessage가
    // ContextBlock 렌더링하도록 contextItems를 forward. 본 사이클 이전엔 intervention case에서
    // contextItems forward가 없어 Python `on_intervention_sent`가 박은 context가 UI에 도달하지 않음.
    const ctxItems = [
      { key: "soulstream_session", label: "Soulstream", content: { folder: "X" } },
    ];
    const tree = makeSession([
      {
        type: "intervention" as const,
        id: "int-with-ctx",
        content: "context 운반 케이스",
        completed: true,
        children: [],
        context: ctxItems,
      },
      {
        type: "intervention" as const,
        id: "int-without-ctx",
        content: "context 없는 케이스",
        completed: true,
        children: [],
      },
    ]);

    const msgs = flattenTree(tree, { text: koText });
    const withCtx = msgs.find((m) => m.id === "int-with-ctx")!;
    const withoutCtx = msgs.find((m) => m.id === "int-without-ctx")!;

    expect(withCtx.contextItems).toEqual(ctxItems);
    expect(withoutCtx.contextItems).toBeUndefined();
  });

  it("compact 노드", () => {
    const tree = makeSession([
      makeCompact("c1", "Context compacted"),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[0].role).toBe("system");
    expect(msgs[0].content).toBe("Context compacted");
  });


  it("tool 에러 상태 표시", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hi", [
        makeTool("tool1", "Write", { completed: true, isError: true }),
      ]),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[1].content).toContain("error");
    expect(msgs[1].isError).toBe(true);
  });

  it("tool 진행 중 상태", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hi", [
        makeTool("tool1", "Bash", { completed: false }),
      ]),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[1].content).toContain("running");
  });

  it("system_message 노드 → role='system_message'", () => {
    const tree = makeSession([
      makeSystemMessage("sm1", "당신은 유용한 AI 어시스턴트입니다."),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs).toHaveLength(1);
    expect(msgs[0].role).toBe("system_message");
    expect(msgs[0].content).toBe("당신은 유용한 AI 어시스턴트입니다.");
    expect(msgs[0].treeNodeType).toBe("system_message");
  });

  it("user_message agentInfo 전파", () => {
    const tree = makeSession([
      makeAgentUserMessage("u1", "에이전트가 보낸 메시지", {
        agent_node: "node-1",
        agent_id: "agent-abc",
        agent_name: "TestAgent",
      }),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs).toHaveLength(1);
    expect(msgs[0].role).toBe("user");
    expect(msgs[0].agentInfo).toEqual({
      source: "agent",
      agent_node: "node-1",
      agent_id: "agent-abc",
      agent_name: "TestAgent",
    });
  });

  it("user_message agentInfo 없을 때 undefined", () => {
    const tree = makeSession([
      makeUserMessage("u1", "일반 사용자 메시지"),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[0].agentInfo).toBeUndefined();
  });

  // === callerInfo propagation (atom ed3a216d 후속 fix) ===

  it("user_message callerInfo 전파 (browser source)", () => {
    const callerInfo = {
      source: "browser" as const,
      display_name: "Jane Doe",
      avatar_url: "https://lh3.googleusercontent.com/a/X",
      email: "node-j@example.com",
    };
    const node: UserMessageNode = {
      type: "user_message",
      id: "u1",
      content: "hello from browser",
      completed: true,
      user: "dashboard",
      children: [],
      callerInfo,
    };
    const tree = makeSession([node]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[0].callerInfo).toBe(callerInfo);
    expect(msgs[0].callerInfo?.avatar_url).toBe("https://lh3.googleusercontent.com/a/X");
  });

  it("user_message callerInfo + agentInfo 둘 다 propagate (agent source)", () => {
    const callerInfo = {
      source: "agent" as const,
      display_name: "shay",
      avatar_url: "/api/agents/shay/portrait",
      agent_node: "node-j",
      agent_id: "shay",
      agent_name: "Shay",
    };
    const node: UserMessageNode = {
      type: "user_message",
      id: "u1",
      content: "delegated",
      completed: true,
      user: "agent",
      children: [],
      agentInfo: { source: "agent", agent_node: "node-j", agent_id: "shay", agent_name: "Shay" },
      callerInfo,
    };
    const tree = makeSession([node]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[0].agentInfo?.agent_id).toBe("shay");
    expect(msgs[0].callerInfo).toBe(callerInfo);
  });

  it("user_message callerInfo 없을 때 undefined (회귀 보호)", () => {
    const tree = makeSession([
      makeUserMessage("u1", "plain"),
    ]);

    const msgs = flattenTree(tree, { text: koText });
    expect(msgs[0].callerInfo).toBeUndefined();
  });

  it("user_message structured attachment paths and source node survive flattening", () => {
    const node = {
      ...makeUserMessage("u2", "첨부 이미지"),
      attachmentPaths: ["/incoming/first.png", "/incoming/readme.txt"],
      attachmentNodeId: "node-m",
    } as UserMessageNode;
    const tree = makeSession([node]);

    const [message] = flattenTree(tree, { text: koText });

    expect((message as unknown as { attachmentPaths?: string[] }).attachmentPaths)
      .toEqual(["/incoming/first.png", "/incoming/readme.txt"]);
    expect((message as unknown as { attachmentNodeId?: string }).attachmentNodeId)
      .toBe("node-m");
  });

  it("forwards attachment signals for all message event nodes and derives complete display IDs", () => {
    const attachmentIds = ["asset-1"];
    const attachmentPaths = ["/incoming/first.png"];
    const signalFields = {
      attachmentIds,
      attachmentCount: 2,
      attachmentPaths,
      attachmentNodeId: "node-m",
    };
    const messages = flattenTree(makeSession([
      { ...makeUserMessage("u-empty", ""), ...signalFields },
      {
        type: "intervention",
        id: "intervention-1",
        content: "continue",
        completed: true,
        children: [],
        ...signalFields,
      },
      { ...makeComplete("complete-1", "done"), ...signalFields },
      { ...makeAssistantMessage(1), ...signalFields },
    ] as EventTreeNode[]), { text: koText });

    expect(messages).toHaveLength(4);
    for (const message of messages) {
      expect(message).toMatchObject({
        attachmentIds,
        attachmentCount: 2,
        attachmentPaths,
        attachmentNodeId: "node-m",
      });
      expect(message.attachmentIds).toBe(attachmentIds);
      expect(message.attachmentPaths).toBe(attachmentPaths);
    }
    expect(messages[0]?.content).toBe("");
    expect(messages[2]?.role).toBe("system");
    expect(messages[2]?.attachmentDisplayIds).toBe(attachmentIds);
  });
});

// === Identity 보존 캐시 ===

describe("flattenTree identity 보존", () => {
  beforeEach(() => {
    clearFlattenTreeCache();
  });

  it("같은 트리를 두 번 호출하면 모든 ChatMessage가 동일 reference (===)", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hello", [
        makeThinking("t1", "thinking"),
        makeText("txt1", "response", { textCompleted: true }),
        makeTool("tool1", "Read", { completed: true }),
      ]),
    ]);

    const first = flattenTree(tree, { text: koText });
    const second = flattenTree(tree, { text: koText });
    expect(first).toHaveLength(second.length);
    for (let i = 0; i < first.length; i++) {
      expect(first[i]).toBe(second[i]);
    }
  });

  it("assistant UI reference가 같으면 메시지를 재사용하고 바뀌면 새 메시지를 만든다", () => {
    const firstUi = { schema_version: 1, revision: 1, ui_id: "ui-1", hash: "hash-1", document: {} };
    const node = {
      ...makeAssistantMessage(120),
      ui: firstUi,
    };
    const tree = makeSession([node]);

    const first = flattenTree(tree, { text: koText });
    const same = flattenTree(tree, { text: koText });
    expect(first[0]).toBe(same[0]);
    expect(first[0].ui).toBe(firstUi);

    const nextUi = { schema_version: 1, revision: 1, ui_id: "ui-2", hash: "hash-2", document: {} };
    node.ui = nextUi;

    const changed = flattenTree(tree, { text: koText });
    expect(changed[0]).not.toBe(same[0]);
    expect(changed[0].ui).toBe(nextUi);
  });

  it("attachment IDs reference가 바뀌면 내용이 같아도 새 메시지를 만든다", () => {
    const node = {
      ...makeUserMessage("u-attachment", "same text"),
      attachmentIds: ["asset-old"],
      attachmentCount: 1,
    } as UserMessageNode & { attachmentIds: string[]; attachmentCount: number };
    const tree = makeSession([node]);

    const before = flattenTree(tree, { text: koText });
    const same = flattenTree(tree, { text: koText });
    expect(same[0]).toBe(before[0]);

    node.attachmentIds = ["asset-new"];
    const changed = flattenTree(tree, { text: koText });

    expect(changed[0]).not.toBe(same[0]);
    expect(changed[0]?.attachmentIds).toEqual(["asset-new"]);
  });

  it("assistant, thinking, and tool truncation metadata survive flattening", () => {
    const assistantTruncation = { original_bytes: 900_000, attachment: null };
    const thinkingTruncation = { original_bytes: 400_000, attachment: null };
    const inputTruncation = { original_bytes: 300_000, attachment: null };
    const resultTruncation = { original_bytes: 800_000, attachment: null };
    const assistant = {
      ...makeAssistantMessage(810),
      truncation: assistantTruncation,
    } as AssistantMessageNode & { truncation: typeof assistantTruncation };
    const thinking = {
      ...makeThinking("thinking-811", "reasoning"),
      truncation: thinkingTruncation,
    } as ThinkingNode & { truncation: typeof thinkingTruncation };
    const tool = {
      ...makeTool("tool-812", "Read"),
      inputTruncation,
      resultTruncation,
    } as ToolNode & {
      inputTruncation: typeof inputTruncation;
      resultTruncation: typeof resultTruncation;
    };

    const messages = flattenTree(makeSession([assistant, thinking, tool]), { text: koText });

    expect(messages[0]?.truncation).toBe(assistantTruncation);
    expect(messages[1]?.truncation).toBe(thinkingTruncation);
    expect(messages[2]?.toolInputTruncation).toBe(inputTruncation);
    expect(messages[2]?.toolResultTruncation).toBe(resultTruncation);
  });

  it("changes cached message identity when truncation metadata changes", () => {
    const firstTruncation = { original_bytes: 800_000, attachment: null };
    const assistant = {
      ...makeAssistantMessage(813),
      truncation: firstTruncation,
    } as AssistantMessageNode & { truncation: typeof firstTruncation };
    const tree = makeSession([assistant]);

    const before = flattenTree(tree, { text: koText });
    const same = flattenTree(tree, { text: koText });
    expect(same[0]).toBe(before[0]);

    assistant.truncation = { ...firstTruncation, original_bytes: 900_000 };
    const changed = flattenTree(tree, { text: koText });

    expect(changed[0]).not.toBe(same[0]);
    expect(changed[0]?.truncation?.original_bytes).toBe(900_000);
  });

  it("값이 같은 새 truncation과 persistentInstructionRecorded 객체는 이전 reference를 유지한다", () => {
    const truncation: NonNullable<AssistantMessageNode["truncation"]> = {
      original_bytes: 800_000,
      attachment: {
        attachment_id: "asset-1",
        name: "full.txt",
        mime_type: "text/plain",
        byte_size: 800_000,
        checksum_sha256: "checksum",
        width: null,
        height: null,
        preview_kind: "text",
        preview_mime_type: "text/plain",
      },
    };
    const anchor = { ...makeUserMessage("user-message-10", "질문"), inputId: "input-10" };
    const assistant = { ...makeAssistantMessage(20), truncation };
    const thinking = { ...makeThinking("thinking-21", "reasoning"), truncation };
    const tool = { ...makeTool("tool-22", "Read"), inputTruncation: truncation, resultTruncation: truncation };
    const record = makeRawEventNode("persistent_instruction_recorded", 40, {
      preparedInputId: "input-10",
      instructions: [{ id: "instruction-1", text: "간결하게 답합니다.", source_turns: ["T195"], action: "added" }],
      capReached: false,
    });
    const tree = makeSession([anchor, assistant, thinking, tool, record]);

    const before = flattenTree(tree, { text: koText });
    assistant.truncation = structuredClone(truncation);
    thinking.truncation = structuredClone(truncation);
    tool.inputTruncation = structuredClone(truncation);
    tool.resultTruncation = structuredClone(truncation);
    const after = flattenTree(tree, { text: koText });

    expect(before.at(-1)?.persistentInstructionRecorded).toBeDefined();
    expect(after).toHaveLength(before.length);
    after.forEach((message, index) => expect(message).toBe(before[index]));
  });

  it("자식 push로 트리를 mutate한 후 — 변경되지 않은 노드는 동일 reference, 새 노드만 새 reference", () => {
    const userNode = makeUserMessage("u1", "hello", [
      makeThinking("t1", "thinking"),
      makeText("txt1", "response", { textCompleted: true }),
    ]);
    const tree = makeSession([userNode]);

    const before = flattenTree(tree, { text: koText });

    // 자식 push (in-place mutation)
    userNode.children.push(makeTool("tool1", "Read", { completed: true }));

    const after = flattenTree(tree, { text: koText });
    expect(after).toHaveLength(before.length + 1);
    // 기존 노드들 reference 보존
    expect(after[0]).toBe(before[0]); // user
    expect(after[1]).toBe(before[1]); // thinking
    expect(after[2]).toBe(before[2]); // text
    // 새 노드는 추가됨
    expect(after[3].toolName).toBe("Read");
  });

  it("text content가 변경된 노드만 새 reference, 나머지는 보존 (text_delta 시뮬)", () => {
    const textNode = makeText("txt1", "initial", { textCompleted: false });
    const userNode = makeUserMessage("u1", "hello", [textNode]);
    const tree = makeSession([userNode]);

    const before = flattenTree(tree, { text: koText });

    // text_delta 적용 시뮬레이션 (content 변경)
    textNode.content = "updated content";

    const after = flattenTree(tree, { text: koText });
    expect(after[0]).toBe(before[0]); // user 노드 보존
    expect(after[1]).not.toBe(before[1]); // text 노드는 새 reference
    expect(after[1].content).toBe("updated content");
  });

  it("clearFlattenTreeCache() 호출 후 — 모든 ChatMessage가 새 reference로 갱신", () => {
    const tree = makeSession([
      makeUserMessage("u1", "hello", [
        makeThinking("t1", "thinking"),
      ]),
    ]);

    const before = flattenTree(tree, { text: koText });
    clearFlattenTreeCache();
    const after = flattenTree(tree, { text: koText });

    expect(after).toHaveLength(before.length);
    for (let i = 0; i < before.length; i++) {
      // 캐시 클리어 후이므로 reference는 모두 새것
      expect(after[i]).not.toBe(before[i]);
      // 단 값은 동일
      expect(after[i].id).toBe(before[i].id);
      expect(after[i].content).toBe(before[i].content);
    }
  });

  // === callerInfo reference 보존 (atom b0c41f5c shallowEqual 안전) ===

  it("같은 callerInfo reference 유지 시 ChatMessage reference 보존", () => {
    const callerInfo = {
      source: "browser" as const,
      avatar_url: "/x.png",
    };
    const userNode: UserMessageNode = {
      type: "user_message",
      id: "u1",
      content: "hello",
      completed: true,
      user: "dashboard",
      children: [],
      callerInfo,
    };
    const tree = makeSession([userNode]);

    const before = flattenTree(tree, { text: koText });
    const after = flattenTree(tree, { text: koText });

    expect(after[0]).toBe(before[0]);
    expect(after[0].callerInfo).toBe(callerInfo);
  });

  it("callerInfo가 다른 reference로 바뀌면 ChatMessage 새 reference (shallowEqual miss)", () => {
    const ci1 = { source: "browser" as const, avatar_url: "/old.png" };
    const userNode: UserMessageNode = {
      type: "user_message",
      id: "u1",
      content: "hello",
      completed: true,
      user: "dashboard",
      children: [],
      callerInfo: ci1,
    };
    const tree = makeSession([userNode]);

    const before = flattenTree(tree, { text: koText });
    // caller_info를 새 reference로 교체 (서버에서 새 update 도착 시뮬)
    userNode.callerInfo = { source: "browser", avatar_url: "/new.png" };
    const after = flattenTree(tree, { text: koText });

    expect(after[0]).not.toBe(before[0]); // shallowEqual이 callerInfo reference 비교 → miss
    expect(after[0].callerInfo?.avatar_url).toBe("/new.png");
  });
});

// === extractEventId — node ID 끝자리 숫자 추출 (H-1 정본) ===
//
// 260508.05.tree-placer-hygiene: extractEventId 정규식 정본은 event-tree-id.ts에 있고,
// flatten-tree.ts는 기존 public import 경로를 호환 re-export한다.

describe("extractEventId — node ID 끝자리 숫자 추출 (H-1 정본)", () => {
  it("createNodeFromEvent 패턴 — 끝자리 숫자 추출", () => {
    expect(extractEventId("user-msg-100")).toBe(100);
    expect(extractEventId("tool-7")).toBe(7);
    expect(extractEventId("text-42")).toBe(42);
    expect(extractEventId("input-request-20")).toBe(20);
    expect(extractEventId("away-summary-999")).toBe(999);
  });

  it("매칭 실패 시 undefined 반환", () => {
    expect(extractEventId("session-root")).toBeUndefined();
    expect(extractEventId("")).toBeUndefined();
    expect(extractEventId("plain-id")).toBeUndefined();
    expect(extractEventId("trailing-number-but-no-dash100")).toBeUndefined();
  });

  it("eventId === 0 도 매칭 (fall-through 와 구분)", () => {
    // 0 은 dedup 가드(eventId > 0)에서 차단되지만 추출 자체는 0 반환.
    expect(extractEventId("user-msg-0")).toBe(0);
  });
});

it("hides only card status timeline rows when requested", () => {
  const line = (status: string, cardId: string | null, id: number) => makeRawEventNode("report_timeline", id, {
    line: { line_key: cardId ? `card:${cardId}` : `report:${id}`, status, title: `줄 ${id}`, detail: "내용", card_id: cardId, card_number: cardId ? 42 : null },
  });
  const tree = makeSession([line("running", "c1", 1), line("question", "c1", 2), line("report", "c1", 3), line("report", null, 4)]);
  expect(flattenTree(tree, { text: koText }).map(m => m.reportTimeline?.title)).toEqual(["줄 1", "줄 2", "줄 3", "줄 4"]);
  expect(flattenTree(tree, { text: koText, hideCardStatusTimelineRows: true }).map(m => m.reportTimeline?.title)).toEqual(["줄 2", "줄 3", "줄 4"]);
});
