import { parseCardSearchQuery } from '../../../packages/search-contract/src/search_model';
import { NavigationContext } from '@react-navigation/native';
import { useCardSearch } from '../hooks/useCardSearch';
import { CardSearchRow } from '../components/search/CardSearchRow';
import { ALL_CARD_ROW_LIMIT, buildSearchListItems, searchListItemKey, type SearchListItem } from '../components/search/searchListItems';
import { useTranslation } from 'react-i18next';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { createApiClient } from '../api/client';
import { GlassButton, GlassSurfaceBoundary } from '../components/GlassSurface';
import { HomeComposerSpacer } from '../components/planner/HomeComposerSpacer';
import { countMobileSearchFilters, SearchFilterChips } from '../components/search/SearchFilterChips';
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
import { useSearchStore, type SearchSelectionTarget } from '../store/searchStore';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { useUIStore } from '../store/uiStore';
import { useTokens } from '../theme';
import { makeSearchScreenStyles } from './SearchScreen.styles';
import { MAX_RECENT_SESSIONS, SearchEmpty, SearchRecents } from './SearchScreenSupport';
import { openSearchMatch } from '../lib/searchOpen';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../packages/search-contract/src/session_search_rows';

export function SearchScreen({
  tablet = false,
  autoFocus = true,
  reserveHomeComposerSpace = false,
  onOpenSession,
}: {
  tablet?: boolean;
  autoFocus?: boolean;
  reserveHomeComposerSpace?: boolean;
  onOpenSession(
    sessionId: string,
    eventId?: number,
    storyOpenRequestId?: number,
  ): void;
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
  const showRetention = scope !== 'cards' && scope !== 'sessions' &&
    (thinkingIncluded || filters.eventCategories.includes('tools'));
  const toolIndexRetentionDays = useSearchIndexRetention(
    showRetention ? serverUrl : null,
    authScope,
  );
  const recentQueries = useSearchStore((state) => state.recentQueries);
  const recentSessionIds = useSearchStore((state) => state.recentSessionIds);
  const focusRequestId = useSearchStore((state) => state.focusRequestId);
  const activationRequestId = useSearchStore(
    (state) => state.activationRequestId,
  );
  const selectedTarget = useSearchStore((state) => state.selectedTarget);
  const selectedRowSessionId = selectedTarget?.kind === 'session' ? selectedTarget.id : null;
  const scrollSelectionRequestId = useSearchStore(
    (state) => state.scrollSelectionRequestId,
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
  const listRef = useRef<FlatList<SearchListItem>>(null);
  const recordRequestRef = useRef(0);
  const handledActivation = useRef(activationRequestId);
  const lastScrollRequestIdRef = useRef(0);
  const [filterVisible, setFilterVisible] = useState(false);
  const [recentCardTitles, setRecentCardTitles] = useState<Record<string, string | null | undefined>>({});
  const [recentTitlePendingIds, setRecentTitlePendingIds] = useState<string[]>([]);
  const [record, setRecord] = useState<{
    sessionId: string;
    eventId: number;
    text: string;
    visible: boolean;
  } | null>(null);
  const {
    rows,
    sessionResults,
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
  const cards = useCardSearch(api);
  const { cancelJump } = cards;
  const navigation = useContext(NavigationContext);
  const openCard = useCallback((id: string) => {
    if (tablet) useUIStore.getState().openCardOverlay(id);
    else navigation?.navigate('CardDetail', { cardId: id });
  }, [navigation, tablet]);
  const listItems = useMemo(() => buildSearchListItems(
    scope,
    scope === 'all' ? cards.hits.slice(0, ALL_CARD_ROW_LIMIT) : cards.hits,
    cards.truncated || cards.hits.length > ALL_CARD_ROW_LIMIT,
    rows,
  ), [cards.hits, cards.truncated, rows, scope]);

  useEffect(() => {
    setRecentCardTitles({});
    setRecentTitlePendingIds([]);
  }, [scopeGeneration]);

  useEffect(() => {
    if (!api || query.trim()) return;
    const missingIds = recentSessionIds.slice(0, MAX_RECENT_SESSIONS).filter((sessionId) =>
      !attemptedRecentHydrationsRef.current.ids.has(sessionId),
    );
    if (missingIds.length === 0) return;
    for (const sessionId of missingIds) {
      attemptedRecentHydrationsRef.current.ids.add(sessionId);
    }
    setRecentTitlePendingIds((previous) => [
      ...new Set([...previous, ...missingIds.filter(id => !sessions[id]?.displayName)]),
    ]);
    const clearPending = () => setRecentTitlePendingIds((previous) =>
      previous.filter((sessionId) => !missingIds.includes(sessionId)),
    );
    void api.getSessionsByIds(missingIds)
      .then((rows) => {
        if (!isAuthScopeCurrent(authScope)) return;
        setRecentCardTitles(previous => ({
          ...previous,
          ...Object.fromEntries(rows.map(row => [row.agentSessionId, row.cardTitle])),
        }));
        mergeSessions(rows);
      })
      .catch((error) => {
        if (isAuthScopeCurrent(authScope)) {
          console.warn('[SearchScreen] recent session hydration failed:', error);
        }
      })
      .finally(() => {
        if (isAuthScopeCurrent(authScope)) clearPending();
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
  const activeFilterCount = countMobileSearchFilters(filters, scope);
  const hasFilter = activeFilterCount > 0;
  const searchIncomplete = searchStatus?.search?.status === 'partial'
    || searchStatus?.queryExpansion.status === 'partial'
    || expansionFailed;
  const retentionNotice = showRetention && toolIndexRetentionDays !== null
    ? translate(thinkingIncluded
      ? 'app-sessions:search.retentionNotice'
      : 'admin:search.toolRetentionNoticeTools', { days: toolIndexRetentionDays })
    : null;
  const currentFolder = activeSection.kind === 'project'
    ? folders.find((folder) => folder.id === activeSection.folderId)
    : undefined;

  const openMatch = useCallback((
    sessionId: string,
    match: SessionSearchMatch | null,
    options?: { startExploration?: boolean },
  ) => {
    cancelJump();
    openSearchMatch({
      sessionId,
      match,
      rows,
      query: useSearchStore.getState().query,
      flowId: searchFlowId,
      startExploration: !tablet && options?.startExploration !== false,
    }, onOpenSession);
  }, [cancelJump, onOpenSession, rows, searchFlowId, tablet]);

  useEffect(() => {
    useSearchStore.getState().reconcileSearchExploration(rows);
  }, [rows]);

  const openSource = useCallback(async (
    sessionId: string,
    eventId: number,
    match: SessionSearchMatch,
  ) => {
    if (!api || match.event_id === null) return;
    const requestId = ++recordRequestRef.current;
    setRecord({
      sessionId,
      eventId,
      text: translate('app-chat:searchArrival.loading'),
      visible: true,
    });
    try {
      const event = await api.getSessionEvent(sessionId, eventId);
      if (!isAuthScopeCurrent(authScope) || requestId !== recordRequestRef.current) return;
      setRecord({
        sessionId,
        eventId,
        text: sessionEventText(event),
        visible: true,
      });
    } catch {
      if (!isAuthScopeCurrent(authScope) || requestId !== recordRequestRef.current) return;
      setRecord({
        sessionId,
        eventId,
        text: translate('app-chat:searchArrival.loadFailed'),
        visible: true,
      });
    }
  }, [api, authScope, translate]);

  const closeRecord = useCallback(() => {
    recordRequestRef.current += 1;
    setRecord((value) => value ? { ...value, visible: false } : value);
  }, []);

  useEffect(() => {
    if (focusRequestId > 0) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [focusRequestId]);

  useEffect(() => {
    if (!tablet) return;
    const targets = listItems.flatMap<SearchSelectionTarget>((item) => {
      if (item.kind === 'session') return [{ kind: 'session', id: item.row.session_id }];
      if (item.kind === 'card') return [{ kind: 'card', id: item.hit.id }];
      return [];
    });
    const store = useSearchStore.getState();
    store.setResultTargets(targets);
    const current = useSearchStore.getState();
    if (!current.selectedTarget && targets[0]
        && !(cards.loading && parseCardSearchQuery(current.query)?.isExplicitHashNumber)) {
      store.selectTarget(targets[0]);
    }
  }, [cards.loading, listItems, tablet]);

  useEffect(() => {
    if (
      !tablet
      || scrollSelectionRequestId === 0
      || scrollSelectionRequestId === lastScrollRequestIdRef.current
    ) {
      return;
    }
    lastScrollRequestIdRef.current = scrollSelectionRequestId;
    const rowIndex = listItems.findIndex(
      (item) => (item.kind === 'session' && selectedTarget?.kind === 'session' && item.row.session_id === selectedTarget.id)
        || (item.kind === 'card' && selectedTarget?.kind === 'card' && item.hit.id === selectedTarget.id),
    );
    if (rowIndex < 0) return;
    listRef.current?.scrollToIndex({
      index: rowIndex,
      animated: true,
      viewPosition: 0.5,
    });
  }, [listItems, scrollSelectionRequestId, selectedTarget, tablet]);

  useEffect(() => {
    if (activationRequestId === handledActivation.current) return;
    handledActivation.current = activationRequestId;
    const store = useSearchStore.getState();
    if (!store.selectedTarget && cards.jump((hit) => openCard(hit.id))) return;
    const target = store.selectedTarget ?? store.resultTargets[0];
    if (target?.kind === 'card') {
      openCard(target.id);
      return;
    }
    const row = rows.find((entry) => entry.session_id === target?.id) ?? rows[0];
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

  const renderItem = useCallback(({ item }: { item: SessionSearchRow }) => {
    const knownSession = scope === 'sessions'
      ? sessionResults.find(session => session.agentSessionId === item.session_id) ?? sessions[item.session_id]
      : sessions[item.session_id];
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
        selected={tablet && item.session_id === selectedRowSessionId}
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
    selectedRowSessionId,
    sessionResults,
    sessions,
    titlePending,
    tablet,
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
    <GlassSurfaceBoundary>
    <View style={styles.container}>
      <FlatList
        ref={listRef}
        testID="session-search-results"
        data={listItems}
        keyExtractor={searchListItemKey}
        renderItem={({ item }: ListRenderItemInfo<SearchListItem>) => {
          if (item.kind === 'session') return renderItem({ item: item.row });
          if (item.kind === 'card') return <CardSearchRow hit={item.hit} query={query} showFolder={filters.folderId === null}
            selected={tablet && selectedTarget?.kind === 'card' && selectedTarget.id === item.hit.id}
            onPress={() => { cards.cancelJump(); openCard(item.hit.id); }} />;
          if (item.kind === 'section') return <Text accessibilityRole="header" style={styles.searchPartialStatus}>
            {translate(`app-sessions:search.section${item.section}`)}
          </Text>;
          return <Text accessibilityRole="button" style={styles.searchPartialStatus}
            onPress={() => useSearchStore.getState().setScope('cards')}>
            {translate('app-sessions:search.showAllCardMatches')}
          </Text>;
        }}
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
            <SessionSearchField
              ref={inputRef}
              value={query}
              autoFocus={autoFocus}
              filterActive={hasFilter}
              filterCount={activeFilterCount}
              placeholder={scope === 'cards' ? translate('app-sessions:search.placeholderCards') : scope === 'all' ? translate('app-sessions:search.placeholderAll') : undefined}
              onChangeText={useSearchStore.getState().setQuery}
              onSubmitEditing={() => {
                useSearchStore.getState().rememberQuery(query);
                if (tablet) {
                  if ((scope === 'all' || scope === 'cards') && parseCardSearchQuery(query)?.isExplicitHashNumber) {
                    useSearchStore.getState().requestActivateSelection();
                  }
                } else if (!cards.jump((hit) => openCard(hit.id))) {
                  const intent = parseCardSearchQuery(query);
                  const first = cards.hits[0];
                  if (intent?.isExplicitHashNumber && first?.exactNumberPin === true
                      && first.number === intent.exactNumber) openCard(first.id);
                }
              }}
              onFilterPress={() => setFilterVisible(true)}
            />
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
            {retentionNotice !== null ? (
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
            {cards.error && scope !== 'cards' && <Text accessibilityRole="button" style={styles.searchPartialStatus} onPress={cards.retry}>
              {translate('app-sessions:search.cardSearchFailed')} {translate('admin:search.retrySearch')}
            </Text>}
            {cards.loading && scope === 'all' && rows.length > 0 && <SessionSearchRowSkeleton scope="cards" rows={1} />}
            {(error || (searchIncomplete && rows.length === 0)) && !loading && listItems.length > 0 ? (
              <Text accessibilityRole="button" onPress={retry} style={styles.searchPartialStatus}>
                {translate('app-shell:searchScreen.someSearchesDidntFinishSearchAgain')}
              </Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          query.trim() ? (
            (loading || (cards.loading && !error && !searchIncomplete && !expansionPending)) ? (
              <>
                <SessionSearchRowSkeleton scope={scope} />
                {emptyNotice}
              </>
            ) : expansionPending ? (
              <Text accessibilityLiveRegion="polite" style={styles.searchPartialStatus}>
                {translate('app-shell:searchScreen.searchingByMeaning')}
              </Text>
            ) : (
              <View>
                <SearchEmpty
                  icon={error || cards.error ? 'alert-circle-outline' : 'search-outline'}
                  title={scope === 'cards' && cards.error ? translate('app-sessions:search.cardSearchFailed') : error
                    ? translate('app-shell:searchScreen.searchFailed')
                    : searchIncomplete
                      ? translate('app-shell:searchScreen.couldntFinishTheSearch')
                      : translate('admin:search.empty')}
                  detail={error
                    ? translate('admin:search.retrySearch')
                    : searchIncomplete
                      ? translate('app-shell:searchScreen.someSearchesDidntFinishSearchAgain')
                      : scope === 'cards' ? translate('app-sessions:search.cardBodyHint') : translate('app-shell:searchScreen.tryDifferentSearchTermsOrFilters')}
                  onRetry={scope === 'cards' && cards.error ? cards.retry : error || searchIncomplete ? retry : undefined}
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
              cardTitles={recentCardTitles}
              folders={folders}
              currentFolder={currentFolder}
              folderId={filters.folderId}
              titlePendingSessionIds={recentTitlePendingIds}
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
              onOpenSession={(sessionId) =>
                openMatch(sessionId, null, { startExploration: false })}
            />
          )
        }
        ListFooterComponent={reserveHomeComposerSpace ? (
          <>
            {pageStatus}
            {rows.length > 0 ? emptyNotice : null}
            <HomeComposerSpacer enabled precedingGap={0} testID="search-home-composer-spacer" />
          </>
        ) : (
          <>
            {pageStatus}
            {rows.length > 0 ? emptyNotice : null}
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
        onClose={closeRecord}
      />
    </View>
    </GlassSurfaceBoundary>
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort();
}
