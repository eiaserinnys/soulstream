jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { cardFixture } from '../../../test-support/cards';
import { useAuthStore } from '../../../store/authStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { useCardStore } from '../../../store/cardStore';
import { cardUnreadKey, useCardUnread } from '../../../hooks/useCardUnread';
import { PersistentSessionTaskList } from '../PersistentSessionTaskList';

const cards = [
  cardFixture({ id: 'changed', status: 'running', statusChangedAt: '2026-02-01T00:00:00Z', assigneeKind: 'agent', assigneeAgentId: 'agent' }),
  cardFixture({ id: 'old', status: 'running', statusChangedAt: '2025-01-01T00:00:00Z', assigneeKind: 'agent', assigneeAgentId: 'agent' }),
];
test('기준 뒤 상태가 바뀐 행만 점을 보이고 열면 확인한다', async () => {
  await AsyncStorage.clear();
  const server = 'https://task-list.test', email = 'list@example.com';
  await AsyncStorage.setItem(cardUnreadKey(server, email), JSON.stringify({ baseline: '2026-01-01T00:00:00Z', seen: {} }));
  const payload = Buffer.from(JSON.stringify({ email, sub: email, exp: 9999999999 })).toString('base64url');
  useAuthStore.setState({ jwt: `header.${payload}.signature` });
  useSettingsStore.setState({ serverUrl: server, persistentSessionDevicePrefs: {} });
  useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, details: {}, pendingItemConfirmations: {} });
  const onOpen = jest.fn();
  const api = { listCards: async () => ({ cards }) } as any;
  function Harness() {
    const unread = useCardUnread(server, email, cards, null);
    return <PersistentSessionTaskList api={api} onOpenCard={id => { unread.markSeen(id); onOpen(id); }} unreadIds={unread.unreadIds} />;
  }
  const screen = render(<Harness />);
  await waitFor(() => expect(screen.getByTestId('card-unread-changed')).toBeTruthy());
  expect(screen.queryByTestId('card-unread-old')).toBeNull();
  fireEvent.press(screen.getByTestId('card-row-changed-summary'));
  expect(onOpen).toHaveBeenCalledWith('changed');
  await waitFor(() => expect(screen.queryByTestId('card-unread-changed')).toBeNull());
});
