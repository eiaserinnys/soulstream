import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import * as SecureStore from 'expo-secure-store';
import { subscribeAuthScope } from '../lib/auth-scope';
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
import { isRecord } from '../../../packages/wire-schema/src/json_record';

const SEARCH_STORE_VERSION = 2;

/** 검색 결과에서 대화로 들어올 때의 도착 정보. 앱을 다시 열어도 남기지 않는다. */
export interface SearchArrival {
  sessionId: string;
  eventId: number | null;
  eventType: string;
  query: string;
}

interface SearchState {
  query: string;
  scope: SearchScope;
  filters: SearchFilters;
  recentQueries: string[];
  recentSessionIds: string[];
  tabletActive: boolean;
  focusRequestId: number;
  activationRequestId: number;
  selectedResultIndex: number;
  selectedRowSessionId: string | null;
  expandedRowSessionIds: string[];
  resultCount: number;
  arrival: SearchArrival | null;
  setQuery(query: string): void;
  setScope(scope: SearchScope): void;
  setFilters(filters: Partial<SearchFilters>): void;
  resetFilters(): void;
  rememberQuery(query: string): void;
  removeRecentQuery(query: string): void;
  clearRecentQueries(): void;
  rememberSession(sessionId: string): void;
  openTabletSearch(): void;
  closeTabletSearch(): void;
  requestSearchFocus(): void;
  requestActivateSelection(): void;
  setSelectedResultIndex(index: number): void;
  selectRowSession(sessionId: string | null): void;
  toggleRowSessionExpanded(sessionId: string): void;
  setResultCount(count: number): void;
  setArrival(arrival: SearchArrival): void;
  clearArrival(sessionId?: string): void;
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
  selectedResultIndex: 0,
  selectedRowSessionId: null as string | null,
  expandedRowSessionIds: [] as string[],
  resultCount: 0,
  arrival: null as SearchArrival | null,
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
    (set) => ({
      ...runtimeInitial,
      scope: 'all',
      filters: { ...DEFAULT_SEARCH_FILTERS },
      recentQueries: [],
      recentSessionIds: [],
      setQuery: (query) => set({
        query,
        selectedResultIndex: 0,
        selectedRowSessionId: null,
        expandedRowSessionIds: [],
      }),
      setScope: (scope) => set({
        scope,
        selectedResultIndex: 0,
        selectedRowSessionId: null,
        expandedRowSessionIds: [],
      }),
      setFilters: (filters) => set((state) => ({
        filters: { ...state.filters, ...filters },
        selectedResultIndex: 0,
        selectedRowSessionId: null,
        expandedRowSessionIds: [],
      })),
      resetFilters: () => set({
        filters: { ...DEFAULT_SEARCH_FILTERS },
        selectedResultIndex: 0,
        selectedRowSessionId: null,
        expandedRowSessionIds: [],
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
      openTabletSearch: () => set({ tabletActive: true }),
      closeTabletSearch: () => set({
        tabletActive: false,
        query: '',
        selectedResultIndex: 0,
        selectedRowSessionId: null,
        expandedRowSessionIds: [],
      }),
      requestSearchFocus: () => set((state) => ({
        tabletActive: true,
        focusRequestId: state.focusRequestId + 1,
      })),
      requestActivateSelection: () => set((state) => ({
        activationRequestId: state.activationRequestId + 1,
      })),
      setSelectedResultIndex: (selectedResultIndex) => set({ selectedResultIndex }),
      selectRowSession: (selectedRowSessionId) => set({ selectedRowSessionId }),
      toggleRowSessionExpanded: (sessionId) => set((state) => ({
        expandedRowSessionIds: state.expandedRowSessionIds.includes(sessionId)
          ? state.expandedRowSessionIds.filter((id) => id !== sessionId)
          : [...state.expandedRowSessionIds, sessionId],
      })),
      setResultCount: (resultCount) => set({ resultCount }),
      setArrival: (arrival) => set({ arrival }),
      clearArrival: (sessionId) => set((state) => (
        sessionId !== undefined && state.arrival?.sessionId !== sessionId
          ? state
          : { arrival: null }
      )),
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
    selectedResultIndex: 0,
    selectedRowSessionId: null,
    expandedRowSessionIds: [],
    arrival: null,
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
