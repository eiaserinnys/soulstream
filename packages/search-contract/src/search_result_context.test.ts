import { describe, expect, it } from "vitest";

import type { SessionSearchRow } from "./session_search_rows";
import {
  canMoveSearchSession,
  createSearchResultContext,
  currentSearchTarget,
  moveSearchMatch,
  moveSearchSession,
  selectSearchResult,
} from "./search_result_context";

function row(
  sessionId: string,
  eventIds: number[],
): SessionSearchRow {
  return {
    session_id: sessionId,
    session: null,
    matches: eventIds.map((eventId) => ({
      event_id: eventId,
      event_type: "user_message",
      excerpt: `match ${eventId}`,
      source: "message",
    })),
  };
}

describe("search result context", () => {
  it("reports the current target of the first row and match", () => {
    const context = createSearchResultContext([row("a", [1, 2]), row("b", [3])]);

    expect(currentSearchTarget(context)).toEqual({
      session_id: "a",
      event_id: 1,
      event_type: "user_message",
    });
    expect(currentSearchTarget(createSearchResultContext([]))).toBeNull();
    expect(currentSearchTarget(createSearchResultContext([row("empty", [])])))
      .toEqual({ session_id: "empty", event_id: null, event_type: null });
  });

  it("moves between sessions, stops at both ends, and resets the match position", () => {
    let context = createSearchResultContext([row("a", [1, 2]), row("b", [3, 4])]);

    expect(canMoveSearchSession(context, "previous")).toBe(false);
    expect(canMoveSearchSession(context, "next")).toBe(true);
    expect(moveSearchSession(context, "previous").rowIndex).toBe(0);

    context = moveSearchMatch(context, "next");
    expect(context.matchIndex).toBe(1);

    context = moveSearchSession(context, "next");
    expect(context.rowIndex).toBe(1);
    expect(context.matchIndex).toBe(0);
    expect(currentSearchTarget(context)).toEqual({
      session_id: "b",
      event_id: 3,
      event_type: "user_message",
    });

    context = moveSearchMatch(context, "next");
    expect(currentSearchTarget(context)?.event_id).toBe(4);

    expect(canMoveSearchSession(context, "next")).toBe(false);
    const stopped = moveSearchSession(context, "next");
    expect(stopped.rowIndex).toBe(1);
    expect(stopped.matchIndex).toBe(0);
    expect(currentSearchTarget(stopped)?.session_id).toBe("b");
  });

  it("cycles matches inside the current session", () => {
    const context = createSearchResultContext([row("a", [1, 2, 3]), row("b", [9])]);

    let moved = moveSearchMatch(context, "previous");
    expect(moved.rowIndex).toBe(0);
    expect(currentSearchTarget(moved)?.event_id).toBe(3);

    moved = moveSearchMatch(moved, "next");
    expect(currentSearchTarget(moved)?.event_id).toBe(1);
    expect(moved.rowIndex).toBe(0);

    const onSecondRow = moveSearchSession(context, "next");
    const wrapped = moveSearchMatch(onSecondRow, "next");
    expect(wrapped.rowIndex).toBe(1);
    expect(currentSearchTarget(wrapped)?.event_id).toBe(9);
  });

  it("moves the current position to a chosen row and match", () => {
    const context = createSearchResultContext([row("a", [1, 2]), row("b", [3, 4])]);

    const chosen = selectSearchResult(context, 1, 1);
    expect(chosen.rowIndex).toBe(1);
    expect(chosen.matchIndex).toBe(1);
    expect(currentSearchTarget(chosen)).toEqual({
      session_id: "b",
      event_id: 4,
      event_type: "user_message",
    });

    const sessionOnly = selectSearchResult(context, 0, 0);
    expect(sessionOnly.rowIndex).toBe(0);
    expect(currentSearchTarget(sessionOnly)?.event_id).toBe(1);
  });

  it("keeps the context unchanged when the row or match is out of range", () => {
    const context = selectSearchResult(
      createSearchResultContext([row("a", [1]), row("b", [2])]),
      1,
      0,
    );

    expect(selectSearchResult(context, 2, 0)).toBe(context);
    expect(selectSearchResult(context, -1, 0)).toBe(context);
    expect(selectSearchResult(context, 0, 1)).toBe(context);
    expect(selectSearchResult(context, 0, -1)).toBe(context);
    expect(selectSearchResult(context, 0, 0.5)).toBe(context);
  });
});

import { reconcileSearchResults } from "./search_result_context";

it("keeps the session and event through expansion until the session disappears", () => {
  const old = selectSearchResult(createSearchResultContext([row("a", [1]), row("b", [2,3])]), 1, 1);
  const next = reconcileSearchResults(old, [row("c", []), row("a", [1]), row("b", [3,2])]);
  expect(next).toMatchObject({rowIndex: 2, matchIndex: 0});
  expect(reconcileSearchResults(next, [row("a", [1])]).rowIndex).toBe(0);
});
