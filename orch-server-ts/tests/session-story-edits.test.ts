import { describe, expect, it } from "vitest";

import { applyStoryEdits } from "../src/turn-summary/session_story_edits.js";

const TURNS_BLOCK = "[T1] 상태가 바뀌었다고 보고했다.";

describe("session story edits", () => {
  it("matches evidence after removing spaces, asterisks, and backticks, and leaves the old text when evidence is absent or too short", () => {
    const source = "[T1] 카드 #42 대기 중. [T2] 다른 일.";
    const turnsBlock = "[T1] 카드 **#42**가 `완료`됐다고 알렸다.";
    const applied = applyStoryEdits(
      source,
      [{
        evidence: "카드 #42가 완료됐다고 알렸다",
        find: "카드 #42 대기 중.",
        replace: "카드 #42 끝남.",
      }],
      turnsBlock,
    );

    expect(applied.text).toBe("[T1] 카드 #42 끝남. [T2] 다른 일.");
    expect(applied.statuses).toEqual(["applied"]);

    const absent = applyStoryEdits(
      source,
      [{
        evidence: "새 턴 요약에 전혀 없는 근거 문장",
        find: "카드 #42 대기 중.",
        replace: "카드 #42 끝남.",
      }],
      turnsBlock,
    );
    expect(absent.text).toBe(source);
    expect(absent.statuses).toEqual(["evidence_missing"]);

    const tooShort = applyStoryEdits(
      source,
      [{
        evidence: "카드 #42",
        find: "카드 #42 대기 중.",
        replace: "카드 #42 끝남.",
      }],
      turnsBlock,
    );
    expect(tooShort.text).toBe(source);
    expect(tooShort.statuses).toEqual(["evidence_short"]);
  });

  it("leaves the old text when one edit removes two or more numbered references missing from evidence", () => {
    const source = "[T1] 카드 #11과 #22가 대기 중이다.";
    const turnsBlock = "[T1] #11 카드 처리 상태가 확정됐다고 알렸다.";
    const applied = applyStoryEdits(
      source,
      [{
        evidence: "#11 카드 처리 상태가 확정됐다고",
        find: "카드 #11과 #22가 대기 중이다.",
        replace: "",
      }],
      turnsBlock,
    );

    expect(applied.text).toBe(source);
    expect(applied.statuses).toEqual(["numbers_missing"]);
  });

  it("leaves the old text when find is absent or appears twice, and later edits see earlier edits", () => {
    const missing = applyStoryEdits(
      "[T1] 있는 문장.",
      [{ evidence: "상태가 바뀌었다고 보고했다", find: "없는 문장.", replace: "바뀜." }],
      TURNS_BLOCK,
    );
    expect(missing.text).toBe("[T1] 있는 문장.");
    expect(missing.statuses).toEqual(["missing"]);

    const multiple = applyStoryEdits(
      "[T1] 같은 문장. 같은 문장.",
      [{ evidence: "상태가 바뀌었다고 보고했다", find: "같은 문장.", replace: "바뀜." }],
      TURNS_BLOCK,
    );
    expect(multiple.text).toBe("[T1] 같은 문장. 같은 문장.");
    expect(multiple.statuses).toEqual(["multiple"]);

    const sequential = applyStoryEdits(
      "[T1] 앞 구절.",
      [
        { evidence: "상태가 바뀌었다고 보고했다", find: "앞 구절.", replace: "바뀐 구절." },
        { evidence: "상태가 바뀌었다고 보고했다", find: "바뀐 구절.", replace: "끝 구절." },
      ],
      TURNS_BLOCK,
    );
    expect(sequential.text).toBe("[T1] 끝 구절.");
    expect(sequential.statuses).toEqual(["applied", "applied"]);
  });
});
