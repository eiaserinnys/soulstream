import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { createApiClient } from '../../api/client';
import type { SessionSearchState } from '../../hooks/useSessionSearch';
import { captureAuthScope, isAuthScopeCurrent, useAuthScopeGeneration } from '../../lib/auth-scope';
import { restoreSearchDeskFocus } from '../../lib/searchDeskFocus';
import { SESSION_FEED_VIRTUALIZATION } from '../../lib/session-feed-virtualization';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useUIStore } from '../../store/uiStore';
import { useTokens, type DesignTokens } from '../../theme';
import { makeSearchScreenStyles } from '../../screens/SearchScreen.styles';
import { MAX_RECENT_SESSIONS, SearchEmpty, SearchRecents } from '../../screens/SearchScreenSupport';
import type { AppModalPopoverAnchor } from '../AppModalSurface';
import { GlassButton } from '../GlassSurface';
import { PanelHeaderButton, TabletPaneHeader } from '../split/TabletPaneHeader';
import { SearchFilterChips } from './SearchFilterChips';
import { SearchFilterModal } from './SearchFilterModal';
import { SearchScopeSegment } from './SearchScopeSegment';
import { SessionSearchField } from './SessionSearchField';
import { SessionSearchRowSkeleton, SessionSearchRowView } from './SessionSearchRow';
import { useSearchIndexRetention } from './useSearchIndexRetention';
import { countActiveSearchFilters } from '../../../../packages/search-contract/src/search_model';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../../packages/search-contract/src/session_search_rows';

/** 검색대 왼쪽 칸. 입력·필터·범위·칩은 고정되고 결과 목록만 스크롤된다. */
export function SearchDeskList({
  search,
  onOpenMatch,
  onOpenSource,
}: {
  search: SessionSearchState;
  onOpenMatch(sessionId: string, match: SessionSearchMatch | null): void;
  onOpenSource(sessionId: string, match: SessionSearchMatch): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const screenStyles = useMemo(() => makeSearchScreenStyles(t), [t]);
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
  const focusRequestId = useSearchStore((state) => state.focusRequestId);
  const expandedRowSessionIds = useSearchStore((state) => state.expandedRowSessionIds);
  const scrollSelectionRequestId = useSearchStore(
    (state) => state.scrollSelectionRequestId,
  );
  const selectedRowSessionId = useSearchStore(
    (state) => state.selectedRowSessionId,
  );
  const recentQueries = useSearchStore((state) => state.recentQueries);
  const recentSessionIds = useSearchStore((state) => state.recentSessionIds);
  const sessions = useSessionStore((state) => state.sessions);
  const folders = useSessionStore((state) => state.catalog.folders);
  const mergeSessions = useSessionStore((state) => state.mergeSessions);
  const activeSection = useUIStore((state) => state.activeSection);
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
  } = search;
  const thinkingIncluded = filters.eventCategories.includes('thinking');
  const showRetention = scope !== 'sessions' &&
    (thinkingIncluded || filters.eventCategories.includes('tools'));
  const toolIndexRetentionDays = useSearchIndexRetention(
    showRetention ? serverUrl : null,
    authScope,
  );
  const [filterVisible, setFilterVisible] = useState(false);
  const [filterAnchor, setFilterAnchor] = useState<AppModalPopoverAnchor | null>(null);
  const fieldRef = useRef<View>(null);
  const containerRef = useRef<View>(null);
  const openFilter = useCallback(() => {
    const field = fieldRef.current;
    const container = containerRef.current;
    if (!field || !container) {
      setFilterVisible(true);
      return;
    }
    field.measureInWindow((x, y, width, height) => {
      container.measureInWindow((containerX, containerY, _containerWidth, containerHeight) => {
        setFilterAnchor({
          x,
          y,
          width,
          height,
          maxBottom: containerY + containerHeight - (x - containerX),
        });
        setFilterVisible(true);
      });
    });
  }, []);
  const [recentCardTitles, setRecentCardTitles] = useState<Record<string, string | null | undefined>>({});
  const [recentTitlePendingIds, setRecentTitlePendingIds] = useState<string[]>([]);
  const inputRef = useRef<TextInput>(null);
  const listRef = useRef<FlatList<SessionSearchRow>>(null);
  const lastScrollRequestIdRef = useRef(0);
  const attemptedRecentHydrationsRef = useRef({
    generation: scopeGeneration,
    ids: new Set<string>(),
  });
  if (attemptedRecentHydrationsRef.current.generation !== scopeGeneration) {
    attemptedRecentHydrationsRef.current = { generation: scopeGeneration, ids: new Set() };
  }

  useEffect(() => {
    useSearchStore.getState().setSearchFilterModalOpen(filterVisible);
    return () => useSearchStore.getState().setSearchFilterModalOpen(false);
  }, [filterVisible]);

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
      .catch((cause) => {
        if (isAuthScopeCurrent(authScope)) {
          console.warn('[SearchDeskList] recent session hydration failed:', cause);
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
  const activeFilterCount = countActiveSearchFilters(filters, scope);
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

  useEffect(() => {
    if (focusRequestId > 0) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [focusRequestId]);

  useEffect(() => {
    if (
      scrollSelectionRequestId === 0
      || scrollSelectionRequestId === lastScrollRequestIdRef.current
    ) {
      return;
    }
    lastScrollRequestIdRef.current = scrollSelectionRequestId;
    const rowIndex = rows.findIndex(
      (row) => row.session_id === selectedRowSessionId,
    );
    if (rowIndex < 0) return;
    listRef.current?.scrollToIndex({
      index: rowIndex,
      animated: true,
      viewPosition: 0.5,
    });
  }, [rows, scrollSelectionRequestId, selectedRowSessionId]);

  const searchKey = `${query}\u0000${scope}\u0000${JSON.stringify(filters)}`;
  const previousSearchKeyRef = useRef(searchKey);
  useEffect(() => {
    if (previousSearchKeyRef.current === searchKey) return;
    previousSearchKeyRef.current = searchKey;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [searchKey]);

  const renderItem = useCallback(({ item }: ListRenderItemInfo<SessionSearchRow>) => {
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
        selected={item.session_id === selectedRowSessionId}
        expanded={expandedRowSessionIds.includes(item.session_id)}
        titlePending={titlePending.has(item.session_id)}
        onOpen={(match) => onOpenMatch(item.session_id, match)}
        onSelect={() => useSearchStore.getState().selectRowSession(item.session_id)}
        onToggleExpanded={() => {
          useSearchStore.getState().toggleRowSessionExpanded(item.session_id);
        }}
        onOpenSource={(match) => onOpenSource(item.session_id, match)}
      />
    );
  }, [
    expandedRowSessionIds,
    filters.folderId,
    folders,
    onOpenMatch,
    onOpenSource,
    query,
    scope,
    selectedRowSessionId,
    sessionResults,
    sessions,
    titlePending,
  ]);

  const pageStatus = rows.length > 0 && expansionPending ? (
    <Text accessibilityLiveRegion="polite" style={screenStyles.searchPartialStatus}>
      {translate('app-shell:searchScreen.searchingByMeaning')}
    </Text>
  ) : rows.length > 0 && loading ? (
    <ActivityIndicator color={t.colors.accent} style={screenStyles.loading} />
  ) : rows.length > 0 && hasMore ? (
    <GlassButton
      accessibilityLabel={translate('app-shell:searchScreen.loadMoreSearchResults')}
      onPress={loadMore}
      style={screenStyles.more}
    >
      <Text style={screenStyles.moreText}>{translate('app-shell:searchScreen.moreResults')}</Text>
    </GlassButton>
  ) : null;

  return (
    <View ref={containerRef} style={styles.container} collapsable={false}>
      <TabletPaneHeader testID="search-list-header">
        <View style={styles.title}>
          <Text accessibilityRole="header" style={styles.titleText} numberOfLines={1}>
            {translate('sessions:sessionSearch')}
          </Text>
        </View>
        <PanelHeaderButton
          icon="close"
          testID="search-desk-close"
          accessibilityLabel={translate('app-shell:tabletSearch.close')}
          onPress={() => {
            useSearchStore.getState().closeTabletSearch();
            restoreSearchDeskFocus();
          }}
        />
      </TabletPaneHeader>
      <View style={styles.body}>
        <View style={styles.controls}>
          <View ref={fieldRef} testID="search-desk-field" collapsable={false}>
            <SessionSearchField
              ref={inputRef}
              value={query}
              autoFocus
              filterActive={hasFilter}
              filterCount={activeFilterCount}
              placeholder={translate('sessions:sessionSearch')}
              onChangeText={useSearchStore.getState().setQuery}
              onSubmitEditing={() =>
                useSearchStore.getState().rememberQuery(query)
              }
              onFocus={() => useSearchStore.getState().setSearchInputFocused(true)}
              onBlur={() => useSearchStore.getState().setSearchInputFocused(false)}
              onFilterPress={openFilter}
            />
          </View>
          <SearchScopeSegment
            value={scope}
            onChange={useSearchStore.getState().setScope}
            inactiveSurfaceRole="canvas"
          />
          <SearchFilterChips
            filters={filters}
            folders={folders}
            scope={scope}
            onChange={useSearchStore.getState().setFilters}
          />
          {retentionNotice !== null ? (
            <Text testID="search-desk-retention-notice" style={screenStyles.retentionNotice}>
              {retentionNotice}
            </Text>
          ) : null}
          {expansionFailed ? (
            <Text accessibilityRole="alert" style={screenStyles.searchPartialStatus}>
              {translate('admin:search.expansionError')}
            </Text>
          ) : searchStatus?.search?.status === 'partial' ? (
            <Text accessibilityRole="alert" style={screenStyles.searchPartialStatus}>
              {searchStatus.search.stage === 'lexical'
                ? translate('admin:search.lexicalTimeout')
                : translate('admin:search.timeout')}
            </Text>
          ) : searchStatus?.queryExpansion.status === 'partial' ? (
            <Text accessibilityRole="alert" style={screenStyles.searchPartialStatus}>
              {translate('app-shell:searchScreen.semanticSearchIsUnavailableShowingAvailableResults')}
            </Text>
          ) : null}
          {error && !loading && rows.length > 0 ? (
            <Text accessibilityRole="alert" style={screenStyles.searchPartialStatus}>
              {translate('app-shell:searchScreen.someSearchesDidntFinishSearchAgain')}
            </Text>
          ) : null}
        </View>
        <FlatList
          ref={listRef}
          testID="session-search-results"
          style={styles.list}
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
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            query.trim() ? (
              loading && rows.length === 0 ? (
                <SessionSearchRowSkeleton scope={scope} />
              ) : expansionPending ? (
                <Text accessibilityLiveRegion="polite" style={screenStyles.searchPartialStatus}>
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
                    detail={error
                      ? translate('admin:search.retrySearch')
                      : searchIncomplete
                        ? translate('app-shell:searchScreen.someSearchesDidntFinishSearchAgain')
                        : translate('app-shell:searchScreen.tryDifferentSearchTermsOrFilters')}
                    onRetry={error || searchIncomplete ? retry : undefined}
                    onLoadMore={!error && hasMore ? loadMore : undefined}
                    styles={screenStyles}
                    t={t}
                  />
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
                styles={screenStyles}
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
                onOpenSession={(sessionId) => onOpenMatch(sessionId, null)}
              />
            )
          }
          ListFooterComponent={pageStatus}
        />
      </View>
      <SearchFilterModal
        visible={filterVisible}
        tablet
        filters={filters}
        scope={scope}
        folders={folders}
        nodeIds={nodeIds}
        backends={backends}
        retentionNotice={retentionNotice}
        popoverAnchor={filterAnchor}
        onChange={useSearchStore.getState().setFilters}
        onClose={() => setFilterVisible(false)}
      />
    </View>
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort();
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    container: { flex: 1, minWidth: 0, minHeight: 0 },
    title: { flex: 1 },
    titleText: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.navigation,
    },
    body: {
      flex: 1,
      minHeight: 0,
      paddingHorizontal: t.tabletShell.header.paddingHorizontal,
      paddingBottom: t.tabletShell.header.paddingVertical,
      gap: t.spacing.sm,
    },
    controls: { gap: t.spacing.sm },
    list: { flex: 1, minHeight: 0 },
    listContent: {
      flexGrow: 1,
      gap: t.cardLayout.gap,
      paddingBottom: t.uiSpacing.lg,
    },
  });
}
