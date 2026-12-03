jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { cardFixture } from '../../../test-support/cards';
import { CardDeskList } from '../CardDeskList';
import { CardDesk } from '../CardDesk';

const now = new Date().toISOString();
const cards = [
  cardFixture({ id: 'review', number: 12, status: 'review', title: '결재 카드', statusChangedAt: now, now: { text: '진행 내용', turn: 'user', ask: '질문 내용', updatedAt: now, sessionId: 's' }, nodeId: 'node-a', modelPreset: 'model-a' }),
  cardFixture({ id: 'running', status: 'running', title: '진행 카드', statusChangedAt: now }),
  cardFixture({ id: 'todo', status: 'todo', title: '대기 카드', statusChangedAt: now }),
  cardFixture({ id: 'done', status: 'done', title: '완료 카드', statusChangedAt: now }),
];
const unreadIds = new Set(['review', 'done']);
beforeEach(async () => { await AsyncStorage.clear(); });

test('작업대 목록은 네 묶음과 카드 정보, 미확인과 접힘 상태를 보여 준다', async () => {
  const props = { cards, unreadIds, selectedCardId: 'review', onSelect: jest.fn(), onMarkAllSeen: jest.fn() };
  const screen = render(<CardDeskList {...props} />);
  await waitFor(() => expect(screen.getByText('결재 필요')).toBeTruthy());
  expect(screen.getByText('진행 중')).toBeTruthy();
  expect(screen.getByText('대기 및 할 일')).toBeTruthy();
  expect(screen.getByText('보관 및 처리됨')).toBeTruthy();
  expect(screen.getAllByTestId(/^card-desk-group-(attention|running|waiting|archived)$/).map(node => node.props.testID)).toEqual([
    'card-desk-group-attention', 'card-desk-group-running', 'card-desk-group-waiting', 'card-desk-group-archived']);
  for (const key of ['attention', 'running', 'waiting', 'archived']) expect(screen.getByTestId(`card-desk-count-${key}`).props.children).toBe('1개');
  expect(screen.getByText('#12')).toBeTruthy();
  expect(screen.getByText('결재 카드')).toBeTruthy();
  expect(screen.getByText('검수 대기')).toBeTruthy();
  expect(screen.getByText('질문 내용')).toBeTruthy();
  expect(screen.getByText(/node-a/)).toBeTruthy();
  expect(screen.getByText(/model-a/)).toBeTruthy();
  expect(screen.getByTestId('card-desk-unread-review')).toBeTruthy();
  expect(screen.queryByTestId('card-desk-unread-running')).toBeNull();
  expect(screen.queryByText('완료 카드')).toBeNull();
  expect(screen.getByTestId('card-desk-group-unread-archived')).toBeTruthy();
  fireEvent.press(screen.getByTestId('card-desk-group-archived'));
  expect(screen.getByText('완료 카드')).toBeTruthy();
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
