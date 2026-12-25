import { useCallback, useLayoutEffect, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { FrameLoading, useDashboardStore, useSessionProvider, type ChatSessionStoreScope } from '@seosoyoung/soul-ui';
import type { PersistentSession } from '../lib/persistent-sessions';
import { orchestratorSessionProvider } from '../providers';
import { SessionStreamStatus } from './SessionStreamStatus';

export function usePersistentSessionFrame(resource: PersistentSession | null, storeScope?: ChatSessionStoreScope) {
  const store = storeScope?.store;
  const prepareFrame = useCallback((target: PersistentSession) => {
    const state = store?.getState() ?? useDashboardStore.getState();
    if (state.activeSessionKey === target.session_id && state.persistentSessionDisplaySettings?.sessionId === target.session_id) return;
    state.setActiveSessionSummary(null);
    state.setActiveSession(target.session_id);
    state.setPersistentSessionDisplaySettings(target.session_id, target.settings);
  }, [store]);
  useLayoutEffect(() => {
    if (resource?.persistent === true) prepareFrame(resource);
  }, [resource, prepareFrame]);
  return prepareFrame;
}

export function usePersistentTranscriptFallback({ sessionId, ready, activeKey, stream, error, errorContent, loadingLabel, reconnectFromLatest = false }: {
  sessionId: string | null | undefined;
  ready: boolean;
  activeKey: string | null;
  stream: { status: string; synchronizedSessionKey?: string | null; reconnect(options?: { fromLatest?: boolean }): void };
  error: boolean;
  errorContent?: ReactNode;
  loadingLabel: string;
  reconnectFromLatest?: boolean;
}) {
  const [streamErrorSession, setStreamErrorSession] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!ready || stream.synchronizedSessionKey === sessionId) setStreamErrorSession(null);
    else if (stream.status === 'error') setStreamErrorSession(sessionId ?? null);
  }, [ready, sessionId, stream.status, stream.synchronizedSessionKey]);
  const held = Boolean(sessionId && streamErrorSession === sessionId && ready && stream.synchronizedSessionKey !== sessionId);
  const reconnect = () => {
    setStreamErrorSession(null);
    if (reconnectFromLatest) stream.reconnect({ fromLatest: true });
    else stream.reconnect();
  };
  return {
    transcriptFallbackLayout: error || held ? 'content' as const : 'fill' as const,
    transcriptFallback: error ? errorContent : (!ready || stream.synchronizedSessionKey !== activeKey)
      ? held ? <SessionStreamStatus active status="error" reconnect={reconnect}/> : <FrameLoading label={loadingLabel}/>
      : undefined,
  };
}

/** PAS 화면과 Constellation의 영구 세션 대화가 함께 쓰는 연결 상태와 PersistentSessionChatView props. */
export function usePersistentSessionChat({ sessionId, activated, error, errorContent, loadingLabel, cursorScope, onConnectionError, isNodeConnected, isMobile, storeScope }: {
  sessionId: string | undefined;
  activated: boolean;
  error: boolean;
  errorContent?: ReactNode;
  loadingLabel: string;
  cursorScope: string;
  onConnectionError?: () => void;
  isNodeConnected(nodeId: string): boolean;
  isMobile: boolean;
  storeScope?: ChatSessionStoreScope;
}) {
  const store = storeScope?.store ?? useDashboardStore;
  const activeSessionKey = useStore(store, state => state.activeSessionKey);
  const activeSessionSummary = useStore(store, state => state.activeSessionSummary);
  const displaySettings = useStore(store, state => state.persistentSessionDisplaySettings);
  const chatReady = Boolean(sessionId && activated && activeSessionKey === sessionId && activeSessionSummary?.agentSessionId === sessionId);
  const stream = useSessionProvider({ sessionKey: chatReady ? activeSessionKey : null, getSessionProvider: () => orchestratorSessionProvider, active: chatReady, cursorScope, onConnectionError, ...(storeScope ? { store: storeScope.store } : {}) });
  const fallback = usePersistentTranscriptFallback({ sessionId, ready: chatReady, activeKey: activeSessionKey, stream, error, errorContent, loadingLabel, reconnectFromLatest: Boolean(storeScope) });
  const inputDisabled = !chatReady || error || !activeSessionSummary?.nodeId || !isNodeConnected(activeSessionSummary.nodeId);
  const showWorkDetails = Boolean(sessionId)
    && displaySettings !== null
    && displaySettings.sessionId === sessionId
    && displaySettings.showWorkDetails;
  return {
    chatReady,
    stream,
    inputDisabled,
    chatProps: {
      chatInputDisabled: inputDisabled,
      fileUploadUrl: chatReady && !inputDisabled && activeSessionSummary?.nodeId ? `/api/attachments/sessions?nodeId=${encodeURIComponent(activeSessionSummary.nodeId)}` : undefined,
      historyEnabled: chatReady && stream.synchronizedSessionKey === activeSessionKey,
      loadDisplaySettings: chatReady,
      showRuntimeStrips: !isMobile && showWorkDetails,
      ...fallback,
    },
  };
}
