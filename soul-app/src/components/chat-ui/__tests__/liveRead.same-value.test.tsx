import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useLiveCardList, useLiveCards } from '../useLiveBinding';
import { useSettingsStore } from '../../../store/settingsStore';
import { useLiveSignalStore } from '../../../store/liveSignalStore';
import { useCardStore } from '../../../store/cardStore';
import { cardFixture } from '../../../test-support/cards';

const mockCard = cardFixture({ id: 'a' });
const mockListCards = jest.fn(async () => ({ cards: JSON.parse(JSON.stringify([mockCard])) }));
const mockGetCard = jest.fn(async () => ({ card: JSON.parse(JSON.stringify(mockCard)), reports: [], comments: [], questions: [], sessions: [] }));
jest.mock('../../../api/client', () => ({ createApiClient: () => ({ listCards: mockListCards, getCard: mockGetCard }) }));

beforeEach(() => {
  useSettingsStore.setState({ serverUrl: 'https://same.test' });
  useLiveSignalStore.getState().reset();
  useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} });
  mockListCards.mockClear();
  mockGetCard.mockClear();
});

test('라이브 목록이 같은 응답을 다시 받으면 read 참조를 유지한다', async () => {
  const { result } = renderHook(() => useLiveCardList({ source: 'card_list' }));
  await waitFor(() => expect(result.current.read.phase).toBe('ready'));
  const before = result.current.read;
  await act(async () => { useLiveSignalStore.getState().disconnected(); useLiveSignalStore.getState().connected(); });
  await waitFor(() => expect(mockListCards).toHaveBeenCalledTimes(2));
  await act(async () => { await Promise.resolve(); });
  expect(result.current.read).toBe(before);
});

test('라이브 카드가 같은 응답을 다시 받으면 read 참조를 유지한다', async () => {
  const ids = ['a'];
  const { result } = renderHook(() => useLiveCards(ids));
  await waitFor(() => expect(result.current.read.phase).toBe('ready'));
  const before = result.current.read;
  await act(async () => { useLiveSignalStore.getState().disconnected(); useLiveSignalStore.getState().connected(); });
  await waitFor(() => expect(mockGetCard).toHaveBeenCalledTimes(2));
  await act(async () => { await Promise.resolve(); });
  expect(result.current.read).toBe(before);
});
