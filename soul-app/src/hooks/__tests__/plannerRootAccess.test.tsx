import { folderPage, folderWorkspaceSummary } from '../../components/planner/folderWorkspaceModel';
import { render, renderHook, waitFor } from '@testing-library/react-native';
import { createApiClient } from "../../api/client";
import { jsonResponse } from "../../test-support/sessions-stream";
import { usePlannerCatalog } from "../usePlannerCatalog";
import { showAppContextMenu } from '../../components/menus/AppContextMenu';
import { ProjectHeaderAddButton } from '../../screens/ProjectListScreen';
import { useSessionStore } from '../../store/sessionStore';
import { usePlannerContextMenus } from '../usePlannerContextMenus';

jest.mock('../../components/menus/AppContextMenu', () => ({ showAppContextMenu: jest.fn() }));

const parent = { id: 'parent', name: 'Parent', sortOrder: 0 };
const child = { id: 'child', name: 'Child', parentFolderId: parent.id, sortOrder: 1 };

test.each([
  ['none', false], ['view', false], ['use', false], ['edit', true],
  ['manage', true], [null, true], [undefined, true],
] as const)('root level %s controls the create button and move destination', (folderRootLevel, allowed) => {
  useSessionStore.setState({ catalog: { folders: [parent, child], sessions: {},
    folderLevels: { child: 'manage', parent: 'edit' }, folderRootLevel } });
  const screen = render(<ProjectHeaderAddButton />);
  expect(Boolean(screen.queryByTestId('project-header-add'))).toBe(allowed);
  const { result } = renderHook(() => usePlannerContextMenus(null));
  result.current.openChildFolderManagement(child);
  const menus = jest.mocked(showAppContextMenu).mock.calls;
  const move = menus[menus.length - 1][0].find(action => action.key === 'move');
  expect(move).toBeDefined();
  move!.onSelect();
  expect(menus[menus.length - 1][0].some(action => action.key === 'root')).toBe(allowed);
});

test('root edit never grants move on a folder with edit alone', () => {
  useSessionStore.setState({ catalog: { folders: [parent, child], sessions: {},
    folderLevels: { child: 'edit' }, folderRootLevel: 'edit' } });
  const { result } = renderHook(() => usePlannerContextMenus(null));
  result.current.openChildFolderManagement(child);
  const menus = jest.mocked(showAppContextMenu).mock.calls;
  expect(menus[menus.length - 1][0].map(action => action.key)).toEqual(['rename']);
});

test('a folder read updates the already mounted header independently of folder levels', async () => {
  useSessionStore.setState({ catalog: { folders: [parent], sessions: {}, folderRootLevel: 'manage' } });
  const screen = render(<ProjectHeaderAddButton />);
  expect(screen.getByTestId('project-header-add')).toBeTruthy();
  const fetch = jest.spyOn(global, 'fetch').mockImplementation(async () => jsonResponse({
    folders: [parent], folderLevels: { parent: 'manage' }, folderRootLevel: 'view',
  }));
  try {
    const api = createApiClient('https://planner.test');
    renderHook(() => usePlannerCatalog(api));
    await waitFor(() => expect(screen.queryByTestId('project-header-add')).toBeNull());
    expect(String(fetch.mock.calls[0][0])).toContain('/api/folders?sessions=false');
    expect(useSessionStore.getState().catalog.folderRootLevel).toBe('view');
  } finally {
    fetch.mockRestore();
  }
});

test('the starred home keeps its star action but has no completion or move action', () => {
  const home = { ...child, kind: 'home' as const, projectPageId: 'home-page' };
  useSessionStore.setState({ catalog: { folders: [home], sessions: {}, folderLevels: { child: 'manage' } } });
  const { result } = renderHook(() => usePlannerContextMenus(null));
  result.current.openFolderMenu(folderWorkspaceSummary(home, folderPage(home)), jest.fn());
  const menus = jest.mocked(showAppContextMenu).mock.calls;
  const actions = menus[menus.length - 1][0].map(item => item.key);
  expect(actions).toContain('toggle-star');
  expect(actions).not.toContain('complete');
  expect(actions).not.toContain('move-project');
});
