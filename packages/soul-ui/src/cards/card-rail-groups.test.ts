import { expect, it } from "vitest";
import { attentionCardIds, cardRailNotice, groupCardRail, nextAttentionCardId } from "./card-rail-groups";

const now = Date.parse("2026-12-03T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const card = (id: string, status: string, patch: Record<string, unknown> = {}) =>
  ({ id, status, updatedAt: hoursAgo(1), statusChangedAt: hoursAgo(1), blockedKind: null as string | null, snoozedUntil: null as string | null, ...patch });
const ids = (cards: Parameters<typeof groupCardRail>[0]) =>
  Object.fromEntries(groupCardRail(cards, now).map(group => [group.key, group.cards.map(item => item.id)]));

it("sorts cards into status rail groups", () => {
  expect(ids([
    card("review", "review", { statusChangedAt: hoursAgo(1) }),
    card("question", "blocked", { blockedKind: "question", statusChangedAt: hoursAgo(2) }),
    card("silent", "blocked", { blockedKind: "no_report", statusChangedAt: hoursAgo(3) }),
    card("limit", "blocked", { blockedKind: "limit", statusChangedAt: hoursAgo(1) }),
    card("running", "running", { statusChangedAt: hoursAgo(2) }),
    card("verifying", "awaiting_verification", { statusChangedAt: hoursAgo(3) }),
    card("supervisor", "supervisor_review"),
    card("queued", "queued", { statusChangedAt: hoursAgo(1) }),
    card("todo", "todo", { statusChangedAt: hoursAgo(2) }),
    card("snoozed", "review", { snoozedUntil: hoursAgo(-5), statusChangedAt: hoursAgo(1) }),
    card("hold", "on_hold", { statusChangedAt: hoursAgo(100) }),
    card("cancelled", "cancelled", { statusChangedAt: hoursAgo(23) }),
    card("cancelled-old", "cancelled", { statusChangedAt: hoursAgo(25) }),
    card("done-old", "done", { statusChangedAt: hoursAgo(25) }),
  ])).toEqual({
    running: ["running"],
    blocked: ["limit", "question", "silent"],
    awaiting_verification: ["verifying"],
    supervisor_review: ["supervisor"],
    review: ["snoozed", "review"],
    queued: ["queued"],
    todo: ["todo"],
    on_hold: ["hold"],
    archived: ["cancelled"],
  });
});

it("lists supervisor reviews without adding them to owner attention", () => {
  const cards = [card("supervisor", "supervisor_review"), card("review", "review")];
  expect(ids(cards)).toEqual({ supervisor_review: ["supervisor"], review: ["review"] });
  expect(attentionCardIds(cards, now)).toEqual(["review"]);
});

it("orders a group by the latest status change and falls back to the update time", () => {
  expect(ids([
    card("older", "running", { statusChangedAt: hoursAgo(5) }),
    card("unstamped", "running", { statusChangedAt: undefined, updatedAt: hoursAgo(1) }),
    card("newer", "running", { statusChangedAt: hoursAgo(3) }),
  ])).toEqual({ running: ["unstamped", "newer", "older"] });
});

it("picks the next attention card behind the processed one, else the first one now, else none", () => {
  const cards = [
    card("first", "review", { statusChangedAt: hoursAgo(1) }),
    card("processed", "review", { statusChangedAt: hoursAgo(2) }),
    card("left", "running", { statusChangedAt: hoursAgo(3) }),
    card("behind", "review", { statusChangedAt: hoursAgo(4) }),
  ];
  expect(nextAttentionCardId(["first", "processed", "left", "behind"], cards, "processed", now)).toBe("behind");
  expect(nextAttentionCardId(["first", "left", "processed"], cards, "processed", now)).toBe("first");
  expect(nextAttentionCardId(["processed"], [cards[1]!, cards[2]!], "processed", now)).toBeNull();
});

it("counts the unread desk cards, names the latest change and picks the card to open", () => {
  const cards = [
    card("review", "review", { statusChangedAt: hoursAgo(5) }),
    card("running", "running", { statusChangedAt: hoursAgo(1) }),
    card("done", "done", { statusChangedAt: hoursAgo(2) }),
    card("done-old", "done", { statusChangedAt: hoursAgo(30) }),
    card("hold", "on_hold", { statusChangedAt: hoursAgo(3) }),
  ];
  const notice = cardRailNotice(cards, new Set(["hold", "done", "done-old", "review"]), now);
  expect([notice.count, notice.latest?.id, notice.openId]).toEqual([3, "done", "review"]);
  expect(cardRailNotice(cards, new Set(["hold"]), now).openId).toBe("hold");
  expect(cardRailNotice(cards, new Set(["done-old"]), now)).toEqual({ count: 0, latest: null, openId: "running" });
  expect(cardRailNotice([cards[3]!], new Set(), now)).toEqual({ count: 0, latest: null, openId: null });
});
