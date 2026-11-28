jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
const mockRenameFolder = jest.fn(async () => undefined);
const mockArchiveFolder = jest.fn(async () => undefined);
const mockShowAppContextMenu = jest.fn();
jest.mock('../../../hooks/usePlannerStarred', () => ({
  usePlannerStarred: () => ({
    data: { items: [], nextCursor: null },
    loading: false,
    error: null,
    loadMore: jest.fn(),
    refresh: jest.fn(),
    refreshRequired: false,
    moveFolderOrder: jest.fn(),
    reordering: false,
  }),
}));
jest.mock('../../../hooks/usePlannerActions', () => ({
  usePlannerActions: () => ({
    createRootFolder: jest.fn(),
    createFolder: jest.fn(),
    renameFolder: mockRenameFolder,
    archiveFolder: mockArchiveFolder,
  }),
}));
jest.mock('../../../hooks/usePlannerContextMenus', () => ({
  usePlannerContextMenus: () => ({
    openProjectMenu: jest.fn(),
    openFolderMenu: jest.fn(),
    projectMenuItems: () => [{ key: 'open', label: '폴더 열기', onSelect: jest.fn() }],
  }),
}));
jest.mock('../../menus/AppContextMenu', () => ({
  showAppContextMenu: (...args: unknown[]) => mockShowAppContextMenu(...args),
}));
jest.mock('../../planner/plannerNativeUI', () => ({
  promptPlannerText: ({ onSubmit }: { onSubmit(value: string): void }) => onSubmit('새 이름'),
  confirmPlannerAction: ({ onConfirm }: { onConfirm(): void }) => onConfirm(),
}));
jest.mock('../../planner/StarredFolderList', () => ({ StarredFolderList: () => null }));
jest.mock('../../settings/SettingsModal', () => ({ SettingsModal: () => null }));
jest.mock('../../../lib/planner-folder-workspace', () => ({ openStarredPageWorkspace: jest.fn() }));

import { act, fireEvent, render, within } from '@testing-library/react-native';
import { useSessionStore } from '../../../store/sessionStore';
import { SidebarPane } from '../SidebarPane';
import { ProjectListScreen } from '../../../screens/ProjectListScreen';

const settleTimers = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

const project = {
  id: 'project-1', name: '공개 예시 폴더 01', sortOrder: 0,
  parentFolderId: null, projectPageId: 'project-page-1', settings: {},
  status: 'open' as const, version: 7, archived: false,
};

beforeEach(() => {
  jest.clearAllMocks();
  useSessionStore.setState({ catalog: { folders: [project], sessions: {} } });
});

test('사이드바 머리에는 「카드」 제목이 없고, 가로에서는 머리 줄에 세션 검색칸이 있다', async () => {
  const landscape = render(<SidebarPane active={false} showSearch />);
  const header = landscape.getByTestId('tablet-sidebar-header');
  expect(within(header).queryByText('카드')).toBeNull();
  expect(landscape.queryByTestId('tablet-sidebar-title')).toBeNull();
  expect(within(header).getByTestId('session-search-input')).toBeTruthy();
  landscape.unmount();

  const drawer = render(<SidebarPane active={false} />);
  expect(drawer.queryByTestId('tablet-sidebar-title')).toBeNull();
  expect(drawer.queryByTestId('session-search-input')).toBeNull();
  await settleTimers();
});

test('사이드바 프로젝트 줄은 메뉴 단추와 「›」 없이 길게 누르면 이름 바꾸기와 보관을 연다', async () => {
  const screen = render(<SidebarPane active={false} />);
  expect(screen.queryByTestId('project-menu-project-1')).toBeNull();
  expect(within(screen.getByTestId('project-card-content-project-1')).queryByText('›')).toBeNull();

  fireEvent(screen.getByTestId('project-card-content-project-1'), 'longPress');
  const [actions, title] = mockShowAppContextMenu.mock.calls.at(-1) as [
    { key: string; label: string; onSelect(): void }[],
    string,
  ];
  expect(title).toBe('공개 예시 폴더 01');
  expect(actions.map((action) => action.label)).toEqual(['폴더 열기', '이름 변경', '보관']);

  await act(async () => { actions.find((action) => action.key === 'rename')!.onSelect(); });
  expect(mockRenameFolder).toHaveBeenCalledWith('project-1', '새 이름');
  await act(async () => { actions.find((action) => action.key === 'archive')!.onSelect(); });
  expect(mockArchiveFolder).toHaveBeenCalledWith('project-1', 7);
  await settleTimers();
});

test('아이폰 프로젝트 목록 줄은 메뉴 단추와 「›」를 그대로 둔다', async () => {
  const screen = render(<ProjectListScreen />);
  expect(screen.getByTestId('project-menu-project-1')).toBeTruthy();
  expect(within(screen.getByTestId('project-chevron-project-1')).getByText('›')).toBeTruthy();
  await settleTimers();
});
