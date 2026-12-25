import { expect, it } from "vitest";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { cardRailNotice, groupCardRail, nextAttentionCardId, attentionCardIds } from "@seosoyoung/soul-ui/cards/card-rail-groups";
import { groupPersistentSessionTasks } from "./PersistentSessionTaskList";

const now = Date.parse("2026-12-03T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const card = (id: string, status: string, patch: Record<string, unknown> = {}) =>
  ({ id, status, updatedAt: hoursAgo(1), statusChangedAt: hoursAgo(1), blockedKind: null, snoozedUntil: null, ...patch } as CardRow);

it("uses the PAS task order and sorting, followed by on hold and archived cards", () => {
  const cards = [
    card("review", "review"), card("snoozed", "review", { snoozedUntil: hoursAgo(-5) }),
    card("question", "blocked", { blockedKind: "question", statusChangedAt: hoursAgo(2) }),
    card("limit", "blocked", { blockedKind: "limit" }), card("running", "running"),
    card("verifying", "awaiting_verification"),
    card("queued-b", "queued", { queuePositionKey: "b" }), card("queued-a", "queued", { queuePositionKey: "a", statusChangedAt: hoursAgo(5) }),
    card("todo", "todo"), card("hold", "on_hold", { statusChangedAt: hoursAgo(100) }),
    card("cancelled", "cancelled", { statusChangedAt: hoursAgo(23) }), card("done-old", "done", { statusChangedAt: hoursAgo(25) }),
  ];
  const groups = groupCardRail(cards, now);
  expect(groups.map(group => group.key)).toEqual(["running", "blocked", "awaiting_verification", "review", "queued", "todo", "on_hold", "archived"]);
  const tasks = groupPersistentSessionTasks(cards, ((key: string) => key) as never);
  expect(groups.slice(0, 6).map(group => group.cards.map(item => item.id))).toEqual(tasks.map(group => group.cards.map(item => item.id)));
  expect(groups.find(group => group.key === "blocked")?.cards.map(item => item.id)).toContain("limit");
  expect(groups.find(group => group.key === "review")?.cards.map(item => item.id)).toContain("snoozed");
  expect(groups.at(-1)?.cards.map(item => item.id)).toEqual(["cancelled"]);
  expect(groups.find(group => group.key === "on_hold")?.cards.map(item => item.id)).toEqual(["hold"]);
});

it("advances through unsnoozed non-limit blocked and review cards in displayed order", () => {
  const cards = [card("review", "review"), card("snoozed", "review", { snoozedUntil: hoursAgo(-2) }),
    card("limit", "blocked", { blockedKind: "limit" }), card("blocked", "blocked", { blockedKind: "question" })];
  expect(attentionCardIds(cards, now)).toEqual(["blocked", "review"]);
  expect(nextAttentionCardId(["blocked", "limit", "snoozed", "review"], cards, "blocked", now)).toBe("review");
  expect(nextAttentionCardId(["blocked", "review"], cards, "review", now)).toBe("blocked");
});

it("picks the first unread in display order and reports its latest change", () => {
  const cards = [card("review", "review", { statusChangedAt: hoursAgo(5) }), card("running", "running", { statusChangedAt: hoursAgo(1) }),
    card("done", "done", { statusChangedAt: hoursAgo(2) }), card("old", "done", { statusChangedAt: hoursAgo(30) })];
  const notice = cardRailNotice(cards, new Set(["running", "review", "done", "old"]), now);
  expect([notice.count, notice.latest?.id, notice.openId]).toEqual([3, "running", "running"]);
});

it("sorts a status by its latest change with update time as fallback", () => {
  const cards = [card("older", "running", { statusChangedAt: hoursAgo(5) }),
    card("unstamped", "running", { statusChangedAt: undefined, updatedAt: hoursAgo(1) }),
    card("newer", "running", { statusChangedAt: hoursAgo(3) })];
  expect(groupCardRail(cards, now)[0]?.cards.map(item => item.id)).toEqual(["unstamped", "newer", "older"]);
  expect(nextAttentionCardId(["review"], [card("review", "review")], "review", now)).toBeNull();
});
