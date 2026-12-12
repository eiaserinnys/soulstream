import React, { useRef } from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import type { FlatList } from 'react-native';
import type { StreamingSlots } from '../../../store/chatStore';
import type { SessionEvent } from '../../../api/types';
import type { ChatBodyStyles } from '../ChatBody.styles';
import type { ChatRenderItem, PersistentDisplayProjectionSettings } from '../groupChatEvents';
import { ChatEventList, isManuscriptNarration } from '../ChatEventList';
import { useChatBottomFollow } from '../useChatBottomFollow';
import { useChatRenderItems } from '../useChatRenderItems';
import { ChatUiControllerProvider, useChatUiController } from '../../chat-ui/ChatUiControllerProvider';
import { readChatUiPublication } from '../../chat-ui/chatUiPublication';
import { chatUiFixtureEvent } from '../../../component-review/chat-ui-fixtures';

const mockFlatListState = {
  props: null as Record<string, any> | null,
  mounts: 0,
  unmounts: 0,
  scrollToOffset: jest.fn(),
  recordInteraction: jest.fn(),
};
const mockRenderOrder: string[] = [];
const mockNarrationByEvent = new Map<string, boolean | undefined>();

jest.mock('react-native/Libraries/Lists/FlatList', () => {
  const ReactModule = jest.requireActual('react');
  const MockFlatList = ReactModule.forwardRef((props: any, ref: any) => {
    ReactModule.useEffect(() => {
      mockFlatListState.mounts += 1;
      return () => { mockFlatListState.unmounts += 1; };
    }, []);
    mockFlatListState.props = props;
    ReactModule.useImperativeHandle(ref, () => ({
      recordInteraction: mockFlatListState.recordInteraction,
      scrollToOffset: (options: { offset: number; animated: boolean }) => {
        mockFlatListState.scrollToOffset(options);
      },
    }));
    return ReactModule.createElement(
      ReactModule.Fragment,
      null,
      props.data.map((item: ChatRenderItem, index: number) =>
        ReactModule.createElement(
          ReactModule.Fragment,
          { key: props.keyExtractor(item, index) },
          props.renderItem({ item, index, separators: {} }),
        ),
      ),
    );
  });
  return { __esModule: true, default: MockFlatList };
});

jest.mock('../../events/EventRenderer', () => ({
  EventRenderer: ({ event, narration }: { event: SessionEvent; narration?: boolean }) => {
    mockRenderOrder.push(`event:${event.id}`);
    mockNarrationByEvent.set(event.id, narration);
    return null;
  },
}));
jest.mock('../../events/EventContextMenu', () => ({
  EventContextMenu: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('../../events/ToolEvent', () => ({ ToolEvent: ({ start }: {start: SessionEvent}) => { mockRenderOrder.push(`tool:${start.id}`); return null; } }));
jest.mock('../../events/TurnSummaryCaption', () => ({
  TurnSummaryCaption: ({ content }: { content: string }) => {
    mockRenderOrder.push(`summary:${content}`);
    return null;
  },
}));
jest.mock('../ReportTimelineRow', () => {
  const ReactModule = jest.requireActual('react');
  const Native = jest.requireActual('react-native');
  return {
    ReportTimelineRow: ({ line, onOpenCard }: { line: { title: string; card_id: string | null }; onOpenCard?: (id: string) => void }) =>
      ReactModule.createElement(Native.Pressable, {
        accessibilityRole: 'link',
        onPress: () => { if (line.card_id) onOpenCard?.(line.card_id); },
      }, ReactModule.createElement(Native.Text, null, `timeline:${line.title}`)),
  };
});
jest.mock('../TypingIndicator', () => ({ TypingIndicator: () => null }));
jest.mock('../ManuscriptActivitySegment', () => ({ ManuscriptActivitySegment: () => null }));
jest.mock('../HistoryFetchError', () => ({ HistoryFetchError: () => null }));
jest.mock('../../../hooks/useOpenContentLink', () => ({
  useOpenContentLink: () => jest.fn(),
}));
jest.mock('../ChatNewMessageButton', () => ({ ChatNewMessageButton: () => null }));
jest.mock('../LabeledDivider', () => {
  const ReactModule = jest.requireActual('react');
  const Native = jest.requireActual('react-native');
  return {
    LabeledDivider: ({ label }: { label: string }) => ReactModule.createElement(Native.Text, null, label),
  };
});
jest.mock('../../../theme', () => ({
  useTokens: () => ({
    colors: { accentTint: 'transparent', accent: 'blue' },
    spacing: { sm: 8 },
  }),
}));

const styles = {
  list: {},
  listContent: {},
} as ChatBodyStyles;

const ev = (
  id: string,
  type: SessionEvent['type'],
  data: Record<string, unknown> = {},
): SessionEvent => ({ id, type, data });

const noop = () => {};
test('UI values and notices under the real provider do not render ordinary rows again', () => {
  const ui = chatUiFixtureEvent('normal');
  const publication = readChatUiPublication(ui.data);
  if (publication.kind !== 'rich') throw Error('공개 UI fixture가 필요합니다.');
  let controller!: ReturnType<typeof useChatUiController>;
  function Controls() { controller = useChatUiController(publication as Extract<typeof publication, { kind: 'rich' }>); return null; }
  render(<ChatUiControllerProvider sessionId="sess-a" appendGeneratedText={() => ({ ok: true })}>
    <Controls />
    <Harness events={[
      ev('plain', 'assistant_message', { content: '일반 글' }),
      ev('user', 'user_message', { text: '사용자 글' }),
      ev('tool', 'tool_start', { tool_name: 'Read', tool_use_id: 'read' }),
      ui,
    ]} />
  </ChatUiControllerProvider>);
  const counts = () => ['event:plain', 'event:user', 'tool:tool'].map(key => mockRenderOrder.filter(value => value === key).length);
  const before = counts();
  expect(before.every(count => count > 0)).toBe(true);
  act(() => controller.set('seats', 12));
  expect(counts()).toEqual(before);
  act(() => { void controller.action('reset', { type: 'reset' }); });
  expect(counts()).toEqual(before);
});
function Harness({
  events,
  sessionId = 'sess-a',
  streamingSlots,
  presentation = 'default',
  persistentDisplaySettings,
  showNewMessage = false,
  onOpenReportCard,
}: {
  events: SessionEvent[];
  sessionId?: string;
  streamingSlots?: StreamingSlots;
  presentation?: 'default' | 'manuscript';
  persistentDisplaySettings?: PersistentDisplayProjectionSettings;
  showNewMessage?: boolean;
  onOpenReportCard?: (cardId: string) => void;
}) {
  const flatListRef = useRef<FlatList<ChatRenderItem> | null>(null);
  const { reversedItems, bottomFollowItemKey } = useChatRenderItems({
    events,
    pendingOptimistic: undefined,
    streamingSlots,
    sessionStatus: 'running',
    persistentDisplaySettings,
    presentation,
  });
  const follow = useChatBottomFollow({
    flatListRef,
    sessionId,
    bottomItemKey: bottomFollowItemKey,
  });

  return (
    <ChatEventList
      flatListRef={flatListRef}
      items={reversedItems}
      session={undefined}
      sessionId={sessionId}
      api={null}
      styles={styles}
      accentColor="blue"
      requestOlder={noop}
      onScroll={(event) =>
        follow.onScrollOffsetChange(event.nativeEvent.contentOffset.y)
      }
      onScrollBeginDrag={follow.onScrollBeginDrag}
      historyLoading={false}
      reachedTop={false}
      hasFetchError={false}
      retryFromError={noop}
      archiveThawing={false}
      archiveUnavailable={false}
      retryArchiveFromStart={noop}
      mvcpEnabled
      onContentSizeChange={follow.onContentSizeChange}
      presentation={presentation}
      showNewMessage={showNewMessage}
      onPressNewMessage={noop}
      onOpenReportCard={onOpenReportCard}
    />
  );
}

describe('chat row render isolation', () => {
  const base = [ev('1', 'user_message', { text: '질문' }), ev('2', 'assistant_message', { text: '이전 답변' }),
    ev('3', 'tool_start', { tool_use_id: 'tool-a', tool_name: 'exec_command' })];
  beforeEach(() => { mockRenderOrder.length = 0; mockNarrationByEvent.clear(); });

  it('실제 렌더 아이템 경로의 보고 타임라인을 전용 행에 보내고 카드 열기를 전달한다', () => {
    const openCard = jest.fn();
    const view = render(<Harness presentation="manuscript" onOpenReportCard={openCard} events={[
      ev('timeline', 'report_timeline', {
        line_key: 'card-1', status: 'review', title: '검수 요청', detail: '', card_id: 'card-1', card_number: 1,
      }),
    ]} />);

    fireEvent.press(view.getByText('timeline:검수 요청'));
    expect(openCard).toHaveBeenCalledWith('card-1');
  });

  it('dims manuscript prose only after its next chronological tool activity arrives', () => {
    const progress = ev('progress', 'assistant_message', { text: '두 건을 나눠 맡깁니다.' });
    const view = render(<Harness events={[progress]} presentation="manuscript" />);
    expect(mockNarrationByEvent.get('progress')).toBe(false);

    view.rerender(<Harness events={[
      progress,
      ev('tool', 'tool_start', { tool_use_id: 'tool-a', tool_name: 'Read' }),
      ev('final', 'assistant_message', { text: '확인 결과입니다.' }),
    ]} presentation="manuscript" />);

    expect(mockNarrationByEvent.get('progress')).toBe(true);
    expect(mockNarrationByEvent.get('final')).toBe(false);
  });

  it('keeps a marked manuscript narration without an activity successor', () => {
    const marked: ChatRenderItem = {
      kind: 'event',
      event: ev('marked', 'assistant_message', { text: '응답' }),
      key: 'marked',
      manuscriptNarration: true,
    };
    expect(isManuscriptNarration(marked, undefined)).toBe(true);

    const unmarked: ChatRenderItem = {
      kind: 'event',
      event: ev('unmarked', 'assistant_message', { text: '응답' }),
      key: 'unmarked',
    };
    expect(isManuscriptNarration(unmarked, undefined)).toBe(false);
  });

  it('does not dim assistant rows carrying a UI publication', () => {
    render(<Harness events={[
      ev('ui', 'assistant_message', { text: '구조화 화면', ui: { version: 1 } }),
      ev('tool', 'tool_start', { tool_use_id: 'tool-a', tool_name: 'Read' }),
    ]} presentation="manuscript" />);

    expect(mockNarrationByEvent.get('ui')).toBe(false);
  });

  it('recognizes a thinking event as the next chronological manuscript item', () => {
    render(<Harness events={[
      ev('progress', 'assistant_message', { text: '먼저 읽어 보겠습니다.' }),
      ev('thinking', 'thinking_delta', { thinking: '결과를 검토합니다.' }),
    ]} presentation="manuscript" />);

    expect(mockNarrationByEvent.get('progress')).toBe(true);
  });

  it('keeps the manuscript FlatList mounted when the new-message button appears', () => {
    mockFlatListState.mounts = 0;
    mockFlatListState.unmounts = 0;
    const view = render(<Harness events={base} presentation="manuscript" />);
    expect(mockFlatListState.mounts).toBe(1);
    view.rerender(<Harness events={base} presentation="manuscript" showNewMessage />);
    expect(mockFlatListState.mounts).toBe(1);
    expect(mockFlatListState.unmounts).toBe(0);
  });

  it('text delta renders only its streaming row, retaining every history row', () => {
    const stream = (text: string) => ({ assistant: ev('live', 'assistant_message', { text, streamIdentity: 'live' }) });
    const view = render(<Harness events={base} streamingSlots={stream('첫 조각')} />);
    mockRenderOrder.length = 0;
    view.rerender(<Harness events={base} streamingSlots={stream('첫 조각 다음 조각')} />);
    expect(mockRenderOrder).toEqual(['event:live']);
  });

  it('tool result renders only the matched tool row', () => {
    const view = render(<Harness events={base} />);
    mockRenderOrder.length = 0;
    view.rerender(<Harness events={[...base, ev('4', 'tool_result', { tool_use_id: 'tool-a', result: '결과' })]} />);
    expect(mockRenderOrder).toEqual(['tool:3']);
  });

  it('inserting a tool row preserves the identities and renders of all existing rows', () => {
    const view = render(<Harness events={base} />);
    mockRenderOrder.length = 0;
    view.rerender(<Harness events={[...base, ev('5', 'tool_start', { tool_use_id: 'tool-b', tool_name: 'exec_command' })]} />);
    expect(mockRenderOrder).toEqual(['tool:5']);
  });

  it.each([
    ['true', { context_reset: true }, '새 세대 · 문맥 초기화'],
    ['false', { context_reset: false }, '새 세대'],
    ['missing', {}, '새 세대'],
  ] as const)('generation divider keeps its label for context_reset %s', (_name, data, expected) => {
    const view = render(<Harness
      events={[ev('generation', 'generation_started', data)]}
      persistentDisplaySettings={{ showGenerationSeparator: true, showJevCandidates: false }}
    />);

    expect(view.getByText(expected)).toBeTruthy();
    expect(view.queryByText(expected === '새 세대' ? '새 세대 · 문맥 초기화' : '새 세대')).toBeNull();
  });
});
