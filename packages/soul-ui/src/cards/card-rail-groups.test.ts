import { describe, expect, it } from "vitest";
import { groupCardRail } from "./card-rail-groups";

const now = Date.parse("2026-12-02T12:00:00Z");
const card = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, status, updatedAt: new Date(now).toISOString(), ...extra });
describe("card rail groups", () => {
  it("groups actionable, running, deferred and recent terminal cards", () => {
    const groups = groupCardRail([
      card("limit", "blocked", { blockedKind: "limit" }), card("question", "blocked", { blockedKind: "question" }),
      card("no-report", "blocked", { blockedKind: "no_report" }), card("review", "review"),
      card("snoozed", "review", { snoozedUntil: new Date(now + 1000).toISOString() }),
      card("done", "done", { statusChangedAt: new Date(now - 3600000).toISOString() }),
      card("cancelled", "cancelled", { completedAt: new Date(now - 3600000).toISOString() }),
      card("old", "done", { statusChangedAt: new Date(now - 25 * 3600000).toISOString() }),
    ], now);
    expect(groups.map(group => [group.key, group.cards.map(c => c.id).sort()])).toEqual([
      ["attention", ["no-report", "question", "review"]], ["running", ["limit"]],
      ["archived", ["cancelled", "done", "snoozed"]],
    ]);
  });
  it("omits empty groups", () => expect(groupCardRail([], now)).toEqual([]));
});
