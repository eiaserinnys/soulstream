import { useMemo, useRef } from 'react';
import { FlatList, View } from 'react-native';
import { useTokens } from '../theme';
import { ChatEventList } from '../components/chat/ChatEventList';
import { makeStyles as makeChatBodyStyles } from '../components/chat/ChatBody.styles';
import { SearchArrivalRecordCard } from '../components/chat/SearchArrivalRecordCard';
import type { ChatRenderItem } from '../components/chat/groupChatEvents';
import type { SessionEvent } from '../api/types';

const QUERY = '도착';
const RECORD_TEXT = Array.from({ length: 40 }, (_, index) => {
  const line = index + 1;
  const match = line === 37 ? ' 검색 낱말 도착.' : '';
  return `${line}번째 줄: 검색 결과에서 가져온 긴 원문입니다. 에이전트가 길게 쓴 답변이나 도구 결과는 보통 이 정도로 깁니다.${match}`;
}).join('\n');

function event(id: number, type: SessionEvent['type'], data: Record<string, unknown>): SessionEvent {
  return { id: String(id), type, data } as unknown as SessionEvent;
}

const user: ChatRenderItem = {
  kind: 'event',
  key: 'u1',
  event: event(101, 'user_message', { text: '사용자 말풍선에서 도착한 낱말을 표시합니다.' }),
};
const assistant: ChatRenderItem = {
  kind: 'event',
  key: 'a1',
  event: event(102, 'assistant_message', { text: '에이전트 말풍선은 도착 고리만 남습니다.' }),
};
const tool: ChatRenderItem = {
  kind: 'tool',
  key: 't1',
  start: event(103, 'tool_start', { tool_name: 'Read', tool_input: 'search.md' }),
  result: event(104, 'tool_result', { result: '도착한 도구 결과 글입니다.' }),
};
const nextQuestion: ChatRenderItem = {
  kind: 'event',
  key: 'u2',
  event: event(105, 'user_message', { text: '다음 질문입니다.' }),
};
const activity: ChatRenderItem = {
  kind: 'activity',
  key: 'act1',
  items: [{
    kind: 'tool',
    key: 't2',
    start: event(203, 'tool_start', { tool_name: 'Read', tool_input: 'search.md' }),
    result: event(204, 'tool_result', { result: '도착한 도구 결과 글입니다.' }),
  }],
} as unknown as ChatRenderItem;

const noop = () => {};

function EventList({
  items,
  highlighted,
  focusedTool,
  presentation,
  showNewMessage = false,
  showJumpToMatch = false,
  height,
  testID,
}: {
  items: ChatRenderItem[];
  highlighted: string | null;
  focusedTool?: number | null;
  presentation: 'default' | 'manuscript';
  showNewMessage?: boolean;
  showJumpToMatch?: boolean;
  height?: number;
  testID?: string;
}) {
  const t = useTokens();
  const styles = useMemo(() => makeChatBodyStyles(t, presentation), [t, presentation]);
  const ref = useRef<FlatList<ChatRenderItem> | null>(null);
  return (
    <View testID={testID} style={height ? { height } : { flex: 1 }}>
      <ChatEventList
        flatListRef={ref}
        items={items}
        session={undefined}
        sessionId="review-pas-1"
        api={null}
        styles={styles}
        accentColor={t.colors.accent}
        requestOlder={noop}
        onScroll={noop}
        onScrollBeginDrag={noop}
        historyLoading={false}
        reachedTop
        hasFetchError={false}
        archiveThawing={false}
        archiveUnavailable={false}
        retryFromError={noop}
        retryArchiveFromStart={noop}
        mvcpEnabled={false}
        highlightedItemKey={highlighted}
        highlightQuery={QUERY}
        focusedToolEventId={focusedTool ?? null}
        onContentSizeChange={noop}
        presentation={presentation}
        showNewMessage={showNewMessage}
        onPressNewMessage={noop}
        showJumpToMatch={showJumpToMatch}
        onJumpToMatch={noop}
      />
    </View>
  );
}

function recordApiFor(state: string | null) {
  let calls = 0;
  return {
    getSessionEvent: async (): Promise<SessionEvent> => {
      calls += 1;
      if (state === 'record-loading') return new Promise<SessionEvent>(() => {});
      if (state === 'record-failed') throw new Error('review record failure');
      if (state === 'record-retry' && calls === 1) throw new Error('review record failure');
      if (state === 'long-path') {
        return event(42, 'assistant_message', { text: `/${'folder/'.repeat(18)}도착.tsx 다음 단계` });
      }
      return event(42, 'assistant_message', { text: RECORD_TEXT });
    },
  };
}

export function SearchArrivalSamples() {
  const t = useTokens();
  const chatStyles = useMemo(() => makeChatBodyStyles(t), [t]);
  const state = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('state')
    : null;
  const recordApi = useMemo(() => recordApiFor(state), [state]);
  const reversed = [nextQuestion, tool, assistant, user];

  return (
    <View testID="review-search-arrival-samples" style={{ gap: t.spacing.md, padding: t.spacing.md }}>
      <View testID="review-search-arrival-rows" style={{ gap: t.spacing.md }}>
        <EventList items={reversed} highlighted="u1" presentation="default" height={t.spacing.xxxl * 10} />
        <EventList items={reversed} highlighted="a1" presentation="default" height={t.spacing.xxxl * 10} />
        <EventList testID="review-search-arrival-tool" items={[tool]} highlighted="t1" focusedTool={103} presentation="default" height={t.spacing.xxxl * 8} />
      </View>
      <View testID="review-search-arrival-manuscript" style={{ gap: t.spacing.md }}>
        <EventList items={reversed} highlighted="u1" presentation="manuscript" height={t.spacing.xxxl * 10} />
        <EventList items={reversed} highlighted="a1" presentation="manuscript" height={t.spacing.xxxl * 10} />
        <EventList testID="review-search-arrival-activity" items={[nextQuestion, activity, assistant, user]} highlighted="act1" focusedTool={203} presentation="manuscript" height={t.spacing.xxxl * 11} />
      </View>
      <View
        testID="review-search-arrival-chatbody"
        style={[chatStyles.container, { height: t.spacing.xxxl * 20 }]}
      >
        <SearchArrivalRecordCard
          sessionId="review-pas-1"
          eventId={42}
          query={QUERY}
          api={recordApi}
          onFindMore={noop}
          defaultExpanded
        />
        <View testID="review-search-arrival-list-area" style={chatStyles.listArea}>
          <EventList
            items={[nextQuestion, tool, assistant, user]}
            highlighted="u1"
            presentation="manuscript"
            showNewMessage
            showJumpToMatch
          />
        </View>
      </View>
    </View>
  );
}
