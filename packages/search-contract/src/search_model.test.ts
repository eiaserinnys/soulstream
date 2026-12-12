import { describe, expect, it } from "vitest";

import {
  DEFAULT_SEARCH_FILTERS,
  buildCogitoSearchQuery,
  buildSessionListSearchQuery,
  countActiveSearchFilters,
  readToolIndexRetentionDays,
  rememberRecentQuery,
  rememberRecentSession,
  removeRecentQuery,
  searchUpdatedAfter,
} from "./search_model";

const NOW = new Date("2026-09-23T00:00:00.000Z");

describe("buildCogitoSearchQuery", () => {
  it("fills every filter with the keys and values the app already sent", () => {
    const query = buildCogitoSearchQuery({
      query: "Alpha",
      topK: 40,
      sessionSearchMode: "lexical",
      sessionFilters: {
        folderId: "folder/one",
        nodeId: "node-a",
        statuses: ["completed", "error"],
        backends: ["codex"],
        updatedAfter: searchUpdatedAfter("7d", NOW),
      },
      eventCategories: ["messages", "responses", "tools"],
      includeStory: true,
    });

    expect(query.toString()).toBe(
      "q=Alpha&top_k=40&search_session_id=true&include_session_results=true"
      + "&session_search_mode=lexical"
      + "&session_folder_id=folder%2Fone&session_node_id=node-a"
      + "&session_statuses=completed%2Cerror&session_backends=codex"
      + "&session_updated_after=2026-09-16T00%3A00%3A00.000Z"
      + "&event_categories=messages%2Cresponses%2Ctools"
      + "&include_story=true",
    );
  });

  it("omits session filters and include flags for default filters", () => {
    const query = buildCogitoSearchQuery({
      query: "Alpha",
      eventCategories: DEFAULT_SEARCH_FILTERS.eventCategories,
    });

    expect(query.toString()).toBe(
      "q=Alpha&top_k=20&search_session_id=true&include_session_results=true"
      + "&event_categories=messages%2Cresponses",
    );
    for (const key of [
      "session_search_mode",
      "session_folder_id",
      "session_node_id",
      "session_statuses",
      "session_backends",
      "session_updated_after",
      "include_turn_summaries",
      "include_highlight",
      "include_story",
    ]) {
      expect(query.has(key)).toBe(false);
    }
  });
});

describe("buildSessionListSearchQuery", () => {
  it("sends only the metadata search keys", () => {
    const query = buildSessionListSearchQuery({
      query: "Alpha",
      folderId: "folder/one",
      nodeId: "node-a",
      statuses: ["completed", "error"],
      backends: ["codex"],
      updatedAfter: "2026-09-16T00:00:00.000Z",
      limit: 20,
    });

    expect(query.toString()).toBe(
      "search=Alpha&folder_id=folder%2Fone&node_id=node-a"
      + "&status=completed%2Cerror&backend=codex"
      + "&updated_after=2026-09-16T00%3A00%3A00.000Z&limit=20",
    );
    expect(query.has("event_categories")).toBe(false);
  });
});

describe("countActiveSearchFilters", () => {
  it("counts changed filter fields", () => {
    expect(countActiveSearchFilters(DEFAULT_SEARCH_FILTERS)).toBe(0);
    expect(countActiveSearchFilters({
      ...DEFAULT_SEARCH_FILTERS,
      folderId: "folder-a",
      period: "7d",
    })).toBe(2);
  });

  it("ignores conversation filters in the sessions scope", () => {
    expect(countActiveSearchFilters({
      ...DEFAULT_SEARCH_FILTERS,
      folderId: "folder-a",
      eventCategories: ["messages"],
      includeTurnSummaries: true,
      includeHighlight: true,
      includeStory: true,
    }, "sessions")).toBe(1);
  });
});

describe("recent searches", () => {
  it("moves a repeated query to the front once and trims it", () => {
    expect(rememberRecentQuery(["alpha", "beta"], "  beta  ")).toEqual(["beta", "alpha"]);
    expect(rememberRecentQuery(["alpha"], "   ")).toEqual(["alpha"]);
  });

  it("caps queries at eight and sessions at five", () => {
    let queries: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      queries = rememberRecentQuery(queries, `q-${index}`);
    }
    expect(queries).toEqual([
      "q-9",
      "q-8",
      "q-7",
      "q-6",
      "q-5",
      "q-4",
      "q-3",
      "q-2",
    ]);

    let sessions: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      sessions = rememberRecentSession(sessions, `s-${index}`);
    }
    expect(sessions).toEqual(["s-6", "s-5", "s-4", "s-3", "s-2"]);
  });

  it("removes only the matching query", () => {
    expect(removeRecentQuery(["alpha", "beta", "gamma"], "beta"))
      .toEqual(["alpha", "gamma"]);
  });
});

describe("readToolIndexRetentionDays", () => {
  it("accepts an integer inside the index window", () => {
    expect(readToolIndexRetentionDays({ toolIndexRetentionDays: 30 })).toBe(30);
    expect(readToolIndexRetentionDays({ value: { toolIndexRetentionDays: 30 } }))
      .toBe(30);
  });

  it("returns null for every other value", () => {
    for (const payload of [
      { toolIndexRetentionDays: 0 },
      { toolIndexRetentionDays: -1 },
      { toolIndexRetentionDays: 3651 },
      { toolIndexRetentionDays: 1.5 },
      { toolIndexRetentionDays: "30" },
      { toolIndexRetentionDays: null },
      {},
    ]) {
      expect(readToolIndexRetentionDays(payload)).toBeNull();
    }
  });
});
