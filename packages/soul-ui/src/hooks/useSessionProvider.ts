/**
 * Provider-backed detail stream controller.
 *
 * Only the currently visible chat owns a detail SSE. Durable cursors advance after
 * synchronous event processing succeeds, and are retained in the provider-owned cache.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveLanguage } from "@soulstream/i18n";
import { useStore } from "zustand";
import { useDashboardStore } from "../stores/dashboard-store";
import type { DashboardActions, DashboardState } from "../stores/dashboard-store-types";
import type { StoreApi } from "zustand/vanilla";
import type { SoulSSEEvent } from "../shared/types";
import type { SessionStorageProvider } from "../providers/types";
import type { DetailCursorStore } from "../providers/detail-cursor-store";
import { BATCH_SIZE, BATCH_FLUSH_MS } from "../lib/event-batch";

const PROCESSING_RETRY_BASE_MS = 1_000;
const PROCESSING_RETRY_MAX_MS = 30_000;
const PROCESSING_RECOVERY_STABLE_MS = 30_000;
const TREE_CACHE_LIMIT = 15;

type ChatStore = StoreApi<DashboardState & DashboardActions>;
type TreeSnapshot = Pick<
  DashboardState,
  "tree" | "processingCtx" | "claudeRuntime" | "treeVersion" | "chatPrependedCount" | "lastEventId" | "historyCursor"
>;

const treeCache = new Map<string, TreeSnapshot>();
const treeOwners = new WeakMap<DashboardState["processingCtx"], string>();
const treeKey = (cursorScope: string, sessionKey: string) => `${cursorScope}\0${sessionKey}`;

function rememberTree(state: DashboardState): void {
  // 앵커 창은 그 세션의 최신 위치가 아니다. 캐시하지 않아 돌아오면 최신부터 다시 읽는다.
  if (state.chatAnchorMode !== null) return;
  const owner = treeOwners.get(state.processingCtx);
  if (!owner || !state.tree) return;
  const { tree, processingCtx, claudeRuntime, treeVersion, chatPrependedCount, lastEventId, historyCursor } = state;
  treeCache.delete(owner);
  treeCache.set(owner, { tree, processingCtx, claudeRuntime, treeVersion, chatPrependedCount, lastEventId, historyCursor });
  if (treeCache.size > TREE_CACHE_LIMIT) treeCache.delete(treeCache.keys().next().value!);
}

/** Takes the entry out first so saving the departing tree cannot evict it. */
function takeTree(cursorScope: string, sessionKey: string, cursors?: DetailCursorStore): TreeSnapshot | null {
  const key = treeKey(cursorScope, sessionKey);
  const snapshot = treeCache.get(key);
  treeCache.delete(key);
  if (!snapshot || (snapshot.lastEventId > 0 && cursors?.get(cursorScope, sessionKey) === 0)) return null;
  return snapshot;
}

function restoreTree(chatStore: ChatStore, snapshot: TreeSnapshot): void {
  chatStore.setState((state) => {
    const historyResetVersion = state.historyResetVersion + 1;
    return {
      ...snapshot,
      historyResetVersion,
      treeVersion: snapshot.treeVersion + 1,
      historyCursor: snapshot.historyCursor && { ...snapshot.historyCursor, historyResetVersion },
    };
  });
}

export interface UseSessionProviderOptions {
  sessionKey: string | null;
  /** Provider/server/user identity. Provider identity itself is isolated by its owned store. */
  cursorScope: string;
  /** Optional transcript store; omitted by existing single-chat surfaces. */
  store?: StoreApi<DashboardState & DashboardActions>;
  /** Hidden chat surfaces do not fetch or subscribe. */
  active?: boolean;
  getSessionProvider: () => SessionStorageProvider;
  /** Recheck auth after a real session stream connection error. */
  onConnectionError?: () => void;
}

export type SessionProviderConnectionStatus = "disconnected" | "connecting" | "connected" | "error";

interface QueuedEvent {
  event: SoulSSEEvent;
  eventId: number;
  generation: number;
}

interface DetailSource {
  sessionKey: string | null;
  cursorScope: string;
  provider: SessionStorageProvider | null;
}

interface ActiveDetailConnection {
  generation: number;
  disconnect: () => void;
}

export function useSessionProvider(options: UseSessionProviderOptions) {
  const {
    sessionKey,
    cursorScope,
    store,
    active = true,
    getSessionProvider,
    onConnectionError,
  } = options;

  const chatStore = store ?? useDashboardStore;
  const processEvents = useStore(chatStore, (state) => state.processEvents);
  const clearTree = useStore(chatStore, (state) => state.clearTree);
  const clearTreeRef = useRef(clearTree);
  clearTreeRef.current = clearTree;
  const processEventsRef = useRef(processEvents);
  processEventsRef.current = processEvents;
  const { t, i18n } = useTranslation();
  const noticeTextRef = useRef({ t, language: resolveLanguage(i18n.resolvedLanguage, []) });
  noticeTextRef.current = { t, language: resolveLanguage(i18n.resolvedLanguage, []) };

  const [status, setStatus] = useState<SessionProviderConnectionStatus>("disconnected");
  const [synchronizedSessionKey, setSynchronizedSessionKey] = useState<string | null>(null);
  const [reconnectVersion, setReconnectVersion] = useState(0);

  const generationRef = useRef(0);
  const effectRanRef = useRef(false);
  const sourceRef = useRef<DetailSource>({
    sessionKey: null,
    cursorScope,
    provider: null,
  });
  const localCommittedCursorRef = useRef(0);
  const eventQueueRef = useRef<QueuedEvent[]>([]);
  const preSyncTextSnapshotRef = useRef<QueuedEvent | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drainTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processingRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processingRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processingFailureAttemptRef = useRef(0);
  const processingFailureBoundaryRef = useRef<number | null>(null);
  const activeConnectionRef = useRef<ActiveDetailConnection | null>(null);
  const onConnectionErrorRef = useRef(onConnectionError);
  onConnectionErrorRef.current = onConnectionError;

  const clearTimersAndQueue = useCallback(() => {
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    if (drainTimerRef.current) clearTimeout(drainTimerRef.current);
    if (processingRetryTimerRef.current) clearTimeout(processingRetryTimerRef.current);
    if (processingRecoveryTimerRef.current) clearTimeout(processingRecoveryTimerRef.current);
    flushTimerRef.current = null;
    drainTimerRef.current = null;
    processingRetryTimerRef.current = null;
    processingRecoveryTimerRef.current = null;
    eventQueueRef.current.length = 0;
    preSyncTextSnapshotRef.current = null;
  }, []);

  const disconnectActiveConnection = useCallback((generation: number) => {
    const activeConnection = activeConnectionRef.current;
    if (!activeConnection || activeConnection.generation !== generation) return;
    activeConnectionRef.current = null;
    activeConnection.disconnect();
  }, []);

  const committedCursor = useCallback((
    store: DetailCursorStore | undefined,
    scope: string,
    key: string,
  ): number => store?.get(scope, key) ?? localCommittedCursorRef.current, []);

  const commitCursor = useCallback((
    store: DetailCursorStore | undefined,
    scope: string,
    key: string,
    cursor: number,
  ): number => {
    if (store) return store.commit(scope, key, cursor);
    if (Number.isFinite(cursor) && cursor > localCommittedCursorRef.current) {
      localCommittedCursorRef.current = cursor;
    }
    return localCommittedCursorRef.current;
  }, []);

  const drainQueue = useCallback(() => {
    const generation = generationRef.current;
    const queue = eventQueueRef.current;
    while (queue.length > 0 && queue[0].generation !== generation) queue.shift();
    if (queue.length === 0) return;

    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = null;

    const chunk: QueuedEvent[] = [];
    while (chunk.length < BATCH_SIZE && queue[0]?.generation === generation) {
      chunk.push(queue.shift()!);
    }
    if (chunk.length === 0) return;

    const source = sourceRef.current;
    const key = source.sessionKey;
    if (!key) return;
    const shownSessionKey = chatStore.getState().activeSessionKey;
    if (shownSessionKey && shownSessionKey !== key) return;

    // 앵커 모드 동안 라이브 이벤트는 대화에 붙이지 않고, history_sync 마커만 동기화
    // 신호로 통과시킨다. 커서와 lastEventId도 진행시키지 않는다.
    const anchorMode = chatStore.getState().chatAnchorMode;
    if (anchorMode !== null && anchorMode.sessionId === key) {
      const markers = chunk
        .filter(({ event }) => event.type === "history_sync")
        .map(({ event, eventId }) => ({ event, eventId }));
      if (markers.length > 0) {
        try {
          processEventsRef.current(markers, noticeTextRef.current);
          treeOwners.set(chatStore.getState().processingCtx, treeKey(source.cursorScope, key));
        } catch (error) {
          console.error("[useSessionProvider] Failed to process anchor sync marker:", error);
        }
      }
      if (markers.length > 0 && generationRef.current === generation) {
        preSyncTextSnapshotRef.current = null;
        setSynchronizedSessionKey(key);
      }
      if (queue[0]?.generation === generation) {
        drainTimerRef.current = setTimeout(() => {
          drainTimerRef.current = null;
          drainQueue();
        }, 0);
      }
      return;
    }

    const resetMarkerIndex = chunk.findIndex(
      (item) => item.event.type === "history_sync" && item.event.reset_required === true,
    );
    const resetMarker = resetMarkerIndex >= 0 ? chunk[resetMarkerIndex] : undefined;
    const preservedSnapshot = preSyncTextSnapshotRef.current?.generation === generation
      ? preSyncTextSnapshotRef.current
      : null;
    const eventsToProcess = resetMarker
      ? [
          ...(preservedSnapshot
            ? [{ event: preservedSnapshot.event, eventId: preservedSnapshot.eventId }]
            : []),
          ...chunk.slice(resetMarkerIndex).map(({ event, eventId }) => ({ event, eventId })),
        ]
      : chunk.map(({ event, eventId }) => ({ event, eventId }));
    if (resetMarker) {
      clearTreeRef.current();
      chatStore.setState((state) => ({
        historyResetVersion: state.historyResetVersion + 1,
      }));
    }

    try {
      processEventsRef.current(
        eventsToProcess,
        noticeTextRef.current,
      );
      treeOwners.set(chatStore.getState().processingCtx, treeKey(source.cursorScope, key));
    } catch (error) {
      console.error("[useSessionProvider] Failed to process detail events:", error);
      // processEvents mutates its tree/context before committing the Zustand
      // projection, so a thrown chunk cannot safely share either that context
      // or its physical stream with later events. Fence the callback now (the
      // effect cleanup may run later), reset the durable history buffer, and
      // reconnect from the unchanged provider-owned committed cursor.
      treeCache.delete(treeKey(source.cursorScope, key));
      const failedBoundary = chunk.reduce((boundary, item) => {
        const historyBoundary = item.event.type === "history_sync"
          ? item.event.last_event_id ?? 0
          : 0;
        return Math.max(boundary, item.eventId, historyBoundary);
      }, 0);
      processingFailureBoundaryRef.current = Math.max(
        processingFailureBoundaryRef.current ?? 0,
        failedBoundary,
      );
      if (processingRecoveryTimerRef.current) {
        clearTimeout(processingRecoveryTimerRef.current);
        processingRecoveryTimerRef.current = null;
      }
      disconnectActiveConnection(generation);
      generationRef.current += 1;
      clearTimersAndQueue();
      clearTreeRef.current();
      chatStore.setState((state) => ({
        historyResetVersion: state.historyResetVersion + 1,
      }));
      setSynchronizedSessionKey(null);
      setStatus("error");
      const retryGeneration = generationRef.current;
      const retryDelay = Math.min(
        PROCESSING_RETRY_BASE_MS
          * 2 ** Math.min(processingFailureAttemptRef.current, 5),
        PROCESSING_RETRY_MAX_MS,
      );
      processingFailureAttemptRef.current += 1;
      processingRetryTimerRef.current = setTimeout(() => {
        processingRetryTimerRef.current = null;
        if (generationRef.current !== retryGeneration) return;
        setReconnectVersion((value) => value + 1);
      }, retryDelay);
      return;
    }
    const store = source.provider?.detailCursorStore;
    let maxCursor = committedCursor(store, source.cursorScope, key);
    let sawHistorySync = false;
    for (const item of chunk) {
      if (item.eventId > maxCursor) maxCursor = item.eventId;
      if (item.event.type === "history_sync") {
        sawHistorySync = true;
        maxCursor = Math.max(maxCursor, item.event.last_event_id ?? 0);
      }
    }
    commitCursor(store, source.cursorScope, key, maxCursor);

    const failedBoundary = processingFailureBoundaryRef.current;
    if (failedBoundary !== null && failedBoundary > 0 && maxCursor >= failedBoundary) {
      processingFailureAttemptRef.current = 0;
      processingFailureBoundaryRef.current = null;
      if (processingRecoveryTimerRef.current) {
        clearTimeout(processingRecoveryTimerRef.current);
        processingRecoveryTimerRef.current = null;
      }
    } else if (failedBoundary === 0 && !processingRecoveryTimerRef.current) {
      const recoveryGeneration = generationRef.current;
      processingRecoveryTimerRef.current = setTimeout(() => {
        processingRecoveryTimerRef.current = null;
        if (generationRef.current !== recoveryGeneration) return;
        processingFailureAttemptRef.current = 0;
        processingFailureBoundaryRef.current = null;
      }, PROCESSING_RECOVERY_STABLE_MS);
    }

    if (sawHistorySync && generationRef.current === generation) {
      preSyncTextSnapshotRef.current = null;
      setSynchronizedSessionKey(key);
    }

    if (queue[0]?.generation === generation) {
      drainTimerRef.current = setTimeout(() => {
        drainTimerRef.current = null;
        drainQueue();
      }, 0);
    }
  }, [chatStore, clearTimersAndQueue, commitCursor, committedCursor, disconnectActiveConnection]);

  const enqueueEvent = useCallback((
    event: SoulSSEEvent,
    eventId: number,
    generation: number,
  ) => {
    if (generation !== generationRef.current) return;
    const anchorMode = chatStore.getState().chatAnchorMode;
    if (
      anchorMode !== null
      && anchorMode.sessionId === sourceRef.current.sessionKey
      && event.type !== "history_sync"
    ) {
      return;
    }
    const queued = { event, eventId, generation };
    if (event.type === "text_snapshot") preSyncTextSnapshotRef.current = queued;
    eventQueueRef.current.push(queued);
    if (eventQueueRef.current.length >= BATCH_SIZE) {
      drainQueue();
      return;
    }
    if (!flushTimerRef.current && !drainTimerRef.current) {
      flushTimerRef.current = setTimeout(() => {
        flushTimerRef.current = null;
        drainQueue();
      }, BATCH_FLUSH_MS);
    }
  }, [chatStore, drainQueue]);

  useEffect(() => chatStore.subscribe((state, previousState) => {
    const anchorMode = state.chatAnchorMode;
    if (anchorMode !== null && anchorMode !== previousState.chatAnchorMode) {
      // 앵커 진입 순간의 옛 최신 위치 캐시는 이 대화의 위치가 아니다.
      treeCache.delete(treeKey(sourceRef.current.cursorScope, anchorMode.sessionId));
    }
    const { activeSessionKey } = state;
    if (activeSessionKey === previousState.activeSessionKey) return;
    const { cursorScope: scope, provider } = sourceRef.current;
    const snapshot = activeSessionKey && !treeOwners.has(chatStore.getState().processingCtx)
      ? takeTree(scope, activeSessionKey, provider?.detailCursorStore)
      : null;
    rememberTree(previousState);
    if (snapshot) restoreTree(chatStore, snapshot);
  }), [chatStore]);

  useEffect(() => {
    const previous = sourceRef.current;
    const sourceChanged = previous.sessionKey !== sessionKey
      || previous.cursorScope !== cursorScope;

    generationRef.current += 1;
    const generation = generationRef.current;
    clearTimersAndQueue();
    const provider = sessionKey && active ? getSessionProvider() : previous.provider;
    const reopened = !effectRanRef.current;
    effectRanRef.current = true;

    if (sourceChanged) {
      processingFailureAttemptRef.current = 0;
      processingFailureBoundaryRef.current = null;
      if (previous.cursorScope !== cursorScope) {
        previous.provider?.detailCursorStore?.clearScope(previous.cursorScope);
      }
      const shown = chatStore.getState();
      const targetKey = sessionKey ?? shown.activeSessionKey;
      // 앵커 창은 treeCache에 남기지 않는다(진입 때 지운다). 그 탓에 같은 세션을 다른
      // 화면(원고형 PAS)에서 다시 열면 캐시 스냅숏이 없어 대화가 최신으로 되돌아간다.
      // 그때는 스토어에 그대로 남아 있는 앵커 창을 이어 쓴다. 다른 세션으로 갔다 돌아오는
      // 길은 아래 세션 전환 구독이 캐시 없음을 보고 최신부터 다시 읽는다.
      const anchorWindowHeld = targetKey !== null
        && shown.activeSessionKey === targetKey
        && shown.chatAnchorMode?.sessionId === targetKey
        && shown.historyCursor?.sessionId === targetKey;
      if (!targetKey || reopened || treeOwners.get(shown.processingCtx) !== treeKey(cursorScope, targetKey)) {
        const snapshot = targetKey && !anchorWindowHeld
          ? takeTree(cursorScope, targetKey, provider?.detailCursorStore)
          : null;
        rememberTree(shown);
        if (snapshot) {
          restoreTree(chatStore, snapshot);
        } else if (!anchorWindowHeld) {
          clearTree();
          if (shown.historyCursor !== null) {
            // clearTree also removes the cursor snapshot. Invalidate the buffer
            // generation so a remount that already read that snapshot refetches.
            chatStore.setState((state) => ({
              historyResetVersion: state.historyResetVersion + 1,
            }));
          }
        }
      }
      localCommittedCursorRef.current = 0;
      setSynchronizedSessionKey(null);
    }

    if (!sessionKey || !active || !provider) {
      processingFailureAttemptRef.current = 0;
      processingFailureBoundaryRef.current = null;
      sourceRef.current = { sessionKey, cursorScope, provider: previous.provider };
      setStatus("disconnected");
      setSynchronizedSessionKey(null);
      return;
    }

    sourceRef.current = { sessionKey, cursorScope, provider };
    const store = provider.detailCursorStore;
    const owned = treeKey(cursorScope, sessionKey);
    const held = chatStore.getState();
    if (!held.activeSessionKey || held.activeSessionKey === sessionKey) {
      treeOwners.set(held.processingCtx, owned);
      treeCache.delete(owned);
    }
    const treeCursor = treeOwners.get(held.processingCtx) === owned ? held.lastEventId : 0;
    const committed = committedCursor(store, cursorScope, sessionKey);
    const initialLastEventId = treeCursor > 0 && committed > 0
      ? Math.min(treeCursor, committed)
      : treeCursor || committed;
    setStatus("connecting");
    setSynchronizedSessionKey(null);

    const handleStatus = (nextStatus: "connecting" | "connected" | "error") => {
      if (generation !== generationRef.current) return;
      if (nextStatus === "connecting") {
        // Every physical connection starts with replay/snapshot. Suppress raw
        // detail notifications until its history_sync marker; the global feed
        // stream remains the canonical all-session notification plane.
        chatStore.getState().processingCtx.historySynced = false;
      }
      setStatus(nextStatus);
      if (nextStatus === "error") {
        try {
          onConnectionErrorRef.current?.();
        } catch (error) {
          console.error("[useSessionProvider] Connection error callback failed:", error);
        }
      }
    };

    let unsubscribe: (() => void) | null = null;
    let disconnectRequested = false;
    let disconnected = false;
    const disconnect = () => {
      if (disconnected) return;
      disconnectRequested = true;
      if (!unsubscribe) return;
      disconnected = true;
      const close = unsubscribe;
      unsubscribe = null;
      close();
    };
    activeConnectionRef.current = { generation, disconnect };

    unsubscribe = provider.subscribe(
      sessionKey,
      (event, eventId) => enqueueEvent(event, eventId, generation),
      handleStatus,
      {
        lastEventId: initialLastEventId,
        getLastEventId: () => committedCursor(store, cursorScope, sessionKey),
      },
    );
    if (disconnectRequested) disconnect();

    return () => {
      disconnectActiveConnection(generation);
      generationRef.current += 1;
      clearTimersAndQueue();
    };
  // getSessionProvider callbacks are commonly inline. cursorScope is the explicit source identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    active,
    clearTimersAndQueue,
    clearTree,
    chatStore,
    committedCursor,
    cursorScope,
    disconnectActiveConnection,
    enqueueEvent,
    reconnectVersion,
    sessionKey,
  ]);

  const reconnect = useCallback(({ fromLatest = false }: { fromLatest?: boolean } = {}) => {
    if (!sessionKey) return;
    if (fromLatest) {
      const { cursorScope: scope, provider } = sourceRef.current;
      disconnectActiveConnection(generationRef.current);
      generationRef.current += 1;
      clearTimersAndQueue();
      provider?.detailCursorStore?.delete(scope, sessionKey);
      localCommittedCursorRef.current = 0;
      treeCache.delete(treeKey(scope, sessionKey));
      clearTree();
      chatStore.setState((state) => ({
        historyResetVersion: state.historyResetVersion + 1,
      }));
    }
    processingFailureAttemptRef.current = 0;
    processingFailureBoundaryRef.current = null;
    if (processingRetryTimerRef.current) {
      clearTimeout(processingRetryTimerRef.current);
      processingRetryTimerRef.current = null;
    }
    if (processingRecoveryTimerRef.current) {
      clearTimeout(processingRecoveryTimerRef.current);
      processingRecoveryTimerRef.current = null;
    }
    setSynchronizedSessionKey(null);
    setReconnectVersion((value) => value + 1);
  }, [sessionKey, chatStore, clearTree, clearTimersAndQueue, disconnectActiveConnection]);

  return { status, reconnect, synchronizedSessionKey };
}
