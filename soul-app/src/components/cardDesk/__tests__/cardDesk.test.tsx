jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { cardFixture } from '../../../test-support/cards';
import { CardDeskList } from '../CardDeskList';
import { CardDesk } from '../CardDesk';

const now = new Date().toISOString();
const cards = [
  cardFixture({ id: 'review', number: 12, status: 'review', title: '결재 카드', statusChangedAt: now, now: { text: '진행 내용', turn: 'user', ask: '질문 내용', updatedAt: now, sessionId: 's' }, nodeId: 'node-a', modelPreset: 'model-a' }),
  cardFixture({ id: 'running', status: 'running', title: '진행 카드', statusChangedAt: now }),
  cardFixture({ id: 'blocked', status: 'blocked', title: '막힌 카드', statusChangedAt: now }),
  cardFixture({ id: 'awaiting', status: 'awaiting_verification', title: '검증 카드', statusChangedAt: now }),
  cardFixture({ id: 'queued', status: 'queued', title: '대기 카드', queuePositionKey: 'b', statusChangedAt: now }),
  cardFixture({ id: 'queued-first', status: 'queued', title: '먼저 대기', queuePositionKey: 'a', statusChangedAt: now }),
  cardFixture({ id: 'todo', status: 'todo', title: '할 일 카드', statusChangedAt: now }),
  cardFixture({ id: 'old-done', status: 'done', title: '오래된 완료 카드', statusChangedAt: new Date(Date.now() - 90000000).toISOString() }),
  cardFixture({ id: 'done', status: 'done', title: '완료 카드', statusChangedAt: now }),
];
const unreadIds = new Set(['review', 'done']);
beforeEach(async () => { await AsyncStorage.clear(); });

test('작업대 목록은 네 묶음과 카드 정보, 미확인과 접힘 상태를 보여 준다', async () => {
  const props = { cards, unreadIds, selectedCardId: 'review', onSelect: jest.fn(), onMarkAllSeen: jest.fn() };
  const screen = render(<CardDeskList {...props} />);
  await waitFor(() => expect(screen.getByTestId('card-desk-group-running')).toBeTruthy());
  for (const [key, label] of [['running', '실행 중'], ['blocked', '막힘'], ['awaiting_verification', '검증 대기'], ['review', '검수 대기'], ['queued', '대기'], ['todo', '드래프트']])
    expect(within(screen.getByTestId(`card-desk-group-${key}`)).getByText(label)).toBeTruthy();
  expect(screen.queryByText('오래된 완료 카드')).toBeNull();
  expect(screen.getByText('보관 및 처리됨')).toBeTruthy();
  expect(screen.getAllByTestId(/^card-desk-group-(running|blocked|awaiting_verification|review|queued|todo|archived)$/).map(node => node.props.testID)).toEqual([
    'card-desk-group-running', 'card-desk-group-blocked', 'card-desk-group-awaiting_verification', 'card-desk-group-review', 'card-desk-group-queued', 'card-desk-group-todo', 'card-desk-group-archived']);
  for (const key of ['running', 'blocked', 'awaiting_verification', 'review', 'queued', 'todo', 'archived']) expect(screen.getByTestId(`card-desk-count-${key}`).props.children).toBe(key === 'queued' ? '2개' : '1개');
  expect(within(screen.getByTestId('card-desk-group-container-queued')).getAllByTestId(/^card-desk-row-/).map(node => node.props.testID)).toEqual(['card-desk-row-queued-first', 'card-desk-row-queued']);
  expect(screen.getByText('#12')).toBeTruthy();
  expect(screen.getByText('결재 카드')).toBeTruthy();
  expect(screen.getAllByText('검수 대기').length).toBeGreaterThan(0);
  expect(screen.getByText('질문 내용')).toBeTruthy();
  expect(screen.getByText(/node-a/)).toBeTruthy();
  expect(screen.getByText(/model-a/)).toBeTruthy();
  expect(screen.getByTestId('card-desk-unread-review')).toBeTruthy();
  expect(screen.queryByTestId('card-desk-unread-running')).toBeNull();
  expect(screen.queryByText('완료 카드')).toBeNull();
  expect(screen.getByTestId('card-desk-group-unread-archived')).toBeTruthy();
  fireEvent.press(screen.getByTestId('card-desk-group-archived'));
  expect(screen.getByText('완료 카드')).toBeTruthy();
  expect(screen.queryByText('오래된 완료 카드')).toBeNull();
  await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem('soulstream:card-rail-groups:v1'))!).collapsed).not.toContain('archived'));
  screen.unmount();
  const reopened = render(<CardDeskList {...props} />);
  await waitFor(() => expect(reopened.getByText('완료 카드')).toBeTruthy());
});

test('넓은 작업대는 목록 칸, 좁은 작업대는 서랍을 쓰며 카드 선택 후 닫는다', async () => {
  const onSelect = jest.fn();
  const props = { cards, unreadIds: new Set(['review', 'running', 'done']), selectedCardId: 'review', onSelect, onMarkAllSeen: jest.fn(), children: (leading: any) => leading };
  const screen = render(<CardDesk {...props} width={920} sessionOpen={false} />);
  expect(screen.getByTestId('card-desk-rail')).toBeTruthy();
  expect(screen.queryByTestId('card-desk-drawer-button')).toBeNull();
  screen.rerender(<CardDesk {...props} width={750} sessionOpen={false} />);
  expect(screen.queryByTestId('card-desk-rail')).toBeNull();
  expect(screen.getByTestId('card-desk-drawer-unread')).toBeTruthy();
  fireEvent.press(screen.getByTestId('card-desk-drawer-button'));
  await waitFor(() => expect(screen.getByText('진행 카드')).toBeTruthy());
  expect(screen.getByTestId('card-desk-unread-running')).toBeTruthy();
  fireEvent.press(screen.getByTestId('card-desk-row-running'));
  expect(onSelect).toHaveBeenCalledWith('running');
  expect(screen.queryByTestId('card-desk-drawer')).toBeNull();
  screen.rerender(<CardDesk {...props} selectedCardId="running" unreadIds={new Set(['done'])} width={750} sessionOpen={false} />);
  fireEvent.press(screen.getByTestId('card-desk-drawer-button'));
  await waitFor(() => expect(screen.getByTestId('card-desk-row-running').props.accessibilityState.selected).toBe(true));
  expect(screen.queryByTestId('card-desk-unread-running')).toBeNull();
  fireEvent.press(screen.getByTestId('card-desk-row-running'));
  screen.rerender(<CardDesk {...props} width={920} sessionOpen />);
  expect(screen.getByTestId('card-desk-drawer-button')).toBeTruthy();
});

test('뒤쪽 묶음의 연 카드가 선택되고 목록이 그 행으로 이동한다', async () => {
  const { ScrollView } = require('react-native');
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => undefined);
  await AsyncStorage.setItem('soulstream:card-rail-groups:v1', JSON.stringify({ collapsed: ['todo'] }));
  const screen = render(<CardDeskList cards={cards} unreadIds={new Set()} selectedCardId="todo" onSelect={jest.fn()} onMarkAllSeen={jest.fn()} />);
  await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem('soulstream:card-rail-groups:v1'))!).collapsed).not.toContain('todo'));
  expect(screen.getByTestId('card-desk-row-todo').props.accessibilityState.selected).toBe(true);
  const scroll = screen.getByTestId('card-desk-scroll');
  fireEvent(scroll, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 60 } } });
  fireEvent(scroll, 'contentSizeChange', 300, 1000);
  fireEvent(screen.getByTestId('card-desk-group-container-todo'), 'layout', { nativeEvent: { layout: { x: 0, y: 680, width: 300, height: 100 } } });
  fireEvent(screen.getByTestId('card-desk-row-todo'), 'layout', { nativeEvent: { layout: { x: 0, y: 40, width: 300, height: 60 } } });
  await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 720 })));
  scrollTo.mockRestore();
});

test('처음부터 보이는 목록은 늦은 배치를 따라 선택 행을 맞추고 직접 끌면 멈춘다', async () => {
  const { ScrollView } = require('react-native');
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => undefined);
  try {
    const screen = render(<CardDesk cards={cards} unreadIds={new Set()} selectedCardId="todo" onSelect={jest.fn()}
      onMarkAllSeen={jest.fn()} width={920} sessionOpen={false}>{() => null}</CardDesk>);
    await waitFor(async () => expect(await AsyncStorage.getItem('soulstream:card-rail-groups:v1')).not.toBeNull());
    const list = within(screen.getByTestId('card-desk-rail'));
    const scroll = list.getByTestId('card-desk-scroll');
    const group = list.getByTestId('card-desk-group-container-todo');
    const row = list.getByTestId('card-desk-row-todo');
    fireEvent(group, 'layout', { nativeEvent: { layout: { x: 0, y: 50, width: 300, height: 100 } } });
    fireEvent(row, 'layout', { nativeEvent: { layout: { x: 0, y: 40, width: 300, height: 60 } } });
    fireEvent(scroll, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 300 } } });
    fireEvent(scroll, 'contentSizeChange', 300, 1000);
    fireEvent(group, 'layout', { nativeEvent: { layout: { x: 0, y: 840, width: 300, height: 100 } } });

    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 640 }));

    const callCount = scrollTo.mock.calls.length;
    fireEvent(scroll, 'scrollBeginDrag');
    fireEvent(group, 'layout', { nativeEvent: { layout: { x: 0, y: 940, width: 300, height: 100 } } });
    fireEvent(scroll, 'contentSizeChange', 300, 1100);
    expect(scrollTo).toHaveBeenCalledTimes(callCount);
  } finally {
    scrollTo.mockRestore();
  }
});
