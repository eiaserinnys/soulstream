import { useCallback, useEffect, useMemo, useState } from 'react';
import { createChatSessionStore, useDashboardStore, useSessionProvider, type SessionReviewAcknowledgeResult, type SessionSummary } from '@seosoyoung/soul-ui';
import { orchestratorSessionProvider } from '../providers';
import { resolveSessionForOpen } from './v3-session-workspace';

/** 카드 작업대의 세션 열: PAS 화면과 Constellation이 같은 연결, 입력 막힘, 이어 가기, 검수 확인을 쓴다. */
export function usePersistentSessionCard({ pasSessionId, cardId, sessionId, onSelect, enabled, pasStream, isNodeConnected, cursorScope, onConnectionError }: {
  pasSessionId: string | undefined;
  cardId: string | null;
  sessionId: string | null;
  onSelect(sessionId: string): void;
  enabled: boolean;
  pasStream: { status: ReturnType<typeof useSessionProvider>['status']; synchronizedSessionKey?: string | null; reconnect(): void };
  isNodeConnected(nodeId: string): boolean;
  cursorScope: string;
  onConnectionError?: () => void;
}) {
  const [resolved, setResolved] = useState<SessionSummary | null>(null);
  const activeSessionSummary = useDashboardStore(state => state.activeSessionSummary);
  const storeScope = useMemo(
    () => sessionId && sessionId !== pasSessionId ? createChatSessionStore(sessionId) : null,
    [sessionId, pasSessionId],
  );
  const idleStoreScope = useMemo(() => createChatSessionStore(null), []);
  const catalogSession = useDashboardStore(state => sessionId
    ? state.catalog?.sessionList?.find(session => session.agentSessionId === sessionId)
    : undefined);
  const knownSession = sessionId === pasSessionId && activeSessionSummary?.agentSessionId === sessionId
    ? activeSessionSummary
    : catalogSession;
  const activeSession = resolved?.agentSessionId === sessionId ? resolved : knownSession;
  const ownsStream = Boolean(cardId && enabled && sessionId && sessionId !== pasSessionId);
  const ownStream = useSessionProvider({
    sessionKey: ownsStream ? sessionId : null,
    store: (storeScope ?? idleStoreScope).store,
    active: ownsStream,
    getSessionProvider: () => orchestratorSessionProvider,
    cursorScope,
    onConnectionError,
  });
  const stream = sessionId === pasSessionId ? pasStream : ownStream;
  const nodeId = activeSession?.nodeId;
  const inputDisabled = !nodeId || !isNodeConnected(nodeId);
  useEffect(() => {
    if (!cardId || !sessionId) {
      setResolved(null);
      return;
    }
    let current = true;
    if (knownSession) {
      setResolved(knownSession);
      return () => { current = false; };
    }
    setResolved(null);
    void resolveSessionForOpen({ sessionId, fetchSessions: orchestratorSessionProvider.fetchSessions })
      .then(summary => { if (current) setResolved(summary); })
      .catch(() => { if (current) setResolved(null); });
    return () => { current = false; };
  }, [knownSession, sessionId, cardId]);
  useEffect(() => {
    if (!storeScope || !activeSession || activeSession.agentSessionId !== sessionId) return;
    storeScope.store.getState().setActiveSessionSummary(activeSession);
  }, [activeSession, sessionId, storeScope]);
  const selectSession = useCallback((summary: SessionSummary) => {
    if (!cardId) return;
    onSelect(summary.agentSessionId);
    setResolved(summary);
  }, [cardId, onSelect]);
  const continueSession = useCallback((nextSessionId: string) => {
    if (!cardId) return;
    onSelect(nextSessionId);
    setResolved(null);
  }, [cardId, onSelect]);
  const acknowledgeReview = useCallback((result: SessionReviewAcknowledgeResult) => {
    const current = resolved?.agentSessionId === result.agentSessionId
      ? resolved
      : activeSessionSummary?.agentSessionId === result.agentSessionId
        ? activeSessionSummary
        : catalogSession;
    if (current) setResolved({ ...current, reviewState: result.reviewState });
    if (pasSessionId === result.agentSessionId) {
      const state = useDashboardStore.getState();
      if (state.activeSessionSummary?.agentSessionId === result.agentSessionId) {
        state.setActiveSessionSummary({ ...state.activeSessionSummary, reviewState: result.reviewState });
      }
    }
    const scopedState = storeScope?.store.getState();
    if (scopedState?.activeSessionSummary?.agentSessionId === result.agentSessionId) {
      scopedState.setActiveSessionSummary({ ...scopedState.activeSessionSummary, reviewState: result.reviewState });
    }
  }, [activeSessionSummary, catalogSession, storeScope, resolved, pasSessionId]);
  return useMemo(() => ({
    setResolved,
    selectSession,
    workspaceProps: {
      initialSessionId: sessionId,
      activeSession,
      storeScope: sessionId === pasSessionId ? undefined : storeScope ?? undefined,
      onSessionChange: continueSession,
      chatInputDisabled: inputDisabled,
      fileUploadUrl: !inputDisabled && nodeId ? `/api/attachments/sessions?nodeId=${encodeURIComponent(nodeId)}` : undefined,
      historyEnabled: Boolean(sessionId && sessionId !== pasSessionId && ownStream.synchronizedSessionKey === sessionId),
      loadDisplaySettings: sessionId !== pasSessionId,
      sessionStreamActive: Boolean(sessionId && stream.status === 'connected'),
      sessionConnectionStatus: stream.status,
      reconnectSession: stream.reconnect,
      onAcknowledgedReview: acknowledgeReview,
    },
  }), [selectSession, sessionId, activeSession, pasSessionId, storeScope, continueSession, inputDisabled,
    nodeId, ownStream.synchronizedSessionKey, stream.status, stream.reconnect, acknowledgeReview]);
}
