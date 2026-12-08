import { cardTools } from "@soulstream/mcp-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { makeCardNow } from "../src/cards/card_item_rules.js";
import { normalizeCardVisibleText } from "../src/cards/card_visible_text.js";

const at = "2026-12-08T00:00:00.000Z";

describe("card visible text", () => {
  it.each([
    ["A·B", "A, B"],
    ["A · B", "A, B"],
    ["A ― B", "A, B"],
    ["A—B", "A, B"],
    ["`a·b` 키 · 값", "`a·b` 키, 값"],
    ["```\na — b\n```\nc — d", "```\na — b\n```\nc, d"],
    ["마침표. \"따옴표\" - 그대로", "마침표. \"따옴표\" - 그대로"],
  ])("%j", (input, expected) => {
    expect(normalizeCardVisibleText(input)).toBe(expected);
  });

  it("returns the normalized now line and applies the limit to it", () => {
    expect(makeCardNow({ text: "수정·확인", turn: "user", ask: "화면 — 확인" }, at, "session-1"))
      .toMatchObject({ text: "수정, 확인", ask: "화면, 확인" });
    expect(() => makeCardNow({ text: `${"가".repeat(58)}·나`, turn: "agent" }, at, "session-1"))
      .toThrow("now은 60자까지입니다. 지금 61자입니다");
  });

  it("lets get_card include the sections that are always returned", () => {
    const schema = z.object(cardTools.get_card.config.inputSchema);
    expect(schema.safeParse({ card_id: "card-1", include: ["items"] }).success).toBe(true);
    expect(schema.safeParse({ card_id: "card-1", include: ["bogus"] }).success).toBe(false);
  });

  it("keeps human comments as written and normalizes agent replies", () => {
    const prepare = CardControlPlaneService.prototype["prepareAddComment"];
    const common = { cardId: "card-1", body: "A·B" };
    const human = prepare.call({} as CardControlPlaneService,
      { ...common, actorKind: "user", actorSessionId: null }, "comment-1");
    const agent = prepare.call({} as CardControlPlaneService,
      { ...common, actorKind: "agent", actorSessionId: "session-1", mode: "reply" }, "comment-2");

    expect([human.params.body, human.payload.body]).toEqual(["A·B", "A·B"]);
    expect([agent.params.body, agent.payload.body]).toEqual(["A, B", "A, B"]);
  });
});
