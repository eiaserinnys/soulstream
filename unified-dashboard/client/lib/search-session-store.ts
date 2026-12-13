import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_SEARCH_FILTERS,
  createSearchResultContext,
  reconcileSearchResults,
  moveSearchMatch,
  moveSearchSession,
  rememberRecentQuery,
  selectSearchResult,
  rememberRecentSession,
  removeRecentQuery,
  type SearchFilters,
  type SearchResultContext,
  type SearchScope,
  type SessionSearchRow,
} from "@soulstream/search-contract";

export interface SearchSessionStoreState {
  scope: SearchScope;
  filters: SearchFilters;
  query: string;
  deskScrollTop: number;
  recentQueries: string[];
  recentSessionIds: string[];
  context: SearchResultContext;
  setScope(scope: SearchScope): void;
  setFilters(filters: Partial<SearchFilters>): void;
  setQuery(query: string): void;
  setDeskScrollTop(value: number): void;
  setRows(rows: readonly SessionSearchRow[], expanded?: boolean): void;
  selectTarget(rowIndex: number, matchIndex: number): void;
  rememberQuery(query: string): void;
  removeRecentQuery(query: string): void;
  rememberSession(sessionId: string): void;
  nextSession(): void;
  previousSession(): void;
  nextMatch(): void;
  previousMatch(): void;
}

export const useSearchSessionStore = create<SearchSessionStoreState>()(
  persist(
    (set) => ({
      scope: "all",
      filters: { ...DEFAULT_SEARCH_FILTERS },
      query: "",
      deskScrollTop: 0,
      recentQueries: [],
      recentSessionIds: [],
      context: createSearchResultContext([]),
      setScope: (scope) => set({ scope }),
      setFilters: (filters) =>
        set((state) => ({ filters: { ...state.filters, ...filters } })),
      setQuery: (query) => set({ query }),
      setDeskScrollTop: (deskScrollTop) => set({ deskScrollTop }),
      setRows: (rows, expanded) => set(state => ({
        context: expanded ? reconcileSearchResults(state.context, rows) : createSearchResultContext(rows),
      })),
      selectTarget: (rowIndex, matchIndex) =>
        set((state) => ({
          context: selectSearchResult(state.context, rowIndex, matchIndex),
        })),
      rememberQuery: (query) =>
        set((state) => ({
          recentQueries: rememberRecentQuery(state.recentQueries, query),
        })),
      removeRecentQuery: (query) =>
        set((state) => ({
          recentQueries: removeRecentQuery(state.recentQueries, query),
        })),
      rememberSession: (sessionId) =>
        set((state) => ({
          recentSessionIds: rememberRecentSession(
            state.recentSessionIds,
            sessionId,
          ),
        })),
      nextSession: () =>
        set((state) => ({
          context: moveSearchSession(state.context, "next"),
        })),
      previousSession: () =>
        set((state) => ({
          context: moveSearchSession(state.context, "previous"),
        })),
      nextMatch: () =>
        set((state) => ({
          context: moveSearchMatch(state.context, "next"),
        })),
      previousMatch: () =>
        set((state) => ({
          context: moveSearchMatch(state.context, "previous"),
        })),
    }),
    {
      name: "soul-session-search",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        scope: state.scope,
        filters: state.filters,
        recentQueries: state.recentQueries,
        recentSessionIds: state.recentSessionIds,
      }),
    },
  ),
);
