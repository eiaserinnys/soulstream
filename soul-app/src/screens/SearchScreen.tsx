import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  createApiClient,
  type SearchNavigationResult,
  type SessionMessageSearchResult,
  type SessionSearchProjection,
} from '../api/client';
import type { Session } from '../api/types';
import { SessionCardById } from '../components/SessionCardById';
import { AppGlassPressable } from '../components/AppGlassCard';
import { GlassButton } from '../components/GlassSurface';
import { HomeComposerSpacer } from '../components/planner/HomeComposerSpacer';
import { SearchFilterChips } from '../components/search/SearchFilterChips';
import { SearchFilterModal } from '../components/search/SearchFilterModal';
import { SearchContentScopeToggles } from '../components/search/SearchContentScopeToggles';
import { SearchResultMessageRow } from '../components/search/SearchResultMessageRow';
import { SearchScopeSegment } from '../components/search/SearchScopeSegment';
import { SessionSearchField } from '../components/search/SessionSearchField';
import { useSearchIndexRetention } from '../components/search/useSearchIndexRetention';
import { useSessionSearch } from '../hooks/useSessionSearch';
import { getSessionDisplayName } from '../lib/session-display-name';
import { SESSION_FEED_VIRTUALIZATION } from '../lib/session-feed-virtualization';
import { captureAuthScope, isAuthScopeCurrent, useAuthScopeGeneration } from '../lib/auth-scope';
import { useSearchStore } from '../store/searchStore';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { useTokens } from '../theme';
import { makeSearchScreenStyles } from './SearchScreen.styles';
import { SearchEmpty, SearchRecents } from './SearchScreenSupport';
import { recordUiUsageEvent } from '../lib/ui-usage-events';
import { resolveSearchChatFocus } from '../../../packages/search-contract/src/search_focus';

type ResultEntry =
  | { kind: 'session'; key: string; session: Session; searchMatch?: SessionSearchProjection }
  | { kind: 'projection'; key: string; match: SessionSearchProjection }
  | { kind: 'message'; key: string; result: SessionMessageSearchResult }
  | { kind: 'navigation'; key: string; result: SearchNavigationResult };

type SearchRow =
  | { kind: 'heading'; key: string; title: string; count: number }
  | ResultEntry;

let nextStoryOpenRequestId = 0;

export function SearchScreen({
  tablet = false,
  showInput = true,
  autoFocus = true,
  reserveHomeComposerSpace = false,
  onOpenSession,
  onOpenFolder,
}: {
  tablet?: boolean;
  showInput?: boolean;
  autoFocus?: boolean;
  reserveHomeComposerSpace?: boolean;
  onOpenSession(
    sessionId: string,
    eventId?: number,
    storyOpenRequestId?: number,
  ): void;
  onOpenFolder?(result: SearchNavigationResult): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeSearchScreenStyles(t), [t]);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const scopeGeneration = useAuthScopeGeneration();
  const authScope = useMemo(() => captureAuthScope(), [scopeGeneration]);
  const api = useMemo(
    () => serverUrl ? createApiClient(serverUrl, { authScope }) : null,
    [authScope, serverUrl],
  );
  const query = useSearchStore((state) => state.query);
  const filters = useSearchStore((state) => state.filters);
  const toolIndexRetentionDays = useSearchIndexRetention(
    filters.eventCategories.includes('thinking') ? serverUrl : null,
    authScope,
  );
  const scope = useSearchStore((state) => state.scope);
  const recentQueries = useSearchStore((state) => state.recentQueries);
  const recentSessionIds = useSearchStore((state) => state.recentSessionIds);
  const focusRequestId = useSearchStore((state) => state.focusRequestId);
  const activationRequestId = useSearchStore(
    (state) => state.activationRequestId,
  );
  const selectedResultIndex = useSearchStore(
    (state) => state.selectedResultIndex,
  );
  const folders = useSessionStore((state) => state.catalog.folders);
  const sessions = useSessionStore((state) => state.sessions);
  const mergeSessions = useSessionStore((state) => state.mergeSessions);
  const attemptedRecentHydrationsRef = useRef({
    generation: scopeGeneration,
    ids: new Set<string>(),
  });
  if (attemptedRecentHydrationsRef.current.generation !== scopeGeneration) {
    attemptedRecentHydrationsRef.current = { generation: scopeGeneration, ids: new Set() };
  }
  const inputRef = useRef<TextInput>(null);
  const listRef = useRef<FlatList<SearchRow>>(null);
  const [filterVisible, setFilterVisible] = useState(false);
  const [pinnedSelectionEntry, setPinnedSelectionEntry] =
    useState<ResultEntry | null>(null);
  const {
    sessionResults,
    sessionMatches,
    searchStatus,
    messageResults,
    navigationResults,
    loading,
    expansionPending,
    expansionFailed,
    error,
    hasMore,
    loadMore,
    searchFlowId,
  } = useSessionSearch(api);

  useEffect(() => {
    if (!api || query.trim()) return;
    const missingIds = [...new Set(recentSessionIds)].filter((sessionId) =>
      !sessions[sessionId] && !attemptedRecentHydrationsRef.current.ids.has(sessionId),
    );
    if (missingIds.length === 0) return;
    for (const sessionId of missingIds) {
      attemptedRecentHydrationsRef.current.ids.add(sessionId);
    }
    void api.getSessionsByIds(missingIds)
      .then((rows) => {
        if (isAuthScopeCurrent(authScope)) mergeSessions(rows);
      })
      .catch((error) => {
        if (isAuthScopeCurrent(authScope)) {
          console.warn('[SearchScreen] recent session hydration failed:', error);
        }
      });
  }, [api, authScope, mergeSessions, query, recentSessionIds, scopeGeneration, sessions]);

  const nodeIds = useMemo(
    () => unique(Object.values(sessions).flatMap((session) =>
      session.nodeId ? [session.nodeId] : []
    )),
    [sessions],
  );
  const backends = useMemo(
    () => unique(Object.values(sessions).flatMap((session) =>
      session.backend ? [session.backend] : []
    )),
    [sessions],
  );
  const serverResultEntries = useMemo<ResultEntry[]>(() => {
    const matchBySessionId = new Map(sessionMatches.map((match) => [match.sessionId, match]));
    const metadataSessionIds = new Set(sessionResults.map((session) => session.agentSessionId));
    const metadataEntries = sessionResults.map((session) => ({
      kind: 'session' as const,
      key: `session:${session.agentSessionId}`,
      session,
      searchMatch: matchBySessionId.get(session.agentSessionId),
    }));
    const contentEntries = sessionMatches.flatMap((match) => {
      if (metadataSessionIds.has(match.sessionId)) return [];
      const session = sessions[match.sessionId];
      return [session ? {
        kind: 'session' as const,
        key: `session:${session.agentSessionId}`,
        session,
        searchMatch: match,
      } : {
        kind: 'projection' as const,
        key: `session:${match.sessionId}`,
        match,
      }];
    });
    return [
    ...metadataEntries,
    ...contentEntries,
    ...messageResults.map((result) => ({
      kind: 'message' as const,
      key: `message:${result.sessionId}:${result.eventId}:${result.matchSource}`,
      result,
    })),
    ...navigationResults.map((result) => ({
      kind: 'navigation' as const,
      key: `navigation:${result.kind}:${result.id}`,
      result,
    })),
    ];
  }, [messageResults, navigationResults, sessionMatches, sessionResults, sessions]);
  const resultEntries = useMemo(() => {
    if (
      !pinnedSelectionEntry
      || serverResultEntries.some((entry) => entry.key === pinnedSelectionEntry.key)
    ) return serverResultEntries;
    return [...serverResultEntries, pinnedSelectionEntry];
  }, [pinnedSelectionEntry, serverResultEntries]);
  const rows = useMemo<SearchRow[]>(() => [
    ...(resultEntries.some((entry) => entry.kind === 'session' || entry.kind === 'projection')
      ? [
          {
            kind: 'heading' as const,
            key: 'heading:sessions',
            title: translate('folders:common.session'),
            count: resultEntries.filter((entry) => entry.kind === 'session' || entry.kind === 'projection').length,
          },
          ...resultEntries.filter((entry) => entry.kind === 'session' || entry.kind === 'projection'),
        ]
      : []),
    ...(messageResults.length > 0
      ? [
          {
            kind: 'heading' as const,
            key: 'heading:messages',
            title: translate('app-shell:searchScreen.conversation'),
            count: messageResults.length,
          },
          ...resultEntries.filter((entry) => entry.kind === 'message'),
        ]
      : []),
    ...(navigationResults.length > 0
      ? [
          {
            kind: 'heading' as const,
            key: 'heading:navigation',
            title: translate('ui:folder.label'),
            count: navigationResults.length,
          },
          ...resultEntries.filter((entry) => entry.kind === 'navigation'),
        ]
      : []),
  ], [
    resultEntries,
    messageResults.length,
    navigationResults.length,
  ]);
  const searchIncomplete = searchStatus?.search?.status === 'partial'
    || searchStatus?.queryExpansion.status === 'partial'
    || expansionFailed;

  const openResult = useCallback((
    sessionId: string,
    eventId?: number,
    storyOpenRequestId?: number,
    eventType?: string,
  ) => {
    const store = useSearchStore.getState();
    store.rememberQuery(store.query);
    store.rememberSession(sessionId);
    if (storyOpenRequestId !== undefined) {
      store.clearArrival();
      onOpenSession(sessionId, undefined, storyOpenRequestId);
      return;
    }
    if (eventType === undefined) {
      store.clearArrival();
      onOpenSession(sessionId, eventId);
      return;
    }
    const focus = resolveSearchChatFocus(eventId ?? null, eventType);
    store.setArrival({
      sessionId,
      eventId: focus.eventId,
      eventType,
      query: store.query,
    });
    onOpenSession(sessionId, focus.eventId ?? undefined);
  }, [onOpenSession]);

  const openEntry = useCallback((entry: ResultEntry) => {
    const rank = resultEntries.findIndex((candidate) => candidate.key === entry.key);
    const target = searchResultTarget(entry);
    if (searchFlowId && rank >= 0) {
      recordUiUsageEvent({
        type: 'search_result_open',
        target,
        from: { kind: 'view', id: 'search' },
        entry: 'search',
        flowId: searchFlowId,
        attrs: { rank, resultKind: entry.kind },
      });
    }
    if (entry.kind === 'session' || entry.kind === 'projection') {
      const sessionId = entry.kind === 'session' ? entry.session.agentSessionId : entry.match.sessionId;
      const match = entry.kind === 'session' ? entry.searchMatch?.bestMatch : entry.match.bestMatch;
      if (match?.matchSource === 'highlight' || match?.matchSource === 'story') {
        nextStoryOpenRequestId += 1;
        openResult(sessionId, undefined, nextStoryOpenRequestId);
      } else {
        openResult(sessionId, match?.eventId ?? undefined, undefined, match?.eventType ?? undefined);
      }
    } else if (entry.kind === 'message') {
      if (
        entry.result.matchSource === 'highlight'
        || entry.result.matchSource === 'story'
      ) {
        nextStoryOpenRequestId += 1;
        openResult(
          entry.result.sessionId,
          undefined,
          nextStoryOpenRequestId,
        );
        return;
      }
      openResult(
        entry.result.sessionId,
        entry.result.eventId,
        undefined,
        entry.result.eventType,
      );
    } else {
      useSearchStore.getState().rememberQuery(useSearchStore.getState().query);
      onOpenFolder?.(entry.result);
    }
  }, [onOpenFolder, openResult, resultEntries, searchFlowId]);

  const previousResultEntriesRef = useRef(resultEntries);
  const previousSelectedIndexRef = useRef(selectedResultIndex);
  const selectedEntryKeyRef = useRef<string | undefined>(
    resultEntries[selectedResultIndex]?.key,
  );
  const selectionContextRef = useRef({ query, scope, filters });
  const selectionContextResetPendingRef = useRef(false);
  useLayoutEffect(() => {
    const contextChanged = selectionContextRef.current.query !== query
      || selectionContextRef.current.scope !== scope
      || selectionContextRef.current.filters !== filters;
    if (contextChanged) {
      selectionContextRef.current = { query, scope, filters };
      selectedEntryKeyRef.current = undefined;
      selectionContextResetPendingRef.current = resultEntries.length > 0;
      previousResultEntriesRef.current = [];
      previousSelectedIndexRef.current = 0;
      setPinnedSelectionEntry(null);
      return;
    }
    if (selectionContextResetPendingRef.current) {
      if (resultEntries.length === 0) {
        selectionContextResetPendingRef.current = false;
        previousResultEntriesRef.current = resultEntries;
        previousSelectedIndexRef.current = 0;
      }
      return;
    }

    const previous = previousResultEntriesRef.current;
    if (previous !== resultEntries) {
      const selectedKey = selectedEntryKeyRef.current
        ?? previous[Math.min(previousSelectedIndexRef.current, previous.length - 1)]?.key;
      if (selectedKey) {
        const nextIndex = resultEntries.findIndex((entry) => entry.key === selectedKey);
        const serverNextIndex = serverResultEntries.findIndex((entry) => entry.key === selectedKey);
        const selectedEntry = previous.find((entry) => entry.key === selectedKey)
          ?? (pinnedSelectionEntry?.key === selectedKey ? pinnedSelectionEntry : null);
        if (nextIndex >= 0 && nextIndex !== selectedResultIndex) {
          useSearchStore.getState().setSelectedResultIndex(nextIndex);
        } else if (nextIndex < 0 && !selectedEntry && selectedResultIndex !== -1) {
          useSearchStore.getState().setSelectedResultIndex(-1);
        }
        if (serverNextIndex < 0) {
          if (selectedEntry && selectedEntry !== pinnedSelectionEntry) {
            setPinnedSelectionEntry(selectedEntry);
          }
        } else if (pinnedSelectionEntry?.key !== selectedKey && pinnedSelectionEntry !== null) {
          setPinnedSelectionEntry(null);
        }
        if (nextIndex >= 0) selectedEntryKeyRef.current = selectedKey;
      } else if (resultEntries.length > 0) {
        selectedEntryKeyRef.current = resultEntries[
          Math.min(selectedResultIndex, resultEntries.length - 1)
        ]?.key;
      }
      previousResultEntriesRef.current = resultEntries;
    } else {
      if (selectedResultIndex >= 0) {
        const selectedEntry = resultEntries[selectedResultIndex];
        selectedEntryKeyRef.current = selectedEntry?.key;
        if (pinnedSelectionEntry && pinnedSelectionEntry.key !== selectedEntry?.key) {
          setPinnedSelectionEntry(null);
        }
      }
    }
    previousSelectedIndexRef.current = selectedResultIndex;
  }, [
    filters,
    pinnedSelectionEntry,
    query,
    resultEntries,
    scope,
    selectedResultIndex,
    serverResultEntries,
  ]);

  useEffect(() => {
    useSearchStore.getState().setResultCount(resultEntries.length);
    return () => useSearchStore.getState().setResultCount(0);
  }, [resultEntries.length]);

  useEffect(() => {
    if (focusRequestId > 0) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [focusRequestId]);

  useEffect(() => {
    if (resultEntries.length === 0) return;
    if (selectedResultIndex >= resultEntries.length) {
      useSearchStore.getState().setSelectedResultIndex(resultEntries.length - 1);
    }
  }, [resultEntries.length, selectedResultIndex]);

  useEffect(() => {
    if (!tablet || rows.length === 0 || resultEntries.length === 0 || selectedResultIndex < 0) return;
    const entry = resultEntries[
      Math.min(selectedResultIndex, resultEntries.length - 1)
    ];
    const rowIndex = rows.findIndex((row) => row.key === entry.key);
    if (rowIndex >= 0) {
      listRef.current?.scrollToIndex({
        index: rowIndex,
        animated: true,
        viewPosition: 0.5,
      });
    }
  }, [resultEntries, rows, selectedResultIndex, tablet]);

  useEffect(() => {
    if (activationRequestId === 0 || resultEntries.length === 0 || selectedResultIndex < 0) return;
    const selectedKey = selectedEntryKeyRef.current;
    const entry = selectedKey
      ? resultEntries.find((candidate) => candidate.key === selectedKey)
      : undefined;
    if (!entry) return;
    openEntry(entry);
    // activationRequestId가 같은 값으로 돌아가지 않으므로 한 요청당 한 번만 실행된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activationRequestId]);

  const renderItem = useCallback(({ item }: ListRenderItemInfo<SearchRow>) => {
    if (item.kind === 'heading') {
      return (
        <Text style={styles.heading}>
          {item.title} · {item.count}
        </Text>
      );
    }
    const index = resultEntries.findIndex((entry) => entry.key === item.key);
    if (item.kind === 'session') {
      return (
        <View
          style={tablet && index === selectedResultIndex ? styles.selected : undefined}
        >
          <SessionCardById
            sessionId={item.session.agentSessionId}
            accessibilityLabelPrefix={translate('app-shell:searchScreen.sessionResults')}
            onPress={() => openEntry(item)}
          />
          {item.searchMatch && (
            <View style={styles.sessionResultDetails}>
              {item.searchMatch.excerpt ? (
                <Text style={styles.sessionResultExcerpt} numberOfLines={2}>
                  {item.searchMatch.excerpt}
                </Text>
              ) : null}
              {item.searchMatch.folderName ? (
                <Text style={styles.sessionResultFolder} numberOfLines={1}>
                  {translate('app-shell:searchScreen.folder')} {item.searchMatch.folderName}
                </Text>
              ) : null}
            </View>
          )}
        </View>
      );
    }
    if (item.kind === 'projection') {
      return (
        <View style={tablet && index === selectedResultIndex ? styles.selected : undefined}>
          <AppGlassPressable
            testID="search-session-projection-result"
            accessibilityLabel={translate('app-shell:searchScreen.sessionResultValue1', { value1: item.match.title ?? translate('app-sessions:search.untitled') })}
            onPress={() => openEntry(item)}
          >
            <View style={styles.navigationRow}>
              <Text style={styles.navigationKind}>{translate('folders:common.session')}</Text>
              <Text style={styles.navigationTitle} numberOfLines={1}>{item.match.title ?? translate('app-sessions:search.untitled')}</Text>
            </View>
            {item.match.excerpt ? (
              <View style={[styles.sessionResultDetails, styles.projectionResultDetails]}>
                <Text style={styles.sessionResultExcerpt} numberOfLines={2}>
                  {item.match.excerpt}
                </Text>
              </View>
            ) : null}
          </AppGlassPressable>
        </View>
      );
    }
    if (item.kind === 'navigation') {
      return (
        <AppGlassPressable
          testID="search-navigation-result"
          accessibilityLabel={translate('app-shell:searchScreen.folderResultValue1', { value1: item.result.title })}
          contentStyle={styles.navigationRow}
          onPress={() => openEntry(item)}
        >
          <Text style={styles.navigationKind}>
            {translate('ui:folder.label')}
          </Text>
          <Text style={styles.navigationTitle}>{item.result.title}</Text>
        </AppGlassPressable>
      );
    }
    const session = sessions[item.result.sessionId];
    return (
      <SearchResultMessageRow
        sessionTitle={getSessionDisplayName(session, item.result.sessionId)}
        eventType={item.result.eventType}
        matchSource={item.result.matchSource}
        preview={item.result.preview}
        query={query}
        selected={tablet && index === selectedResultIndex}
        onPress={() => openEntry(item)}
      />
    );
  }, [
    openEntry,
    openResult,
    query,
    resultEntries,
    selectedResultIndex,
    sessions,
    styles.heading,
    styles.navigationKind,
    styles.navigationRow,
    styles.navigationTitle,
    styles.projectionResultDetails,
    styles.selected,
    styles.sessionResultDetails,
    styles.sessionResultExcerpt,
    styles.sessionResultFolder,
    styles.searchPartialStatus,
    tablet,
    translate,
  ]);

  const hasFilter = !filtersEqualDefault(filters);
  const pageStatus = rows.length > 0 && expansionPending ? (
    <Text accessibilityLiveRegion="polite" style={styles.searchPartialStatus}>
      {translate('app-shell:searchScreen.searchingByMeaning')}
    </Text>
  ) : rows.length > 0 && loading ? (
    <ActivityIndicator color={t.colors.accent} style={styles.loading} />
  ) : rows.length > 0 && hasMore ? (
    <GlassButton
      accessibilityLabel={translate('app-shell:searchScreen.loadMoreSearchResults')}
      onPress={loadMore}
      style={styles.more}
    >
      <Text style={styles.moreText}>{translate('app-shell:searchScreen.moreResults')}</Text>
    </GlassButton>
  ) : null;

  return (
    <View style={styles.container}>
      <FlatList
        ref={listRef}
        testID="session-search-results"
        data={rows}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        {...SESSION_FEED_VIRTUALIZATION}
        onEndReached={hasMore ? loadMore : undefined}
        onEndReachedThreshold={0.6}
        onScrollToIndexFailed={(info) => {
          listRef.current?.scrollToOffset({
            offset: Math.max(0, info.averageItemLength * info.index),
            animated: true,
          });
        }}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <View style={styles.header}>
            {showInput ? (
              <SessionSearchField
                ref={inputRef}
                value={query}
                autoFocus={autoFocus}
                filterActive={hasFilter}
                placeholder={tablet ? translate('sessions:sessionSearch') : undefined}
                onChangeText={useSearchStore.getState().setQuery}
                onSubmitEditing={() =>
                  useSearchStore.getState().rememberQuery(query)
                }
                onFilterPress={() => setFilterVisible(true)}
              />
            ) : (
              <View style={styles.tabletSearchActions}>
                <Text style={styles.tabletSearchLabel}>
                  {query.trim() ? translate('app-shell:searchScreen.resultsForValue1', { value1: query.trim() }) : translate('sessions:sessionSearch')}
                </Text>
                <GlassButton
                  accessibilityLabel={hasFilter ? translate('app-shell:searchScreen.searchFiltersApplied') : translate('app-shell:searchScreen.searchFilters')}
                  onPress={() => setFilterVisible(true)}
                  style={[styles.filterAction, hasFilter && styles.filterActionActive]}
                >
                  <Ionicons
                    name="options-outline"
                    color={hasFilter ? t.colors.accent : t.colors.textMuted}
                    size={t.iconSize.standard}
                  />
                </GlassButton>
              </View>
            )}
            <SearchScopeSegment
              value={scope}
              onChange={useSearchStore.getState().setScope}
            />
            <SearchContentScopeToggles
              includeTurnSummaries={filters.includeTurnSummaries}
              includeHighlight={filters.includeHighlight}
              includeStory={filters.includeStory}
              onChange={useSearchStore.getState().setFilters}
            />
            {toolIndexRetentionDays !== null ? (
              <Text testID="search-retention-notice" style={styles.retentionNotice}>
                {translate('app-sessions:search.retentionNotice', { days: toolIndexRetentionDays })}
              </Text>
            ) : null}
            <SearchFilterChips
              filters={filters}
              folders={folders}
              onChange={useSearchStore.getState().setFilters}
            />
            {expansionFailed ? (
              <Text accessibilityRole="alert" style={styles.searchPartialStatus}>
                {translate('admin:search.expansionError')}
              </Text>
            ) : searchStatus?.search?.status === 'partial' ? (
              <Text accessibilityRole="alert" style={styles.searchPartialStatus}>
                {searchStatus.search.stage === 'lexical'
                  ? translate('admin:search.lexicalTimeout')
                  : translate('admin:search.timeout')}
              </Text>
            ) : searchStatus?.queryExpansion.status === 'partial' ? (
              <Text accessibilityRole="alert" style={styles.searchPartialStatus}>
                {translate('app-shell:searchScreen.semanticSearchIsUnavailableShowingAvailableResults')}
              </Text>
            ) : null}
            {error && !loading && rows.length > 0 ? (
              <Text accessibilityRole="alert" style={styles.searchPartialStatus}>
                {translate('app-shell:searchScreen.couldntLoadSomeSearchSources')} {error}
              </Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          query.trim() ? (
            loading ? (
              <ActivityIndicator
                testID="search-loading"
                color={t.colors.accent}
                style={styles.loading}
              />
            ) : expansionPending ? (
              <Text accessibilityLiveRegion="polite" style={styles.searchPartialStatus}>
                {translate('app-shell:searchScreen.searchingByMeaning')}
              </Text>
            ) : (
              <SearchEmpty
                icon={error ? 'alert-circle-outline' : 'search-outline'}
                title={error
                  ? translate('app-shell:searchScreen.searchFailed')
                  : searchIncomplete
                    ? translate('app-shell:searchScreen.couldntFinishTheSearch')
                    : translate('admin:search.empty')}
                detail={error ?? (searchIncomplete
                  ? translate('app-shell:searchScreen.someSearchesDidntFinishSearchAgain')
                  : translate('app-shell:searchScreen.tryDifferentSearchTermsOrFilters'))}
                onLoadMore={!error && hasMore ? loadMore : undefined}
                styles={styles}
                t={t}
              />
            )
          ) : (
            <SearchRecents
              recentQueries={recentQueries}
              recentSessionIds={recentSessionIds}
              folders={folders}
              styles={styles}
              onQuery={(value) => {
                useSearchStore.getState().setQuery(value);
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              onFolder={(folderId) => {
                useSearchStore.getState().setFilters({ folderId });
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              onOpenSession={openResult}
            />
          )
        }
        ListFooterComponent={reserveHomeComposerSpace ? (
          <>
            {pageStatus}
            <HomeComposerSpacer enabled precedingGap={0} testID="search-home-composer-spacer" />
          </>
        ) : pageStatus}
      />
      <SearchFilterModal
        visible={filterVisible}
        tablet={tablet}
        filters={filters}
        folders={folders}
        nodeIds={nodeIds}
        backends={backends}
        onChange={useSearchStore.getState().setFilters}
        onClose={() => setFilterVisible(false)}
      />
    </View>
  );
}

function searchResultTarget(entry: ResultEntry) {
  if (entry.kind === 'session') {
    return { kind: 'session' as const, id: entry.session.agentSessionId };
  }
  if (entry.kind === 'projection') {
    return { kind: 'session' as const, id: entry.match.sessionId };
  }
  if (entry.kind === 'message') {
    return { kind: 'session' as const, id: entry.result.sessionId };
  }
  return { kind: 'folder' as const, id: entry.result.folderId };
}

function filtersEqualDefault(filters: ReturnType<typeof useSearchStore.getState>['filters']) {
  return (
    filters.folderId === null &&
    filters.nodeId === null &&
    filters.statuses.length === 0 &&
    filters.backends.length === 0 &&
    filters.period === 'all' &&
    filters.eventCategories.length === 2 &&
    filters.eventCategories.includes('messages') &&
    filters.eventCategories.includes('responses') &&
    !filters.includeTurnSummaries &&
    !filters.includeHighlight &&
    !filters.includeStory
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort();
}
