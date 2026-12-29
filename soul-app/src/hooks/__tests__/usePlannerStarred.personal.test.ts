import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ApiClient } from '../../api/client';
import type { PlannerFolder } from '../../api/plannerTypes';
import { resetAuthScopeForTest } from '../../lib/auth-scope';
import { useAuthStore } from '../../store/authStore';
import { usePlannerStore } from '../../store/plannerStore';
import { useSettingsStore } from '../../store/settingsStore';
import { usePlannerStarred } from '../usePlannerStarred';

type StarredPage = { items: PlannerFolder[]; nextCursor: string | null };

function folder(id: string, title = id): PlannerFolder {
  return {
    page: {
      id, title, version: 1, archived: false,
      metadata: { starred: true }, createdAt: '', updatedAt: '',
    },
    blocks: [], folderId: id, folderSummary: null, status: 'open', assignee: '',
    contextCount: 0, progress: null, projectPageId: 'project', sessions: [],
    sessionIds: [],
  };
}

function page(ids: string[], nextCursor: string | null = null, titlePrefix = ''): StarredPage {
  return { items: ids.map((id) => folder(id, `${titlePrefix}${id}`)), nextCursor };
}

beforeEach(() => {
  useSettingsStore.setState({ serverUrl: 'https://planner.test' });
  useAuthStore.setState({ jwt: 'scope-a' });
  resetAuthScopeForTest();
  usePlannerStore.getState().resetForTest();
});
test('a personal list follows order, failed moves, archive and visibility events without reading a page', async () => {
  let visible = ['a', 'b'];
  const getPage = jest.fn();
  const api = {
    getPage,
    getStarredFolders: jest.fn(async () => page(visible)),
    moveStarredFolderOrder: jest.fn().mockImplementationOnce(async () => {
      visible = ['b', 'a'];
    }).mockRejectedValueOnce(new Error('order refused')),
  } as unknown as ApiClient;
  const list = renderHook(() => usePlannerStarred(api));
  const sidebar = renderHook(() => usePlannerStarred(api));
  const picker = renderHook(() => usePlannerStarred(api));
  const agree = async () => waitFor(() => {
    for (const { result } of [list, sidebar, picker]) {
      expect(result.current.data.items.map(item => item.folderId)).toEqual(visible);
    }
  });
  await agree();
  await act(async () => { await list.result.current.moveFolderOrder('b', 'a'); });
  await agree();
  await act(async () => { await expect(sidebar.result.current.moveFolderOrder('a', 'b')).rejects.toThrow('order refused'); });
  await agree();
  for (const remaining of [['b'], []]) {
    visible = remaining;
    act(() => usePlannerStore.getState().invalidate('folder'));
    await agree();
  }
  expect(getPage).not.toHaveBeenCalled();
});
