import { afterEach, describe, expect, it, vi } from "vitest";

import {
  accepted, CALLER, cardAt, firstLine, makeRuntime, refused, runSequence, stubHost,
} from "./tool_sequence_harness.js";

afterEach(() => vi.unstubAllGlobals());

describe("run_tool_sequence card steps", () => {
  it("accepts a matching step caller and rejects a different caller", async () => {
    const calls = stubHost((tool) => tool === "get_card" ? cardAt(31) : accepted({ id: "note-1" }));
    const step = { id: "note", tool: "add_card_note", args: { text: "노트", caller_session_id: CALLER } };
    const input = { card_id: "card-1", card_version: 31 };
    const matching = await runSequence(makeRuntime(), { ...input, steps: [step] });
    expect(matching.isError).not.toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.args.caller_session_id).toBe(CALLER);

    const different = await runSequence(makeRuntime(), { ...input, steps: [{ ...step, args: { ...step.args, caller_session_id: "other" } }] });
    expect(different.isError).toBe(true);
    expect(different.structuredContent.code).toBe("SEQUENCE_INVALID");
    expect(different.content[0].text).toContain("caller_session_id는 묶음에만 줍니다");
    expect(calls).toHaveLength(2);
  });

  it("runs the four closing steps in order and chains the card version", async () => {
    const calls = stubHost((tool) => {
      if (tool === "get_card") return cardAt(31);
      if (tool === "report_card_item") return cardAt(32, { item: { id: 1, title: "항목", state: "done" } });
      if (tool === "add_card_note") return accepted({ id: "note-1", createdAt: "2026-12-03T00:00:00.000Z" });
      if (tool === "update_card_brief") return cardAt(33);
      return cardAt(34);
    });
    const result = await runSequence(makeRuntime(), {
      card_id: "card-1",
      card_version: 31,
      steps: [
        { id: "i1", tool: "report_card_item", args: { item_id: 1, state: "done", result: "완료" } },
        { id: "note", tool: "add_card_note", args: { text: "마감 노트" } },
        { id: "brief", tool: "update_card_brief", args: { brief: "인계 요약" } },
        { id: "review", tool: "request_card_review", args: { ask: "확인해 주세요", report: "결과 보고" } },
      ],
    });
    expect(result.isError).not.toBe(true);
    expect(calls.map((call) => call.tool)).toEqual(
      ["get_card", "report_card_item", "add_card_note", "update_card_brief", "request_card_review"],
    );
    expect(calls.slice(1).map((call) => call.args.expected_version)).toEqual([31, 32, 32, 33]);
    expect(calls.slice(1).map((call) => [call.args.card_id, call.args.caller_session_id])).toEqual(
      Array.from({ length: 4 }, () => ["card-1", "session-1"]),
    );
    expect(result.structuredContent).toMatchObject({ ok: true, completed: 4, total: 4, card: { id: "card-1", version: 34 } });
    expect(result.structuredContent.steps.map((step: any) => step.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(firstLine(result)).toBe("묶음 실행 성공: 4단계 모두 성공, 카드 판 34");
  });

  it("sends no write when the card version is already stale", async () => {
    const calls = stubHost(() => cardAt(31));
    const result = await runSequence(makeRuntime(), {
      card_id: "card-1",
      card_version: 30,
      steps: [{ id: "note", tool: "add_card_note", args: { text: "노트" } }],
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ code: "SEQUENCE_CARD_STALE", card: { version: 31, status: "running" } });
    expect(calls.map((call) => call.tool)).toEqual(["get_card"]);
  });

  it("stops at a version conflict and returns the remaining steps with earlier references resolved", async () => {
    let reads = 0;
    const calls = stubHost((tool) => {
      if (tool === "get_card") return cardAt(++reads === 1 ? 31 : 40);
      if (tool === "report_card_item") return cardAt(32, { item: { id: 1, title: "항목", state: "done" } });
      return refused("CARD_VERSION_CONFLICT", "카드 #1의 판이 바뀌었습니다");
    });
    const result = await runSequence(makeRuntime(), {
      card_id: "card-1",
      card_version: 31,
      steps: [
        { id: "i1", tool: "report_card_item", args: { item_id: 1, state: "done" } },
        { id: "brief", tool: "update_card_brief", args: { brief: "판 {{steps.i1.card.version}} 뒤" } },
        { id: "again", tool: "report_card_item", args: { item_id: "{{steps.i1.item.id}}", state: "doing" } },
      ],
    });
    expect(result.isError).toBe(true);
    expect(calls.map((call) => call.tool)).toEqual(["get_card", "report_card_item", "update_card_brief", "get_card"]);
    expect(result.structuredContent.steps.map((step: any) => step.status)).toEqual(["ok", "failed", "not_run"]);
    expect(result.structuredContent.steps[1].error).toMatchObject({ code: "CARD_VERSION_CONFLICT", current: { version: 40 } });
    expect(result.structuredContent.stopped_at).toMatchObject({ id: "brief", status: "failed", code: "CARD_VERSION_CONFLICT" });
    expect(result.structuredContent.retry_steps).toEqual([
      { id: "brief", tool: "update_card_brief", args: { brief: "판 32 뒤" } },
      { id: "again", tool: "report_card_item", args: { item_id: 1, state: "doing" } },
    ]);
    expect(firstLine(result)).toContain("3단계 중 1단계 성공, brief(update_card_brief)에서 멈춤");
  });

  it("rejects an invalid sequence before running any step", async () => {
    const calls = stubHost(() => cardAt(31));
    const valid = { id: "first", tool: "add_card_note", args: { text: "노트" } };
    const invalid = [
      { id: "bad", tool: "delete_card", args: {} },
      { id: "bad", tool: "add_card_note", args: { text: "{{steps.later.id}}" } },
      { id: "bad", tool: "add_card_note", args: { text: "노트", card_id: "card-2" } },
      { id: "bad", tool: "add_card_note", args: { text: "노트", expected_version: 31 } },
      { id: "bad", tool: "send_message_to_session", args: { target_session_id: "t", message: "m", caller_session_id: "other" } },
    ];
    for (const step of invalid) {
      const result = await runSequence(makeRuntime(), {
        card_id: "card-1",
        card_version: 31,
        steps: [valid, step, { id: "later", tool: "add_card_note", args: { text: "뒤" } }],
      });
      expect(result.isError, JSON.stringify(step)).toBe(true);
      expect(result.structuredContent?.code, JSON.stringify(step)).toBe("SEQUENCE_INVALID");
    }
    expect(calls).toEqual([]);
  });
});
