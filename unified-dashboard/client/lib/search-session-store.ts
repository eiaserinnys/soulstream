import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_SEARCH_FILTERS,
  createSearchResultContext,
  reconcileSearchResults,
  rememberRecentQuery,
  selectSearchResult,
  rememberRecentSession,
  removeRecentQuery,
  type SearchFilters,
  type SearchResultContext,
  type SearchScope,
  type SessionSearchRow,
} from "@soulstream/search-contract";

/** 검색 창에서 확정한 결과 맥락. 저장하지 않으며 새로 고침 뒤에는 남지 않는다. */
export interface SearchExploration {
  readonly query: string;
  readonly scope: SearchScope;
  readonly context: SearchResultContext;
}

function explorationSessionId(exploration: SearchExploration | null): string | null {
  if (exploration === null) return null;
  return exploration.context.rows[exploration.context.rowIndex]?.session_id ?? null;
}

export interface SearchSessionStoreState {
  team: boolean;
  setTeam(team: boolean): void;
  scope: SearchScope;
  filters: SearchFilters;
  query: string;
  deskScrollTop: number;
  recentQueries: string[];
  recentSessionIds: string[];
  context: SearchResultContext;
  exploration: SearchExploration | null;
  /** 결과를 열어 그 세션으로 옮겨 가는 중인 대상. 저장하지 않는다. */
  openingSessionId: string | null;
  setScope(scope: SearchScope): void;
  setFilters(filters: Partial<SearchFilters>): void;
  setQuery(query: string): void;
  setDeskScrollTop(value: number): void;
  setRows(rows: readonly SessionSearchRow[], expanded?: boolean): void;
  selectTarget(rowIndex: number, matchIndex: number): void;
  rememberQuery(query: string): void;
  removeRecentQuery(query: string): void;
  rememberSession(sessionId: string): void;
  setExploration(query: string, scope: SearchScope, context: SearchResultContext): void;
  beginOpening(sessionId: string): void;
  endOpening(sessionId: string): void;
  endExploration(): void;
}

export const useSearchSessionStore = create<SearchSessionStoreState>()(
  persist(
    (set) => ({
      team: false,
      setTeam: team => set({ team }),
      scope: "all",
      filters: { ...DEFAULT_SEARCH_FILTERS },
      query: "",
      deskScrollTop: 0,
      recentQueries: [],
      recentSessionIds: [],
      context: createSearchResultContext([]),
      exploration: null,
      openingSessionId: null,
      setScope: (scope) => set({ scope }),
      setFilters: (filters) =>
        set((state) => ({ filters: { ...state.filters, ...filters } })),
      setQuery: (query) => set({ query }),
      setDeskScrollTop: (deskScrollTop) => set({ deskScrollTop }),
      setRows: (rows, expanded) => set(state => {
        const shared = expanded
          && state.exploration !== null
          && state.exploration.context.rows === state.context.rows;
        const sessionId = explorationSessionId(state.exploration);
        const keep = shared
          && sessionId !== null
          && rows.some(row => row.session_id === sessionId);
        return {
          context: expanded ? reconcileSearchResults(state.context, rows) : createSearchResultContext(rows),
          ...(shared && keep
            ? { exploration: { ...state.exploration!, context: reconcileSearchResults(state.exploration!.context, rows) } }
            : {}),
        };
      }),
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
      setExploration: (query, scope, context) =>
        set((state) => ({
          exploration: { query, scope, context },
          ...(state.openingSessionId !== null
              && state.openingSessionId === (context.rows[context.rowIndex]?.session_id ?? null)
            ? { openingSessionId: null }
            : {}),
          ...(state.context.rows === context.rows
            ? { context: selectSearchResult(state.context, context.rowIndex, context.matchIndex) }
            : {}),
        })),
      beginOpening: (sessionId) => set({ openingSessionId: sessionId }),
      endOpening: (sessionId) =>
        set((state) => (state.openingSessionId === sessionId ? { openingSessionId: null } : {})),
      endExploration: () => set({ exploration: null, openingSessionId: null }),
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
