import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  FlatList,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import type { ToolTraceResponse } from '../../api/client';
import type { PersistentTurnUsageMode } from '../../../../packages/wire-schema/src/persistent_session_settings';
import type { ChatBodyStyles } from './ChatBody.styles';
import type { ReportTimelineRowLine } from '../../../../packages/wire-schema/src/persistent_report';
import type { ChatRenderItem } from './groupChatEvents';
import { ReportTimelineRow } from './ReportTimelineRow';
import { EventContextMenu } from '../events/EventContextMenu';
import { EventRenderer, type ChatMessageSession } from '../events/EventRenderer';
import {
  createMessageSelectionModel,
  type MessageSelectionModel,
} from '../events/message-selection-model';
import { ToolEvent } from '../events/ToolEvent';
import { TurnSummaryCaption } from '../events/TurnSummaryCaption';
import { TurnEndCaptions } from './TurnEndCaptions';
import { AgentMessageGroup } from './AgentMessageGroup';
import { TypingIndicator } from './TypingIndicator';
import { ManuscriptActivitySegment } from './ManuscriptActivitySegment';
import { HistoryFetchError } from './HistoryFetchError';
import { useTokens } from '../../theme';
import { ChatNewMessageButton } from './ChatNewMessageButton';
import { ChatJumpToMatchButton } from './ChatJumpToMatchButton';
import { CollapsibleCaption, CollapsibleCaptionLine } from './CollapsibleCaption';
import { LabeledDivider } from './LabeledDivider';
import { ChatUiEventContextMenu } from '../chat-ui/ChatUiEventContextMenu';
import { readChatUiPublication } from '../chat-ui/chatUiPublication';
import { SearchArrivalSegment, type ArrivalRefs } from './searchArrivalSegment';
import { SearchMarkedText } from './searchHighlight';

// FlatList onEndReachedThreshold 시맨틱: remainingLength / viewportLength.
// 1.0 = 끝까지 한 화면 분량이 남았을 때 미리 페치 트리거. inverted 모드에서는 위쪽(과거)
// 으로 한 화면 더 가기 전에 다음 페이지가 도착하도록 하여 사용자 스크롤 시 보충 로딩이
// 시각적으로 노출되지 않게 한다. (사용자 의도: "여유 있게 미리 요청")
const PREFETCH_THRESHOLD = 1.0;
const INITIAL_NUM_TO_RENDER = 15;

export function isManuscriptNarration(
  item: ChatRenderItem,
  next: ChatRenderItem | undefined,
): boolean {
  if (item.kind !== 'event') return false;
  if (item.manuscriptNarration === true) return true;
  if (item.event.type !== 'assistant_message' && item.event.type !== 'text_delta') return false;
  if (item.event.data?.ui !== undefined) return false;
  return next?.kind === 'activity'
    || next?.kind === 'tool'
    || (next?.kind === 'event' && (
      next.event.type === 'thinking_start'
      || next.event.type === 'thinking_delta'
      || next.event.type === 'thinking_end'
    ));
}

interface Props {
  flatListRef: React.RefObject<FlatList<ChatRenderItem> | null>;
  items: ChatRenderItem[];
  onRetryPending?: (eventId: string) => void;
  onRestorePending?: (eventId: string) => void;
  onRetryFailedDelivery?: (message: { text: string; attachmentPaths: readonly string[] }) => void;
  onRestoreFailedDelivery?: (text: string) => void;
  session: ChatMessageSession | undefined;
  sessionId: string;
  api: { getTimelineTrace: (sessionId: string, timelineId: string) => Promise<ToolTraceResponse> } | null;
  styles: ChatBodyStyles;
  accentColor: string;
  requestOlder: () => void;
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollBeginDrag: () => void;
  historyLoading: boolean;
  reachedTop: boolean;
  hasFetchError: boolean;
  archiveThawing: boolean;
  archiveUnavailable: boolean;
  retryFromError: () => void;
  retryArchiveFromStart: () => void;
  mvcpEnabled: boolean;
  /** 검색 표적 앞뒤 창을 읽는 동안. 아래(새 쪽) 받기 표시와 「최신으로」 단추를 켠다. */
  anchorMode?: boolean;
  /** 앵커 첫 창의 행 수. 앵커 모드 동안 이만큼은 가상화하지 않고 그려 잰다. */
  anchorWindowSize?: number;
  newerLoading?: boolean;
  newerError?: boolean;
  onRetryNewer?: () => void;
  onPressLatest?: () => void;
  arrivalRef?: ArrivalRefs;
  highlightedItemKey?: string | null;
  /** 포커스된 행의 일치 단어 강조 검색어. */
  highlightQuery?: string;
  /** 포커스가 도구 행이면 그 행의 tool_start id. */
  focusedToolEventId?: number | null;
  onViewableItemsChanged?: (keys: string[]) => void;
  onContentSizeChange: (height: number) => void;
  onLayout?: (height: number) => void;
  onScrollToIndexFailed?: (info: {
    index: number;
    highestMeasuredFrameIndex: number;
    averageItemLength: number;
  }) => void;
  presentation?: 'default' | 'manuscript';
  showNewMessage?: boolean;
  onPressNewMessage?: () => void;
  showJumpToMatch?: boolean;
  onJumpToMatch?: () => void;
  onOpenReportCard?: (cardId: string) => void;
}

export const ChatEventList = memo(function ChatEventList({
  flatListRef,
  items,
  onRetryPending,
  onRestorePending,
  onRetryFailedDelivery,
  onRestoreFailedDelivery,
  session,
  sessionId,
  api,
  styles,
  accentColor,
  requestOlder,
  onScroll,
  onScrollBeginDrag,
  historyLoading,
  reachedTop,
  hasFetchError,
  archiveThawing,
  archiveUnavailable,
  retryFromError,
  retryArchiveFromStart,
  mvcpEnabled,
  anchorMode = false,
  anchorWindowSize = 0,
  newerLoading = false,
  newerError = false,
  onRetryNewer,
  onPressLatest,
  arrivalRef,
  highlightedItemKey = null,
  highlightQuery,
  focusedToolEventId = null,
  onViewableItemsChanged,
  onContentSizeChange,
  onLayout,
  onScrollToIndexFailed,
  presentation = 'default',
  showNewMessage = false,
  onPressNewMessage,
  showJumpToMatch = false,
  onJumpToMatch,
  onOpenReportCard,
}: Props) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const [activeSelection, setActiveSelection] = useState<{
    eventKey: string;
    model: MessageSelectionModel;
  } | null>(null);
  // 스트리밍 delta가 이어져도 선택 진입 시점의 본문을 고정한다. 그렇지 않으면 매 delta마다
  // 전체 선택이 다시 적용되어 사용자가 조절한 핸들 범위가 초기화된다.
  const closeSelection = useCallback(() => setActiveSelection(null), []);
  const viewableHandlerRef = useRef(onViewableItemsChanged);
  viewableHandlerRef.current = onViewableItemsChanged;
  const handleViewableItemsChanged = useRef(({ viewableItems }: {
    viewableItems: Array<{ key?: string | null }>;
  }) => {
    viewableHandlerRef.current?.(viewableItems
      .map((entry) => entry.key)
      .filter((key): key is string => typeof key === 'string'));
  }).current;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 50 }).current;

  const selectText = useCallback((eventKey: string, model: MessageSelectionModel) => {
    setActiveSelection({ eventKey, model });
  }, []);
  const extraData = useMemo(() => [activeSelection, highlightedItemKey], [activeSelection, highlightedItemKey]);
  const renderItem = useCallback(({ item, index }: { item: ChatRenderItem; index: number }) => {
    const narration = presentation === 'manuscript'
      && isManuscriptNarration(item, items[index - 1]);
    const highlighted = item.key === highlightedItemKey
      || (item.kind === 'agent-message-group' && item.events.some((event) => event.key === highlightedItemKey));
    const row = (
      <ChatEventRow item={item} session={item.kind === 'event' || item.kind === 'typing' || item.kind === 'agent-message-group' || item.kind === 'activity' ? session : undefined} sessionId={sessionId} api={api}
        onRetryPending={onRetryPending} onRestorePending={onRestorePending}
        onRetryFailedDelivery={onRetryFailedDelivery} onRestoreFailedDelivery={onRestoreFailedDelivery}
        onOpenReportCard={onOpenReportCard}
        selection={activeSelection?.eventKey === item.key ? activeSelection.model : null}
        activeSelection={activeSelection}
        highlighted={highlighted} highlightedItemKey={highlightedItemKey}
        highlightQuery={highlightQuery} focusedToolEventId={focusedToolEventId}
        selectText={selectText} closeSelection={closeSelection}
        presentation={presentation} narration={narration} />
    );
    if (!highlighted) return row;
    const target = arrivalRef && highlightQuery && item.kind === 'event' && item.event.type === 'assistant_message'
      ? { query: highlightQuery, segment: arrivalRef.segment }
      : null;
    return (
      <View collapsable={false} ref={arrivalRef?.cell}>
        <SearchArrivalSegment.Provider value={target}>{row}</SearchArrivalSegment.Provider>
      </View>
    );
  }, [arrivalRef, items, session, sessionId, api, onRetryPending, onRestorePending, onRetryFailedDelivery, onRestoreFailedDelivery, onOpenReportCard, activeSelection, highlightedItemKey, highlightQuery, focusedToolEventId, selectText, closeSelection, presentation]);

  // 앵커 모드의 「최신으로」와 검색 일치의 「일치 위치로」는 목록 아래에 떠 있다. 떠 있는 동안
  // 목록 끝 행(받기 표시, 실패 행, 생각 중)이 단추에 가리지 않도록 단추 줄 자리를 비운다.
  // 일치 단추는 스크롤마다 켜지고 꺼지므로 일치가 잡혀 있는 동안 자리를 유지해 목록이 튀지 않게 한다.
  const reserveFloating = (anchorMode && !!onPressLatest)
    || (!!onJumpToMatch && (highlightedItemKey !== null || showJumpToMatch));
  const newerRow = anchorMode && newerLoading ? (
    <View testID="chat-newer-loading" style={styles.footerLoader}>
      <ActivityIndicator color={accentColor} />
    </View>
  ) : anchorMode && newerError && onRetryNewer ? (
    <HistoryFetchError testID="chat-newer-error" onRetry={onRetryNewer} />
  ) : null;
  const listHeader = newerRow || reserveFloating ? (
    <>
      {newerRow}
      {reserveFloating ? (
        <View testID="chat-floating-reserve" style={{ height: t.hitTarget.min + t.spacing.sm }} />
      ) : null}
    </>
  ) : null;

  const list = (
    <FlatList
      key={sessionId}
      ref={flatListRef}
      data={items}
      inverted
      extraData={extraData}
      keyExtractor={itemKey}
      renderItem={renderItem}
      onTouchStart={() => {
        if (activeSelection !== null) closeSelection();
      }}
      contentContainerStyle={styles.listContent}
      style={styles.list}
      onEndReached={anchorMode ? undefined : requestOlder}
      onEndReachedThreshold={PREFETCH_THRESHOLD}
      // F-H-1: onScroll 핸들러는 useChatHistoryPagination 훅이 제공 — frontier 너머 진입 시
      // 동기적 scrollToOffset(frontier, animated=false) clamp. scrollEventThrottle=16
      // (iOS 최대 60fps).
      onScroll={onScroll}
      onScrollBeginDrag={onScrollBeginDrag}
      onViewableItemsChanged={handleViewableItemsChanged}
      viewabilityConfig={viewabilityConfig}
      scrollEventThrottle={16}
      initialNumToRender={anchorMode
        ? Math.max(INITIAL_NUM_TO_RENDER, anchorWindowSize)
        : INITIAL_NUM_TO_RENDER}
      maxToRenderPerBatch={20}
      windowSize={11}
      removeClippedSubviews={false}
      // F-A: over-bounce 영역 진입 시 native MVCP `_firstVisibleView` 측정 race가
      // contentOffset jump을 일으키는 회귀를 양쪽 끝 항상 차단으로 구조적으로 제거한다.
      bounces={false}
      overScrollMode="never"
      maintainVisibleContentPosition={
        mvcpEnabled
          ? anchorMode
            ? { minIndexForVisible: 0 }
            : { minIndexForVisible: 0, autoscrollToTopThreshold: 10 }
          : undefined
      }
      onContentSizeChange={(_w, h) => onContentSizeChange(h)}
      onLayout={event => onLayout?.(event.nativeEvent.layout.height)}
      onScrollToIndexFailed={onScrollToIndexFailed}
      ListHeaderComponent={listHeader}
      ListFooterComponent={
        historyLoading && !reachedTop ? (
          <View style={styles.footerLoader}>
            <ActivityIndicator color={accentColor} />
            {archiveThawing ? (
              <Text style={styles.footerLoaderText}>
                {translate('app-chat:history.archiveThawing')}
              </Text>
            ) : null}
          </View>
        ) : hasFetchError && !reachedTop ? (
          <HistoryFetchError onRetry={retryFromError} />
        ) : archiveUnavailable ? (
          <HistoryFetchError
            message={translate('app-chat:history.archiveUnavailable')}
            onRetry={retryArchiveFromStart}
          />
        ) : null
      }
    />
  );
  const showFloatingActions =
    (anchorMode && !!onPressLatest)
    || (presentation === 'manuscript' && showNewMessage && !!onPressNewMessage && !anchorMode)
    || (showJumpToMatch && !!onJumpToMatch);
  return (
    <View style={{ flex: 1 }}>
      {list}
      {showFloatingActions ? (
        <View pointerEvents="box-none" style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: t.spacing.sm,
          flexDirection: 'row',
          justifyContent: 'center',
          alignItems: 'center',
          gap: t.spacing.sm,
        }}>
          {showJumpToMatch && onJumpToMatch ? <ChatJumpToMatchButton onPress={onJumpToMatch} /> : null}
          {anchorMode && onPressLatest ? <ChatNewMessageButton onPress={onPressLatest} /> : null}
          {!anchorMode && presentation === 'manuscript' && showNewMessage && onPressNewMessage ? (
            <ChatNewMessageButton onPress={onPressNewMessage} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

interface RowProps {
  item: ChatRenderItem;
  session: Props['session'];
  sessionId: string;
  api: Props['api'];
  onRetryPending: Props['onRetryPending'];
  onRestorePending: Props['onRestorePending'];
  onRetryFailedDelivery: Props['onRetryFailedDelivery'];
  onRestoreFailedDelivery: Props['onRestoreFailedDelivery'];
  onOpenReportCard?: Props['onOpenReportCard'];
  selection: MessageSelectionModel | null;
  activeSelection: { eventKey: string; model: MessageSelectionModel } | null;
  highlighted: boolean;
  highlightedItemKey: string | null;
  highlightQuery?: string;
  focusedToolEventId?: number | null;
  selectText(eventKey: string, model: MessageSelectionModel): void;
  closeSelection(): void;
  presentation: 'default' | 'manuscript';
  narration: boolean;
}

const ChatEventRow = memo(function ChatEventRow({
  item, session, sessionId, api, onRetryPending, onRestorePending,
  onRetryFailedDelivery, onRestoreFailedDelivery, onOpenReportCard,
  selection, activeSelection, highlighted, highlightedItemKey,
  highlightQuery, focusedToolEventId = null,
  selectText, closeSelection, presentation, narration,
}: RowProps) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const markedResultStyle = useMemo(() => highlighted && highlightQuery ? {
    color: t.colors.codeText,
    fontFamily: 'Courier',
    fontSize: t.chatFontSize.meta,
    lineHeight: t.chatFontSize.meta * t.lineHeightRatio,
  } : undefined, [highlighted, highlightQuery, t]);
  if (item.kind === 'typing') return <TypingIndicator session={session}
    {...(presentation === 'manuscript' ? { presentation } : {})} />;
  if (item.kind === 'agent-message-group') {
    return (
      <AgentMessageGroup count={item.events.length}>
        {item.events.map((eventItem) => (
          <ChatEventRow
            key={eventItem.key}
            item={eventItem}
            session={session}
            sessionId={sessionId}
            api={api}
            onRetryPending={onRetryPending}
            onRestorePending={onRestorePending}
            onRetryFailedDelivery={onRetryFailedDelivery}
            onRestoreFailedDelivery={onRestoreFailedDelivery}
            onOpenReportCard={onOpenReportCard}
            selection={activeSelection?.eventKey === eventItem.key ? activeSelection.model : null}
            activeSelection={activeSelection}
            highlighted={eventItem.key === highlightedItemKey}
            highlightedItemKey={highlightedItemKey}
            highlightQuery={highlightQuery}
            focusedToolEventId={focusedToolEventId}
            selectText={selectText}
            closeSelection={closeSelection}
            presentation={presentation}
            narration={false}
          />
        ))}
      </AgentMessageGroup>
    );
  }
  if (item.kind === 'activity') return (
    <ManuscriptActivitySegment
      item={item}
      sessionId={sessionId}
      api={api}
      highlighted={highlighted}
      focusedToolEventId={highlighted ? focusedToolEventId : null}
      highlightQuery={highlighted ? highlightQuery : undefined}
    />
  );
  if (item.kind === 'turn-summary') {
    return (
      <SearchFocusHighlight active={highlighted}>
        <TurnSummaryCaption content={item.content} presentation={presentation} />
      </SearchFocusHighlight>
    );
  }
  if (item.kind === 'turn-end-captions') {
    const captions = <TurnEndCaptions
      usage={item.usage}
      turnUsageMode={item.turnUsageMode}
      summaries={item.summaries}
      persistentInstructionRecorded={item.persistentInstructionRecorded}
    />;
    return (
      <SearchFocusHighlight active={highlighted}>
        <EventContextMenu sessionId={sessionId} event={item.event}>
          {captions}
        </EventContextMenu>
      </SearchFocusHighlight>
    );
  }
  if (item.kind === 'turn-usage') {
    return (
      <SearchFocusHighlight active={highlighted}>
        <>
          <EventContextMenu sessionId={sessionId} event={item.event}>
            <TurnUsageCaptionRow
              title={item.title}
              expandedTitle={item.expandedTitle}
              lines={item.lines}
              presentation={presentation}
            />
          </EventContextMenu>
          {item.summaries?.map((summary) => (
            <TurnSummaryCaption
              key={summary.key}
              content={summary.content}
              presentation={presentation}
            />
          ))}
        </>
      </SearchFocusHighlight>
    );
  }
  if (item.kind === 'jev-candidates') {
    return (
      <SearchFocusHighlight active={highlighted}>
        <CollapsibleCaption title={item.title} align="end" alignmentInset={presentation === 'manuscript' ? 'content' : 'avatar'}>
          {item.lines.map((line, index) => <CollapsibleCaptionLine key={`${item.key}-${index}`}>{line}</CollapsibleCaptionLine>)}
        </CollapsibleCaption>
      </SearchFocusHighlight>
    );
  }
  if (item.kind === 'event' && item.event.type === 'generation_started') {
    const label = translate(item.event.data.context_reset === true ? 'ui:chat.newGenerationReset' : 'ui:chat.newGeneration');
    return <SearchFocusHighlight active={highlighted}><LabeledDivider label={label} alignmentInset={presentation === 'manuscript' ? 'content' : 'avatar'}
      {...(presentation === 'manuscript' ? { lineColor: t.persistentSession.line } : {})} /></SearchFocusHighlight>;
  }
  if (item.kind === 'event' && item.event.type === 'report_timeline') {
    return <SearchFocusHighlight active={highlighted}><ReportTimelineRow
      line={item.event.data as unknown as ReportTimelineRowLine}
      presentation={presentation}
      onOpenCard={onOpenReportCard}
    /></SearchFocusHighlight>;
  }
  if (item.kind === 'tool') {
    return (
      <>
        <EventContextMenu
          sessionId={sessionId}
          event={item.start}
          resultEvent={item.result}
        >
          <ToolEvent
            start={item.start}
            result={item.result}
            sessionId={sessionId}
            api={api}
            presentation={presentation}
            highlighted={highlighted}
            defaultExpanded={highlighted}
            renderResult={highlighted && highlightQuery ? (text) => (
              <SearchMarkedText text={text} query={highlightQuery} style={markedResultStyle} />
            ) : undefined}
          />
        </EventContextMenu>
        {item.summaries?.map((summary) => (
          <TurnSummaryCaption
            key={summary.key}
            content={summary.content}
            presentation={presentation}
          />
        ))}
      </>
    );
  }
  const publication = item.event.type === 'assistant_message' ? readChatUiPublication(item.event.data) : null;
  const hasChatUiText = publication?.kind === 'rich' || publication?.kind === 'unsupported';
  const MessageMenu = hasChatUiText ? ChatUiEventContextMenu : EventContextMenu;
  const selectionModel = createMessageSelectionModel(item.event);
  const selectionActive =
    selection !== null;
  const bubbleEvent = item.event.type === 'user_message'
    || item.event.type === 'intervention_sent'
    || item.event.type === 'assistant_message'
    || item.event.type === 'text_delta';
  const content = (
    <>
      <MessageMenu
        sessionId={sessionId}
        event={item.event}
        onSelectText={hasChatUiText || selectionModel
          ? (model) => selectText(item.key, model)
          : undefined}
        selectionActive={selectionActive}
      >
        <EventRenderer
          event={item.event}
          sessionId={sessionId}
          session={session}
          onRetryPending={onRetryPending}
          onRestorePending={onRestorePending}
          onRetryFailedDelivery={onRetryFailedDelivery}
          onRestoreFailedDelivery={onRestoreFailedDelivery}
          presentation={presentation}
          narration={narration}
          highlightQuery={highlighted ? highlightQuery : undefined}
          highlighted={highlighted}
          selectionModel={
            selectionActive && selection
              ? selection
              : null
          }
          onSelectionDone={closeSelection}
        />
      </MessageMenu>
      {item.turnUsageCaption
        ? <TurnUsageCaptionRow
          title={item.turnUsageCaption.title}
          expandedTitle={item.turnUsageCaption.expandedTitle}
          lines={item.turnUsageCaption.lines}
          turnUsageMode={item.turnUsageMode}
          presentation={presentation}
        />
        : null}
      {item.summaries?.map((summary) => (
        <TurnSummaryCaption
          key={summary.key}
          content={summary.content}
          presentation={presentation}
        />
      ))}
    </>
  );
  return bubbleEvent ? content : <SearchFocusHighlight active={highlighted}>{content}</SearchFocusHighlight>;

});

function TurnUsageCaptionRow({
  title,
  expandedTitle,
  lines,
  turnUsageMode = 'collapsed',
  presentation,
}: {
  title: string;
  expandedTitle?: string;
  lines: string[];
  turnUsageMode?: PersistentTurnUsageMode;
  presentation: 'default' | 'manuscript';
}) {
  const [expanded, setExpanded] = useState(turnUsageMode === 'expanded');
  useEffect(() => setExpanded(turnUsageMode === 'expanded'), [turnUsageMode]);

  return (
    <CollapsibleCaption
      title={title}
      {...(expandedTitle !== undefined ? { expandedTitle } : {})}
      expanded={expanded}
      onExpandedChange={setExpanded}
      alignmentInset={presentation === 'manuscript' ? 'content' : 'avatar'}
    >
      {lines.map((line, index) => (
        <CollapsibleCaptionLine key={`${title}-${index}`} wrap>{line}</CollapsibleCaptionLine>
      ))}
    </CollapsibleCaption>
  );
}

const itemKey = (item: ChatRenderItem) => item.key;

export function SearchFocusHighlight({
  active,
  children,
}: {
  active: boolean;
  children: React.ReactNode;
}) {
  const t = useTokens();
  const style = useMemo(() => active ? ({
    borderRadius: t.radius.root,
    borderWidth: 2,
    borderColor: t.colors.warning,
  }) : undefined, [active, t]);
  return <View testID={active ? 'search-focus-highlight' : undefined} style={style}>{children}</View>;
}
