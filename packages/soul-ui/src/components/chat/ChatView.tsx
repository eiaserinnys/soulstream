import { intlLocale, resolveLanguage } from "@soulstream/i18n";
/**
 * ChatView - SSE 이벤트를 시간순 채팅 로그로 표시
 * 500줄 초과: 기존 채팅 렌더·follow·검색·입력의 소유 경계를 유지하는 국소 이력 로드 수리입니다.
 *
 * 트리를 flat 메시지 리스트로 변환하여 DM 스타일 채팅 UI로 렌더링한다.
 * 하단에 ChatInput을 배치하여 인터벤션/리줌 메시지를 전송한다.
 *
 * Phase 4 재설계:
 * - react-virtuoso + `alignToBottom + followOutput="auto"` 로 "첫 paint가 이미 최하단" 을 달성.
 *   이동 궤적 없이 하단 고정.
 * - prepend는 `firstItemIndex -= N`: 기본 행은 store count, 원고형 행은 투영 후 증가량.
 * - 과거 로드는 startReached/viewport geometry/수동 재시도가 하나의 controller를 사용.
 * - focusEventId 하이라이트는 `itemsRendered` 콜백과 렌더 뒤 도착한 요청의 effect에서 Virtuoso 행 key로 찾는다.
 * - 세션 전환은 Virtuoso `key={activeSessionKey}` 재마운트로 처리.
 *
 * Follow mode: 새 메시지 도착 시 자동 스크롤 follow/unfollow 토글.
 * Tool grouping: 연속된 tool 메시지를 접기/펼치기 그룹으로 묶어 표시.
 */

import { useTranslation } from "react-i18next";
import { retainEqualValue } from "../../lib/structural-sharing";
import type { ChatMessage } from "../../lib/flatten-tree";
import { useMemo, useRef, useEffect, useState, useCallback, useLayoutEffect, type ReactNode, type RefObject } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { ArrowDown, ArrowDownToLine } from "lucide-react";
import { useDashboardStore, type ChatSessionStoreScope } from "../../stores/dashboard-store";
import { DashboardIconCap } from "../DashboardIconCap";
import { FrameLoading } from "../FrameLoading";
import { ChatStoreScopeProvider, useChatFlattenTree, useChatStore, useChatStoreApi } from "../../stores/chat-store-scope";
import { projectPersistentTurnUsage } from "../../lib/persistent-turn-usage-projection";
import { projectPersistentWorkDetails } from "../../lib/persistent-work-details-projection";
import { projectChatOutputAttachments } from "../../lib/chat-output-attachment-projection";
import { fetchDeliveryFailures } from "../../lib/delivery-failures";
import { projectManuscriptAssignedCardContexts } from "../../lib/assigned-card-context-projection";
import { placeTurnSummariesAtCompleteCaptions } from "../../lib/turn-summary-projection";
import {
  projectManuscriptMessages,
  projectManuscriptSilentResponses,
} from "../../lib/manuscript-agent-message-projection";
import { projectPersistentChatDisplayMessages } from "../../lib/persistent-jev-candidates";
import { projectHiddenInputTurns } from "../../lib/persistent-cache-keepalive";
import { ChatInput } from "../ChatInput";
import { fetchSessionEventRecord, useLlmContext } from "./hooks";
import { groupManuscriptMessages, groupMessages } from "../../lib/grouping";
import { VirtualizedItem } from "./VirtualizedItem";
import { ChatManuscriptList, ChatManuscriptFooter, isManuscriptNarration, manuscriptActivityNarrationIds, manuscriptItemSpacingClass } from "./ChatManuscriptList";
import { useMessageHistoryBuffer, VIEWPORT_FILL_MARGIN_PX } from "./useMessageHistoryBuffer";
import { hasFilledHistoryViewport } from "./ChatView.viewport-geometry";
import {
  areMessageGroupsRenderEqual,
  findFocusIndex,
  findToolEventIdByUseId,
  focusToolItemNodeId,
  getBottomScrollLocation,
  getInitialTopMostItemIndex,
  hasNewMessageTailChange,
  messageOrGroupKey,
  resolveFocusEventId,
  toolGroupExpansionKey,
  toolResultToolUseId,
} from "./ChatView.reverse-helpers";
import { useChatLogicalInsertionCoordinate } from "./useChatLogicalInsertionCoordinate";
import { useChatViewportRetention } from "./useChatViewportRetention";
import {
  resolveFollowOutput,
  shouldScrollToBottomOnTreeChange,
} from "./ChatView.follow-helpers";
import { ChatRuntimeCompactStrips } from "./ChatRuntimeCompactStrips";
import { ChatScrollAnchorContext, type HoldChatRowPosition } from "./ChatScrollAnchor";
import { useNoticeInputLines } from "./NoticeInputRow";
import { useChatTypography } from "./useChatTypography";
import { buildChatTimelineItems, type ChatTimelineItem } from "./ChatView.thinking-indicator";
import { ChatHistoryStatus } from "./ChatHistoryStatus";
import { SearchOriginalRecord } from "./SearchOriginalRecord";
import type { PendingChatSend } from "../../stores/dashboard-store-types";
import type { PendingChatSendActions } from "./pending-chat-send";
import { ChatUiControllerProvider, ChatUiOperationsBridge } from "../chat-ui/ChatUiControllerProvider";
import type { ChatUiComposerHandle, RegisterGeneratedTextActions } from "../chat-ui/chat-ui-composer";
import { collapseReportTimeline } from "@soulstream/wire-schema/persistent-report";

export interface ChatViewProps {
  registerChatUiOperations?: import('../chat-ui/chat-ui-composer').RegisterChatUiOperations;
  registerGeneratedTextActions?: RegisterGeneratedTextActions;
  chatInputDisabled?: boolean;
  fileUploadUrl?: string;
  historyEnabled?: boolean;
  transcriptFallback?: ReactNode;
  /** Status text shares the list gutter; boxed content aligns with the composer. */
  transcriptFallbackLayout?: "status" | "content" | "fill";
  showRuntimeStrips?: boolean;
  hideCardStatusTimelineRows?: boolean;
  presentation?: "default" | "manuscript";
  showWorkDetails?: boolean;
  composerAnchorRef?: RefObject<HTMLDivElement | null>;
  /** Optional in-memory session scope for a second, independent transcript. */
  storeScope?: ChatSessionStoreScope;
  /** Receives only LLM continuation session changes from this transcript. */
  onSessionChange?: (sessionId: string) => void;
  /** Rendered above the list, above the original-record row, in every list state. */
  listHeader?: ReactNode;
  /** Receives the element that carries the arrival ring, or null when the ring goes away. */
  onFocusRingTarget?: (el: HTMLElement | null) => void;
}

// 맨 아래에 떠서 말풍선 위에 놓이는 「최신으로」·「새 메시지」 알약. 반투명 유리는 파란 말풍선이나
// 흰 말풍선 위에서 글자 대비와 가장자리를 잃으므로 outline 단추와 같은 불투명 표면 토큰을 쓴다.
const FLOATING_PILL_CLASS =
  "pointer-events-auto col-start-2 justify-self-center rounded-full border border-input bg-popover shadow-xs px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground";

function isGenerationDivider(item: ChatTimelineItem): boolean {
  return item.type === "single" && item.msg.treeNodeType === "generation_started";
}

// 초점 대상 행은 Virtuoso 행 key로 찾고, 스크롤 상자의 보이는 영역과 겹치는지로 화면 안을 판정한다.
function findFocusRowElement(
  scroller: HTMLElement | null,
  targetKey: string,
  toolItemNodeId: string | null,
): HTMLElement | null {
  const targetRow = Array.from(
    scroller?.querySelectorAll<HTMLElement>("[data-chat-item-key]") ?? [],
  ).find((row) => row.dataset.chatItemKey === targetKey);
  if (targetRow && toolItemNodeId !== null) {
    // 항목이 아직 그려지지 않았으면 묶음 컨테이너에 고리를 붙이지 않는다.
    // 항목이 그려진 뒤의 렌더 신호에서 그 항목에 붙인다.
    return Array.from(
      targetRow.querySelectorAll<HTMLElement>("[data-chat-tool-item]"),
    ).find((el) => el.dataset.chatToolItem === toolItemNodeId) ?? null;
  }
  return targetRow?.querySelector<HTMLElement>("[data-tree-node-id]") ?? null;
}

function isRowInScrollViewport(row: HTMLElement, scroller: HTMLElement): boolean {
  const rowRect = row.getBoundingClientRect();
  const viewportRect = scroller.getBoundingClientRect();
  return rowRect.bottom > viewportRect.top && rowRect.top < viewportRect.bottom;
}

function focusScrollDelta(row: HTMLElement, scroller: HTMLElement): number {
  const view = scroller.getBoundingClientRect();
  let target = row.getBoundingClientRect();
  if (target.height > view.height) {
    const ranges = globalThis.CSS?.highlights?.get("search-result");
    const match = ranges && Array.from(ranges).find(range => row.contains(range.startContainer));
    if (!(match instanceof Range)) return target.top - view.top;
    target = match.getBoundingClientRect();
  }
  if (target.top >= view.top - 1 && target.bottom <= view.bottom + 1) return 0;
  return (target.top + target.bottom - view.top - view.bottom) / 2;
}

function canNestedScrollerConsumeVerticalInput(
  target: EventTarget | null,
  outerScroller: HTMLElement | null,
  deltaY: number,
): boolean {
  if (!(target instanceof Element) || outerScroller === null || deltaY === 0) {
    return false;
  }
  let candidate: HTMLElement | null = target instanceof HTMLElement
    ? target
    : target.parentElement;
  while (candidate !== null && candidate !== outerScroller) {
    if (candidate.scrollHeight > candidate.clientHeight) {
      const overflowY = window.getComputedStyle(candidate).overflowY;
      const acceptsUserScroll = overflowY === "auto"
        || overflowY === "scroll"
        || overflowY === "overlay";
      if (acceptsUserScroll) {
        if (deltaY < 0 && candidate.scrollTop > 0.5) return true;
        if (
          deltaY > 0
          && candidate.scrollTop + candidate.clientHeight < candidate.scrollHeight - 0.5
        ) return true;
      }
    }
    candidate = candidate.parentElement;
  }
  return false;
}

export function ChatView(props: ChatViewProps = {}) {
  const content = <ChatViewContent {...props} />;
  return props.storeScope ? (
    <ChatStoreScopeProvider scope={props.storeScope}>{content}</ChatStoreScopeProvider>
  ) : content;
}

function ChatViewContent({
  chatInputDisabled = false,
  fileUploadUrl,
  historyEnabled = true,
  transcriptFallback,
  transcriptFallbackLayout = "status",
  showRuntimeStrips = true,
  hideCardStatusTimelineRows = false,
  presentation = "default",
  showWorkDetails: showWorkDetailsOverride,
  composerAnchorRef,
  onSessionChange,
  listHeader,
  onFocusRingTarget,
  registerGeneratedTextActions: registerExternalGeneratedActions,
  registerChatUiOperations,
}: Omit<ChatViewProps, "storeScope"> = {}) {
  const { t, i18n } = useTranslation();
  const language = resolveLanguage(i18n.resolvedLanguage, []);
  const locale = intlLocale(language);
  const tree = useChatStore((s) => s.tree);
  const treeVersion = useChatStore((s) => s.treeVersion);
  const activeSessionKey = useChatStore((s) => s.activeSessionKey);
  const chatAnchorMode = useChatStore((s) => s.chatAnchorMode);
  const anchorActive = chatAnchorMode !== null && chatAnchorMode.sessionId === activeSessionKey;
  const persistentSessionDisplaySettings = useChatStore((s) => s.persistentSessionDisplaySettings);
  const pendingChatSends = useDashboardStore((s) => (
    activeSessionKey ? s.pendingChatSends[activeSessionKey] : undefined
  ));
  const reportedDeliveryFailures = useDashboardStore((s) => (
    activeSessionKey ? s.deliveryFailuresBySession[activeSessionKey] : undefined
  ));
  const [dismissedFailures, setDismissedFailures] = useState<ReadonlySet<string>>(() => new Set());
  const deliveryFailures = useMemo(() => reportedDeliveryFailures && dismissedFailures.size > 0
    ? Object.fromEntries(Object.entries(reportedDeliveryFailures).filter(([inputId]) => !dismissedFailures.has(inputId)))
    : reportedDeliveryFailures, [dismissedFailures, reportedDeliveryFailures]);
  const handleDismissDelivery = useCallback((inputId: string) => {
    setDismissedFailures((current) => new Set(current).add(inputId));
  }, []);
  const deliveryFailureRefresh = useDashboardStore((s) => (
    activeSessionKey ? s.deliveryFailureRefreshBySession[activeSessionKey] ?? 0 : 0
  ));
  const setDeliveryFailures = useDashboardStore((s) => s.setDeliveryFailures);
  const activeSessionSummary = useChatStore((s) => s.activeSessionSummary);
  const requestedFocusEventId = useChatStore((s) => (
    s.focusEventSessionId === null || s.focusEventSessionId === s.activeSessionKey
      ? s.focusEventId
      : null
  ));
  const focusEventTarget = useChatStore((s) => s.focusEventTarget);
  const focusEventRequestId = useChatStore((s) => s.focusEventRequestId);
  const requestedHighlightedEventId = useChatStore((s) => (
    s.highlightedEventSessionId === null || s.highlightedEventSessionId === s.activeSessionKey
      ? s.highlightedEventId
      : null
  ));
  const highlightedEventTarget = useChatStore((s) => s.highlightedEventTarget);
  const highlightedEventRequestId = useChatStore((s) => s.highlightedEventRequestId);
  const settleFocusHighlight = useChatStore((s) => s.settleFocusHighlight);
  const clearFocusHighlight = useChatStore((s) => s.clearFocusHighlight);
  const focusClearRequestId = useChatStore((s) => s.focusClearRequestId);
  const chatStore = useChatStoreApi();
  const flattenMessages = useChatFlattenTree();
  const generatedTextActionsRef = useRef<ChatUiComposerHandle | null>(null);
  const registerGeneratedTextActions = useCallback<RegisterGeneratedTextActions>(handle => {
    generatedTextActionsRef.current = handle;
    registerExternalGeneratedActions?.(handle);
  }, [registerExternalGeneratedActions]);
  const appendGeneratedText = useCallback<ChatUiComposerHandle['appendGeneratedText']>((sessionId, text) =>
    generatedTextActionsRef.current?.appendGeneratedText(sessionId, text) ?? { ok: false, reason: "unavailable" }, []);
  const pendingSendActionsRef = useRef<PendingChatSendActions | null>(null);
  const registerPendingSendActions = useCallback((actions: PendingChatSendActions | null) => {
    pendingSendActionsRef.current = actions;
  }, []);
  const handlePendingRetry = useCallback((pending: PendingChatSend) => {
    if (activeSessionKey) {
      pendingSendActionsRef.current?.retry(activeSessionKey, pending);
      generatedTextActionsRef.current?.focusInput?.();
    }
  }, [activeSessionKey]);
  const handlePendingRestore = useCallback((pending: PendingChatSend) => {
    if (activeSessionKey) {
      pendingSendActionsRef.current?.restore(activeSessionKey, pending);
      generatedTextActionsRef.current?.focusInput?.();
    }
  }, [activeSessionKey]);
  const handlePendingDismiss = useCallback((pending: PendingChatSend) => {
    if (activeSessionKey) {
      useDashboardStore.getState().removePendingChatSend(activeSessionKey, pending.id);
      generatedTextActionsRef.current?.focusInput?.();
    }
  }, [activeSessionKey]);
  const handleRetryDelivery = useCallback((message: { text: string; attachmentPaths: readonly string[] }) => {
    if (activeSessionKey) {
      pendingSendActionsRef.current?.retryDelivery(activeSessionKey, message);
      generatedTextActionsRef.current?.focusInput?.();
    }
  }, [activeSessionKey]);
  const handleRestoreDelivery = useCallback((text: string) => {
    if (activeSessionKey) {
      pendingSendActionsRef.current?.restoreDelivery(activeSessionKey, text);
      generatedTextActionsRef.current?.focusInput?.();
    }
  }, [activeSessionKey]);
  const setFocusEventId = useChatStore((s) => s.setFocusEventId);
  /**
   * 채팅창 좌표 정본 — store에서 직접 select.
   *
   * processHistoryEvents가 기본 grouped 차분만큼 atomic 갱신한다.
   * 원고형은 아래 좌표 훅에서 투영된 행 증가량으로 바꾼다.
   * 같은 set() 안에서 tree와 함께 갱신되므로 1렌더 사이클 정합이 보장된다.
   */
  const chatPrependedCount = useChatStore((s) => s.chatPrependedCount);
  const {chatFontSize,chatTypographyStyle}=useChatTypography();
  const llmContext = useLlmContext();

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const isManuscript = presentation === "manuscript";
  const turnUsageMode = persistentSessionDisplaySettings?.sessionId === activeSessionKey
    ? persistentSessionDisplaySettings.turnUsageMode ?? "collapsed"
    : "collapsed";
  const showWorkDetails = showWorkDetailsOverride ?? (persistentSessionDisplaySettings?.sessionId === activeSessionKey
    ? persistentSessionDisplaySettings.showWorkDetails
    : true);
  const flattenedMessages = useMemo(
    () => flattenMessages(tree, { includePersistentTurnUsage: isManuscript, hideCardStatusTimelineRows, text: { t, language } }),
    [flattenMessages, hideCardStatusTimelineRows, isManuscript, language, t, tree, treeVersion],
  );
  const messages = useMemo(
    () => projectChatOutputAttachments(flattenedMessages),
    [flattenedMessages],
  );
  const hiddenInputProjection = useMemo(
    () => projectHiddenInputTurns(isManuscript
      ? projectManuscriptAssignedCardContexts(placeTurnSummariesAtCompleteCaptions(messages))
      : messages),
    [isManuscript, messages],
  );
  const transcriptMessages = useMemo(
    () => {
      if (!isManuscript) return hiddenInputProjection.messages;
      const silentResponsesFiltered = projectManuscriptSilentResponses(hiddenInputProjection.messages);
      return projectPersistentTurnUsage(
        projectPersistentWorkDetails(silentResponsesFiltered, showWorkDetails),
        turnUsageMode,
        locale,
        t,
      );
    },
    [isManuscript, hiddenInputProjection, locale, showWorkDetails, t, turnUsageMode],
  );
  const previousVisibleMessages = useRef<ChatMessage[] | undefined>(undefined);
  const visibleMessages = useMemo(
    () => {
      const visible = projectPersistentChatDisplayMessages(
        transcriptMessages,
        persistentSessionDisplaySettings?.sessionId === activeSessionKey
          ? {
            show_generation_separator: persistentSessionDisplaySettings.showGenerationSeparator,
            show_jev_candidates: persistentSessionDisplaySettings.showJevCandidates,
          }
          : null,
      );
      const projected = isManuscript ? projectManuscriptMessages(visible) : visible;
      const collapsed = collapseReportTimeline(projected, {
        lineOf: (message) => message.reportTimeline ?? null,
        closuresOf: (message) => message.reportTimelineClosures ?? null,
        isConversation: (message) => message.role === "user"
          || message.role === "intervention"
          || (message.role === "assistant" && message.treeNodeType !== "thinking"),
        withStatus: (message, status) => ({ ...message, reportTimeline: { ...message.reportTimeline!, status } }),
        withLine: (message, reportTimeline) => ({ ...message, reportTimeline }),
      });
      const retained = retainEqualValue(previousVisibleMessages.current, collapsed);
      previousVisibleMessages.current = retained;
      return retained;
    },
    [isManuscript, transcriptMessages, persistentSessionDisplaySettings, activeSessionKey],
  );
  const manuscriptGrouped = useMemo(
    () => (isManuscript ? groupManuscriptMessages(visibleMessages) : null),
    [isManuscript, visibleMessages],
  );
  const activityNarrationIds = useMemo(
    () => (manuscriptGrouped === null ? new Set<string>() : manuscriptActivityNarrationIds(manuscriptGrouped)),
    [manuscriptGrouped],
  );
  const grouped = useMemo(
    () => {
      if (manuscriptGrouped === null) return groupMessages(visibleMessages);
      return showWorkDetails
        ? manuscriptGrouped
        : manuscriptGrouped.filter((item) => item.type !== "activity-group");
    },
    [manuscriptGrouped, showWorkDetails, visibleMessages],
  );
  const chatStatus = activeSessionSummary?.status ?? "unknown";
  const timelineItems = useMemo(
    () => buildChatTimelineItems(
      grouped,
      visibleMessages,
      chatStatus,
      // 앵커 모드에서는 창 밖의 "생각 중"·"보내는 중" 말풍선을 끝에 그리지 않는다.
      anchorActive ? [] : pendingChatSends,
      hiddenInputProjection.suppressStreaming || anchorActive,
    ),
    [anchorActive, grouped, visibleMessages, chatStatus, pendingChatSends, hiddenInputProjection.suppressStreaming],
  );
  const [toolLookup, setToolLookup] = useState<{
    requestId: number;
    toolUseId: string | null;
  } | null>(null);
  const lookup = toolLookup?.requestId === focusEventRequestId ? toolLookup : null;
  const needsLookup = requestedFocusEventId !== null
    && focusEventTarget !== "session"
    && findFocusIndex(timelineItems, requestedFocusEventId) < 0;
  useEffect(() => {
    if (!needsLookup || activeSessionKey === null || requestedFocusEventId === null) return;
    let cancelled = false;
    void fetchSessionEventRecord(activeSessionKey, requestedFocusEventId)
      .then((record) => toolResultToolUseId(record.event))
      .catch(() => null)
      .then((toolUseId) => {
        if (!cancelled) setToolLookup({ requestId: focusEventRequestId, toolUseId });
      });
    return () => { cancelled = true; };
  }, [activeSessionKey, focusEventRequestId, needsLookup, requestedFocusEventId]);

  const requestedFocusId = needsLookup && lookup?.toolUseId
    ? findToolEventIdByUseId(tree, lookup.toolUseId) ?? requestedFocusEventId
    : requestedFocusEventId;
  const focusEventId = resolveFocusEventId(timelineItems, requestedFocusId, focusEventTarget);
  const highlightedFocusEventId = resolveFocusEventId(
    timelineItems,
    requestedHighlightedEventId,
    highlightedEventTarget,
  );
  const activeFocusEventId = focusEventId ?? highlightedFocusEventId;
  const activeFocusRequestId = focusEventId !== null
    ? focusEventRequestId
    : highlightedEventRequestId;
  const focusGroupKey = activeSessionKey !== null && activeFocusEventId !== null
    ? (() => {
      const index = findFocusIndex(timelineItems, activeFocusEventId);
      const item = index >= 0 ? timelineItems[index] : undefined;
      return item !== undefined && (item.type === "tool-group" || item.type === "activity-group")
        ? toolGroupExpansionKey(activeSessionKey, item)
        : null;
    })()
    : null;

  const { firstItemIndex, recordFirstVisibleKey } =
    useChatLogicalInsertionCoordinate(
      timelineItems,
      activeSessionKey,
      chatPrependedCount,
      isManuscript,
    );
  const bottomScrollLocation = useMemo(
    () => getBottomScrollLocation(timelineItems.length),
    [timelineItems.length],
  );
  const focusIndex = focusEventId === null ? -1 : findFocusIndex(timelineItems, focusEventId);
  // 대화를 다시 그려도(원고형 PAS로 옮겨 가는 등) 도착한 자리는 지속 강조 대상이다.
  // 그 행이 이 창에 있으면 그 자리에서 시작한다.
  const entryFocusIndex = activeFocusEventId === null
    ? -1
    : findFocusIndex(timelineItems, activeFocusEventId);
  const initialTopMostItemIndex = useMemo(
    () => entryFocusIndex >= 0
      ? { index: entryFocusIndex, align: "center" as const }
      : getInitialTopMostItemIndex(timelineItems.length),
    [entryFocusIndex, timelineItems.length],
  );

  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const [isFollowing, setIsFollowing] = useState(true);
  const [showNewMessage, setShowNewMessage] = useState(false);
  const [expandedToolGroups, setExpandedToolGroups] = useState<{
    sessionId: string | null;
    keys: ReadonlySet<string>;
  }>({ sessionId: activeSessionKey, keys: new Set() });
  const [searchMiss, setSearchMiss] = useState<{
    sessionId: string;
    requestId: number;
    eventId: number;
    clearRequestId: number;
  } | null>(null);
  // 도착이 펼친 도구 묶음을 사용자가 다시 접은 요청을 기억한다. 새 도착은 다시 펼친다.
  const [collapsedFocusGroups, setCollapsedFocusGroups] = useState<{
    requestId: number | null;
    keys: ReadonlySet<string>;
  }>({ requestId: null, keys: new Set() });
  const handleToolGroupExpansionChange = useCallback((key: string, expanded: boolean) => {
    setExpandedToolGroups((current) => {
      const keys = current.sessionId === activeSessionKey
        ? new Set(current.keys)
        : new Set<string>();
      if (expanded) keys.add(key);
      else keys.delete(key);
      return { sessionId: activeSessionKey, keys };
    });
    setCollapsedFocusGroups((current) => {
      if (expanded || key !== focusGroupKey || activeFocusRequestId === null) return current;
      const keys = current.requestId === activeFocusRequestId
        ? new Set(current.keys)
        : new Set<string>();
      keys.add(key);
      return { requestId: activeFocusRequestId, keys };
    });
  }, [activeFocusRequestId, activeSessionKey, focusGroupKey]);
  const prevTreeVersion = useRef(treeVersion);
  const prevVisibleItemsRef = useRef(timelineItems);
  // ref로 effect 내부에서 최신 상태를 참조 (effect deps에서 제거하여 불필요한 재실행 방지)
  const isFollowingRef = useRef(true);
  const noticeInputLines = useNoticeInputLines();
  const isAtBottomRef = useRef(false);
  const handledFocusRef = useRef<number | null>(null);
  const focusedScrollRequestRef = useRef<number | null>(null);
  const focusRingElementsRef = useRef(new Set<HTMLElement>());
  // 고리를 붙인 뒤 짧은 창 동안 높이 보정으로 밀린 대상을 다시 맞춘다. 고리는 창이 닫혀도 남는다.
  const focusAlignWindowRef = useRef<{ requestId: number | null; until: number }>({
    requestId: null,
    until: 0,
  });
  const focusScrollRetryRef = useRef<{
    key: string | null;
    attempts: number;
    frame: number | null;
  }>({ key: null, attempts: 0, frame: null });
  // 앵커 모드 동안 follow/배너/하단 보정을 멈추기 위한 render 최신값 사본.
  const anchorActiveRef = useRef(anchorActive);
  anchorActiveRef.current = anchorActive;
  const bottomFocusedSessionRef = useRef<string | null>(null);
  const initialBottomFocusPendingSessionRef = useRef<string | null>(
    activeSessionKey,
  );
  const prevSessionKeyForFollowRef = useRef<string | null>(activeSessionKey);
  const olderHistoryIntentSessionRef = useRef<string | null>(null);
  const pointerScrollStartRef = useRef<{
    sessionKey: string;
    scrollTop: number;
  } | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const requestOlderRef = useRef<(source?: "automatic" | "manual") => void>(
    () => undefined,
  );
  if (prevSessionKeyForFollowRef.current !== activeSessionKey) {
    prevSessionKeyForFollowRef.current = activeSessionKey;
    bottomFocusedSessionRef.current = null;
    initialBottomFocusPendingSessionRef.current = activeSessionKey;
    olderHistoryIntentSessionRef.current = null;
    pointerScrollStartRef.current = null;
    touchStartYRef.current = null;
    isFollowingRef.current = true;
  }
  useEffect(() => { isFollowingRef.current = isFollowing; }, [isFollowing]);
  const clearOlderHistoryIntent = useCallback(() => {
    olderHistoryIntentSessionRef.current = null;
  }, []);
  const requestOlderDuringExploration = useCallback((scroller: HTMLElement | null) => {
    if (
      activeSessionKey === null
      || olderHistoryIntentSessionRef.current !== activeSessionKey
      || (scroller !== null && scroller.scrollTop > 800)
    ) return;
    requestOlderRef.current("automatic");
  }, [activeSessionKey]);
  const handleUserViewportInput = useCallback((event: Event) => {
    if (activeSessionKey === null) return;
    const scroller = event.currentTarget instanceof HTMLElement
      ? event.currentTarget
      : null;
    // 사용자가 직접 스크롤하면 아직 도착하지 않은 요청의 과거 읽기만 멈춘다.
    // 이미 붙은 고리는 지속 강조로 남아 스크롤을 따라가지 않는다.
    const endShownFocusOnUserScroll = () => {
      focusAlignWindowRef.current = { requestId: null, until: 0 };
      const focus = chatStore.getState();
      if (
        focus.focusEventId !== null
        && focus.focusEventSessionId === activeSessionKey
      ) setFocusEventId(null);
    };
    const markOlderExploration = () => {
      endShownFocusOnUserScroll();
      olderHistoryIntentSessionRef.current = activeSessionKey;
      initialBottomFocusPendingSessionRef.current = null;
      bottomFocusedSessionRef.current = activeSessionKey;
      isFollowingRef.current = false;
      setIsFollowing(false);
      requestOlderDuringExploration(scroller);
    };

    if (event.type === "pointerdown") {
      if (scroller === null || event.target !== scroller) {
        pointerScrollStartRef.current = null;
        return;
      }
      clearOlderHistoryIntent();
      pointerScrollStartRef.current = {
        sessionKey: activeSessionKey,
        scrollTop: scroller.scrollTop,
      };
      return;
    }
    if (event.type === "pointerup" || event.type === "pointercancel") {
      pointerScrollStartRef.current = null;
      return;
    }
    if (event.type === "scroll") {
      const pointerStart = pointerScrollStartRef.current;
      if (
        scroller !== null
        && pointerStart?.sessionKey === activeSessionKey
        && scroller.scrollTop < pointerStart.scrollTop - 0.5
      ) {
        pointerScrollStartRef.current = null;
        markOlderExploration();
      }
      requestOlderDuringExploration(scroller);
      return;
    }
    if (event.type === "touchstart") {
      touchStartYRef.current = (event as TouchEvent).touches[0]?.clientY ?? null;
      return;
    }
    if (event.type === "touchend" || event.type === "touchcancel") {
      touchStartYRef.current = null;
      return;
    }
    if (event.type === "touchmove") {
      const currentY = (event as TouchEvent).touches[0]?.clientY;
      const startY = touchStartYRef.current;
      if (currentY !== undefined && startY !== null && currentY > startY + 2) {
        if (canNestedScrollerConsumeVerticalInput(event.target, scroller, -1)) return;
        markOlderExploration();
      } else if (currentY !== undefined && startY !== null && currentY < startY - 2) {
        if (canNestedScrollerConsumeVerticalInput(event.target, scroller, 1)) return;
        endShownFocusOnUserScroll();
        clearOlderHistoryIntent();
      }
      return;
    }
    if (event.type === "wheel") {
      const deltaY = (event as WheelEvent).deltaY;
      if (canNestedScrollerConsumeVerticalInput(event.target, scroller, deltaY)) return;
      if (deltaY < 0) markOlderExploration();
      else if (deltaY > 0) {
        endShownFocusOnUserScroll();
        clearOlderHistoryIntent();
      }
      return;
    }
    if (event.type === "keydown") {
      const target = event.target instanceof Element ? event.target : null;
      if (
        target !== null
        && target !== scroller
        && target.closest(
          'a,button,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]',
        ) !== null
      ) return;
      const key = (event as KeyboardEvent).key;
      if (["ArrowUp", "PageUp", "Home"].includes(key)) {
        if (canNestedScrollerConsumeVerticalInput(event.target, scroller, -1)) return;
        markOlderExploration();
      } else if (["ArrowDown", "PageDown", "End"].includes(key)) {
        if (canNestedScrollerConsumeVerticalInput(event.target, scroller, 1)) return;
        endShownFocusOnUserScroll();
        clearOlderHistoryIntent();
      }
    }
  }, [
    activeSessionKey,
    chatStore,
    clearOlderHistoryIntent,
    requestOlderDuringExploration,
    setFocusEventId,
  ]);
  const scrollItemToOffset = useCallback((index: number, offset: number) => {
    // scrollToIndex addresses the current data array, not firstItemIndex keys.
    virtuosoRef.current?.scrollToIndex({ index, align: "start", offset: -offset });
  }, []);
  const {
    scrollerRef,
    bindScrollerElement,
    scheduleVisuallyFirstItem,
    cancelPendingRetention,
  } = useChatViewportRetention({
    activeSessionKey,
    grouped: timelineItems,
    firstItemIndex,
    isFollowing,
    isExplicitEventFocus: focusEventId !== null,
    recordFirstVisibleKey,
    scrollItemToOffset,
    onUserViewportInput: handleUserViewportInput,
  });
  const chatRootRef = useRef<HTMLDivElement>(null);
  const headerSessionRef = useRef(activeSessionKey);
  const headerHeightRef = useRef(0);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const header = listHeader != null && transcriptFallback == null
      ? chatRootRef.current?.firstElementChild
      : null;
    const height = header instanceof HTMLElement ? header.getBoundingClientRect().height : 0;
    const previous = headerHeightRef.current;
    headerHeightRef.current = height;
    if (headerSessionRef.current !== activeSessionKey) {
      headerSessionRef.current = activeSessionKey;
      return;
    }
    if (Math.abs(height - previous) < 1) return;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2) return;
    scroller.scrollTop += height - previous;
  }, [activeSessionKey, listHeader, scrollerRef, transcriptFallback]);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || highlightedEventRequestId === null || typeof ResizeObserver === "undefined") return;
    const keepLastMatchVisible = () => {
      if (focusAlignWindowRef.current.requestId !== highlightedEventRequestId) return;
      const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (gap <= 1) return;
      const row = scroller.querySelector(".chat-focus-ring")?.getBoundingClientRect();
      if (!row || row.height > scroller.clientHeight) return;
      const bottom = scroller.getBoundingClientRect().bottom;
      if (row.top < bottom && Math.abs(row.bottom - bottom - gap) <= 1) scroller.scrollTop += gap;
    };
    const observer = new ResizeObserver(keepLastMatchVisible);
    observer.observe(scroller);
    scroller.addEventListener("scroll", keepLastMatchVisible);
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", keepLastMatchVisible);
    };
  }, [highlightedEventRequestId, scrollerRef]);
  const clearFocusRingElements = useCallback(() => {
    if (focusRingElementsRef.current.size > 0) onFocusRingTarget?.(null);
    for (const el of focusRingElementsRef.current) el.classList.remove("chat-focus-ring");
    focusRingElementsRef.current.clear();
  }, [onFocusRingTarget]);
  // 도착 고리는 타이머로 지우지 않는다. 새 포커스·세션 전환·clearFocusHighlight가 지울 때까지
  // 남고, Virtuoso가 행 DOM을 다시 만들면 같은 대상 행에 다시 붙인다.
  const attachFocusRing = useCallback((el: HTMLElement, eventId: number) => {
    const requestId = activeFocusRequestId;
    if (requestId === null) return;
    handledFocusRef.current = requestId;
    for (const owner of focusRingElementsRef.current) {
      if (owner === el) continue;
      owner.classList.remove("chat-focus-ring");
      focusRingElementsRef.current.delete(owner);
    }
    focusRingElementsRef.current.add(el);
    el.classList.add("chat-focus-ring");
    onFocusRingTarget?.(el);
    // 도착을 마치면 요청만 정산한다. 정산은 고리를 지속 강조로 옮기고 요청을 끝낸다.
    const currentFocus = chatStore.getState();
    if (
      currentFocus.focusEventId !== null
      && currentFocus.focusEventSessionId === activeSessionKey
      && currentFocus.focusEventRequestId === requestId
    ) {
      settleFocusHighlight(eventId);
      focusAlignWindowRef.current = { requestId, until: Date.now() + 2000 };
      // 정산 전에 잡아 둔 다음 프레임은 요청 기준이라 곧바로 돌아간다. 지속 강조 기준으로
      // 다시 잡을 수 있게 걷어 낸다.
      const pendingFrame = focusScrollRetryRef.current.frame;
      if (pendingFrame !== null) {
        window.cancelAnimationFrame(pendingFrame);
        focusScrollRetryRef.current.frame = null;
      }
    }
  }, [activeSessionKey, activeFocusRequestId, chatStore, onFocusRingTarget, settleFocusHighlight]);
  // 새 포커스는 스토어에서 앞선 고리를 지운다. 지속 강조도 없으면 화면의 고리도 걷는다.
  useEffect(() => {
    if (requestedHighlightedEventId !== null) return;
    clearFocusRingElements();
    focusAlignWindowRef.current = { requestId: null, until: 0 };
  }, [clearFocusRingElements, requestedHighlightedEventId]);
  const scheduleFocusAlignment = useCallback(() => {
    if (activeSessionKey === null) return;
    const pendingFocus = requestedFocusEventId !== null && focusEventId !== null;
    const alignWindow = focusAlignWindowRef.current;
    const settledHighlight = !pendingFocus
      && highlightedFocusEventId !== null
      && alignWindow.requestId === highlightedEventRequestId
      && Date.now() < alignWindow.until;
    if (!pendingFocus && !settledHighlight) return;
    const targetEventId = pendingFocus ? focusEventId : highlightedFocusEventId;
    if (targetEventId === null) return;
    const requestId = pendingFocus ? focusEventRequestId : highlightedEventRequestId;
    const requestKey = `${activeSessionKey}:${pendingFocus ? "focus" : "highlight"}:${targetEventId}:${requestId}`;
    const retry = focusScrollRetryRef.current;
    if (retry.key !== requestKey) {
      retry.key = requestKey;
      retry.attempts = 0;
    }
    if (retry.frame !== null) return;
    retry.frame = window.requestAnimationFrame(() => {
      retry.frame = null;
      const state = chatStore.getState();
      if (state.activeSessionKey !== activeSessionKey) return;
      if (pendingFocus) {
        if (
          state.focusEventId !== requestedFocusEventId
          || state.focusEventSessionId !== activeSessionKey
          || state.focusEventRequestId !== focusEventRequestId
        ) return;
      } else if (
        state.highlightedEventId !== highlightedFocusEventId
        || state.highlightedEventSessionId !== activeSessionKey
        || state.highlightedEventRequestId !== highlightedEventRequestId
        || focusAlignWindowRef.current.requestId !== highlightedEventRequestId
        || Date.now() >= focusAlignWindowRef.current.until
      ) return;
      const targetIndex = findFocusIndex(timelineItems, targetEventId);
      if (targetIndex < 0) return;
      const scroller = scrollerRef.current;
      const row = findFocusRowElement(
        scroller,
        messageOrGroupKey(timelineItems[targetIndex]),
        focusToolItemNodeId(timelineItems[targetIndex], targetEventId),
      );
      if (row && scroller && isRowInScrollViewport(row, scroller)) {
        const delta = focusScrollDelta(row, scroller);
        if (Math.abs(delta) > 1) {
          cancelPendingRetention();
          scroller.scrollTop += delta;
        }
        if (pendingFocus) attachFocusRing(row, targetEventId);
        return;
      }
      if (!row) {
        if (scroller?.querySelector("[data-chat-item-key]") == null) return;
        if (pendingFocus && handledFocusRef.current !== focusEventRequestId) {
          if (retry.attempts >= 3) {
            setFocusEventId(null);
            return;
          }
          retry.attempts += 1;
        }
      }
      cancelPendingRetention();
      virtuosoRef.current?.scrollToIndex({
        // scrollToIndex addresses the current data array. firstItemIndex only
        // shifts the stable keys used when prepending older history.
        index: targetIndex,
        align: "center",
      });
    });
  }, [
    activeSessionKey,
    attachFocusRing,
    cancelPendingRetention,
    chatStore,
    focusEventId,
    focusEventRequestId,
    highlightedFocusEventId,
    highlightedEventRequestId,
    scrollerRef,
    setFocusEventId,
    requestedFocusEventId,
    timelineItems,
  ]);
  useEffect(() => () => {
    const frame = focusScrollRetryRef.current.frame;
    if (frame !== null) window.cancelAnimationFrame(frame);
    focusScrollRetryRef.current = { key: null, attempts: 0, frame: null };
  }, [activeSessionKey, focusEventRequestId]);
  // 포커스 고리는 Virtuoso 렌더 콜백, 높이 변화 콜백과, 행이 이미 렌더된 뒤 늦게 도착한 요청의 effect가 함께 쓴다.
  // 그 순간 이미 보이는 행이면 바로 고리를 붙이고, 위치 판정은 다음 프레임에 다시 한다.
  const applyFocusRing = useCallback(() => {
    const eventId = activeFocusEventId;
    if (eventId == null) return;
    const targetIndex = findFocusIndex(timelineItems, eventId);
    if (targetIndex < 0) return;
    const scroller = scrollerRef.current;
    const el = findFocusRowElement(
      scroller,
      messageOrGroupKey(timelineItems[targetIndex]),
      focusToolItemNodeId(timelineItems[targetIndex], eventId),
    );
    if (el && scroller && isRowInScrollViewport(el, scroller)) {
      attachFocusRing(el, eventId);
      if (focusEventId !== null) return;
    }
    scheduleFocusAlignment();
  }, [
    activeFocusEventId,
    attachFocusRing,
    focusEventId,
    scheduleFocusAlignment,
    scrollerRef,
    timelineItems,
  ]);
  const history = useMessageHistoryBuffer(activeSessionKey, scrollerRef, historyEnabled && transcriptFallback == null, isManuscript);
  requestOlderRef.current = history.requestOlder;

  // 카드 #1524: 사람 발신 전달 실패 목록을 채팅 열림(첫 history fetch)·세션 SSE
  // 재연결(historyEnabled false→true)·전역 session_delivery_failed 신호에서 다시 읽는다.
  // 응답이 늦게 와 세션이 바뀌었으면 그 응답은 버린다.
  useEffect(() => {
    if (!activeSessionKey || !historyEnabled) return;
    let cancelled = false;
    void fetchDeliveryFailures(activeSessionKey)
      .then((failures) => {
        if (!cancelled) setDeliveryFailures(activeSessionKey, failures);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeSessionKey, historyEnabled, deliveryFailureRefresh, setDeliveryFailures]);
  // 검색 도착: 표적이 지금 대화에 있으면 그대로 가고, 없으면 before 크롤 없이
  // 표적 주변 창(around)을 한 번 받는다. 결과 띠로 다른 일치에 갈 때도 같은 규칙이다.
  const anchorAttemptForRequest = history.anchorAttempt?.requestId === focusEventRequestId
    ? history.anchorAttempt
    : null;
  useEffect(() => {
    if (activeSessionKey === null || requestedFocusEventId === null) return;
    if (focusEventTarget === "session") return;
    if (focusIndex >= 0) return;
    // 단건 조회로 표시 행이 정해지기 전에는 창을 옮기지 않는다(이미 있는 도구 결과 보호).
    if (needsLookup && lookup === null) return;
    if (anchorAttemptForRequest !== null) return;
    history.requestAnchor(requestedFocusEventId, focusEventRequestId);
  }, [
    activeSessionKey,
    anchorAttemptForRequest,
    focusEventRequestId,
    focusEventTarget,
    focusIndex,
    history.requestAnchor,
    lookup,
    needsLookup,
    requestedFocusEventId,
  ]);
  const focusFound = focusIndex >= 0;
  const anchorReportsMiss = anchorAttemptForRequest !== null
    && anchorAttemptForRequest.status !== "loading"
    && (
      anchorAttemptForRequest.status === "failed"
      || (
        anchorAttemptForRequest.status === "loaded"
        && focusIndex < 0
        && (!needsLookup || lookup !== null)
      )
    );
  useLayoutEffect(() => {
    if (activeSessionKey === null || highlightedEventRequestId !== null || focusFound) {
      setSearchMiss(null);
    } else if (requestedFocusEventId === null) {
      setSearchMiss((miss) => miss?.sessionId === activeSessionKey && miss.clearRequestId === focusClearRequestId
        ? miss : null);
    } else if (focusEventId !== null && anchorReportsMiss) {
      setSearchMiss({
        sessionId: activeSessionKey,
        requestId: focusEventRequestId,
        eventId: requestedFocusEventId,
        clearRequestId: focusClearRequestId,
      });
    } else {
      setSearchMiss(null);
    }
  }, [
    activeSessionKey, anchorReportsMiss, focusClearRequestId, focusEventId, focusEventRequestId,
    focusFound, highlightedEventRequestId, lookup, needsLookup, requestedFocusEventId,
  ]);
  const requestOlderManually = useCallback(() => {
    clearOlderHistoryIntent();
    initialBottomFocusPendingSessionRef.current = null;
    bottomFocusedSessionRef.current = activeSessionKey;
    isFollowingRef.current = false;
    setIsFollowing(false);
    history.requestOlder("manual");
  }, [activeSessionKey, clearOlderHistoryIntent, history.requestOlder]);
  useEffect(() => {
    if (
      timelineItems.length === 0
      && history.canLoadOlder
      && !history.loading
      && history.blockedReason === null
    ) history.requestOlder("automatic");
  }, [history.canLoadOlder, history.loading, history.blockedReason, history.requestOlder, timelineItems.length]);
  const notifyHistoryViewportGeometry = history.notifyViewportGeometry;
  const bindChatScroller = useCallback((ref: HTMLElement | Window | null) => {
    if (!(ref instanceof HTMLElement)) {
      olderHistoryIntentSessionRef.current = null;
      pointerScrollStartRef.current = null;
      touchStartYRef.current = null;
    }
    bindScrollerElement(ref);
    // Descendant callback refs attach before this component's layout effects.
    // The microtask runs after the whole commit so the hook can publish its ready
    // generation first; the hook gate remains authoritative for stale callbacks.
    queueMicrotask(notifyHistoryViewportGeometry);
  }, [bindScrollerElement, notifyHistoryViewportGeometry]);
  useLayoutEffect(() => {
    notifyHistoryViewportGeometry();
  }, [history.loading, historyEnabled, notifyHistoryViewportGeometry, timelineItems]);
  const resolveVirtuosoFollowOutput = useCallback(
    () => resolveFollowOutput(isFollowingRef.current),
    [],
  );
  const scrollToBottomWithBehavior = useCallback(
    (behavior: "auto" | "smooth") => {
      if (bottomScrollLocation === null) return;
      const scroller = scrollerRef.current;
      if (scroller !== null && typeof scroller.scrollTo === "function") {
        // Virtuoso estimates unmeasured variable-height rows for scrollToIndex;
        // on a long first page that estimate can settle in the middle. Native
        // scrollHeight is the measured list boundary, and subsequent height
        // changes re-enter through totalListHeightChanged until it is exact.
        scroller.scrollTo({ top: scroller.scrollHeight, behavior });
        return;
      }
      virtuosoRef.current?.scrollToIndex({
        ...bottomScrollLocation,
        behavior,
      });
    },
    [bottomScrollLocation, scrollerRef],
  );
  const maintainBottomIfFollowing = useCallback(() => {
    if (anchorActiveRef.current) return;
    if (!isFollowingRef.current) return;
    const scroller = scrollerRef.current;
    if (
      scroller !== null
      && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= (isManuscript ? 0 : 1)
    ) return;
    scrollToBottomWithBehavior("auto");
  }, [isManuscript, scrollToBottomWithBehavior, scrollerRef]);
  const holdRowPosition = useCallback<HoldChatRowPosition>((row) => {
    const top = row.getBoundingClientRect().top;
    initialBottomFocusPendingSessionRef.current = null;
    bottomFocusedSessionRef.current = activeSessionKey;
    isFollowingRef.current = false;
    setIsFollowing(false);
    return () => {
      const scroller = scrollerRef.current;
      if (scroller !== null) scroller.scrollTop += row.getBoundingClientRect().top - top;
    };
  }, [activeSessionKey, scrollerRef]);
  const handleTotalListHeightChanged = useCallback(() => {
    notifyHistoryViewportGeometry();
    // 행의 실제 높이는 Markdown/접힌 도구 렌더 뒤에도 바뀔 수 있다. Follow는
    // 명시적 사용자 의도이므로 켜져 있는 동안에는 그 높이 변화도 하단에 고정한다.
    maintainBottomIfFollowing();
    // 추정 높이가 뒤늦게 보정되면 같은 렌더 범위에서도 초점 행이 화면 밖으로 밀릴 수 있다.
    applyFocusRing();
  }, [applyFocusRing, maintainBottomIfFollowing, notifyHistoryViewportGeometry]);

  useLayoutEffect(() => {
    if (!activeSessionKey) {
      bottomFocusedSessionRef.current = null;
      initialBottomFocusPendingSessionRef.current = null;
      return;
    }
    if (bottomScrollLocation === null || focusIndex >= 0) return;
    if (bottomFocusedSessionRef.current === activeSessionKey) return;
    initialBottomFocusPendingSessionRef.current = activeSessionKey;
    scrollToBottomWithBehavior("auto");
  }, [activeSessionKey, bottomScrollLocation, focusIndex, scrollToBottomWithBehavior]);

  // 새 이벤트 시: following이 아니면 "새 메시지" 배너 표시.
  // following 중이거나 초기 bottom focus가 아직 완료되지 않았다면 하단을 유지한다.
  useEffect(() => {
    if (treeVersion === prevTreeVersion.current) return;
    prevTreeVersion.current = treeVersion;
    const visibleItemsChanged = !areMessageGroupsRenderEqual(
      prevVisibleItemsRef.current,
      timelineItems,
    );
    const newMessageItemsChanged = hasNewMessageTailChange(
      prevVisibleItemsRef.current.filter((item) => !isGenerationDivider(item)),
      timelineItems.filter((item) => !isGenerationDivider(item)),
    );
    prevVisibleItemsRef.current = timelineItems;
    // 미로딩 anchor summary와 duplicate/reload는 treeVersion만 바꿀 수 있다.
    // 실제 렌더 행의 reference가 그대로면 follow 좌표와 banner를 건드리지 않는다.
    // 반대로 text_delta는 key와 행 수가 같아도 reference가 바뀌므로 follow를 유지한다.
    if (!visibleItemsChanged) return;
    // 앵커 모드: 창 안에서 위아래로 읽는 동안 follow·배너·바닥 보정을 움직이지 않는다.
    if (anchorActiveRef.current) return;
    const isInitialBottomFocusPending =
      activeSessionKey !== null &&
      initialBottomFocusPendingSessionRef.current === activeSessionKey &&
      bottomFocusedSessionRef.current !== activeSessionKey;
    if (isInitialBottomFocusPending) return;
    if (
      presentation === "manuscript"
      && !isFollowingRef.current
      && isAtBottomRef.current
    ) {
      isFollowingRef.current = true;
      setIsFollowing(true);
      setShowNewMessage(false);
    }
    if (
      bottomScrollLocation !== null &&
      shouldScrollToBottomOnTreeChange(isFollowingRef.current, timelineItems.length)
    ) {
      requestAnimationFrame(() => {
        if (isFollowingRef.current) {
          scrollToBottomWithBehavior("auto");
        }
      });
      return;
    }
    if (!isFollowingRef.current && timelineItems.length > 0 && newMessageItemsChanged) {
      setShowNewMessage(true);
    }
  }, [
    treeVersion,
    timelineItems,
    bottomScrollLocation,
    activeSessionKey,
    presentation,
    scrollToBottomWithBehavior,
  ]);

  // 세션 변경 시: follow 상태와 이미 처리한 포커스 요청을 초기화한다.
  // focusEventId는 store 세션 전환에서 함께 초기화되며, 새 세션의 검색 포커스는
  // sessionId로 연결되어 이 effect가 같은 commit의 새 요청을 지우지 않는다.
  // 실제 스크롤 위치 리셋은 Virtuoso `key={activeSessionKey}` 재마운트로 처리된다.
  useEffect(() => {
    isFollowingRef.current = true;
    setIsFollowing(true);
    setShowNewMessage(false);
    handledFocusRef.current = null;
  }, [activeSessionKey]);

  // 검색 결과 클릭 시: focusEventId에 해당하는 메시지로 스크롤.
  // 같은 요청은 한 번만 스크롤하고, 행 highlight는 itemsRendered에서 적용한다.
  useEffect(() => {
    if (!focusEventId || timelineItems.length === 0) return;
    if (focusedScrollRequestRef.current === focusEventRequestId) return;
    if (focusIndex < 0) return;
    focusedScrollRequestRef.current = focusEventRequestId;
    // 검색 결과 이동은 사용자의 명시적 과거 탐색이다. history pagination 의도를
    // 만들지는 않지만, follow/초기 bottom 보정과는 경쟁하지 않게 먼저 해제한다.
    cancelPendingRetention();
    clearOlderHistoryIntent();
    initialBottomFocusPendingSessionRef.current = null;
    bottomFocusedSessionRef.current = activeSessionKey;
    isFollowingRef.current = false;
    setIsFollowing(false);
    virtuosoRef.current?.scrollToIndex({
      index: focusIndex,
      align: "center",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelPendingRetention, focusEventId, focusEventRequestId, focusIndex, treeVersion, timelineItems]);

  // 포커스 요청이 Virtuoso 렌더 콜백보다 늦게 도착해도(행이 이미 렌더된 뒤) 고리를 붙인다.
  useEffect(() => {
    applyFocusRing();
  }, [applyFocusRing, focusEventId, focusEventRequestId, timelineItems]);

  const scrollToBottom = useCallback(() => {
    clearOlderHistoryIntent();
    isFollowingRef.current = true;
    scrollToBottomWithBehavior("smooth");
    setIsFollowing(true);
    setShowNewMessage(false);
  }, [clearOlderHistoryIntent, scrollToBottomWithBehavior]);

  const toggleFollow = useCallback(() => {
    const next = !isFollowingRef.current;
    isFollowingRef.current = next;
    setIsFollowing(next);
    if (next && bottomScrollLocation !== null) {
      clearOlderHistoryIntent();
      scrollToBottomWithBehavior("smooth");
      setShowNewMessage(false);
    }
  }, [bottomScrollLocation, clearOlderHistoryIntent, scrollToBottomWithBehavior]);

  // 앵커 모드의 「최신으로」: 대화를 비우고 최신 첫 쪽부터 다시 받아 맨 아래에서 시작한다.
  const jumpToLatest = useCallback(() => {
    clearOlderHistoryIntent();
    isFollowingRef.current = true;
    setIsFollowing(true);
    setShowNewMessage(false);
    history.returnToLatest();
    clearFocusHighlight();
    generatedTextActionsRef.current?.focusInput?.();
  }, [clearFocusHighlight, clearOlderHistoryIntent, history.returnToLatest]);

  // 앵커 모드에서 보내기를 시작하면 먼저 최신으로 돌아간 뒤 보낸다.
  const pendingSendInFlight = (pendingChatSends ?? []).some((pending) => pending.status === "sending");
  useEffect(() => {
    if (!anchorActive || !pendingSendInFlight) return;
    jumpToLatest();
  }, [anchorActive, jumpToLatest, pendingSendInFlight]);

  const renderHistoryHeader = useCallback(
    () => {
      const status = transcriptFallback ?? <ChatHistoryStatus
        loading={history.loading}
        blockedReason={history.blockedReason}
        thawing={history.thawing}
        archiveUnavailable={history.archiveUnavailable}
        onRetry={history.archiveUnavailable ? history.retryFromStart : requestOlderManually}
      />;
      return presentation === "manuscript" ? <div data-slot="chat-manuscript-list-header" className="flow-root pt-6">{status}</div> : status;
    },
    [
      presentation,
      transcriptFallback,
      history.archiveUnavailable,
      history.blockedReason,
      history.canLoadOlder,
      history.loading,
      history.retryFromStart,
      history.thawing,
      requestOlderManually,
    ],
  );
  const renderHistoryHeaderRef = useRef(renderHistoryHeader);
  renderHistoryHeaderRef.current = renderHistoryHeader;
  const VirtuosoHeader = useMemo(() => () => renderHistoryHeaderRef.current(), []);
  // 앵커 창 아래로 받는 동안의 로딩·실패는 목록 아래 끝에서 위쪽 받기와 같은 표면으로 알린다.
  const renderHistoryFooter = useCallback(
    () => {
      const status = <ChatHistoryStatus
        direction="newer"
        loading={history.newerLoading}
        blockedReason={history.newerBlockedReason}
        onRetry={() => history.requestNewer("manual")}
      />;
      const occupied = history.newerLoading || history.newerBlockedReason !== null;
      // 앵커 모드의 「최신으로」 단추가 목록 아래 끝에 떠 있어 상태 줄과 겹친다. 상태가
      // 있는 동안만 아래를 비워, 상태 묶음과 단추 사이가 묶음 안 간격보다 넓게 떨어지게 한다.
      return anchorActive && occupied ? <div className="pb-16">{status}</div> : status;
    },
    [anchorActive, history.newerBlockedReason, history.newerLoading, history.requestNewer],
  );
  const renderHistoryFooterRef = useRef(renderHistoryFooter);
  renderHistoryFooterRef.current = renderHistoryFooter;
  const VirtuosoFooter = useMemo(
    () => () => {
      const status = renderHistoryFooterRef.current();
      return presentation === "manuscript"
        ? <><ChatManuscriptFooter />{status}</>
        : status;
    },
    [presentation],
  );
  const virtuosoComponents = useMemo(
    () => ({
      Header: VirtuosoHeader,
      Footer: VirtuosoFooter,
      ...(presentation === "manuscript" ? { List: ChatManuscriptList } : {}),
    }),
    [VirtuosoFooter, VirtuosoHeader, presentation],
  );
  // Footer의 아래 받기 상태는 data가 늘지 않는 동안에도 바뀐다. Virtuoso가 Footer를
  // 다시 그리도록 그 상태를 context에 실어 보낸다(components 정체성은 그대로 둔다).
  const virtuosoContext = useMemo(
    () => ({
      header: renderHistoryHeader,
      newerLoading: history.newerLoading,
      newerBlockedReason: history.newerBlockedReason,
    }),
    [renderHistoryHeader, history.newerBlockedReason, history.newerLoading],
  );

  if (!activeSessionKey) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
        {t("ui.chat.selectSession")}
      </div>
    );
  }

  return (
    <ChatUiControllerProvider sessionId={activeSessionKey} appendGeneratedText={appendGeneratedText}>
    <ChatUiOperationsBridge register={registerChatUiOperations} />
    <div
      ref={chatRootRef}
      data-slot="chat-root"
      data-chat-font-size={chatFontSize}
      data-chat-first-item-index={firstItemIndex}
      data-chat-item-count={timelineItems.length}
      data-chat-prepended-count={chatPrependedCount}
      style={chatTypographyStyle}
      className={presentation === "manuscript" ? "-mx-1 flex h-full min-h-0 flex-col overflow-hidden px-1 pb-3 pt-3" : "flex h-full min-h-0 flex-col overflow-hidden px-3 pb-3 pt-3"}
      data-chat-presentation={presentation === "manuscript" ? "manuscript" : undefined}
    >
      {transcriptFallback != null ? (
        transcriptFallbackLayout === "fill" ? (
          <div data-slot="chat-transcript-fill" className="flex min-h-0 flex-1 flex-col">{transcriptFallback}</div>
        ) : (
          <div className={presentation === "manuscript" && transcriptFallbackLayout === "status" ? "-mx-1 flex-1 min-h-0" : "flex-1 min-h-0"}>{renderHistoryHeader()}</div>
        )
      ) : <>
      {listHeader}
      {searchMiss !== null && searchMiss.sessionId === activeSessionKey && (
        <SearchOriginalRecord
          key={searchMiss.requestId}
          sessionId={searchMiss.sessionId}
          eventId={searchMiss.eventId}
        />
      )}
      {timelineItems.length === 0 && (history.loading && history.blockedReason === null && !history.archiveUnavailable ? (
        // 보이는 행이 0개인 첫 로딩은 머리 자리 한 줄이 아니라 대화 목록 영역을 채우는 부품으로 기다린다.
        <div data-slot="chat-transcript-fill" className="flex min-h-0 flex-1 flex-col">
          <FrameLoading label={t(history.thawing ? "ui.chat.archiveThawing" : "ui.chat.loading")} />
        </div>
      ) : (
        <div className={transcriptFallbackLayout === "fill" ? "flex min-h-0 flex-1 flex-col" : "contents"}>
          <ChatHistoryStatus
            loading={history.loading}
            blockedReason={history.blockedReason}
            thawing={history.thawing}
            archiveUnavailable={history.archiveUnavailable}
            onRetry={history.archiveUnavailable ? history.retryFromStart : requestOlderManually}
          />
          {history.blockedReason === null && (
            <div className="p-5 text-center text-muted-foreground text-sm">
              {chatStatus === "error" ? t("ui.chat.emptyAfterError") : t("ui.chat.waiting")}
            </div>
          )}
        </div>
      ))}
      {timelineItems.length > 0 && (
        <ChatScrollAnchorContext.Provider value={holdRowPosition}>
        <Virtuoso
        key={activeSessionKey}
        ref={virtuosoRef}
        scrollerRef={bindChatScroller}
        data={timelineItems}
        firstItemIndex={firstItemIndex}
        initialTopMostItemIndex={initialTopMostItemIndex}
        alignToBottom
        atBottomThreshold={48}
        increaseViewportBy={{ top: 800, bottom: 400 }}
        components={virtuosoComponents}
        context={virtuosoContext}
        // Follow 버튼 상태가 사용자 의도 정본이다. scalar "auto"는 Virtuoso 내부
        // at-bottom 판정이 false로 흔들리면 버튼이 켜져 있어도 따라가지 않으므로,
        // callback 형태로 명시적 follow 의도를 반환한다.
        followOutput={anchorActive ? false : (isFollowing && !noticeInputLines ? resolveVirtuosoFollowOutput : false)}
        atBottomStateChange={(atBottom) => {
          isAtBottomRef.current = atBottom;
          // 앵커 모드에서는 바닥에 닿아도 자동 따라가기와 새 메시지 배너를 켜지 않는다.
          if (anchorActiveRef.current) return;
          const isInitialBottomFocusPending =
            activeSessionKey !== null &&
            initialBottomFocusPendingSessionRef.current === activeSessionKey &&
            bottomFocusedSessionRef.current !== activeSessionKey;
          if (isInitialBottomFocusPending && atBottom) {
            initialBottomFocusPendingSessionRef.current = null;
            bottomFocusedSessionRef.current = activeSessionKey;
            isFollowingRef.current = true;
            setIsFollowing(true);
            setShowNewMessage(false);
            return;
          }
          // Follow의 off 전환은 wheel/touch/keyboard/scrollbar의 실제 위쪽 입력만
          // 담당한다. 동적 행 측정에서 나오는 atBottom=false는 사용자 의도가 아니다.
          if (!atBottom) {
            maintainBottomIfFollowing();
            return;
          }
          if (presentation === "manuscript") {
            isFollowingRef.current = true;
            setIsFollowing(true);
          }
          setShowNewMessage(false);
        }}
        startReached={() => {
          if (olderHistoryIntentSessionRef.current === activeSessionKey) {
            requestOlderDuringExploration(null);
          } else {
            const scroller = scrollerRef.current;
            if (scroller !== null && hasFilledHistoryViewport(scroller, VIEWPORT_FILL_MARGIN_PX) === false) {
              history.requestOlder("automatic");
            }
          }
        }}
        endReached={() => {
          // 앵커 창의 아래 끝: after로 받아 아래에 잇는다. 그 밖에서는 평소 동작 그대로.
          if (anchorActiveRef.current) history.requestNewer("automatic");
        }}
        totalListHeightChanged={handleTotalListHeightChanged}
        computeItemKey={(_index, item) => messageOrGroupKey(item)}
        itemContent={(index, item) => {
          const narrationItem = item.type === "summary-group" ? item.anchor : item;
          const narration = isManuscript && (
            isManuscriptNarration(item, timelineItems[index - firstItemIndex + 1])
            || (narrationItem.type === "single" && activityNarrationIds.has(narrationItem.msg.treeNodeId))
          );
          const toolGroupKey = (item.type === "tool-group" || item.type === "activity-group") && activeSessionKey !== null
            ? toolGroupExpansionKey(activeSessionKey, item)
            : undefined;
          const focusGroupExpanded = toolGroupKey !== undefined
            && toolGroupKey === focusGroupKey
            && activeFocusRequestId !== null
            && !(collapsedFocusGroups.requestId === activeFocusRequestId
              && collapsedFocusGroups.keys.has(toolGroupKey));
          const toolGroupExpanded = (toolGroupKey !== undefined
            && expandedToolGroups.sessionId === activeSessionKey
            && expandedToolGroups.keys.has(toolGroupKey))
            || focusGroupExpanded;
          return (
            <div
              data-chat-item-key={messageOrGroupKey(item)}
              className={isManuscript
                ? manuscriptItemSpacingClass(
                  item,
                  timelineItems[index - firstItemIndex - 1],
                  timelineItems[index - firstItemIndex + 1],
                )
                : "contents"}
            >
              <VirtualizedItem
                item={item}
                presentation={presentation}
                narration={narration}
                llmContext={llmContext}
                sessionId={activeSessionKey ?? undefined}
                toolGroupKey={toolGroupKey}
                toolGroupExpanded={toolGroupKey === undefined ? undefined : toolGroupExpanded}
                toolFocusEventId={activeFocusEventId ?? undefined}
                toolFocusRequestId={activeFocusRequestId ?? undefined}
                onToolGroupExpandedChange={handleToolGroupExpansionChange}
                onRetryPending={handlePendingRetry}
                onRestorePending={handlePendingRestore}
                onDismissPending={handlePendingDismiss}
                onDismissDelivery={handleDismissDelivery}
                deliveryFailures={deliveryFailures}
                onRetryDelivery={handleRetryDelivery}
                onRestoreDelivery={handleRestoreDelivery}
              />
            </div>
          );
        }}
        itemsRendered={() => {
          // Virtuoso가 data와 spacer DOM을 같은 프레임에 정합한 뒤 geometry를 읽는다.
          // 즉시 읽으면 재배치 중인 overscan 행 또는 빈 중간 프레임을 관찰할 수 있다.
          scheduleVisuallyFirstItem();
          notifyHistoryViewportGeometry();
          // Virtuoso가 추정 높이 보정으로 초기 native bottom 이동을 되돌린 경우도
          // 다음 실제 render range에서 재확인한다. 사용자 위쪽 입력은 ref를 먼저
          // 끄므로 과거 탐색 중인 viewport와 경쟁하지 않는다.
          maintainBottomIfFollowing();
          applyFocusRing();
        }}
          className={presentation === "manuscript" ? "-mx-1 flex-1 min-h-0 overflow-x-hidden overscroll-none [mask-image:linear-gradient(to_bottom,transparent,black_calc(var(--spacing)*6))] [mask-repeat:no-repeat]" : "flex-1 min-h-0 overflow-x-hidden py-2 overscroll-none"}
        />
        </ChatScrollAnchorContext.Provider>
      )}
      </>}

      {transcriptFallback == null && (anchorActive || presentation === "default" || (showNewMessage && !isFollowing)) && (
        <div className="relative">
          {/* 배너와 단추를 맨 아래 한 줄에 겹쳐 놓는다. 흐름 높이가 없어 목록이 그만큼 넓고,
              묶음의 빈 영역은 pointer-events-none이라 목록의 클릭·선택·휠을 막지 않는다.
              가운데 칸의 배너와 오른쪽 칸의 단추는 items-center로 세로 중심을 맞춘다. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-[var(--panel-inset)] pb-[var(--panel-inset)]">
            {anchorActive ? (
              presentation === "manuscript" ? (
                <DashboardIconCap
                  appearance="bare"
                  data-slot="chat-jump-latest"
                  label={t("ui.chat.jumpToLatest")}
                  onClick={jumpToLatest}
                  className="pointer-events-auto col-start-2 text-muted-foreground v3-pas-floating-cap"
                >
                  <ArrowDown className="size-5" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
                </DashboardIconCap>
              ) : (
                <button
                  data-slot="chat-jump-latest"
                  onClick={jumpToLatest}
                  className={FLOATING_PILL_CLASS}
                >
                  {"\u2193"} {t("ui.chat.jumpToLatest")}
                </button>
              )
            ) : showNewMessage && !isFollowing && (
              presentation === "manuscript" ? (
                <DashboardIconCap
                  appearance="bare"
                  label={t("ui.chat.jumpToNewMessages")}
                  onClick={scrollToBottom}
                  className="pointer-events-auto col-start-2 text-muted-foreground v3-pas-floating-cap"
                >
                  <ArrowDown className="size-5" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
                </DashboardIconCap>
              ) : (
                <button
                  onClick={scrollToBottom}
                  className={FLOATING_PILL_CLASS}
                >
                  {"\u2193"} {t("ui.chat.newMessages")}
                </button>
              )
            )}
            {presentation === "default" && !anchorActive && (
              <DashboardIconCap
                size="small"
                data-slot="chat-follow-toggle"
                label={t("ui.chat.autoScroll")}
                tooltip={isFollowing ? t("ui.chat.autoScrollOn") : t("ui.chat.autoScrollOff")}
                aria-pressed={isFollowing}
                onClick={toggleFollow}
                className="pointer-events-auto col-start-3 justify-self-end"
              >
                <ArrowDownToLine className="size-4" aria-hidden="true" />
              </DashboardIconCap>
            )}
          </div>
        </div>
      )}

      {showRuntimeStrips ? <ChatRuntimeCompactStrips sessionId={activeSessionKey} variant={isManuscript ? "caption" : "default"} /> : null}

      <ChatInput
        presentation={presentation}
        composerAnchorRef={composerAnchorRef}
        additionalDisabled={chatInputDisabled}
        fileUploadUrl={fileUploadUrl}
        registerPendingSendActions={registerPendingSendActions}
        registerGeneratedTextActions={registerGeneratedTextActions}
        onSessionChange={onSessionChange}
      />
    </div>
    </ChatUiControllerProvider>
  );
}
