import { describe, expect, it } from "vitest";

import { splitSearchHighlight } from "./search_highlight.js";

describe("splitSearchHighlight", () => {
  it("splits every whitespace-separated word, ignoring case", () => {
    expect(splitSearchHighlight("기준과 재시도 기록", "재시도 기준")).toEqual([
      { text: "기준", match: true },
      { text: "과 ", match: false },
      { text: "재시도", match: true },
      { text: " 기록", match: false },
    ]);
    expect(splitSearchHighlight("Needle and needle", "NEEDLE")).toEqual([
      { text: "Needle", match: true },
      { text: " and ", match: false },
      { text: "needle", match: true },
    ]);
  });

  it("prefers the longer word when matches overlap", () => {
    expect(splitSearchHighlight("abcd", "bc abcd")).toEqual([
      { text: "abcd", match: true },
    ]);
  });

  it("returns the whole text as one fragment for an empty query or no match", () => {
    expect(splitSearchHighlight("원문 그대로", "   ")).toEqual([
      { text: "원문 그대로", match: false },
    ]);
    expect(splitSearchHighlight("원문 그대로", "없는말")).toEqual([
      { text: "원문 그대로", match: false },
    ]);
    expect(splitSearchHighlight("", "재시도")).toEqual([]);
  });
});

import { leadSearchExcerpt } from "./search_highlight.js";

it("keeps up to six characters before the first match", () => {
  expect(leadSearchExcerpt("1234567검색", "검색")).toBe("…234567검색");
  expect(leadSearchExcerpt("123456검색", "검색")).toBe("123456검색");
});
