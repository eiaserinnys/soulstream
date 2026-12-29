// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_SEARCH_FILTERS } from "@soulstream/search-contract";
import { useSearchSessionStore } from "./search-session-store";

const STORAGE_KEY = "soul-session-search";

describe("search session store", () => {
  beforeEach(() => {
    localStorage.clear();
    useSearchSessionStore.setState({
      scope: "all",
      filters: { ...DEFAULT_SEARCH_FILTERS },
      recentQueries: [],
      recentSessionIds: [],
    });
  });

  it("caps recent queries at eight, moves a repeat to the front, and removes only one", () => {
    for (let index = 0; index < 10; index += 1) {
      useSearchSessionStore.getState().rememberQuery(`q-${index}`);
    }

    expect(useSearchSessionStore.getState().recentQueries).toEqual([
      "q-9",
      "q-8",
      "q-7",
      "q-6",
      "q-5",
      "q-4",
      "q-3",
      "q-2",
    ]);

    useSearchSessionStore.getState().rememberQuery("q-5");
    expect(useSearchSessionStore.getState().recentQueries[0]).toBe("q-5");

    useSearchSessionStore.getState().removeRecentQuery("q-6");
    expect(useSearchSessionStore.getState().recentQueries).not.toContain("q-6");
    expect(useSearchSessionStore.getState().recentQueries).toContain("q-5");
  });

  it("persists recent queries and sessions in localStorage and reads them back", async () => {
    for (let index = 0; index < 9; index += 1) {
      useSearchSessionStore.getState().rememberQuery(`query-${index}`);
    }
    for (let index = 0; index < 7; index += 1) {
      useSearchSessionStore.getState().rememberSession(`session-${index}`);
    }

    const expectedQueries = [
      "query-8",
      "query-7",
      "query-6",
      "query-5",
      "query-4",
      "query-3",
      "query-2",
      "query-1",
    ];
    expect(useSearchSessionStore.getState().recentQueries).toEqual(expectedQueries);
    expect(useSearchSessionStore.getState().recentSessionIds).toEqual([
      "session-6",
      "session-5",
      "session-4",
      "session-3",
      "session-2",
    ]);

    const serialized = localStorage.getItem(STORAGE_KEY);
    expect(serialized).not.toBeNull();
    const persisted = JSON.parse(serialized ?? "{}");
    expect(persisted.state.recentQueries).toEqual(expectedQueries);
    expect(persisted.state.recentSessionIds).toEqual([
      "session-6",
      "session-5",
      "session-4",
      "session-3",
      "session-2",
    ]);
    expect(persisted.state.context).toBeUndefined();

    useSearchSessionStore.setState({ recentQueries: [], recentSessionIds: [] });
    localStorage.setItem(STORAGE_KEY, serialized ?? "{}");
    await useSearchSessionStore.persist.rehydrate();

    expect(useSearchSessionStore.getState().recentQueries).toEqual(expectedQueries);
    expect(useSearchSessionStore.getState().recentSessionIds).toEqual([
      "session-6",
      "session-5",
      "session-4",
      "session-3",
      "session-2",
    ]);
  });
});
