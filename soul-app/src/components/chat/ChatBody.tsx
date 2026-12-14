// This lifecycle hub stays together to share the history/SSE queues, viewport
// and composer refs; pure projection and input logic already live in owners.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  Text,
  Platform,
  LayoutAnimation,
  UIManager,
  type FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type LayoutRectangle,
} from 'react-native';
import {
  useChatStore,
  createOptimisticUserEvent,
} from '../../store/chatStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useSessionStore } from '../../store/sessionStore';
import { createApiClient } from '../../api/client';
import type { SessionEvent } from '../../api/types';
import type { ChatRenderItem } from './groupChatEvents';
import { makeStyles } from './ChatBody.styles';
import { useSearchArrivalScroll } from './useSearchArrivalScroll';
import { useChatHistoryPagination } from './useChatHistoryPagination';
import { PERSISTENT_HISTORY_EVENT_TYPES } from '../../api/persistentHistoryEventTypes';
import { useChatBottomFollow } from './useChatBottomFollow';
import { usePersistentChatDisplaySettings } from './usePersistentChatDisplaySettings';
import { useTokens } from '../../theme';
import { ChatScrollAnchorContext } from './ChatScrollAnchor';
import { ChatEventList } from './ChatEventList';
import { useChatRenderItems } from './useChatRenderItems';
import { useChatSseStream } from './useChatSseStream';
import { captureAuthScope, useAuthScopeGeneration } from '../../lib/auth-scope';
import { AppKeyboardAvoidingView } from '../AppKeyboardAvoidingView';
import { findChatFocusAnchor, isChatFocusPresent, resolveChatFocusEventId } from './chatSearchAnchor';
import { resolveSearchChatFocus } from '../../../../packages/search-contract/src/search_focus';
import { useSearchStore } from '../../store/searchStore';
import { SearchArrivalRecordCard } from './SearchArrivalRecordCard';
import { SessionStoryPanel } from './SessionStoryPanel';
import { useAppForegroundLifecycle } from '../../hooks/useAppForegroundLifecycle';
import type { ChatInputComposerHandle } from './ChatInputComposer';
import { useEnsureSessionCached } from '../../hooks/useEnsureSessionCached';
import { ChatUiControllerProvider, type AppendGeneratedText } from '../chat-ui/ChatUiControllerProvider';
import { ChatUiInputComposer } from '../chat-ui/ChatUiInputComposer';
import { FailedMessageList } from './PendingMessageBubble';
import { useCachedChatTail, useOutboxMessages, withQueuedMessages } from '../../lib/optimistic/chat-view';

interface Props {
  inputComposerRef?: React.RefObject<ChatInputComposerHandle | null>;
  /** 표시할 세션 ID. undefined면 빈 상태 패널을 그린다. */
  sessionId: string | undefined;
  /** 실제 화면에 표시되는 동안만 상세 REST/SSE를 연다. mount된 UI state는 보존한다. */
  active?: boolean;
  /** 같은 세션을 읽는 보조 뷰는 공유 SSE 연결의 lifecycle을 소유하지 않는다. */
  ownsSessionConnection?: boolean;
  /** inputRow가 보장할 최소 paddingBottom. iPad 패널 내부 home-indicator 보호에 사용한다. */
  minimumBottomPadding?: number;
  focusEventId?: number | null;
  /** 검색 결과에서 기존 세션 스토리 패널을 펼치는 일회성 요청. */
  storyOpenRequestId?: number | null;
  storyExpanded?: boolean;
  onStoryExpandedChange?: (expanded: boolean) => void;
  onStoryAvailableChange?: (available: boolean) => void;
  onFocusEventHandled?: (sessionId: string, eventId: number) => void;
  onStoryOpenRequestHandled?: () => void;
  /** 같은 채팅 부품을 원고형으로 표시한다. 기본 채팅은 기존 모양을 유지한다. */
  presentation?: 'default' | 'manuscript';
  hideCardStatusTimelineRows?: boolean;
  showWorkDetails?: boolean;
  showSessionAuxiliary?: boolean;
  onComposerLayout?: (anchorLayout: LayoutRectangle, composerBox: LayoutRectangle) => void;
  /** 키보드가 이 채팅 열과 겹치는 높이. */
  onKeyboardOverlapChange?: (overlap: number) => void;
  onOpenReportCard?: (cardId: string) => void;
}

if (
  Platform.OS === 'android' &&
  UIManager.setLayoutAnimationEnabledExperimental
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const EMPTY_EVENTS: SessionEvent[] = [];

/**
 * 채팅 본문 — 메시지 리스트 + 입력창 + 첨부.
 *
 * react-navigation 의존 없음 (헤더 설정은 부모가 담당).
 * - 폰: ChatScreen이 useLayoutEffect로 nav 헤더 설정 후 ChatBody 본문만 렌더.
 * - 태블릿: ChatPane이 자체 인라인 헤더를 그린 뒤 ChatBody 본문만 렌더.
 *
 * 책임 구조 (refactor 260509.02):
 * - history pagination(F-A·F-B·F-D·F-H 가드 포함) → useChatHistoryPagination 훅
 * - 송신 흐름 → useChatSendFlow 훅
 * - 첨부 → useChatAttachments 훅
 * - SSE 머지 게이트 → sseGate.handleSessionSseEvent
 * - ChatBody는 lifecycle hub(첫 prompt + viewport reset + SSE 큐 reset),
 *   useSSEStream 배선, JSX(키보드 회피 + FlatList + 입력창)에 집중.
 */
export function ChatBody({
  sessionId,
  active = true,
  ownsSessionConnection = true,
  minimumBottomPadding = 0,
  focusEventId = null,
  storyOpenRequestId = null,
  storyExpanded,
  onStoryExpandedChange,
  onStoryAvailableChange,
  onFocusEventHandled,
  onStoryOpenRequestHandled,
  presentation = 'default',
  hideCardStatusTimelineRows,
  showWorkDetails,
  showSessionAuxiliary = true,
  onComposerLayout, onKeyboardOverlapChange,
  onOpenReportCard,
  inputComposerRef,
}: Props) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => makeStyles(t, presentation), [t, presentation]);

  const serverUrl = useSettingsStore((s) => s.serverUrl);
  const scopeGeneration = useAuthScopeGeneration();
  const authScope = useMemo(() => captureAuthScope(), [scopeGeneration]);
  // lastEventIdBySession은 의도적으로 구독하지 않는다 — urlBuilder가 매 connect 시
  // useChatStore.getState()로 최신값을 직접 읽으므로 변경마다 SSE를 재연결할 필요가 없다.
  // 세션 전환은 connectionKey: sessionId로 따로 트리거한다.
  const storedEvents = useChatStore((s) =>
    sessionId ? s.eventsBySession[sessionId] ?? EMPTY_EVENTS : EMPTY_EVENTS,
  );
  const streamingSlots = useChatStore((s) =>
    sessionId ? s.streamingSlotsBySession[sessionId] : undefined,
  );
  const outbox = useOutboxMessages(sessionId);
  const deliveryFailureRefresh = useChatStore((s) =>
    sessionId ? s.deliveryFailureRefreshBySession[sessionId] ?? 0 : 0,
  );
  const setDeliveryFailures = useChatStore((s) => s.setDeliveryFailures);
  const requestDeliveryFailureRefresh = useChatStore((s) => s.requestDeliveryFailureRefresh);
  const mergeEvents = useChatStore((s) => s.mergeEvents);
  const setLastEventId = useChatStore((s) => s.setLastEventId);
  const setStreamingEvent = useChatStore((s) => s.setStreamingEvent);
  const replaceAssistantStreamingEvents = useChatStore(
    (s) => s.replaceAssistantStreamingEvents,
  );
  const finalizeStreamingEvent = useChatStore((s) => s.finalizeStreamingEvent);
  const clearStreamingEvent = useChatStore((s) => s.clearStreamingEvent);
  const clearStreamingEvents = useChatStore((s) => s.clearStreamingEvents);
  const clearSession = useChatStore((s) => s.clearSession);
  const applyClaudeRuntimeEvent = useChatStore((s) => s.applyClaudeRuntimeEvent);

  const session = useSessionStore((s) =>
    sessionId ? s.sessions[sessionId] : undefined,
  );
  const { agentSessionId, nodeId, agentName, agentPortraitUrl, displayName, userName, userPortraitUrl } = session ?? {};
  // Preview and timestamp updates do not change message presentation or actions.
  const messageSession = useMemo(() => agentSessionId === undefined ? undefined : {
    agentSessionId, nodeId, agentName, agentPortraitUrl, displayName: displayName ?? null, userName, userPortraitUrl,
  }, [agentSessionId, nodeId, agentName, agentPortraitUrl, displayName, userName, userPortraitUrl]);
  const [snapshotGeneration, setSnapshotGeneration] = useState(0);
  const [latestFocusKey, setLatestFocusKey] = useState<string | null>(null);
  const [findMoreToken, setFindMoreToken] = useState(0);
  const [visibleItemKeys, setVisibleItemKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const arrival = useSearchStore((s) => s.arrival);
  const searchQuery = useSearchStore((s) => s.query);
  const clearArrival = useSearchStore((s) => s.clearArrival);
  const arrivalBelongs = arrival !== null && arrival.sessionId === sessionId;
  const arrivalValid = arrivalBelongs && arrival.query === searchQuery;
  const arrivalFocus = arrivalValid && arrival !== null
    ? resolveSearchChatFocus(arrival.eventId, arrival.eventType)
    : null;
  const arrivalSession = useRef<string | undefined>(undefined);
  if (arrivalSession.current !== sessionId) arrivalSession.current = undefined;
  const handleViewableItemsChanged = useCallback((keys: string[]) => {
    setVisibleItemKeys(new Set(keys));
  }, []);
  const handleFindMore = useCallback(() => {
    setFindMoreToken((token) => token + 1);
  }, []);
  const appForeground = useAppForegroundLifecycle();
  const composerActive = active && appForeground;
  const detailedNetworkActive = composerActive && ownsSessionConnection;
  const ownsSessionConnectionRef = useRef(ownsSessionConnection);
  ownsSessionConnectionRef.current = ownsSessionConnection;
  const localComposerRef = useRef<ChatInputComposerHandle>(null);
  const composerRef = inputComposerRef ?? localComposerRef;
  const appendGeneratedText = useCallback<AppendGeneratedText>((targetSessionId, text) =>
    composerRef.current?.appendGeneratedText(targetSessionId, text) ?? { ok: false, reason: 'not_ready' }, []);
  const handleRetryPending = useCallback((eventId: string) => composerRef.current?.retryPending(eventId), []);
  const handleRestorePending = useCallback((eventId: string) => composerRef.current?.restorePending(eventId), []);
  const handleRemovePending = useCallback((eventId: string) => {
    if (sessionId) useChatStore.getState().removeOutboxMessage(sessionId, eventId);
  }, [sessionId]);
  const handleRetryFailedDelivery = useCallback(
    (message: { text: string; attachmentPaths: readonly string[] }) =>
      composerRef.current?.retryFailedDelivery(message),
    [],
  );
  const handleRestoreFailedDelivery = useCallback(
    (text: string) => composerRef.current?.restoreFailedDelivery(text),
    [],
  );

  // FlatList ref — history pagination과 bottom follow가 같은 viewport를 제어한다.
  const flatListRef = useRef<FlatList<ChatRenderItem>>(null);
  // SSE 재연결 후 history_sync 도착 전(catchup 구간) 여부. 초기값 true: 첫 연결도
  // catchup으로 시작한다(빈 catchup이면 history_sync가 즉시 도착해 false로 전환).
  const isCatchingUpRef = useRef(true);
  // F-B: historyLoadingRef=true 동안 도착한 라이브 SSE를 적재하는 큐 — sseGate.ts 정본.
  // history 훅의 loadHistoryPage finally 블록의 flushQueuedSseEvents가 일괄 머지하여
  // mergeEvents 동시 layout pass race를 차단한다.
  const pendingLiveQueueRef = useRef<Array<{ event: SessionEvent; eid: string }>>([]);
  const pendingCatchupQueueRef = useRef<Array<{ event: SessionEvent; eid: string }>>([]);
  const detailStreamFailureRef = useRef<(error: unknown) => void>(
    () => undefined,
  );
  const pendingSnapshotBaselineRef = useRef<{
    sessionId: string;
    cursor: string | null;
    commitRecovery: () => boolean;
  } | null>(null);

  const api = useMemo(
    () => (serverUrl ? createApiClient(serverUrl, { authScope }) : null),
    [authScope, serverUrl]
  );

  // 카드 #1524: 사람 발신 전달 실패 목록은 채팅 열림(상세 네트워크 활성)·앱 foreground
  // 복귀·상세 SSE 재연결·전역 session_delivery_failed 신호에서 다시 읽는다.
  useEffect(() => {
    if (!api || !sessionId || !detailedNetworkActive) return;
    // 예전 시험 대역처럼 이 보조 조회를 정의하지 않은 클라이언트는 건너뛴다.
    // 실제 createApiClient는 늘 정의하고, 실패해도 대화는 그대로 쓴다.
    const request = api.getDeliveryFailures?.(sessionId);
    if (!request) return;
    let cancelled = false;
    void request
      .then((rows) => {
        if (cancelled) return;
        const failures: Record<string, string> = {};
        for (const row of rows) {
          if (typeof row?.input_id !== 'string' || row.input_id.length === 0) continue;
          failures[row.input_id] = typeof row.reason === 'string' ? row.reason : '';
        }
        setDeliveryFailures(sessionId, failures);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, sessionId, detailedNetworkActive, deliveryFailureRefresh, setDeliveryFailures]);

  const handleChatStreamOpen = useCallback(() => {
    if (sessionId) requestDeliveryFailureRefresh(sessionId);
  }, [sessionId, requestDeliveryFailureRefresh]);
  const { persistentDisplaySettings, turnUsageMode } = usePersistentChatDisplaySettings(
    api, detailedNetworkActive, sessionId, ownsSessionConnection,
  );
  useEnsureSessionCached(ownsSessionConnection ? api : null, sessionId);

  const commitPendingSnapshotBaseline = useCallback(
    (committedSessionId: string) => {
      const pending = pendingSnapshotBaselineRef.current;
      if (!pending || pending.sessionId !== committedSessionId) return;
      try {
        if (!pending.commitRecovery()) {
          pendingSnapshotBaselineRef.current = null;
          return;
        }
        if (pending.cursor) {
          setLastEventId(committedSessionId, pending.cursor);
        }
        pendingSnapshotBaselineRef.current = null;
      } catch (error) {
        pendingSnapshotBaselineRef.current = null;
        detailStreamFailureRef.current(error);
      }
    },
    [setLastEventId],
  );
  const failDetailStream = useCallback((error: unknown) => {
    detailStreamFailureRef.current(error);
  }, []);

  // 검색 표적이 지금 store에 있으면 지금처럼 그 자리로 가고, 없으면 크롤 대신
  // 서버의 around 창을 받는다. 「최신으로」를 누른 뒤에는 같은 표적으로 다시
  // 앵커하지 않도록 키를 잠근다.
  const anchorTarget = sessionId === undefined
    ? null
    : arrival !== null && arrivalBelongs
      ? (arrivalValid && arrivalFocus?.eventId != null
        ? {
            eventId: arrivalFocus.eventId,
            target: arrivalFocus.target,
            requestKey: `arrival:${arrival.eventId}:${arrival.query}:${arrival.requestId}`,
          }
        : null)
      : focusEventId != null
        ? { eventId: focusEventId, target: 'event' as const, requestKey: `focus:${focusEventId}` }
        : null;
  const anchorKey = anchorTarget === null || sessionId === undefined
    ? null
    : [sessionId, anchorTarget.eventId, anchorTarget.requestKey, findMoreToken].join(':');
  const anchorPresent = anchorTarget === null
    ? true
    : isChatFocusPresent(storedEvents, anchorTarget.eventId, anchorTarget.target);
  const anchorRequest = sessionId !== undefined
    && anchorTarget !== null
    && anchorKey !== null
    && !anchorPresent
    && latestFocusKey !== anchorKey
    ? { sessionId, eventId: anchorTarget.eventId, key: anchorKey }
    : null;

  // history pagination 책임을 훅에 위임 (F-A·F-B·F-D·F-H 가드 포함).
  // 본 훅의 useEffect[sessionId, api, authScope]는 본 컴포넌트의 useEffect보다 *먼저* 발화한다
  // (훅 등록이 컴포넌트 effect 등록보다 앞서기 때문). 기존 events는 유지하고 fetch 응답은
  // mergeEvents dedup/정렬에 맡겨 세션 재진입 blank frame을 만들지 않는다.
  const {
    historyLoading,
    reachedTop,
    mvcpEnabled,
    hasFetchError,
    archiveThawing,
    archiveUnavailable,
    retryFromError,
    retryArchiveFromStart,
    requestOlder,
    onScroll,
    historyLoadingRef,
    anchorMode,
    anchorWindowSize,
    anchorFailedEventId,
    historyCursor,
    newerCursor,
    newerLoading,
    newerError,
    requestNewer,
    returnToLatest,
  } = useChatHistoryPagination({
    api,
    sessionId,
    ...(presentation === 'manuscript'
      ? { timelineEventTypes: PERSISTENT_HISTORY_EVENT_TYPES }
      : {}),
    snapshotGeneration,
    active: detailedNetworkActive,
    authScope,
    mergeEvents,
    setLastEventId,
    flatListRef,
    arrivalSession,
    pendingLiveQueueRef,
    isCatchingUpRef,
    triggerAnimation: () =>
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut),
    applyStateOnlyEvent: applyClaudeRuntimeEvent,
    onInitialPageCommitted: commitPendingSnapshotBaseline,
    onAsyncCommitError: failDetailStream,
    anchorRequest,
    clearSession,
  });
  // 앵커 창은 저장 꼬리(chat_tail)로 남기지 않는다. 합류한 뒤에만 다시 쓴다.
  const events = useCachedChatTail(sessionId, storedEvents, {
    disabled: anchorMode || anchorRequest !== null,
  });

  const resetToSnapshot = useCallback((
    baselineCursor: string | null,
    commitRecovery: () => boolean,
  ) => {
    if (!sessionId) return;
    historyLoadingRef.current = true;
    pendingLiveQueueRef.current = [];
    pendingCatchupQueueRef.current = [];
    pendingSnapshotBaselineRef.current = {
      sessionId,
      cursor: baselineCursor,
      commitRecovery,
    };
    clearSession(sessionId);
    setSnapshotGeneration((generation) => generation + 1);
  }, [clearSession, historyLoadingRef, sessionId]);

  // 세션 변경/마운트 시 lifecycle hub: 첫 prompt 처리 + viewport·input·attachment·SSE 큐 reset.
  // history pagination reset(historyCursor·reachedTop·mvcpEnabled·frontier·retry 등)은
  // useChatHistoryPagination 내부 effect[sessionId, api, authScope]가 처리한다.
  useEffect(() => {
    if (!ownsSessionConnection || !sessionId) return;
    // 새 세션 진입이라면 NewSessionSheet가 보관해 둔 첫 prompt를 optimistic으로 머지.
    // (기존 세션 진입이면 pending이 비어 있어 no-op)
    // 빈 문자열은 호출자(NewSessionSheet)가 prompt.trim().length > 0 가드로 차단하므로
    // 여기서는 truthy 체크로 충분 (방어적 가드).
    // 시나리오 B(SSE 선도착) 처리는 mergeEvents가 가드하므로 여기서는 무조건 호출.
    const pendingText = useChatStore
      .getState()
      .consumePendingFirstMessage(sessionId);
    if (pendingText) {
      useChatStore
        .getState()
        .setPendingOptimistic(
          sessionId,
          createOptimisticUserEvent(pendingText, 'user_message'),
        );
    }
    // F-B: 세션 전환 시 이전 세션의 큐가 새 세션 mergeEvents에 오염되는 것을 차단한다.
    // 시나리오: 세션 A historyLoading=true 도중 세션 B로 전환 → A의 라이브 SSE가 큐 적재
    // → A finally가 flushQueuedSseEvents 호출 시 sessionId는 이미 B → mergeEvents(B, A의 events) 오염.
    // 새 세션 진입 시점에 ref를 비워 같은 ChatBody 인스턴스 안의 cross-session 누수를 차단.
    pendingLiveQueueRef.current = [];
    pendingCatchupQueueRef.current = [];
    pendingSnapshotBaselineRef.current = null;
    clearStreamingEvents(sessionId);
    // sendError 리셋은 useChatSendFlow가 sessionId 변경 시 자동 처리한다 (정본 이동에 따른 책임 이동).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownsSessionConnection, sessionId, api]);

  useEffect(() => {
    return () => {
      if (ownsSessionConnectionRef.current && sessionId) clearStreamingEvents(sessionId);
    };
  }, [sessionId, clearStreamingEvents]);

  useChatSseStream({
    api,
    sessionId,
    active: detailedNetworkActive,
    anchorMode,
    ownsSessionConnection,
    scopeGeneration,
    isCatchingUpRef,
    historyLoadingRef,
    pendingLiveQueueRef,
    pendingCatchupQueueRef,
    resetToSnapshot,
    mergeEvents,
    setLastEventId,
    setStreamingEvent,
    replaceAssistantStreamingEvents,
    clearStreamingEvent,
    finalizeStreamingEvent,
    applyClaudeRuntimeEvent,
    streamFailureRef: detailStreamFailureRef,
    onStreamOpen: handleChatStreamOpen,
  });

  const { reversedItems: renderedItems, bottomFollowItemKey } = useChatRenderItems({
    events,
    // 앵커 창 끝에는 생각 중 표시·스트리밍 슬롯·보내는 중 말풍선을 그리지 않는다.
    pendingOptimistic: anchorMode ? undefined : outbox.first,
    streamingSlots: anchorMode ? undefined : streamingSlots,
    sessionStatus: anchorMode ? undefined : session?.status,
    persistentDisplaySettings,
    presentation,
    hideCardStatusTimelineRows,
    showWorkDetails,
    turnUsageMode,
  });
  const reversedItems = useMemo(
    () => withQueuedMessages(
      renderedItems,
      anchorMode ? undefined : outbox.first,
      anchorMode ? [] : outbox.queued,
    ),
    [anchorMode, renderedItems, outbox],
  );
  const effectiveFocusEventId = arrival !== null && arrivalBelongs
    ? arrivalValid && arrivalFocus?.eventId != null
      ? resolveChatFocusEventId(reversedItems, arrivalFocus.eventId, arrivalFocus.target)
      : null
    : focusEventId;
  const focusAnchor = effectiveFocusEventId == null
    ? null
    : findChatFocusAnchor(reversedItems, effectiveFocusEventId);
  const focusEventIndex = focusAnchor == null
    ? -1
    : reversedItems.findIndex((item) => item.key === focusAnchor.itemKey);
  const highlightedItemKey = focusAnchor?.itemKey ?? null;
  const focusedToolEventId = focusAnchor?.toolStartEventId ?? null;
  const focusKey = effectiveFocusEventId == null
    ? null
    : [
        sessionId,
        effectiveFocusEventId,
        arrivalBelongs ? '' : focusEventId ?? '',
        arrival?.eventId ?? '',
        arrival?.query ?? '',
        arrival?.requestId ?? '',
        findMoreToken,
      ].join(':');
  // around 조회가 실패해 최신으로 물러난 표적만 원문 카드로 대신한다. 「최신으로」를
  // 눌러 같은 표적의 앵커를 그만둔 뒤에는 카드도 띄우지 않는다.
  const focusExhausted = focusKey !== null
    && anchorTarget !== null
    && anchorFailedEventId != null
    && anchorFailedEventId === anchorTarget.eventId
    && latestFocusKey !== anchorKey;
  const outsideList = highlightedItemKey !== null
    && focusEventIndex >= 0
    && !visibleItemKeys.has(highlightedItemKey);
  const missingRecordEventId = arrivalBelongs ? arrival?.eventId ?? null : focusEventId;
  const showMissingRecord = sessionId !== undefined
    && effectiveFocusEventId != null
    && focusEventIndex < 0
    && !historyLoading
    && (focusExhausted || reachedTop);
  if (focusEventIndex >= 0) arrivalSession.current = sessionId;

  const {
    requestBottomFollow,
    showNewMessage,
    suspendBottomFollow,
    holdReadingPosition,
    onScrollOffsetChange,
    onContentSizeChange,
    onLayout: onListLayout,
  } = useChatBottomFollow({
    flatListRef,
    sessionId,
    bottomItemKey: bottomFollowItemKey,
    presentation,
    ready: !historyLoading,
    followEnabled: !anchorMode,
  });

  useEffect(() => {
    if (arrivalBelongs && arrival !== null && arrival.query !== searchQuery) {
      clearArrival(sessionId);
    }
  }, [arrival, arrivalBelongs, clearArrival, searchQuery, sessionId]);

  // 표적이 사라지면(도착 처리·검색어 변경·다른 세션) 「최신으로」 잠금도 푼다.
  useEffect(() => {
    if (anchorKey === null) setLatestFocusKey(null);
  }, [anchorKey]);

  useEffect(() => {
    if (!active && sessionId) clearArrival(sessionId);
  }, [active, clearArrival, sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    return () => { useSearchStore.getState().clearArrival(sessionId); };
  }, [sessionId]);

  const {
    arrivalRef, onOffset, outside,
    jump: handleJumpToMatch, failed: handleScrollToIndexFailed, drag: onScrollBeginDrag,
  } = useSearchArrivalScroll({
    list: flatListRef,
    sessionId,
    eventId: effectiveFocusEventId,
    request: active ? focusKey : null,
    index: focusEventIndex,
    item: reversedItems[focusEventIndex],
    query: arrivalValid ? arrival?.query : undefined,
    suspend: suspendBottomFollow,
    handled: onFocusEventHandled,
  });

  const handleReturnToLatest = useCallback(() => {
    if (anchorKey !== null) setLatestFocusKey(anchorKey);
    clearArrival(sessionId);
    if (sessionId && effectiveFocusEventId != null) {
      onFocusEventHandled?.(sessionId, effectiveFocusEventId);
    }
    // 첫 쪽을 받은 뒤 바닥으로 가도록 검색 도착 소유를 놓아 준다.
    arrivalSession.current = undefined;
    returnToLatest();
  }, [
    anchorKey,
    clearArrival,
    effectiveFocusEventId,
    onFocusEventHandled,
    returnToLatest,
    sessionId,
  ]);

  const handleComposerBottomFollow = useCallback(() => {
    if (anchorMode) handleReturnToLatest();
    else requestBottomFollow();
  }, [anchorMode, handleReturnToLatest, requestBottomFollow]);

  // 앵커 모드는 위아래 끝을 같은 onScroll 거리로 잡는다. inverted 목록의 offset 0은 새 쪽 끝,
  // 콘텐츠 끝은 옛 쪽 끝이다. 한 번 받은 뒤에는 끝에서 물러났다가 다시 올 때만 다음 페이지를 받아
  // 연쇄 수신을 막는다.
  const newerArmedRef = useRef(true);
  useEffect(() => {
    newerArmedRef.current = true;
  }, [anchorMode, newerCursor]);
  const olderArmedRef = useRef(true);
  useEffect(() => {
    olderArmedRef.current = true;
  }, [anchorMode, historyCursor]);
  const handleListScroll = useCallback((
    event: NativeSyntheticEvent<NativeScrollEvent>,
  ) => {
    const offset = event.nativeEvent.contentOffset.y;
    onOffset(offset);
    onScrollOffsetChange(offset);
    onScroll(event);
    if (!anchorMode) return;
    if (offset > 24) {
      newerArmedRef.current = true;
    } else if (offset <= 10 && newerArmedRef.current) {
      newerArmedRef.current = false;
      requestNewer();
    }
    const { contentSize, layoutMeasurement } = event.nativeEvent;
    const fromOldest = contentSize.height - layoutMeasurement.height - offset;
    if (fromOldest > layoutMeasurement.height) {
      olderArmedRef.current = true;
    } else if (olderArmedRef.current) {
      olderArmedRef.current = false;
      requestOlder();
    }
  }, [anchorMode, onOffset, onScroll, onScrollOffsetChange, requestNewer, requestOlder]);

  if (!sessionId) {
    return (
      <View style={[styles.container, styles.emptyState]}>
        <Text style={styles.emptyIcon}>💬</Text>
        <Text style={styles.emptyTitle}>{translate('app-chat:empty.noChat')}</Text>
        <Text style={styles.emptyDesc}>
          {translate('app-chat:empty.pickSession')}
        </Text>
      </View>
    );
  }

  return (
    <AppKeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      onOverlapChange={onKeyboardOverlapChange}
    >
      <ChatUiControllerProvider inherited={!!inputComposerRef} sessionId={sessionId} appendGeneratedText={appendGeneratedText}>
      {showSessionAuxiliary ? <SessionStoryPanel
        presentation={presentation}
        sessionId={sessionId}
        api={api}
        openRequestId={storyOpenRequestId}
        storyExpanded={storyExpanded}
        onStoryExpandedChange={onStoryExpandedChange}
        onStoryAvailableChange={onStoryAvailableChange}
        onOpenRequestHandled={onStoryOpenRequestHandled}
      /> : null}

      {showMissingRecord && missingRecordEventId != null && sessionId !== undefined ? (
        <SearchArrivalRecordCard
          sessionId={sessionId}
          eventId={missingRecordEventId}
          query={arrivalValid && arrival ? arrival.query : ''}
          api={api}
          onFindMore={handleFindMore}
        />
      ) : null}

      <ChatScrollAnchorContext.Provider value={holdReadingPosition}>
        <View style={styles.listArea}>
          <ChatEventList
            flatListRef={flatListRef}
            items={reversedItems}
            onRetryPending={handleRetryPending}
            onRestorePending={handleRestorePending}
            onRetryFailedDelivery={handleRetryFailedDelivery}
            onRestoreFailedDelivery={handleRestoreFailedDelivery}
            session={messageSession}
            sessionId={sessionId}
            api={api}
            styles={styles}
            accentColor={t.colors.accent}
            requestOlder={requestOlder}
            onScroll={handleListScroll}
            onScrollBeginDrag={onScrollBeginDrag}
            historyLoading={historyLoading}
            reachedTop={reachedTop}
            hasFetchError={hasFetchError}
            archiveThawing={archiveThawing}
            archiveUnavailable={archiveUnavailable}
            retryFromError={retryFromError}
            retryArchiveFromStart={retryArchiveFromStart}
            mvcpEnabled={mvcpEnabled}
            anchorMode={anchorMode}
            anchorWindowSize={anchorWindowSize}
            newerLoading={newerLoading}
            newerError={newerError}
            onRetryNewer={requestNewer}
            onPressLatest={handleReturnToLatest}
            highlightedItemKey={highlightedItemKey}
            highlightQuery={arrivalValid && arrival ? arrival.query : undefined}
            focusedToolEventId={focusedToolEventId}
            onViewableItemsChanged={handleViewableItemsChanged}
            onContentSizeChange={onContentSizeChange}
            onLayout={onListLayout}
            onScrollToIndexFailed={handleScrollToIndexFailed}
            presentation={presentation}
            showNewMessage={showNewMessage}
            onPressNewMessage={requestBottomFollow}
            arrivalRef={arrivalRef}
            showJumpToMatch={outside ?? outsideList}
            onJumpToMatch={handleJumpToMatch}
            onOpenReportCard={onOpenReportCard}
          />
        </View>
      </ChatScrollAnchorContext.Provider>

      <FailedMessageList messages={outbox.failed} session={messageSession} presentation={presentation}
        onRetry={handleRetryPending} onRestore={handleRestorePending} onRemove={handleRemovePending} />

      <ChatUiInputComposer
        key={sessionId}
        ref={composerRef}
        sessionId={sessionId}
        sessionStatus={session?.status}
        nodeId={nodeId}
        backend={session?.backend}
        api={api}
        detailedNetworkActive={composerActive}
        appForeground={appForeground}
        minimumBottomPadding={minimumBottomPadding}
        requestBottomFollow={handleComposerBottomFollow}
        presentation={presentation}
        onComposerLayout={onComposerLayout}
      />
      </ChatUiControllerProvider>
    </AppKeyboardAvoidingView>
  );
}
