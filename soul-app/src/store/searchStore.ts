import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import * as SecureStore from 'expo-secure-store';
import { subscribeAuthScope } from '../lib/auth-scope';
import {
  isRestoringSearchDeskFocus,
  rememberSearchDeskFocus,
} from '../lib/searchDeskFocus';
import { withDiagnosticStateStorage } from './diagnosticStateStorage';
import {
  DEFAULT_SEARCH_FILTERS,
  rememberRecentQuery,
  rememberRecentSession,
  removeRecentQuery,
  type SearchFilters,
  type SearchScope,
} from '../../../packages/search-contract/src/search_model';
import {
  isSearchEventCategory,
  type SearchEventCategory,
} from '../../../packages/search-contract/src/search_core';
import {
  reconcileSearchResults,
  type SearchResultContext,
} from '../../../packages/search-contract/src/search_result_context';
import type { SessionSearchRow } from '../../../packages/search-contract/src/session_search_rows';
import { isRecord } from '../../../packages/wire-schema/src/json_record';

export type SearchSelectionTarget = { kind: 'card' | 'session'; id: string };

export function sameSearchTarget(left: SearchSelectionTarget | null, right: SearchSelectionTarget | null) {
  return left?.kind === right?.kind && left?.id === right?.id;
}

export type MobileSearchFilters = SearchFilters & {
  cardStatuses?: string[];
  includeClosed?: boolean;
  includeArchived?: boolean;
};

const SEARCH_STORE_VERSION = 2;

/** 검색 결과에서 대화로 들어올 때의 도착 정보. 앱을 다시 열어도 남기지 않는다. */
export interface SearchArrival {
  sessionId: string;
  eventId: number | null;
  eventType: string;
  query: string;
  requestId: number;
}

/** 검색 결과를 눌러 대화에 들어온 뒤, 그 검색의 결과 목록 위에서 움직이는 상태. 저장하지 않는다. */
export interface SearchExploration {
  query: string;
  flowId: string | null;
  context: SearchResultContext;
}

/** 검색대 오른쪽 칸에 열린 대화. 회전해도 남도록 저장소에 둔다. */
export interface SearchConversation {
  sessionId: string;
  focusEventId: number | null;
  storyOpenRequestId: number | null;
}

interface SearchState {
  query: string;
  scope: SearchScope;
  filters: MobileSearchFilters;
  recentQueries: string[];
  recentSessionIds: string[];
  tabletActive: boolean;
  focusRequestId: number;
  activationRequestId: number;
  selectedTarget: SearchSelectionTarget | null;
  expandedRowSessionIds: string[];
  resultTargets: SearchSelectionTarget[];
  scrollSelectionRequestId: number;
  arrival: SearchArrival | null;
  arrivalRequestId: number;
  searchExploration: SearchExploration | null;
  conversation: SearchConversation | null;
  searchInputFocused: boolean;
  filterModalOpen: boolean;
  setQuery(query: string): void;
  setScope(scope: SearchScope): void;
  setFilters(filters: Partial<MobileSearchFilters>): void;
  resetFilters(): void;
  rememberQuery(query: string): void;
  removeRecentQuery(query: string): void;
  clearRecentQueries(): void;
  rememberSession(sessionId: string): void;
  openTabletSearch(): void;
  closeTabletSearch(): void;
  requestSearchFocus(): void;
  requestActivateSelection(): void;
  selectRowSession(sessionId: string | null): void;
  requestSelectionScroll(): void;
  toggleRowSessionExpanded(sessionId: string): void;
  setResultTargets(targets: SearchSelectionTarget[]): void;
  selectTarget(target: SearchSelectionTarget | null): void;
  startSearchExploration(exploration: SearchExploration): void;
  reconcileSearchExploration(rows: readonly SessionSearchRow[]): void;
  endSearchExploration(): void;
  setArrival(arrival: Omit<SearchArrival, 'requestId'>): void;
  clearArrival(sessionId?: string): void;
  openSearchConversation(conversation: SearchConversation): void;
  closeSearchConversation(): void;
  setSearchInputFocused(focused: boolean): void;
  setSearchFilterModalOpen(open: boolean): void;
  reset(): void;
}

const secureStorage = withDiagnosticStateStorage({
  getItem: (name: string) => SecureStore.getItemAsync(name),
  setItem: (name: string, value: string) => SecureStore.setItemAsync(name, value),
  removeItem: (name: string) => SecureStore.deleteItemAsync(name),
}, 'search');

const runtimeInitial = {
  query: '',
  tabletActive: false,
  focusRequestId: 0,
  activationRequestId: 0,
  selectedTarget: null as SearchSelectionTarget | null,
  expandedRowSessionIds: [] as string[],
  resultTargets: [] as SearchSelectionTarget[],
  scrollSelectionRequestId: 0,
  arrival: null as SearchArrival | null,
  arrivalRequestId: 0,
  searchExploration: null as SearchExploration | null,
  conversation: null as SearchConversation | null,
  searchInputFocused: false,
  filterModalOpen: false,
};

export function migrateSearchPersistedState(
  persistedState: unknown,
): Record<string, unknown> {
  const persisted = isRecord(persistedState) ? persistedState : {};
  const persistedFilters = isRecord(persisted.filters)
    ? persisted.filters
    : {};
  return {
    ...persisted,
    filters: {
      ...DEFAULT_SEARCH_FILTERS,
      ...persistedFilters,
      eventCategories: normalizePersistedSearchEventCategories(
        persistedFilters.eventCategories,
      ),
      includeTurnSummaries: persistedFilters.includeTurnSummaries === true,
      includeHighlight: persistedFilters.includeHighlight === true,
      includeStory: persistedFilters.includeStory === true,
    },
  };
}

export const useSearchStore = create<SearchState>()(
  persist(
    (set, get) => ({
      ...runtimeInitial,
      scope: 'all',
      filters: { ...DEFAULT_SEARCH_FILTERS },
      recentQueries: [],
      recentSessionIds: [],
      setQuery: (query) => set((state) => state.query === query ? state : ({
        query,
        selectedTarget: null,
        resultTargets: [],
        expandedRowSessionIds: [],
        conversation: null,
        arrival: null,
      })),
      setScope: (scope) => set((state) => state.scope === scope ? state : ({
        scope,
        selectedTarget: null,
        resultTargets: [],
        expandedRowSessionIds: [],
        conversation: null,
        arrival: null,
      })),
      setFilters: (filters) => set((state) => ({
        filters: { ...state.filters, ...filters },
        selectedTarget: null,
        expandedRowSessionIds: [],
        conversation: null,
        arrival: null,
      })),
      resetFilters: () => set({
        filters: { ...DEFAULT_SEARCH_FILTERS },
        selectedTarget: null,
        expandedRowSessionIds: [],
        conversation: null,
        arrival: null,
      }),
      rememberQuery: (query) => set((state) => ({
        recentQueries: rememberRecentQuery(state.recentQueries, query),
      })),
      removeRecentQuery: (query) => set((state) => ({
        recentQueries: removeRecentQuery(state.recentQueries, query),
      })),
      clearRecentQueries: () => set({ recentQueries: [] }),
      rememberSession: (sessionId) => set((state) => ({
        recentSessionIds: rememberRecentSession(state.recentSessionIds, sessionId),
      })),
      openTabletSearch: () => {
        if (isRestoringSearchDeskFocus()) return;
        if (!get().tabletActive) rememberSearchDeskFocus();
        set({ tabletActive: true });
      },
      closeTabletSearch: () => set({
        tabletActive: false,
        query: '',
        selectedTarget: null,
        resultTargets: [],
        expandedRowSessionIds: [],
        conversation: null,
        arrival: null,
        searchInputFocused: false,
        filterModalOpen: false,
      }),
      requestSearchFocus: () => {
        if (!get().tabletActive) rememberSearchDeskFocus();
        set((state) => ({
          tabletActive: true,
          focusRequestId: state.focusRequestId + 1,
        }));
      },
      requestActivateSelection: () => set((state) => ({
        activationRequestId: state.activationRequestId + 1,
      })),
      selectRowSession: (id) => get().selectTarget(id === null ? null : { kind: 'session', id }),
      selectTarget: (selectedTarget) => set((state) =>
        selectedTarget === null ||
        (selectedTarget.kind === 'session' && state.conversation?.sessionId === selectedTarget.id)
          ? { selectedTarget }
          : { selectedTarget, conversation: null, arrival: null },
      ),
      requestSelectionScroll: () => set((state) => ({
        scrollSelectionRequestId: state.scrollSelectionRequestId + 1,
      })),
      toggleRowSessionExpanded: (sessionId) => set((state) => ({
        expandedRowSessionIds: state.expandedRowSessionIds.includes(sessionId)
          ? state.expandedRowSessionIds.filter((id) => id !== sessionId)
          : [...state.expandedRowSessionIds, sessionId],
      })),
      setResultTargets: (resultTargets) => set((state) => ({
        resultTargets,
        selectedTarget: resultTargets.some((target) => sameSearchTarget(target, state.selectedTarget))
          ? state.selectedTarget : null,
      })),
      startSearchExploration: (searchExploration) => set({ searchExploration }),
      reconcileSearchExploration: (rows) => set((state) => {
        const exploration = state.searchExploration;
        if (exploration === null) return state;
        const currentSessionId =
          exploration.context.rows[exploration.context.rowIndex]?.session_id;
        if (!rows.some((row) => row.session_id === currentSessionId)) {
          return state;
        }
        return {
          searchExploration: {
            ...exploration,
            context: reconcileSearchResults(exploration.context, rows),
          },
        };
      }),
      endSearchExploration: () => set({ searchExploration: null }),
      setArrival: (arrival) => set((state) => ({
        arrival: { ...arrival, requestId: state.arrivalRequestId + 1 },
        arrivalRequestId: state.arrivalRequestId + 1,
      })),
      clearArrival: (sessionId) => set((state) => (
        sessionId !== undefined && state.arrival?.sessionId !== sessionId
          ? state
          : { arrival: null }
      )),
      openSearchConversation: (conversation) => set({ conversation }),
      closeSearchConversation: () => set({ conversation: null, arrival: null }),
      setSearchInputFocused: (searchInputFocused) => set({ searchInputFocused }),
      setSearchFilterModalOpen: (filterModalOpen) => set({ filterModalOpen }),
      reset: () => set({
        ...runtimeInitial,
        scope: 'all',
        filters: { ...DEFAULT_SEARCH_FILTERS },
        recentQueries: [],
        recentSessionIds: [],
      }),
    }),
    {
      name: 'soul-session-search',
      storage: createJSONStorage(() => secureStorage),
      partialize: (state) => ({
        scope: state.scope,
        filters: state.filters,
        recentQueries: state.recentQueries,
        recentSessionIds: state.recentSessionIds,
      }),
      version: SEARCH_STORE_VERSION,
      migrate: (persistedState) =>
        migrateSearchPersistedState(persistedState) as unknown as SearchState,
    },
  ),
);

subscribeAuthScope(() => {
  useSearchStore.setState({
    query: '',
    tabletActive: false,
    selectedTarget: null,
    resultTargets: [],
    expandedRowSessionIds: [],
    arrival: null,
    searchExploration: null,
    conversation: null,
    searchInputFocused: false,
    filterModalOpen: false,
  });
});

function normalizePersistedSearchEventCategories(
  value: unknown,
): SearchEventCategory[] {
  if (!Array.isArray(value)) {
    return [...DEFAULT_SEARCH_FILTERS.eventCategories];
  }
  const categories = value.filter(
    (item): item is SearchEventCategory =>
      typeof item === 'string' && isSearchEventCategory(item),
  );
  const uniqueCategories = [...new Set(categories)];
  return uniqueCategories.length > 0
    ? uniqueCategories
    : [...DEFAULT_SEARCH_FILTERS.eventCategories];
}
