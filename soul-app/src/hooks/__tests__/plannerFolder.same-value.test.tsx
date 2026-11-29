import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ApiClient } from '../../api/client';
import { usePlannerFolderDetail } from '../usePlannerReads';
import { usePlannerStore } from '../../store/plannerStore';
import { usePlannerFolder } from "../usePlannerFolder";
import { beginCardListRequest, useCardStore } from "../../store/cardStore";
import { cardFixture } from "../../test-support/cards";

beforeEach(() => usePlannerStore.getState().resetForTest());

test('폴더 상세를 같은 값으로 다시 읽으면 데이터 참조를 유지한다', async () => {
  const value = { folder: { id: 'f', name: '폴더' }, page: { id: 'p' }, blocks: [], cards: [], subfolders: { items: [], nextCursor: null }, sessions: { items: [], nextCursor: null } };
  const api = { getPlannerFolder: jest.fn(async () => JSON.parse(JSON.stringify(value))) } as unknown as ApiClient;
  const { result } = renderHook(() => usePlannerFolderDetail(api, 'f'));
  await waitFor(() => expect(result.current.data).toBeDefined());
  const before = result.current.data;
  await act(async () => { await result.current.refresh(); });
  expect(result.current.data).toBe(before);
});

test('같은 목록 순서 기록은 폴더를 다시 그리지 않고 바뀐 카드는 반영한다', async () => {
  const card = cardFixture({ id: 'folder-card', folderId: 'folder-1' });
  useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} });
  useCardStore.getState().putCard(card);
  const api = { getFolderSnapshot: jest.fn(async () => ({ folder: { id: 'folder-1' }, cards: [card] })) } as unknown as ApiClient;
  let renders = 0;
  const { result } = renderHook(() => { renders += 1; return usePlannerFolder(api, 'folder-1'); });
  await waitFor(() => expect(result.current.data?.cards).toHaveLength(1));
  const before = renders;
  const request = beginCardListRequest();
  act(() => useCardStore.getState().putCards([JSON.parse(JSON.stringify(card))], request.seq, request.ticket));
  expect(renders).toBe(before);
  const next = beginCardListRequest();
  act(() => useCardStore.getState().putCards([{ ...card, title: '변경된 카드' }], next.seq, next.ticket));
  expect(result.current.data?.cards[0].title).toBe('변경된 카드');
});

test('요청 전에만 존재한 행은 숨기고 요청 뒤에 들어온 행은 표시한다', async () => {
  useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} });
  const old = cardFixture({ id: 'old', folderId: 'folder-1' });
  useCardStore.getState().putCard(old);
  let resolve!: (value: unknown) => void;
  const getFolderSnapshot = jest.fn(() => new Promise(done => { resolve = done; }));
  const api = { getFolderSnapshot } as unknown as ApiClient;
  const { result } = renderHook(() => usePlannerFolder(api, 'folder-1'));
  await waitFor(() => expect(getFolderSnapshot).toHaveBeenCalledTimes(1));
  act(() => useCardStore.getState().putCard(cardFixture({ id: 'new', folderId: 'folder-1' })));
  await act(async () => resolve({ folder: { id: 'folder-1' }, cards: [] }));
  expect(result.current.data?.cards.map(card => card.id)).toEqual(['new']);
});
