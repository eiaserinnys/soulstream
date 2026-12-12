import { describe, expect, it } from "vitest";
import { createCardUnread, parseCardUnread, isCardUnread, markCardSeen, markAllCardsSeen } from "./card-unread";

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

it('깨진 저장값은 새 기준을 쓰고 기준 이전 확인값은 버린다', () => {
  const now = '2026-12-03T00:00:00.000Z';
  expect(parseCardUnread('{깨짐', now)).toEqual(createCardUnread(now));
  expect(parseCardUnread(JSON.stringify({ baseline: '2026-01-01T00:00:00Z', seen: {
    old: '2025-01-01T00:00:00Z', current: '2026-02-01T00:00:00Z', bad: 123,
  } }), now)).toEqual({ baseline: '2026-01-01T00:00:00Z', seen: { current: '2026-02-01T00:00:00Z' } });
});
