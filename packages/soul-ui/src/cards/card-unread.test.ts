import { describe, expect, it } from "vitest";
import { createCardUnread, isCardUnread, markCardSeen, markAllCardsSeen } from "./card-unread";

describe("card status unread", () => {
  it("starts with a baseline, tracks individual opens, and clears all", () => {
    const first = "2026-12-02T10:00:00.000Z", changed = "2026-12-02T11:00:00.000Z", opened = "2026-12-02T12:00:00.000Z";
    let state = createCardUnread(first);
    const a = { id: "a", statusChangedAt: first }, b = { id: "b", statusChangedAt: changed };
    expect(isCardUnread(a, state)).toBe(false);
    expect(isCardUnread({ ...a, statusChangedAt: changed }, state)).toBe(true);
    state = markCardSeen(state, "a", opened);
    expect(isCardUnread({ ...a, statusChangedAt: changed }, state)).toBe(false);
    expect(isCardUnread(b, state)).toBe(true);
    state = markAllCardsSeen(state, opened);
    expect(isCardUnread(b, state)).toBe(false);
    expect(state.seen).toEqual({});
  });
});
