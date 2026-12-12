import { createRef } from 'react';
import { FlatList } from 'react-native';
import { render, renderHook } from '@testing-library/react-native';
import type { SessionEvent } from '../../api/types';
import { createChatEventGrouper, groupChatEvents } from './groupChatEvents';
import { useChatRenderItems } from './useChatRenderItems';
import { ChatEventList } from './ChatEventList';

let nextId = 0;
const event = (type: SessionEvent['type'], data: Record<string, unknown> = {}): SessionEvent => {
  nextId += 1;
  return { id: String(nextId), type, data };
};

function turn(index: number): SessionEvent[] {
  const tool = `tool-${index}`;
  return [
    event('user_message', { text: `question ${index}`, input_id: `input-${index}` }),
    event('text_start', { tool_use_id: `stream-${index}`, _live_only: true }),
    event('text_delta', { tool_use_id: `stream-${index}`, _live_only: true, text: 'partial' }),
    event('assistant_message', { tool_use_id: `stream-${index}`, _final_for_live_stream: true, text: `answer ${index}` }),
    event('tool_start', { tool_use_id: tool }),
    event('tool_result', { tool_use_id: tool }),
    event('complete', {}),
  ];
}

/** 경계를 넘는 짝(병렬 도구, 도구 실행 중 개입, 늦은 결과, 늦은 확정본)을 모두 담은 흐름. */
function awkwardFlow(): SessionEvent[] {
  return [
    ...turn(1),
    event('user_message', { text: 'parallel', input_id: 'input-p' }),
    event('tool_start', { tool_use_id: 'a' }),
    event('tool_start', { tool_use_id: 'b' }),
    event('intervention_sent', { text: 'meanwhile' }),
    event('tool_result', { tool_use_id: 'b' }),
    event('tool_result', { tool_use_id: 'a' }),
    event('text_delta', { streamIdentity: 'late', text: 'draft' }),
    event('tool_start', { tool_use_id: 'c' }),
    event('assistant_message', { streamIdentity: 'late', _final_for_live_stream: true, text: 'final' }),
    event('tool_start', { tool_use_id: 'orphan' }),
    event('complete', {}),
    event('user_message', { text: 'next' }),
    event('turn_summary', { content: 'summary', final_response_event_id: 4 }),
    event('tool_result', { tool_use_id: 'orphan' }),
    event('text_start', {}),
    event('text_delta', { text: 'open stream' }),
    ...turn(2),
  ];
}

const plainTurn = (label: string): SessionEvent[] => [
  event('user_message', { text: `question ${label}` }),
  event('assistant_message', { text: `answer ${label}` }),
  event('complete', {}),
];

describe('createChatEventGrouper', () => {
  test('짝이 없는 기록도 앞쪽과 중간에 끼운 이벤트를 반영한다', () => {
    nextId = 0;
    const older = plainTurn('older');
    const middle = plainTurn('middle');
    const latest = [...plainTurn('latest'), ...plainTurn('last')];
    const group = createChatEventGrouper();

    for (const events of [latest, [...older, ...latest], [...older, ...middle, ...latest]]) {
      expect(group(events)).toEqual(groupChatEvents(events));
    }
  });

  test('구간을 닫던 이벤트가 빠지거나 그 앞에 이벤트가 끼면 앞 구간을 다시 묶는다', () => {
    nextId = 0;
    const open = [event('user_message', { text: 'q' }), event('text_start', {})];
    const inserted = event('generation_started', {});
    const boundary = event('complete', {});
    const delta = event('text_delta', { delta: 'a' });
    for (const next of [[...open, delta], [...open, inserted, boundary, delta]]) {
      const group = createChatEventGrouper();
      group([...open, boundary, delta]);

      expect(group(next)).toEqual(groupChatEvents(next));
    }
  });

  test('2,000건 넘는 기록에 꼬리 한 건이 붙으면 앞 그룹 객체를 다시 만들지 않는다', () => {
    nextId = 0;
    const events = Array.from({ length: 300 }, (_, index) => turn(index)).flat();
    expect(events.length).toBeGreaterThan(2000);
    const group = createChatEventGrouper();
    const first = group(events);
    const appended = [...events, event('user_message', { text: 'tail' })];

    const second = group(appended);

    expect(second).toEqual(groupChatEvents(appended));
    expect(second.slice(0, first.length - 3).every((item, index) => item === first[index])).toBe(true);
  });

  test('한 건씩 도착하는 모든 시점에서 전체 재계산과 같다', () => {
    nextId = 0;
    const flow = awkwardFlow();
    const group = createChatEventGrouper();
    for (let length = 1; length <= flow.length; length += 1) {
      const events = flow.slice(0, length);
      expect(group(events)).toEqual(groupChatEvents(events));
    }
  });

  test('과거 쪽 삽입, 중간 삽입, 스냅샷과 표시 설정 변경은 전체 재계산과 같다', () => {
    nextId = 0;
    const older = turn(1);
    const middle = turn(2);
    const latest = [...turn(3), event('generation_started', {}), event('user_message', { text: 'last' })];
    const group = createChatEventGrouper();
    const settings = { showGenerationSeparator: true, showJevCandidates: false };

    expect(group(latest)).toEqual(groupChatEvents(latest));
    expect(group([...older, ...latest])).toEqual(groupChatEvents([...older, ...latest]));
    const all = [...older, ...middle, ...latest];
    expect(group(all)).toEqual(groupChatEvents(all));
    expect(group(all, { 'stream-1': true })).toEqual(groupChatEvents(all, { 'stream-1': true }));
    expect(group(all, undefined, settings)).toEqual(groupChatEvents(all, undefined, settings));
  });
});

test.each(['default', 'manuscript'] as const)('%s 화면 목록은 꼬리 추가 뒤 전체 재계산과 같고 앞 행을 재사용한다', (presentation) => {
  nextId = 0;
  const events = Array.from({ length: 300 }, (_, index) => turn(index)).flat();
  const appended = [...events, event('user_message', { text: 'tail' })];
  const args = (value: SessionEvent[]) => ({
    events: value, pendingOptimistic: undefined, streamingSlots: undefined, sessionStatus: 'completed', presentation,
  });
  const incremental = renderHook(({ value }: { value: SessionEvent[] }) => useChatRenderItems(args(value)), {
    initialProps: { value: events },
  });
  const before = incremental.result.current.reversedItems;

  incremental.rerender({ value: appended });

  const after = incremental.result.current.reversedItems;
  const fresh = renderHook(() => useChatRenderItems(args(appended))).result.current.reversedItems;
  expect(after).toEqual(fresh);
  expect(after[after.length - 1]).toBe(before[before.length - 1]);
});

test('채팅 목록의 가상화 창은 windowSize 11, 첫 렌더 15건이다', () => {
  const screen = render(
    <ChatEventList flatListRef={createRef()} items={[]} session={undefined} sessionId="u13" api={null}
      styles={{} as never} accentColor="#000" requestOlder={jest.fn()} onScroll={jest.fn()} onScrollBeginDrag={jest.fn()}
      historyLoading={false} reachedTop hasFetchError={false} retryFromError={jest.fn()}
      archiveThawing={false} archiveUnavailable={false} retryArchiveFromStart={jest.fn()} mvcpEnabled
      onContentSizeChange={jest.fn()} />,
  );

  expect(screen.UNSAFE_getByType(FlatList).props).toMatchObject({ windowSize: 11, initialNumToRender: 15 });
});
