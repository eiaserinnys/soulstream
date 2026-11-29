import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ApiClient } from '../../api/client';
import { cardFixture } from '../../test-support/cards';
import { useCardStore } from '../../store/cardStore';
import { usePlannerStore } from '../../store/plannerStore';
import { useCardList } from '../useCardList';

beforeEach(() => {
  useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} });
  usePlannerStore.getState().resetForTest();
});

test('같은 카드 목록을 다시 읽으면 목록과 행 참조를 유지한다', async () => {
  const cards = [cardFixture({ id: 'a' }), cardFixture({ id: 'b' })];
  const listCards = jest.fn(async () => ({ cards: JSON.parse(JSON.stringify(cards)) }));
  const api = { listCards } as unknown as ApiClient;
  const { result } = renderHook(() => useCardList(api));
  await waitFor(() => expect(result.current.cards).toHaveLength(2));
  const before = result.current.cards;
  act(() => result.current.refresh());
  await waitFor(() => expect(listCards).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.cards).toBe(before);
  expect(result.current.cards[0]).toBe(before[0]);
});

test('같은 카드의 순서 기록만 바뀌면 목록 훅을 다시 그리지 않는다', async () => {
  const card = cardFixture({ id: 'same-order' });
  const api = { listCards: jest.fn(async () => ({ cards: [card] })) } as unknown as ApiClient;
  let renders = 0;
  const { result } = renderHook(() => { renders += 1; return useCardList(api); });
  await waitFor(() => expect(result.current.cards).toHaveLength(1));
  const before = renders;
  act(() => useCardStore.getState().putDetail({ card, reports: [], comments: [], questions: [], sessions: [] }));
  expect(renders).toBe(before);
});
