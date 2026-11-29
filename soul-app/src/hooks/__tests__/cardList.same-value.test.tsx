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
