import { describe, expect, it } from "vitest";
import { SPAN } from "./math";
import { SlotTable, slotFor, slotWorld } from "./slots";
import type { ConstellationState, SystemSnapshot } from "./types";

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

function radiusOf(cardId: string, state: ConstellationState, time = 0): number {
  const [x, , z] = slotWorld(slotFor(cardId, state), time);
  return Math.hypot(x, z);
}

function idsFor(prefix: string): string[] {
  return Array.from({ length: 40 }, (_, index) => `${prefix}-${String(index).padStart(2, "0")}`);
}

function spread(values: number[]): number {
  return Math.max(...values) - Math.min(...values);
}

describe("constellation orbit bands", () => {
  it("draft와 queue 항성을 각 띠 안에 펼치고 run 띠는 그대로 둔다", () => {
    const draft = idsFor("draft").map((id) => radiusOf(id, "draft"));
    for (const radius of draft) {
      expect(radius).toBeGreaterThanOrEqual(SPAN * 0.30 - 1e-9);
      expect(radius).toBeLessThanOrEqual(SPAN * 0.40 + 1e-9);
    }
    expect(spread(draft)).toBeGreaterThanOrEqual(SPAN * 0.06);

    const queue = idsFor("queue").map((id) => radiusOf(id, "queue"));
    for (const radius of queue) {
      expect(radius).toBeGreaterThanOrEqual(SPAN * 0.42 - 1e-9);
      expect(radius).toBeLessThanOrEqual(SPAN * 0.52 + 1e-9);
    }
    expect(spread(queue)).toBeGreaterThanOrEqual(SPAN * 0.06);

    const run = idsFor("run").map((id) => radiusOf(id, "run"));
    for (const radius of run) {
      expect(radius).toBeGreaterThanOrEqual(SPAN * (0.568 - 0.034) - 1e-9);
      expect(radius).toBeLessThanOrEqual(SPAN * (0.568 + 0.034) + 1e-9);
    }
  });
});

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
