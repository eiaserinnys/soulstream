jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { CardDeskList } from '../../components/cardDesk/CardDeskList';
import { cardFixture } from '../../test-support/cards';
import { cardUnreadKey, useCardUnread } from '../useCardUnread';

test('모두 읽음 단추는 모든 점을 지우고 다시 올려도 남는다', async () => {
  await AsyncStorage.clear();
  const server = 'https://desk.test', email = 'desk@example.com';
  await AsyncStorage.setItem(cardUnreadKey(server, email), JSON.stringify({ baseline: '2020-01-01T00:00:00Z', seen: {} }));
  const cards = [cardFixture({ id: 'one', status: 'running', statusChangedAt: '2021-01-01T00:00:00Z' }),
    cardFixture({ id: 'two', status: 'todo', statusChangedAt: '2021-02-01T00:00:00Z' })];
  function Harness() {
    const unread = useCardUnread(server, email, cards, null);
    return <CardDeskList cards={cards} unreadIds={unread.unreadIds} selectedCardId={null} onSelect={unread.markSeen} onMarkAllSeen={unread.markAllSeen} />;
  }
  const screen = render(<Harness />);
  await waitFor(() => expect(screen.getByTestId('card-desk-unread-one')).toBeTruthy());
  expect(screen.getByTestId('card-desk-unread-two')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('모두 읽음'));
  await waitFor(() => expect(screen.queryByTestId('card-desk-unread-one')).toBeNull());
  expect(screen.queryByTestId('card-desk-unread-two')).toBeNull();
  await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(cardUnreadKey(server, email)))!).baseline).not.toBe('2020-01-01T00:00:00Z'));
  screen.unmount();
  const remounted = render(<Harness />);
  await waitFor(() => expect(remounted.getByTestId('card-desk-row-one')).toBeTruthy());
  expect(remounted.queryByTestId('card-desk-unread-one')).toBeNull();
  expect(remounted.queryByTestId('card-desk-unread-two')).toBeNull();
});
