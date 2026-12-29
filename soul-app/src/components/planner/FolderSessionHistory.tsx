import { useContinuityScroll } from '../../hooks/useContinuityScroll';
import { FrameLoading } from '../FrameLoading';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, StyleSheet, Text, TouchableOpacity, View, type StyleProp, type ViewStyle, type ViewToken } from 'react-native';
import type { ApiClient } from '../../api/client';
import type { PlannerSessionSummary } from '../../api/plannerTypes';
import type { Session } from '../../api/types';
import { usePlannerFolderSessions } from '../../hooks/usePlannerReads';
import { buildPlannerSessionTreeRows } from '../../lib/planner-session-tree';
import {
  isSessionStoreScopeCurrent,
  useSessionStore,
} from '../../store/sessionStore';
import { useNodeConnectivityStore } from '../../store/nodeConnectivityStore';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { SessionCard } from '../SessionCard';
import { AppGlassCard } from '../AppGlassCard';
import { captureAuthScope, useAuthScopeGeneration } from '../../lib/auth-scope';
import { projectVisibleSessions } from '../../lib/session-node-projection';

type SessionDetailStatus = 'loading' | 'error';

export function FolderSessionHistory({
  api,
  folderId = null,
  sessionIds: explicitSessionIds,
  small = false,
  active = true,
  sessionSummaries = [],
  detachedSessions,
  onOpenSession,
  onLongPressSession,
  nearEndRef,
  virtualized = false,
  contentContainerStyle,
  scrollMemoryKey,
}: {
  scrollMemoryKey?: string;
  virtualized?: boolean;
  contentContainerStyle?: StyleProp<ViewStyle>;
  api: ApiClient | null;
  folderId?: string | null;
  sessionIds?: readonly string[];
  small?: boolean;
  active?: boolean;
  detachedSessions?: readonly {agentSessionId: string}[];
  sessionSummaries?: readonly PlannerSessionSummary[];
  onOpenSession?: (sessionId: string) => void;
  onLongPressSession?: (sessionId: string) => void;
  nearEndRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const scopeGeneration = useAuthScopeGeneration();
  const { data, loading, error, loadMore } = usePlannerFolderSessions(
    api,
    folderId,
    active && !!folderId && !explicitSessionIds,
  );
  const list = useRef<FlatList<any>>(null);
  const memory = useContinuityScroll(scrollMemoryKey ?? JSON.stringify(['sessions', folderId]), y => list.current?.scrollToOffset({ offset: y, animated: false }), !loading);
  const wantMoreRef = useRef(false);
  const tryLoad = useCallback(() => {
    if (!wantMoreRef.current || explicitSessionIds || !data?.nextCursor || loading || error) return;
    wantMoreRef.current = false;
    void loadMore();
  }, [data?.nextCursor, error, explicitSessionIds, loadMore, loading]);
  const handleNearEnd = useCallback(() => {
    wantMoreRef.current = true;
    tryLoad();
  }, [tryLoad]);
  useEffect(() => {
    wantMoreRef.current = false;
  }, [folderId]);
  useEffect(() => {
    if (!nearEndRef) return undefined;
    nearEndRef.current = handleNearEnd;
    return () => {
      if (nearEndRef.current === handleNearEnd) nearEndRef.current = null;
    };
  }, [handleNearEnd, nearEndRef]);
  useEffect(() => {
    tryLoad();
  }, [tryLoad]);
  const catalogSessions = useSessionStore((state) => state.sessions);
  const nodesReady = useNodeConnectivityStore((state) => state.ready);
  const connectedNodeIds = useNodeConnectivityStore((state) => state.connectedNodeIds);
  const sessionIds = useMemo(() => [...new Set(explicitSessionIds ?? [
    ...(data?.items ?? []).map((run) => run.agentSessionId),
    ...sessionSummaries.map((summary) => summary.agentSessionId),
  ])], [data?.items, explicitSessionIds, sessionSummaries]);
  const [visibleSessionIds, setVisibleSessionIds] = useState<string[]>([]);
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    setVisibleSessionIds(viewableItems.map(({ item }) => item.session.agentSessionId));
  }, []);
  const missingSessionIds = useMemo(() => (
    sessionIds.filter((sessionId) => !catalogSessions[sessionId] && (!virtualized || visibleSessionIds.includes(sessionId)))
  ), [catalogSessions, sessionIds, virtualized, visibleSessionIds]);
  const missingSessionKey = missingSessionIds.join('\u0000');
  const [detailStatusById, setDetailStatusById] = useState<Record<string, SessionDetailStatus>>({});
  const [detailOwner, setDetailOwner] = useState(scopeGeneration);
  const requestSerial = useRef(0);
  const requestBySessionId = useRef<Record<string, number>>({});
  const inFlightSessionIds = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    requestSerial.current += 1;
    requestBySessionId.current = {};
    inFlightSessionIds.current.clear();
    setDetailOwner(scopeGeneration);
    setDetailStatusById({});
  }, [scopeGeneration]);
  const loadSessionDetails = useCallback((sessionIdsToLoad: readonly string[]) => {
    if (!api || !active || sessionIdsToLoad.length === 0) return;
    const requestedIds = [...new Set(sessionIdsToLoad)].filter((id) => !inFlightSessionIds.current.has(id));
    if (requestedIds.length === 0) return;
    const requestId = ++requestSerial.current;
    const requestScopeGeneration = scopeGeneration;
    requestedIds.forEach((sessionId) => {
      requestBySessionId.current[sessionId] = requestId;
      inFlightSessionIds.current.add(sessionId);
    });
    setDetailStatusById((current) => {
      const next = { ...current };
      requestedIds.forEach((sessionId) => { next[sessionId] = 'loading'; });
      return next;
    });
    void api.getSessionsByIds(requestedIds)
      .then((sessions) => {
        if (
          !mounted.current
          || captureAuthScope().generation !== requestScopeGeneration
          || !isSessionStoreScopeCurrent(requestScopeGeneration)
        ) return;
        requestedIds.forEach((id) => {
          if (requestBySessionId.current[id] === requestId) inFlightSessionIds.current.delete(id);
        });
        const currentSessions = sessions.filter((session) => (
          requestBySessionId.current[session.agentSessionId] === requestId
        ));
        useSessionStore.getState().mergeSessions(currentSessions);
        const storedSessions = useSessionStore.getState().sessions;
        setDetailStatusById((current) => {
          const next = { ...current };
          requestedIds.forEach((sessionId) => {
            if (requestBySessionId.current[sessionId] !== requestId) return;
            if (storedSessions[sessionId]) delete next[sessionId];
            else next[sessionId] = 'error';
          });
          return next;
        });
      })
      .catch(() => {
        if (
          !mounted.current
          || captureAuthScope().generation !== requestScopeGeneration
          || !isSessionStoreScopeCurrent(requestScopeGeneration)
        ) return;
        requestedIds.forEach((id) => {
          if (requestBySessionId.current[id] === requestId) inFlightSessionIds.current.delete(id);
        });
        setDetailStatusById((current) => {
          const next = { ...current };
          requestedIds.forEach((sessionId) => {
            if (requestBySessionId.current[sessionId] === requestId) next[sessionId] = 'error';
          });
          return next;
        });
      });
  }, [active, api, scopeGeneration]);
  useEffect(() => {
    loadSessionDetails(missingSessionIds);
    // 배열 identity가 아니라 ID 집합 변화에만 반응한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadSessionDetails, missingSessionKey]);
  const summariesById = useMemo(
    () => new Map(sessionSummaries.map((summary) => [summary.agentSessionId, summary])),
    [sessionSummaries],
  );
  const rows = useMemo(() => buildPlannerSessionTreeRows(
    projectVisibleSessions(sessionIds.map((sessionId) => resolveFolderRunSession(
      sessionId,
      summariesById.get(sessionId),
      catalogSessions[sessionId],
    )), {
      ready: nodesReady,
      connectedNodeIds,
    }),
  ), [catalogSessions, connectedNodeIds, nodesReady, sessionIds, summariesById]);
  const visibleDetailStatusById = detailOwner === scopeGeneration ? detailStatusById : {};
  const renderRow = ({ session, depth }: (typeof rows)[number]) => {
    const detailStatus = api && !catalogSessions[session.agentSessionId]
      ? visibleDetailStatusById[session.agentSessionId] ?? 'loading'
      : null;
    return (
      <View
        key={session.agentSessionId}
        testID={`task-run-depth-${session.agentSessionId}`}
        style={{ marginLeft: depth * t.spacing.md }}
      >
        {detachedSessions?.some(row => row.agentSessionId === session.agentSessionId)
          ? <Text style={styles.detailTitle}>{translate('cards:detachedMark')}</Text> : null}
        {detailStatus ? (
          <AppGlassCard
            testID={`task-run-detail-${detailStatus}-${session.agentSessionId}`}
            style={styles.detailState}
          >
            <Text style={styles.detailTitle} numberOfLines={1}>
              {session.displayName?.trim() || translate('app-cards:folder.sessionInfo')}
            </Text>
            <View style={styles.detailStateRow}>
              {detailStatus === 'loading' ? (
                <FrameLoading testID={`task-run-detail-progress-${session.agentSessionId}`} text={translate('app-cards:folder.sessionLoading')} inline style={{ flex: 1 }} />
              ) : (
                <>
                  <Text style={styles.error}>{translate('app-cards:folder.sessionError')}</Text>
                  <TouchableOpacity
                    testID={`task-run-detail-retry-${session.agentSessionId}`}
                    style={styles.retryAction}
                    onPress={() => loadSessionDetails([session.agentSessionId])}
                  >
                    <Text style={styles.more}>{translate('cards:retry')}</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </AppGlassCard>
        ) : (
          <SessionCard
            session={session}
            onPress={() => onOpenSession?.(session.agentSessionId)}
            onLongPress={() => onLongPressSession?.(session.agentSessionId)}
            testID={`task-run-row-${session.agentSessionId}`}
            surfaceTestID={`task-run-surface-${session.agentSessionId}`}
            avatarTestID={`task-run-avatar-${session.agentSessionId}`}
            timeTestID={`task-run-time-${session.agentSessionId}`}
            embedded
            small={small || undefined}
          />
        )}
      </View>
    );
  };
  if (!folderId && !explicitSessionIds) return null;
  const footer = <>
    {!explicitSessionIds && loading ? <FrameLoading testID="folder-session-history-loading" inline accessibilityLabel={translate('ui:common.loading')} /> : null}
    {!explicitSessionIds && error ? <Text style={styles.error}>{error}</Text> : null}
    {!explicitSessionIds && data?.nextCursor && !loading && error ? (
      <TouchableOpacity testID="task-run-history-retry" style={styles.moreAction} onPress={loadMore}>
        <Text style={styles.more}>{translate('cards:retry')}</Text>
      </TouchableOpacity>
    ) : null}
  </>;
  if (virtualized) return <FlatList ref={list} onScroll={memory.onScroll} onLayout={memory.onLayout}
    onContentSizeChange={memory.onContentSizeChange} onScrollBeginDrag={memory.onScrollBeginDrag}
    scrollEventThrottle={16} testID="task-run-history-list" style={{ flex: 1 }}
    data={rows} keyExtractor={({ session }) => session.agentSessionId}
    renderItem={({ item }) => renderRow(item)}
    contentContainerStyle={[contentContainerStyle, styles.container]}
    keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
    onViewableItemsChanged={onViewableItemsChanged} onEndReached={handleNearEnd}
    ListFooterComponent={footer} />;
  return <View testID="task-run-history-list" style={styles.container}>{rows.map(renderRow)}{footer}</View>;
}

export function resolveFolderRunSession(
  sessionId: string,
  plannerSummary: PlannerSessionSummary | undefined,
  catalogSession: Session | undefined,
): Session {
  const plannerSession = plannerSummaryToSession(sessionId, plannerSummary);
  return catalogSession ? {
    ...plannerSession,
    ...catalogSession,
    displayName: catalogSession.displayName?.trim()
      ? catalogSession.displayName
      : plannerSummary?.displayName ?? catalogSession.displayName,
    status: catalogSession.status || plannerSession.status,
    createdAt: catalogSession.createdAt || plannerSession.createdAt,
    updatedAt: catalogSession.updatedAt || plannerSession.updatedAt,
  } : plannerSession;
}

export function plannerSummaryToSession(
  sessionId: string,
  summary?: PlannerSessionSummary,
): Session {
  return {
    agentSessionId: sessionId,
    displayName: summary?.displayName ?? null,
    status: summary?.status ?? 'unknown',
    createdAt: summary?.createdAt ?? '',
    updatedAt: summary?.updatedAt ?? summary?.createdAt ?? '',
    folderId: summary?.folderId ?? null,
    nodeId: summary?.nodeId ?? undefined,
    sessionType: summary?.sessionType ?? undefined,
    agentId: summary?.agentId ?? undefined,
    callerSessionId: summary?.callerSessionId ?? null,
    reviewState: summary?.reviewState === 'needs_review'
      || summary?.reviewState === 'acknowledged'
      ? summary.reviewState
      : 'not_required',
    reviewRequired: summary?.reviewState === 'needs_review',
  };
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    container: { gap: t.cardLayout.gap },
    error: { color: t.colors.errorText, ...planner.typography.meta },
    detailState: {
      minHeight: planner.minHeight.row,
      padding: t.cardLayout.padding,
      gap: t.uiSpacing.sm,
    },
    detailTitle: {
      color: t.colors.textPrimary,
      ...planner.typography.cardTitle,
    },
    detailStateRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: t.uiSpacing.sm,
    },
    detailMessage: { color: t.colors.textSecondary, ...planner.typography.meta, flex: 1 },
    retryAction: {
      minWidth: planner.actionColumn,
      minHeight: planner.actionColumn,
      alignItems: 'flex-end',
      justifyContent: 'center',
    },
    more: { color: t.colors.accent, ...planner.typography.label, paddingVertical: t.spacing.xs },
    moreAction: {
      minWidth: planner.actionColumn,
      minHeight: planner.actionColumn,
      justifyContent: 'center',
    },
  });
}
