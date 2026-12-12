import { describe, expect, it } from "vitest";
import { extractErrorDetail } from "./submitErrors";

describe("extractErrorDetail", () => {
  it("reads the nested error message for a closed card question instead of the raw object", () => {
    expect(
      extractErrorDetail(
        { detail: { error: { code: "CARD_QUESTION_CLOSED", message: "이미 닫힌 질문입니다" } } },
      ),
    ).toBe("이미 닫힌 질문입니다");
  });
});
