import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
} from '../api/client';
import { GlassButton } from '../components/GlassSurface';
import { HomeComposerSpacer } from '../components/planner/HomeComposerSpacer';
import { SearchFilterChips } from '../components/search/SearchFilterChips';
import { SearchFilterModal } from '../components/search/SearchFilterModal';
import { SearchRecordDialog, sessionEventText } from '../components/search/SearchRecordDialog';
import {
  SessionSearchRowSkeleton,
  SessionSearchRowView,
} from '../components/search/SessionSearchRow';
import { SearchScopeSegment } from '../components/search/SearchScopeSegment';
import { SessionSearchField } from '../components/search/SessionSearchField';
import { useSearchIndexRetention } from '../components/search/useSearchIndexRetention';
import { useSessionSearch } from '../hooks/useSessionSearch';
import { SESSION_FEED_VIRTUALIZATION } from '../lib/session-feed-virtualization';
import { captureAuthScope, isAuthScopeCurrent, useAuthScopeGeneration } from '../lib/auth-scope';
import { useSearchStore } from '../store/searchStore';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { useUIStore } from '../store/uiStore';
import { useTokens } from '../theme';
import { makeSearchScreenStyles } from './SearchScreen.styles';
import { SearchEmpty, SearchRecents } from './SearchScreenSupport';
import { recordUiUsageEvent } from '../lib/ui-usage-events';
import { resolveSearchChatFocus } from '../../../packages/search-contract/src/search_focus';
import { countActiveSearchFilters } from '../../../packages/search-contract/src/search_model';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../packages/search-contract/src/session_search_rows';

let nextStoryOpenRequestId = 0;

export function SearchScreen({
  tablet = false,
  showInput = true,
  autoFocus = true,
  reserveHomeComposerSpace = false,
  onOpenSession,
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
  const scope = useSearchStore((state) => state.scope);
  const thinkingIncluded = filters.eventCategories.includes('thinking');
  const toolIndexRetentionDays = useSearchIndexRetention(
    thinkingIncluded ? serverUrl : null,
    authScope,
  );
  const recentQueries = useSearchStore((state) => state.recentQueries);
  const recentSessionIds = useSearchStore((state) => state.recentSessionIds);
  const focusRequestId = useSearchStore((state) => state.focusRequestId);
  const activationRequestId = useSearchStore(
    (state) => state.activationRequestId,
  );
  const selectedResultIndex = useSearchStore(
    (state) => state.selectedResultIndex,
  );
  const selectedRowSessionId = useSearchStore(
    (state) => state.selectedRowSessionId,
  );
  const expandedRowSessionIds = useSearchStore(
    (state) => state.expandedRowSessionIds,
  );
  const folders = useSessionStore((state) => state.catalog.folders);
  const sessions = useSessionStore((state) => state.sessions);
  const mergeSessions = useSessionStore((state) => state.mergeSessions);
  const activeSection = useUIStore((state) => state.activeSection);
  const attemptedRecentHydrationsRef = useRef({
    generation: scopeGeneration,
    ids: new Set<string>(),
  });
  if (attemptedRecentHydrationsRef.current.generation !== scopeGeneration) {
    attemptedRecentHydrationsRef.current = { generation: scopeGeneration, ids: new Set() };
  }
  const inputRef = useRef<TextInput>(null);
  const listRef = useRef<FlatList<SessionSearchRow>>(null);
  const [filterVisible, setFilterVisible] = useState(false);
  const [record, setRecord] = useState<{
    sessionId: string;
    eventId: number;
    text: string;
    visible: boolean;
  } | null>(null);
  const {
    rows,
    searchStatus,
    titlePendingSessionIds,
    loading,
    expansionPending,
    expansionFailed,
    error,
    hasMore,
    loadMore,
    retry,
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
  const titlePending = useMemo(
    () => new Set(titlePendingSessionIds),
    [titlePendingSessionIds],
  );
  const activeFilterCount = countActiveSearchFilters(filters, scope);
  const hasFilter = activeFilterCount > 0;
  const searchIncomplete = searchStatus?.search?.status === 'partial'
    || searchStatus?.queryExpansion.status === 'partial'
    || expansionFailed;
  const retentionNotice = toolIndexRetentionDays !== null
    ? translate('app-sessions:search.retentionNotice', { days: toolIndexRetentionDays })
    : null;
  const currentFolder = activeSection.kind === 'project'
    ? folders.find((folder) => folder.id === activeSection.folderId)
    : undefined;

  const selectRow = useCallback((sessionId: string | null) => {
    useSearchStore.getState().selectRowSession(sessionId);
  }, []);

  const openMatch = useCallback((
    sessionId: string,
    match: SessionSearchMatch | null,
  ) => {
    const store = useSearchStore.getState();
    store.rememberQuery(store.query);
    store.rememberSession(sessionId);
    store.selectRowSession(sessionId);
    const rank = rows.findIndex((row) => row.session_id === sessionId);
    if (searchFlowId && rank >= 0) {
      recordUiUsageEvent({
        type: 'search_result_open',
        target: { kind: 'session', id: sessionId },
        from: { kind: 'view', id: 'search' },
        entry: 'search',
        flowId: searchFlowId,
        attrs: { rank, resultKind: 'session' },
      });
    }
    if (!match) {
      store.clearArrival();
      onOpenSession(sessionId);
      return;
    }
    if (match.source === 'highlight' || match.source === 'story') {
      nextStoryOpenRequestId += 1;
      store.clearArrival();
      onOpenSession(sessionId, undefined, nextStoryOpenRequestId);
      return;
    }
    if (match.event_type === null) {
      store.clearArrival();
      onOpenSession(sessionId, match.event_id ?? undefined);
      return;
    }
    const focus = resolveSearchChatFocus(match.event_id, match.event_type);
    store.setArrival({
      sessionId,
      eventId: focus.eventId,
      eventType: match.event_type,
      query: store.query,
    });
    onOpenSession(sessionId, focus.eventId ?? undefined);
  }, [onOpenSession, rows, searchFlowId]);

  const openSource = useCallback(async (
    sessionId: string,
    eventId: number,
    match: SessionSearchMatch,
  ) => {
    if (!api || match.event_id === null) return;
    setRecord({
      sessionId,
      eventId,
      text: translate('app-chat:searchArrival.loading'),
      visible: true,
    });
    try {
      const event = await api.getSessionEvent(sessionId, eventId);
      if (!isAuthScopeCurrent(authScope)) return;
      setRecord({
        sessionId,
        eventId,
        text: sessionEventText(event),
        visible: true,
      });
    } catch {
      if (!isAuthScopeCurrent(authScope)) return;
      setRecord({
        sessionId,
        eventId,
        text: translate('app-chat:searchArrival.loadFailed'),
        visible: true,
      });
    }
  }, [api, authScope, translate]);

  useEffect(() => {
    if (focusRequestId > 0) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [focusRequestId]);

  useEffect(() => {
    useSearchStore.getState().setResultCount(rows.length);
    return () => useSearchStore.getState().setResultCount(0);
  }, [rows.length]);

  useEffect(() => {
    if (rows.length === 0) {
      if (selectedRowSessionId !== null) selectRow(null);
      return;
    }
    const selectedIndex = selectedRowSessionId === null
      ? -1
      : rows.findIndex((row) => row.session_id === selectedRowSessionId);
    if (selectedIndex >= 0) {
      if (selectedIndex !== selectedResultIndex) {
        useSearchStore.getState().setSelectedResultIndex(selectedIndex);
      }
      return;
    }
    const nextIndex = Math.min(Math.max(selectedResultIndex, 0), rows.length - 1);
    const nextRow = rows[nextIndex];
    if (nextRow && nextRow.session_id !== selectedRowSessionId) {
      selectRow(nextRow.session_id);
    }
  }, [rows, selectedResultIndex, selectedRowSessionId, selectRow]);

  useEffect(() => {
    if (!tablet || rows.length === 0 || selectedResultIndex < 0) return;
    const rowIndex = Math.min(selectedResultIndex, rows.length - 1);
    listRef.current?.scrollToIndex({
      index: rowIndex,
      animated: true,
      viewPosition: 0.5,
    });
  }, [rows, selectedResultIndex, tablet]);

  useEffect(() => {
    if (activationRequestId === 0 || rows.length === 0) return;
    const store = useSearchStore.getState();
    const byId = store.selectedRowSessionId === null
      ? undefined
      : rows.find((row) => row.session_id === store.selectedRowSessionId);
    const row = byId ?? rows[Math.min(Math.max(store.selectedResultIndex, 0), rows.length - 1)];
    if (row) openMatch(row.session_id, row.matches[0] ?? null);
    // activationRequestId가 같은 값으로 돌아가지 않으므로 한 요청당 한 번만 실행된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activationRequestId]);

  const searchKey = `${query}\u0000${scope}\u0000${JSON.stringify(filters)}`;
  const previousSearchKeyRef = useRef(searchKey);
  useEffect(() => {
    if (previousSearchKeyRef.current === searchKey) return;
    previousSearchKeyRef.current = searchKey;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [searchKey]);

  const renderItem = useCallback(({ item, index }: ListRenderItemInfo<SessionSearchRow>) => {
    const knownSession = sessions[item.session_id];
    const folderName = knownSession?.folderId
      ? folders.find((folder) => folder.id === knownSession.folderId)?.name
      : null;
    return (
      <SessionSearchRowView
        row={item}
        session={knownSession}
        folderName={folderName}
        showFolder={filters.folderId === null}
        scope={scope}
        query={query}
        selected={item.session_id === selectedRowSessionId
          || (selectedRowSessionId === null
            && tablet
            && index === selectedResultIndex)}
        expanded={expandedRowSessionIds.includes(item.session_id)}
        titlePending={titlePending.has(item.session_id)}
        onOpen={(match) => openMatch(item.session_id, match)}
        onToggleExpanded={() => {
          useSearchStore.getState().toggleRowSessionExpanded(item.session_id);
        }}
        onOpenSource={(match) => {
          if (match.event_id !== null) {
            void openSource(item.session_id, match.event_id, match);
          }
        }}
      />
    );
  }, [
    expandedRowSessionIds,
    filters.folderId,
    folders,
    openMatch,
    openSource,
    query,
    scope,
    selectedResultIndex,
    selectedRowSessionId,
    sessions,
    tablet,
    titlePending,
  ]);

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

  const emptyNotice = retentionNotice !== null ? (
    <Text testID="search-retention-notice" style={styles.retentionNotice}>
      {retentionNotice}
    </Text>
  ) : null;

  return (
    <View style={styles.container}>
      <FlatList
        ref={listRef}
        testID="session-search-results"
        data={rows}
        keyExtractor={(item) => item.session_id}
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
                filterCount={activeFilterCount}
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
                  accessibilityLabel={hasFilter
                    ? translate('app-sessions:search.filterCount', { count: activeFilterCount })
                    : translate('app-shell:searchScreen.searchFilters')}
                  onPress={() => setFilterVisible(true)}
                  style={[styles.filterAction, hasFilter && styles.filterActionActive]}
                >
                  <Ionicons
                    name="options-outline"
                    color={hasFilter ? t.colors.accent : t.colors.textMuted}
                    size={t.iconSize.standard}
                  />
                  {hasFilter ? (
                    <Text style={styles.filterCount}>{activeFilterCount}</Text>
                  ) : null}
                </GlassButton>
              </View>
            )}
            <SearchScopeSegment
              value={scope}
              onChange={useSearchStore.getState().setScope}
            />
            <SearchFilterChips
              filters={filters}
              folders={folders}
              scope={scope}
              onChange={useSearchStore.getState().setFilters}
            />
            {retentionNotice !== null && thinkingIncluded ? (
              <Text testID="search-retention-chip-notice" style={styles.retentionNotice}>
                {retentionNotice}
              </Text>
            ) : null}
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
            loading && rows.length === 0 ? (
              <SessionSearchRowSkeleton />
            ) : expansionPending ? (
              <Text accessibilityLiveRegion="polite" style={styles.searchPartialStatus}>
                {translate('app-shell:searchScreen.searchingByMeaning')}
              </Text>
            ) : (
              <View>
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
                  onRetry={error ? retry : undefined}
                  onLoadMore={!error && hasMore ? loadMore : undefined}
                  styles={styles}
                  t={t}
                />
                {emptyNotice}
              </View>
            )
          ) : (
            <SearchRecents
              recentQueries={recentQueries}
              recentSessionIds={recentSessionIds}
              sessions={sessions}
              folders={folders}
              currentFolder={currentFolder}
              folderId={filters.folderId}
              styles={styles}
              t={t}
              onQuery={(value) => {
                useSearchStore.getState().setQuery(value);
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              onRemoveQuery={useSearchStore.getState().removeRecentQuery}
              onFolder={(folderId) => {
                useSearchStore.getState().setFilters({ folderId });
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              onOpenSession={(sessionId) => openMatch(sessionId, null)}
            />
          )
        }
        ListFooterComponent={reserveHomeComposerSpace ? (
          <>
            {pageStatus}
            {emptyNotice}
            <HomeComposerSpacer enabled precedingGap={0} testID="search-home-composer-spacer" />
          </>
        ) : (
          <>
            {pageStatus}
            {emptyNotice}
          </>
        )}
      />
      <SearchFilterModal
        visible={filterVisible}
        tablet={tablet}
        filters={filters}
        scope={scope}
        folders={folders}
        nodeIds={nodeIds}
        backends={backends}
        retentionNotice={retentionNotice}
        onChange={useSearchStore.getState().setFilters}
        onClose={() => setFilterVisible(false)}
      />
      <SearchRecordDialog
        visible={record?.visible === true}
        text={record?.text ?? ''}
        query={query}
        onClose={() => setRecord((value) => value ? { ...value, visible: false } : value)}
      />
    </View>
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort();
}
