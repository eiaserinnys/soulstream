import { describe, expect, it } from "vitest";

import type { SearchResultItem } from "./session_search";
import type { SessionSearchResult } from "./session_search_result";
import { buildSessionSearchRows } from "./session_search_rows";

function sessionResult(
  overrides: Partial<SessionSearchResult> & Pick<SessionSearchResult, "session_id">,
): SessionSearchResult {
  return {
    session_id: overrides.session_id,
    card_id: null,
    card_number: null,
    card_title: null,
    card_status: null,
    folder_id: null,
    node_id: null,
    status: null,
    created_at: null,
    backend: null,
    agent_name: null,
    review_required: false,
    title: overrides.session_id,
    excerpt: "",
    updated_at: null,
    folder_name: null,
    parent_session_id: null,
    best_match: {
      event_id: null,
      match_source: "message",
      excerpt: "",
      event_type: null,
    },
    evidence: [],
    session_url: `/?session=${overrides.session_id}`,
    ...overrides,
  };
}

function resultItem(
  overrides: Partial<SearchResultItem> & Pick<SearchResultItem, "session_id" | "event_id">,
): SearchResultItem {
  return {
    session_id: overrides.session_id,
    event_id: overrides.event_id,
    score: 1,
    preview: `preview ${overrides.event_id}`,
    event_type: "user_message",
    match_source: "message",
    ...overrides,
  };
}

describe("buildSessionSearchRows in the all scope", () => {
  it("keeps one row per session result and appends sessions found only in results", () => {
    const first = sessionResult({
      session_id: "first",
      title: "첫 세션",
      best_match: {
        event_id: 10,
        match_source: "message",
        excerpt: "best",
        event_type: "user_message",
      },
      evidence: [
        { source: "message", event_id: 10, excerpt: "best", event_type: "user_message" },
        { source: "turn_summary", event_id: 11, excerpt: "summary", event_type: "turn_summary" },
      ],
    });
    const second = sessionResult({ session_id: "second" });

    const rows = buildSessionSearchRows({
      scope: "all",
      sessionResults: [first, second],
      results: [
        resultItem({ session_id: "first", event_id: 99 }),
        resultItem({ session_id: "third", event_id: 21 }),
        resultItem({ session_id: "third", event_id: 21 }),
        resultItem({ session_id: "third", event_id: 22 }),
        resultItem({ session_id: "fourth", event_id: 31 }),
      ],
    });

    expect(rows.map((row) => row.session_id)).toEqual([
      "first",
      "second",
      "third",
      "fourth",
    ]);
    expect(rows[0].session).toBe(first);
    expect(rows[0].matches).toEqual([
      { event_id: 10, event_type: "user_message", excerpt: "best", source: "message" },
      { event_id: 11, event_type: "turn_summary", excerpt: "summary", source: "turn_summary" },
    ]);
    expect(rows[1].session).toBe(second);
    expect(rows[2]).toMatchObject({ session_id: "third", session: null });
    expect(rows[2].matches).toEqual([
      { event_id: 21, event_type: "user_message", excerpt: "preview 21", source: "message" },
      { event_id: 22, event_type: "user_message", excerpt: "preview 22", source: "message" },
    ]);
    expect(rows[3].matches.map((match) => match.event_id)).toEqual([31]);
  });
});

describe("buildSessionSearchRows in the messages scope", () => {
  it("groups results by session in first-seen order and attaches known session results", () => {
    const known = sessionResult({ session_id: "known" });

    const rows = buildSessionSearchRows({
      scope: "messages",
      sessionResults: [known],
      results: [
        resultItem({ session_id: "unknown", event_id: 21 }),
        resultItem({ session_id: "known", event_id: 11 }),
        resultItem({ session_id: "unknown", event_id: 22 }),
        resultItem({ session_id: "unknown", event_id: 22 }),
      ],
    });

    expect(rows.map((row) => row.session_id)).toEqual(["unknown", "known"]);
    expect(rows[0].session).toBeNull();
    expect(rows[0].matches).toEqual([
      { event_id: 21, event_type: "user_message", excerpt: "preview 21", source: "message" },
      { event_id: 22, event_type: "user_message", excerpt: "preview 22", source: "message" },
    ]);
    expect(rows[1].session).toBe(known);
    expect(rows[1].matches.map((match) => match.event_id)).toEqual([11]);
  });
});
