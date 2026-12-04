import { renderHook, waitFor } from '@testing-library/react-native';
import { cardFixture } from '../../test-support/cards';
import { useCardList } from '../useCardList';
import { useCardStore } from '../../store/cardStore';

beforeEach(() => useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, details: {}, pendingItemConfirmations: {} }));
test('최근 완료 카드 선택지는 24시간 범위로 조회하고 기본 목록은 완료를 제외한다', async () => {
  const recent = cardFixture({ id: 'recent', status: 'done', statusChangedAt: new Date(Date.now() - 3600000).toISOString() });
  const old = cardFixture({ id: 'old', status: 'done', statusChangedAt: new Date(Date.now() - 90000000).toISOString() });
  const listCompletedCards = jest.fn().mockResolvedValue({ cards: [recent, old], nextCursor: null });
  const api = { listCards: jest.fn().mockResolvedValue({ cards: [] }), listCompletedCards } as any;
  const base = renderHook(() => useCardList(api));
  await waitFor(() => expect(base.result.current.loading).toBe(false));
  expect(base.result.current.cards).toEqual([]);
  expect(listCompletedCards).not.toHaveBeenCalled();
  base.unmount();
  const desk = renderHook(() => useCardList(api, undefined, true, { includeRecentDone: true }));
  await waitFor(() => expect(desk.result.current.cards.map(c => c.id)).toEqual(['recent']));
  expect(listCompletedCards).toHaveBeenCalledWith(expect.objectContaining({ limit: 100, completedFrom: expect.any(String) }));
});
