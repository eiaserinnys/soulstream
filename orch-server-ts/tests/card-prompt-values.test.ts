import { describe, expect, it } from "vitest";
import { buildCardPrompt } from "../src/cards/card_prompt.js";

const base = { cardId: "c1", folderId: "f1", title: "작업", folderName: "폴더", request: "요청", brief: "", running: [] };
const item = { result: null, evidence: [], caveat: null, rev: 1, reopened: null, from: null, createdAt: "2026-01-01", reportedAt: null };

describe("card prompt decision values", () => {
  it("includes the version, now, each item and only unanswered, unwithdrawn questions", () => {
    const detail = {
      card: { version: 17, now: { text: "검토 중", turn: "agent" }, items: [
        { ...item, id: 1, title: "첫 항목", state: "done", check: "eye", confirmed: { at: "2026-01-02", rev: 1 }, fixOpen: 0 },
        { ...item, id: 2, title: "둘째 항목", state: "doing", check: "machine", confirmed: null, fixOpen: 1 },
      ] },
      questions: [
        { id: "open-id", title: "열린 질문", text: "질문 본문", answer: null, withdrawn_at: null },
        { id: "answered-id", title: "답한 질문", answer: "답", withdrawn_at: null },
        { id: "withdrawn-id", title: "철회 질문", answer: null, withdrawn_at: "2026-01-03" },
      ],
    };
    const prompt = buildCardPrompt({ ...base, detail } as never);
    expect(prompt).toContain("판 번호: 17");
    expect(prompt).toContain("지금: 검토 중 (차례: agent)");
    expect(prompt).toContain("1. [done / eye] 첫 항목 (디렉터 확인: 예)");
    expect(prompt).toContain("2. [doing / machine] 둘째 항목 (디렉터 확인: 아니오, 고칠 커멘트: 1)");
    expect(prompt).toContain("open-id: 열린 질문");
    expect(prompt).not.toContain("질문 본문");
    expect(prompt).not.toContain("answered-id");
    expect(prompt).not.toContain("withdrawn-id");
    expect(prompt).toContain("start_card_work는 위 판 번호로 부른다.");
  });

  it("says when there are no items or open questions", () => {
    const prompt = buildCardPrompt({ ...base, detail: { card: { version: 3, now: null, items: [] }, questions: [] } } as never);
    expect(prompt).toContain("확인 항목: 없음");
    expect(prompt).toContain("미답 질문: 없음");
  });
  it("does not put the body of an older untitled question in the status", () => {
    const prompt = buildCardPrompt({ ...base, detail: { card: { version: 3, now: null, items: [] }, questions: [
      { id: "legacy", title: null, text: "질문의 긴 본문", answer: null, withdrawn_at: null },
    ] } } as never);
    expect(prompt).toContain("legacy: (제목 없음)");
    expect(prompt).not.toContain("질문의 긴 본문");
  });
});
