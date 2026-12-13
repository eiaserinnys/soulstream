import { describe, expect, it } from "vitest";
import { SlotTable } from "./slots";
import type { SystemSnapshot } from "./types";

function system(cardId: string, state: SystemSnapshot["state"] = "queue"): SystemSnapshot {
  return { cardId, title: cardId, state, sessions: [] };
}

const cards = [
  system("card-01"),
  system("card-02", "run"),
  system("card-03", "ask"),
  system("card-04", "review"),
  system("card-05", "block"),
  system("card-06", "draft"),
];

describe("fixed constellation slots", () => {
  it("keeps every card in the same slot when input order is shuffled", () => {
    const first = new SlotTable();
    first.update(cards, 0);
    const second = new SlotTable();
    second.update([cards[4], cards[0], cards[2], cards[5], cards[1], cards[3]], 0);
    for (const card of cards) {
      expect(second.get(card.cardId)).toEqual(first.get(card.cardId));
    }
  });

  it("leaves the remaining slots untouched when a card is added or removed", () => {
    const before = new SlotTable();
    before.update(cards, 0);
    const surviving = cards.slice(1);
    const added = new SlotTable();
    added.update(surviving, 0);
    for (const card of surviving) {
      expect(added.get(card.cardId)).toEqual(before.get(card.cardId));
    }
    const extended = new SlotTable();
    extended.update([system("card-99", "run"), ...surviving], 0);
    for (const card of surviving) {
      expect(extended.get(card.cardId)).toEqual(before.get(card.cardId));
    }
  });
});
