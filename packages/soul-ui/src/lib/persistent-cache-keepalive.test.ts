import { beforeEach, describe, expect, it } from "vitest";
import type { EventTreeNode, SoulSSEEvent } from "@shared/types";
import { flattenTree, clearFlattenTreeCache } from "./flatten-tree";
import { projectPersistentChatDisplayMessages } from "./persistent-jev-candidates";
import { projectPersistentTurnUsage } from "./persistent-turn-usage-projection";
import { createNodeFromEvent } from "../stores/node-factory";
import { projectHiddenInputTurns } from "./persistent-cache-keepalive";
import { createI18n } from "@soulstream/i18n";

const koText = { t: createI18n("ko").t, language: "ko" as const };

const ko = createI18n("ko").t;

const keepaliveText = "캐시 유지용 호출입니다. 도구를 쓰지 말고 '[SILENT]'만 답하십시오.";

describe("card notice turn projection", () => {
  type Row = { treeNodeType: string; content: string; inputId?: string; cardNotice?: boolean; cacheKeepalive?: boolean };
  const input = (id: string, cardNotice = false): Row => ({ treeNodeType: "user_message", inputId: id, cardNotice, content: id });
  const row = (type: string, content: string, inputId?: string): Row => ({ treeNodeType: type, content, inputId });
  const project = (messages: Row[]) => projectHiddenInputTurns(messages);

  it("hides a notice turn including tool, stream and terminal while retaining divider and error", () => {
    const notice = input("notice", true);
    const result = project([notice, row("tool", "tool"), row("thinking", "thinking"), row("text", "stream"), row("generation_started", "divider"), row("error", "error")]);
    expect(result.messages.map(item => item.content)).toEqual(["divider", "error"]);
    expect(result.suppressStreaming).toBe(false);
    expect(project([notice, row("tool", "tool")]).suppressStreaming).toBe(true);
    expect(project([notice, row("complete", "complete")]).messages).toEqual([]);
  });

  it("retains ordinary turns around a notice and hides a late notice anchor", () => {
    const result = project([input("before"), row("text", "before answer"), row("complete", "before end"), input("notice", true), row("text", "hidden"), row("complete", "hidden end"), row("debug", "late", "notice"), input("after"), row("text", "after answer")]);
    expect(result.messages.map(item => item.content)).toEqual(["before", "before answer", "before end", "after", "after answer"]);
  });

  it.each([false, true])("a visible input interrupts a notice (prior output: %s)", (hasPriorOutput) => {
    const events = [input("notice", true), ...(hasPriorOutput ? [row("text", "hidden before")] : []), input("human"), row("text", "visible answer", "notice")];
    const result = project(events);
    expect(result.messages.map(item => item.content)).toEqual(["human", "visible answer"]);
    expect(result.suppressStreaming).toBe(false);
  });

  it("only hides the notice bubble when a visible input came first", () => {
    const result = project([input("human"), input("notice", true), row("text", "answer", "notice"), row("complete", "end")]);
    expect(result.messages.map(item => item.content)).toEqual(["human", "answer", "end"]);
    expect(result.suppressStreaming).toBe(false);
  });

  it("passes a question closure inside a hidden turn through to the timeline fold", () => {
    const result = project([input("notice", true), row("text", "hidden"), row("report_timeline_question_closed", "closure"), row("complete", "end")]);
    expect(result.messages.map(item => item.content)).toEqual(["closure"]);
  });

  it("retains the existing keepalive behavior when a visible input came first", () => {
    const result = project([input("human"), { ...input("keepalive"), cacheKeepalive: true }, row("text", "hidden"), row("complete", "end")]);
    expect(result.messages.map(item => item.content)).toEqual(["human"]);
  });
});

describe("initial instruction turn projection", () => {
  type Row = { treeNodeType: string; content: string; inputId?: string; cardNotice?: boolean; cacheKeepalive?: boolean; initialInstruction?: boolean };
  const input = (id: string, flags: Partial<Row> = {}): Row => ({ treeNodeType: "user_message", inputId: id, content: id, ...flags });
  const row = (type: string, content: string, inputId?: string): Row => ({ treeNodeType: type, content, inputId });
  const first = () => input("first", { initialInstruction: true });

  it("drops only the first instruction bubble and keeps the greeting and complete", () => {
    const result = projectHiddenInputTurns([first(), row("text", "greeting"), row("complete", "end")]);
    expect(result.messages.map(item => item.content)).toEqual(["greeting", "end"]);
    expect(result.suppressStreaming).toBe(false);
  });

  it("keeps the in-flight greeting visible and streaming on", () => {
    const result = projectHiddenInputTurns([first(), row("text", "greeting", "first")]);
    expect(result.messages.map(item => item.content)).toEqual(["greeting"]);
    expect(result.suppressStreaming).toBe(false);
  });

  it("treats a following card notice like one that follows a visible input", () => {
    const result = projectHiddenInputTurns([first(), input("notice", { cardNotice: true }), row("text", "answer", "notice"), row("complete", "end")]);
    expect(result.messages.map(item => item.content)).toEqual(["answer", "end"]);
  });

  it("leaves ordinary and keepalive inputs as before", () => {
    expect(projectHiddenInputTurns([input("human"), row("text", "answer"), row("complete", "end")]).messages.map(item => item.content))
      .toEqual(["human", "answer", "end"]);
    expect(projectHiddenInputTurns([input("keepalive", { cacheKeepalive: true }), row("text", "hidden"), row("complete", "end")]).messages).toEqual([]);
  });

  it("hides the first instruction and keeps the greeting in the transcript", () => {
    const visible = transcript([
      { type: "user_message", input_id: "first", text: `업무 현황을 파악한 후, 사용자의 다음 지시를 이행해주세요.\n새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤 다음 지시를 기다려 주십시오.` },
      { type: "assistant_message", content: "안녕하세요" },
      { type: "complete", result: "done", attachments: [] },
    ] as SoulSSEEvent[]);
    const projected = projectHiddenInputTurns(visible).messages;
    expect(projected.some(message => message.treeNodeType === "user_message")).toBe(false);
    expect(projected.map(message => message.content)).toContain("안녕하세요");
    expect(projected.some(message => message.treeNodeType === "complete")).toBe(true);
  });
});

function transcript(events: SoulSSEEvent[]): ReturnType<typeof flattenTree> {
  const root: EventTreeNode = {
    type: "session",
    id: "session-root",
    content: "",
    completed: false,
    children: events.flatMap((event, index) => {
      const node = createNodeFromEvent(event, index + 1);
      return node ? [node] : [];
    }),
  };
  return flattenTree(root, { includePersistentTurnUsage: true, text: koText });
}

describe("cache keepalive transcript projection", () => {
  beforeEach(() => clearFlattenTreeCache());

  it("hides the marked turn and its end captions while retaining adjacent human turns and cumulative cost", () => {
    const flattened = transcript([
      { type: "user_message", input_id: "before", text: "앞 사람 입력" },
      { type: "assistant_message", content: "앞 사람 답" },
      { type: "complete", result: "done", attachments: [], session_cost_usd: 0.01, turn_cost_usd: 0.01 },
      { type: "user_message", input_id: "keepalive", text: keepaliveText, purpose: "cache_keepalive" },
      { type: "generation_started", context_reset: true },
      { type: "assistant_message", content: "[SILENT]" },
      { type: "complete", result: "done", attachments: [], session_cost_usd: 0.04, turn_cost_usd: 0.03 },
      {
        type: "debug",
        kind: "persistent_instruction_recorded",
        input_id: "keepalive",
        timestamp: 1700000000,
        instructions: [{ id: "record-1", text: "간결하게 답합니다.", source_turns: ["T1"], action: "added" }],
        cap_reached: false,
      },
      { type: "user_message", input_id: "after", text: keepaliveText },
      { type: "generation_started", context_reset: true },
      { type: "assistant_message", content: "같은 글의 사람 답" },
      { type: "complete", result: "done", attachments: [], session_cost_usd: 0.05, turn_cost_usd: 0.01 },
    ] as SoulSSEEvent[]);
    const messages = projectPersistentTurnUsage(flattened, "collapsed", undefined, ko);

    const keepaliveComplete = messages.find((message) =>
      message.treeNodeType === "complete" && message.sessionCostUsd === 0.04,
    );
    expect(keepaliveComplete?.persistentInstructionRecorded).toBeDefined();
    expect(messages.find((message) => message.inputId === "keepalive")?.cacheKeepalive).toBe(true);

    const visible = projectPersistentChatDisplayMessages(messages, {
      show_generation_separator: true,
      show_jev_candidates: false,
    });

    expect(visible.map((message) => message.content)).toEqual([
      "앞 사람 입력",
      "앞 사람 답",
      "턴 완료",
      "새 세대",
      keepaliveText,
      "새 세대",
      "같은 글의 사람 답",
      "턴 완료",
    ]);
    expect(visible.filter((message) => message.treeNodeType === "generation_started")).toHaveLength(2);
    expect(visible.some((message) => message.content === "ok")).toBe(false);
    expect(visible.find((message) => message.treeNodeType === "complete" && message.sessionCostUsd === 0.05)?.sessionCostUsd).toBe(0.05);
    expect(visible.some((message) => message.persistentInstructionRecorded !== undefined)).toBe(false);
  });

  it("keeps a generation divider after the keepalive complete visible", () => {
    const messages = projectPersistentTurnUsage(transcript([
      { type: "user_message", input_id: "keepalive", text: keepaliveText, purpose: "cache_keepalive" },
      { type: "assistant_message", content: "[SILENT]" },
      { type: "complete", result: "done", attachments: [], turn_cost_usd: 0.01 },
      { type: "generation_started", context_reset: true },
      { type: "user_message", input_id: "human", text: "사람 입력" },
      { type: "assistant_message", content: "사람 답" },
      { type: "complete", result: "done", attachments: [], turn_cost_usd: 0.02 },
    ] as SoulSSEEvent[]), "collapsed", undefined, ko);

    const visible = projectPersistentChatDisplayMessages(messages, {
      show_generation_separator: true,
      show_jev_candidates: true,
    });
    expect(visible.map((message) => message.treeNodeType)).toContain("generation_started");
    expect(visible.map((message) => message.content)).toContain("사람 입력");
    expect(visible.map((message) => message.content)).toContain("사람 답");
  });

  it("keeps unanchored rows after complete but hides rows anchored to the keepalive input", () => {
    const messages = projectPersistentTurnUsage(transcript([
      { type: "user_message", input_id: "keepalive", text: keepaliveText, purpose: "cache_keepalive" },
      { type: "assistant_message", content: "ok" },
      { type: "complete", result: "done", attachments: [], turn_cost_usd: 0.01 },
      { type: "system_message", text: "unanchored after complete" },
      {
        type: "debug",
        kind: "persistent_instruction_recorded",
        input_id: "keepalive",
        timestamp: 1700000000,
        instructions: [{ id: "record-1", text: "hidden caption", source_turns: ["T1"], action: "added" }],
        cap_reached: false,
      },
      {
        type: "debug",
        kind: "persistent_jev_candidates",
        timestamp: 1700000001,
        observation: {
          input_id: "keepalive",
          selected: [],
          candidate_counts: { turn_summaries: 0, cards: 0, search_sessions: 0, recent_completed_sessions: 0 },
          model: "jev-latest",
          latency_ms: 20,
          top_raw_score: 1.9,
        },
      },
      { type: "user_message", input_id: "human", text: "사람 입력" },
    ] as SoulSSEEvent[]), "collapsed", undefined, ko);

    const visible = projectPersistentChatDisplayMessages(messages, {
      show_generation_separator: true,
      show_jev_candidates: true,
    });
    expect(visible.some((message) => message.content === "unanchored after complete")).toBe(true);
    expect(visible.some((message) => message.treeNodeType === "persistent_jev_candidates")).toBe(false);
    expect(visible.some((message) => message.persistentInstructionRecorded !== undefined)).toBe(false);
  });

  it("keeps a keepalive error row visible while hiding its input", () => {
    const messages = projectPersistentTurnUsage(transcript([
      { type: "user_message", input_id: "keepalive", text: keepaliveText, purpose: "cache_keepalive" },
      { type: "error", error: "rate limited", is_error: true },
    ] as SoulSSEEvent[]), "collapsed", undefined, ko);

    const visible = projectPersistentChatDisplayMessages(messages, {
      show_generation_separator: true,
      show_jev_candidates: true,
    });
    expect(visible.some((message) => message.treeNodeType === "user_message")).toBe(false);
    expect(visible.some((message) => message.treeNodeType === "error")).toBe(true);
  });
});
