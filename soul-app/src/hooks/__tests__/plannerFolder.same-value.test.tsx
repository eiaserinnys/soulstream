import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ApiClient } from '../../api/client';
import { usePlannerFolderDetail } from '../usePlannerReads';
import { usePlannerStore } from '../../store/plannerStore';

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
