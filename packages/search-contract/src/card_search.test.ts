import { describe, expect, expectTypeOf, it } from "vitest";
import { buildCardSearchQuery, parseCardSearchQuery, type CardSearchHit } from "./index.js";

describe("card search contract", () => {
  it("allows archived cards without a number and now without a question", () => {
    expectTypeOf<CardSearchHit["number"]>().toEqualTypeOf<number | null>();
    expectTypeOf<NonNullable<CardSearchHit["now"]>["ask"]>().toEqualTypeOf<string | null | undefined>();
  });

  it("recognizes normalized pure card numbers", () => {
    expect(parseCardSearchQuery(" ＃１２３ ")).toMatchObject({
      exactNumber: 123,
      tokens: ["123"],
      numericTokens: [123],
      isPureNumberIntent: true,
      isExplicitHashNumber: true,
    });
    expect(parseCardSearchQuery("123")?.isExplicitHashNumber).toBe(false);
    expect(parseCardSearchQuery("#0123")?.isPureNumberIntent).toBe(false);
    expect(parseCardSearchQuery("1000000000")?.isPureNumberIntent).toBe(false);
    expect(parseCardSearchQuery("  ")).toBeNull();
  });

  it("keeps all distinct mixed-query tokens in order", () => {
    expect(parseCardSearchQuery("one #123 two three four five six seven eight nine 123 one"))
      .toMatchObject({
        exactNumber: null,
        tokens: ["one", "123", "two", "three", "four", "five", "six", "seven", "eight", "nine"],
        numericTokens: [123],
        isPureNumberIntent: false,
        isExplicitHashNumber: false,
      });
  });

  it.each([undefined, true, false])("serializes archive state %s", (includeArchived) => {
    const query = buildCardSearchQuery({
      q: " #123 ",
      limit: 20,
      folderId: "folder",
      statuses: ["running", "queued"],
      includeClosed: false,
      includeArchived,
    });
    expect(query.get("q")).toBe("#123");
    expect(query.get("limit")).toBe("20");
    expect(query.get("folderId")).toBe("folder");
    expect(query.get("status")).toBe("running,queued");
    expect(query.get("includeClosed")).toBe("false");
    expect(query.get("includeArchived")).toBe(includeArchived === undefined ? null : String(includeArchived));
  });
});
