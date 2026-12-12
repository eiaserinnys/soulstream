import { describe, expect, it } from "vitest";
import { reportCardItem, type CardItem, type CardItemEvidence } from "../src/cards/card_item_rules.js";
import { assertFollowupReported } from "../src/cards/card_followup_gate.js";

const AT = "2026-12-01T00:00:00.000Z";
const LATER = "2026-12-01T01:00:00.000Z";
const LATER2 = "2026-12-01T02:00:00.000Z";

function item(overrides: Partial<CardItem> = {}): CardItem {
  return {
    id: 1,
    title: "화면 확인",
    state: "todo",
    result: null,
    evidence: [],
    caveat: null,
    rev: 0,
    confirmed: null,
    fixOpen: 0,
    reopened: null,
    from: null,
    createdAt: "2026-11-30T00:00:00.000Z",
    reportedAt: null,
    ...overrides,
  };
}

function link(url: string, label = "캡처"): CardItemEvidence {
  return { type: "link", label, url };
}

function rejection(run: () => unknown): Record<string, unknown> {
  try {
    run();
  } catch (error) {
    return error as Record<string, unknown>;
  }
  throw new Error("거절되지 않았습니다");
}

describe("card followup evidence gate", () => {
  it("U1 eye 항목을 증거 없이 완료 보고하면 no_new_evidence_reason 안내와 함께 거절한다", () => {
    const error = rejection(() => reportCardItem([item({ check: "eye" })], 1, { state: "done", result: "화면 확인" }, AT));
    expect(error).toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
    expect(String(error.message)).toContain("no_new_evidence_reason");
  });

  it("U2 보고한 증거를 생략하거나 label만 바꿔 다시 완료 보고하면 eye와 taste 모두 거절한다", () => {
    for (const check of ["eye", "taste"] as const) {
      const first = reportCardItem([item({ check })], 1,
        { state: "done", result: "첫 보고", evidence: [link("https://example.test/a")] }, AT);
      expect(first[0]!.rev).toBe(1);
      expect(rejection(() => reportCardItem(first, 1, { state: "done", result: "두 번째 보고" }, LATER)))
        .toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
      expect(rejection(() => reportCardItem(first, 1,
        { state: "done", result: "두 번째 보고", evidence: [link("https://example.test/a", "바뀐 라벨")] }, LATER)))
        .toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
    }
  });

  it("U3 다른 증거나 다른 증거를 더해 다시 보고하면 통과한다", () => {
    const first = reportCardItem([item({ check: "eye" })], 1,
      { state: "done", result: "첫 보고", evidence: [link("https://example.test/a")] }, AT);
    const second = reportCardItem(first, 1,
      { state: "done", result: "새 보고", evidence: [link("https://example.test/b")] }, LATER);
    expect(second[0]!.evidence).toMatchObject([{ url: "https://example.test/b" }]);
    const third = reportCardItem(second, 1,
      { state: "done", result: "또 새 보고", evidence: [link("https://example.test/a"), link("https://example.test/b")] }, LATER2);
    expect(third[0]!.rev).toBe(3);
  });

  it("U4 사유가 있으면 빈 증거와 같은 증거 보고를 통과시키고, 다음 완료 보고에 사유가 없으면 지운다", () => {
    const first = reportCardItem([item({ check: "eye" })], 1,
      { state: "done", result: "첫 보고", evidence: [link("https://example.test/a")] }, AT);
    const withReason = reportCardItem(first, 1,
      { state: "done", result: "같은 결과", noNewEvidenceReason: "  화면이 바뀌지 않았습니다  " }, LATER);
    expect(withReason[0]!.noNewEvidenceReason).toBe("화면이 바뀌지 않았습니다");
    const emptyWithReason = reportCardItem(first, 1,
      { state: "done", result: "같은 결과", evidence: [], noNewEvidenceReason: "산출물이 없습니다" }, LATER);
    expect(emptyWithReason[0]!.noNewEvidenceReason).toBe("산출물이 없습니다");
    const cleared = reportCardItem(withReason, 1,
      { state: "done", result: "새 결과", evidence: [link("https://example.test/b")] }, LATER2);
    expect(cleared[0]!.noNewEvidenceReason).toBeUndefined();
  });

  it("U5 machine·check 없는 항목과 doing·dropped 보고는 증거 검사에서 뺀다", () => {
    const machine = reportCardItem([item({ check: "machine" })], 1, { state: "done", result: "기계 판정" }, AT);
    expect(() => reportCardItem(machine, 1, { state: "done", result: "기계 재판정" }, LATER)).not.toThrow();
    const machineWithEvidence = reportCardItem([item({ check: "machine" })], 1,
      { state: "done", result: "기계 판정", evidence: [link("https://example.test/a")] }, AT);
    expect(() => reportCardItem(machineWithEvidence, 1,
      { state: "done", result: "기계 재판정", evidence: [link("https://example.test/a")] }, LATER)).not.toThrow();
    const legacy = reportCardItem([item()], 1, { state: "done", result: "옛 항목" }, AT);
    expect(() => reportCardItem(legacy, 1, { state: "done", result: "옛 항목 다시" }, LATER)).not.toThrow();
    expect(() => reportCardItem([item({ check: "eye" })], 1, { state: "doing" }, AT)).not.toThrow();
    expect(() => reportCardItem([item({ check: "eye" })], 1, { state: "dropped", result: "뺌" }, AT)).not.toThrow();
  });

  it("U6 마지막 사용자 지시 판정: 지시 없음·늦은 보고가 있으면 통과, 모두 이르면 커멘트 id와 함께 거절한다", () => {
    const earlier = item({ reportedAt: "2026-12-01T00:00:00.000Z" });
    const later = item({ id: 2, reportedAt: "2026-12-02T00:00:00.000Z" });
    expect(() => assertFollowupReported([earlier], null, "review")).not.toThrow();
    const error = rejection(() => assertFollowupReported([earlier, item({ id: 3 })],
      { commentId: "comment-1", at: "2026-12-01T12:00:00.000Z" }, "review"));
    expect(error).toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
    expect(String(error.message)).toContain("comment-1");
    expect(String(error.message)).toContain("report_card_item");
    expect(() => assertFollowupReported([earlier, later], { commentId: "comment-1", at: "2026-12-01T12:00:00.000Z" }, "review"))
      .not.toThrow();
    expect(() => assertFollowupReported([], { commentId: "comment-1", at: "2026-12-01T12:00:00.000Z" }, "done"))
      .not.toThrow();
  });
});
