import { useTranslation } from 'react-i18next';
import { useContinuityScroll } from '../hooks/useContinuityScroll';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type ListRenderItemInfo,
  type ViewToken,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FrameLoading } from '../components/FrameLoading';
import { createApiClient } from '../api/client';
import type { Session } from '../api/types';
import { SessionCardById } from '../components/SessionCardById';

/** 이 폭 미만이면 카드가 시간을 identity 행으로 옮기고 상태 열을 접는다. */
export const NARROW_FEED_MAX_WIDTH = 320;
import { classifySessionFeed } from '../lib/session-feed-groups';
import { useSessionStore } from '../store/sessionStore';
import { useNodeConnectivityStore } from '../store/nodeConnectivityStore';
import { useSettingsStore } from '../store/settingsStore';
import { createSessionVisualRoles, useDeviceType, useTokens, type DesignTokens } from '../theme';
import { usePlannerContextMenus } from '../hooks/usePlannerContextMenus';
import { SessionSuccessionHost } from '../components/planner/SessionSuccessionHost';
import { HomeComposerSpacer } from '../components/planner/HomeComposerSpacer';
import { createSurfaceRoles } from '../theme/surfaceRoles';
import { SESSION_FEED_VIRTUALIZATION } from '../lib/session-feed-virtualization';
import { recordFeedCommit } from '../lib/session-diagnostics-api';
import { useFeedPagination } from '../hooks/useFeedPagination';
import { makeStyles as makeChatStyles } from '../components/chat/ChatBody.styles';

type FeedRow =
  | { kind: 'heading'; key: string; title: string; count: number; hasMore?: boolean }
  | { kind: 'session'; key: string; sessionId: string }
  | { kind: 'empty'; key: string };

export function SessionFeedScreen({
  active = true,
  onOpenSession,
  topInsetPadding = false,
  reserveBottomSearchBarSpace = false,
  reserveHomeComposerSpace = false,
}: {
  active?: boolean;
  onOpenSession?: (sessionId: string) => void;
  topInsetPadding?: boolean;
  reserveBottomSearchBarSpace?: boolean;
  reserveHomeComposerSpace?: boolean;
}) {
  const { t: translate } = useTranslation();
  const renderStartedAtMs = monotonicRenderTime();
  const t = useTokens();
  const device = useDeviceType();
  const styles = useMemo(() => makeStyles(t), [t]);
  const insets = useSafeAreaInsets();
  const feedSessionIds = useSessionStore((state) => state.feedSessionIds);
  const catalogLoadState = useSessionStore((state) => state.catalogLoadState);
  const retryCatalog = useSessionStore((state) => state.retryCatalog);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const scroll = useRef<FlatList<FeedRow>>(null);
  const memory = useContinuityScroll(JSON.stringify(['feed', 'global']), y => scroll.current?.scrollToOffset({ offset: y, animated: false }), catalogLoadState === 'ready');
  const { feedPage, loadMore, retryFeedPage } = useFeedPagination(api);
  const chatStyles = useMemo(() => makeChatStyles(t), [t]);
  const menus = usePlannerContextMenus(api);
  const nodesReady = useNodeConnectivityStore((state) => state.ready);
  const connectedNodeIds = useNodeConnectivityStore((state) => state.connectedNodeIds);
  const onOpenSessionRef = useRef(onOpenSession);
  const openSessionMenuRef = useRef(menus.openSessionMenu);
  onOpenSessionRef.current = onOpenSession;
  openSessionMenuRef.current = menus.openSessionMenu;

  useEffect(() => {
    // This is render-to-effect latency, not a profiler measurement of JS render CPU.
    recordFeedCommit(Math.max(0, monotonicRenderTime() - renderStartedAtMs));
  });

  const groups = useMemo(
    () => {
      const sessions = useSessionStore.getState().sessions;
      return classifySessionFeed(
        feedSessionIds.flatMap((sessionId) => {
          const session = sessions[sessionId];
          return session ? [session] : [];
        }),
        {
          ready: nodesReady,
          connectedNodeIds,
        },
      );
    },
    [connectedNodeIds, feedSessionIds, nodesReady],
  );
  const rows = useMemo(() => {
    if (catalogLoadState !== 'ready') return [];
    return [
      ...groupRows('attention', translate('app-shell:sessionFeedScreen.needsAReply'), groups.attention),
      ...groupRows('running', translate('ui:chat.running'), groups.running),
      ...groupRows('review', translate('cards:status.review'), groups.review, feedPage.hasMore),
    ];
  }, [catalogLoadState, feedPage.hasMore, groups]);
  const handleOpenSession = useCallback((sessionId: string) => {
    onOpenSessionRef.current?.(sessionId);
  }, []);
  const handleLongPress = useCallback((sessionId: string) => {
    openSessionMenuRef.current({ sessionId });
  }, []);
  const [feedWidth, setFeedWidth] = useState(0);
  const narrowFeed = device !== 'phone' && feedWidth > 0 && feedWidth < NARROW_FEED_MAX_WIDTH;
  const [visibleSessionIds, setVisibleSessionIds] = useState<ReadonlySet<string>>(() => new Set());
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 1 }).current;
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ViewToken<FeedRow>[] }) => {
    const next = new Set(viewableItems.flatMap(({ item, isViewable }) =>
      isViewable && item.kind === 'session' ? [item.sessionId] : []));
    setVisibleSessionIds(previous => previous.size === next.size && [...next].every(id => previous.has(id))
      ? previous : next);
  }, []);
  const renderItem = useCallback(({ item }: ListRenderItemInfo<FeedRow>) => {
    if (item.kind === 'heading') {
      return <Text style={styles.heading}>{item.title} · {item.count}{item.hasMore ? '+' : ''}</Text>;
    }
    if (item.kind === 'empty') {
      return <Text style={styles.empty}>{translate('app-shell:sessionFeedScreen.noMatchingSessions')}</Text>;
    }
    return (
      <SessionCardById
        sessionId={item.sessionId}
        animationActive={active && visibleSessionIds.has(item.sessionId)}
        onPress={handleOpenSession}
        onLongPress={handleLongPress}
        narrow={narrowFeed}
      />
    );
  }, [active, visibleSessionIds, handleLongPress, handleOpenSession, narrowFeed, styles.empty, styles.heading]);
  const renderEmpty = useCallback(() => {
    if (catalogLoadState === 'loading') {
      return <FrameLoading testID="session-feed-loading" text={translate('app-shell:sessionFeedScreen.loadingSessions')} />;
    }
    if (catalogLoadState === 'error') {
      return (
        <View style={styles.loadState}>
          <Text accessibilityRole="alert" style={styles.errorText}>
            {translate('app-shell:sessionFeedScreen.couldntLoadSessions')}
          </Text>
          <TouchableOpacity
            testID="session-feed-retry"
            accessibilityRole="button"
            accessibilityLabel={translate('app-shell:sessionFeedScreen.retryLoadingSessions')}
            style={styles.retryButton}
            onPress={retryCatalog}
          >
            <Text style={styles.retryButtonText}>{translate('ui:common.retry')}</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return null;
  }, [catalogLoadState, retryCatalog, styles, t.colors.accent]);
  const renderFooter = useCallback(() => (
    <>
      {feedPage.status === 'loading' ? (
        <View style={chatStyles.footerLoader}>
          <ActivityIndicator color={t.colors.accent} />
        </View>
      ) : feedPage.status === 'error' ? (
        <View style={styles.loadState}>
          <Text accessibilityRole="alert" style={styles.errorText}>
            {translate('app-shell:sessionFeedScreen.couldntLoadMoreSessions')}
          </Text>
          <TouchableOpacity
            testID="session-feed-page-retry"
            accessibilityRole="button"
            accessibilityLabel={translate('app-shell:sessionFeedScreen.retryLoadingMoreSessions')}
            style={styles.retryButton}
            onPress={() => { void retryFeedPage(); }}
          >
            <Text style={styles.retryButtonText}>{translate('ui:common.retry')}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      <HomeComposerSpacer enabled={reserveHomeComposerSpace} precedingGap={0} testID="feed-home-composer-spacer" />
    </>
  ), [chatStyles.footerLoader, feedPage.status, reserveHomeComposerSpace, retryFeedPage, styles, t.colors.accent]);

  return (
    <View
      style={styles.container}
      onLayout={({ nativeEvent }) => setFeedWidth((prev) => (
        prev === nativeEvent.layout.width ? prev : nativeEvent.layout.width
      ))}
    >
      <FlatList
        testID="phone-feed-body" ref={scroll} onScroll={memory.onScroll}
        onLayout={memory.onLayout} onContentSizeChange={memory.onContentSizeChange}
        onScrollBeginDrag={memory.onScrollBeginDrag} scrollEventThrottle={16}
        style={styles.container}
        data={rows}
        keyExtractor={feedRowKey}
        contentInsetAdjustmentBehavior="automatic"
        {...SESSION_FEED_VIRTUALIZATION}
        initialNumToRender={memory.hasPosition ? Math.max(SESSION_FEED_VIRTUALIZATION.initialNumToRender, rows.length) : SESSION_FEED_VIRTUALIZATION.initialNumToRender}
        contentContainerStyle={[
          styles.content,
          topInsetPadding && { paddingTop: insets.top + t.spacing.md },
          { paddingBottom: reserveBottomSearchBarSpace
            ? insets.bottom + t.hitTarget.min + t.spacing.md : t.spacing.md },
        ]}
        renderItem={renderItem}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        ListEmptyComponent={renderEmpty}
        ListFooterComponent={renderFooter}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
      />
      <SessionSuccessionHost
        api={api}
        request={menus.sessionSuccession}
        onClose={menus.closeSessionSuccession}
        onCreated={(sessionId) => onOpenSession?.(sessionId)}
      />
    </View>
  );
}

function monotonicRenderTime(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function groupRows(key: string, title: string, sessions: readonly Session[], hasMore = false): FeedRow[] {
  return [
    { kind: 'heading', key: `${key}:heading`, title, count: sessions.length, ...(hasMore ? { hasMore: true } : {}) },
    ...(sessions.length > 0
      ? sessions.map((session) => ({
          kind: 'session' as const,
          key: `${key}:${session.agentSessionId}`,
          sessionId: session.agentSessionId,
        }))
      : [{ kind: 'empty' as const, key: `${key}:empty` }]),
  ];
}

function feedRowKey(item: FeedRow): string {
  return item.key;
}

function makeStyles(t: DesignTokens) {
  const roles = createSurfaceRoles(t);
  const sessionRoles = createSessionVisualRoles(t);
  return StyleSheet.create({
    container: { flex: 1, ...roles.canvas.tokenStyle },
    content: {
      flexGrow: 1,
      paddingHorizontal: sessionRoles.feed.pageInset,
      paddingVertical: t.spacing.md,
    },
    heading: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.section,
      paddingTop: t.spacing.lg,
      paddingBottom: t.spacing.sm,
    },
    empty: {
      color: t.colors.textPlaceholder,
      fontSize: t.fontSize.body,
      paddingBottom: t.spacing.sm,
    },
    loadState: {
      alignItems: 'center',
      gap: t.spacing.sm,
      paddingVertical: t.spacing.xxl,
    },
    errorText: {
      color: t.colors.errorText,
      fontSize: t.fontSize.body,
    },
    retryButton: {
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      paddingHorizontal: t.spacing.md,
    },
    retryButtonText: {
      color: t.colors.accent,
      fontSize: t.fontSize.body,
      fontWeight: '600',
    },
  });
}
