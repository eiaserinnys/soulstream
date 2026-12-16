import React, { useRef } from 'react';
import { render } from '@testing-library/react-native';
import type { FlatList } from 'react-native';
import type { StreamingSlots } from '../../../store/chatStore';
import type { SessionEvent } from '../../../api/types';
import type { ChatBodyStyles } from '../ChatBody.styles';
import type { ChatRenderItem } from '../groupChatEvents';
import { ChatEventList } from '../ChatEventList';
import { useChatBottomFollow } from '../useChatBottomFollow';
import { useChatRenderItems } from '../useChatRenderItems';

const mockMarkdownState = {
  mounts: 0,
  unmounts: 0,
  markdowns: [] as string[],
};

jest.mock('react-native-enriched-markdown', () => {
  const ReactModule = jest.requireActual('react');
  const Native = jest.requireActual('react-native');
  return {
    EnrichedMarkdownText: (props: any) => {
      ReactModule.useEffect(() => {
        mockMarkdownState.mounts += 1;
        mockMarkdownState.markdowns.push(props.markdown);
        return () => { mockMarkdownState.unmounts += 1; };
      }, []);
      return ReactModule.createElement(Native.Text, props, props.markdown);
    },
  };
});

jest.mock('react-native/Libraries/Lists/FlatList', () => {
  const ReactModule = jest.requireActual('react');
  const MockFlatList = ReactModule.forwardRef((props: any, ref: any) => {
    ReactModule.useImperativeHandle(ref, () => ({
      recordInteraction: () => {},
      scrollToOffset: () => {},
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

jest.mock('../../events/EventContextMenu', () => ({
  EventContextMenu: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('../../events/ToolEvent', () => ({ ToolEvent: () => null }));
jest.mock('../../events/TurnSummaryCaption', () => ({ TurnSummaryCaption: () => null }));
jest.mock('../ReportTimelineRow', () => ({ ReportTimelineRow: () => null }));
jest.mock('../TypingIndicator', () => ({ TypingIndicator: () => null }));
jest.mock('../ManuscriptActivitySegment', () => ({ ManuscriptActivitySegment: () => null }));
jest.mock('../HistoryFetchError', () => ({ HistoryFetchError: () => null }));
jest.mock('../ChatNewMessageButton', () => ({ ChatNewMessageButton: () => null }));
jest.mock('../LabeledDivider', () => ({ LabeledDivider: () => null }));
jest.mock('../../../hooks/useOpenContentLink', () => {
  const openContentLink = jest.fn();
  return { useOpenContentLink: () => openContentLink };
});
jest.mock('../../../theme/useDeviceType', () => ({
  useDeviceType: () => 'phone',
  deviceTypeToBaseKey: (type: string) => type === 'phone' ? 'phone' : 'tablet',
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

function Harness({
  events,
  streamingSlots,
  presentation = 'default',
}: {
  events: SessionEvent[];
  streamingSlots?: StreamingSlots;
  presentation?: 'default' | 'manuscript';
}) {
  const flatListRef = useRef<FlatList<ChatRenderItem> | null>(null);
  const { reversedItems, bottomFollowItemKey } = useChatRenderItems({
    events,
    pendingOptimistic: undefined,
    streamingSlots,
    sessionStatus: 'running',
    presentation,
  });
  const follow = useChatBottomFollow({
    flatListRef,
    sessionId: 'sess-a',
    bottomItemKey: bottomFollowItemKey,
  });

  return (
    <ChatEventList
      flatListRef={flatListRef}
      items={reversedItems}
      session={undefined}
      sessionId="sess-a"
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
    />
  );
}

describe('streaming markdown row across completion', () => {
  beforeEach(() => {
    mockMarkdownState.mounts = 0;
    mockMarkdownState.unmounts = 0;
    mockMarkdownState.markdowns.length = 0;
  });

  test('스트리밍 슬롯에서 최종 assistant_message로 넘어갈 때 렌더러가 다시 마운트되지 않고 말풍선이 하나로 남는다', () => {
    const streamText = '## 제목\n\n- **굵게** 항목';
    const finalText = '## 제목\n\n- **굵게** 항목\n\n최종 전문';
    const streamingSlots: StreamingSlots = {
      assistantByStream: {
        'stream-final': ev('live-1', 'text_delta', {
          text: streamText,
          streamIdentity: 'stream-final',
          liveSeq: 1,
          liveTextMode: 'replace',
          _live_only: true,
        }),
      },
    };
    const finalEvent = ev('81', 'assistant_message', {
      type: 'assistant_message',
      content: finalText,
      streamIdentity: 'stream-final',
      liveSeq: 2,
      liveTextMode: 'append',
      _final_for_live_stream: true,
    });

    const view = render(<Harness events={[]} streamingSlots={streamingSlots} />);
    expect(mockMarkdownState.mounts).toBe(1);
    expect(view.getAllByTestId('assistant-message-bubble')).toHaveLength(1);
    expect(view.getByTestId('assistant-markdown').props.markdown).toBe(streamText);

    view.rerender(<Harness events={[finalEvent]} streamingSlots={undefined} />);

    expect(mockMarkdownState.unmounts).toBe(0);
    expect(mockMarkdownState.mounts).toBe(1);
    expect(view.getAllByTestId('assistant-message-bubble')).toHaveLength(1);
    expect(view.getByTestId('assistant-markdown').props.markdown).toBe(finalText);
  });
});
