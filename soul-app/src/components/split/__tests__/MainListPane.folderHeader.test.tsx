jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-document-picker', () => ({}));
const mockSetFolderStarred = jest.fn(async () => undefined);
const mockOpenProjectMenu = jest.fn();
jest.mock('../../../theme/useDeviceType', () => ({
  useDeviceType: () => 'tabletPortrait',
  deviceTypeToBaseKey: () => 'tablet',
}));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => 'MaterialCommunityIcons');
jest.mock('react-native-webview', () => ({ WebView: () => null }));
jest.mock('react-native-enriched-markdown', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    EnrichedMarkdownText: ({ markdown, testID }: { markdown: string; testID?: string }) => (
      React.createElement(Text, { testID }, markdown)
    ),
  };
});
jest.mock('../../../api/client', () => ({
  createApiClient: () => new Proxy({}, { get: () => () => new Promise(() => undefined) }),
}));
jest.mock('../../../hooks/usePlannerReads', () => ({
  ...jest.requireActual('../../../hooks/usePlannerReads'),
  usePlannerPageDetail: () => ({ data: { blocks: [] }, loading: false, error: null }),
}));
jest.mock('../../../hooks/usePlannerActions', () => ({
  usePlannerActions: () => ({
    renameFolder: jest.fn(async () => undefined),
    saveFolderDescription: jest.fn(async () => undefined),
    setFolderStarred: mockSetFolderStarred,
  }),
}));
jest.mock('../../../hooks/usePlannerContextMenus', () => ({
  usePlannerContextMenus: () => ({
    openProjectMenu: mockOpenProjectMenu,
    projectMenuItems: () => [],
    openSessionMenu: jest.fn(),
    sessionSuccession: null,
    closeSessionSuccession: jest.fn(),
  }),
}));
jest.mock('../../../navigation/TabletPersistentEntry', () => ({
  TabletPersistentEntry: () => {
    const React = require('react');
    const { View } = require('react-native');
    return React.createElement(View, { testID: 'tablet-persistent-entry' });
  },
}));
jest.mock('../../planner/FolderSessionHistory', () => ({ FolderSessionHistory: () => null }));
jest.mock('../../planner/SessionSuccessionSheet', () => ({ SessionSuccessionSheet: () => null }));
jest.mock('../../planner/SessionSuccessionHost', () => ({ SessionSuccessionHost: () => null }));

import { act, fireEvent, render, within } from '@testing-library/react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import type { PlannerFolder } from '../../../api/plannerTypes';
import { MainListPane } from '../MainListPane';
import { usePlannerStore } from '../../../store/plannerStore';
import { useSessionStore } from '../../../store/sessionStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { useAuthStore } from '../../../store/authStore';
import { useUIStore } from '../../../store/uiStore';
import { resetAuthScopeForTest } from '../../../lib/auth-scope';
import { plannerFolderTitleSaveCoordinator } from '../../../lib/planner-folder-title-save';

const settleTimers = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

const plannerFolder = {
  page: {
    id: 'task-1', title: '공개 예시 폴더 01', metadata: {}, version: 1, archived: false,
    createdAt: '', updatedAt: '',
  },
  blocks: [], folderId: 'task-1', folderSummary: null, status: 'open', assignee: '담당 미지정',
  contextCount: 0, progress: null, projectPageId: null, sessions: [], sessionIds: [],
} as PlannerFolder;

const folder = {
  id: 'task-1', name: '공개 예시 폴더 01', sortOrder: 0,
  parentFolderId: null, projectPageId: 'task-1', settings: {},
  status: 'open' as const, version: 1, archived: false,
};

function testIdsInOrder(node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null): string[] {
  if (!node || typeof node === 'string') return [];
  if (Array.isArray(node)) return node.flatMap(testIdsInOrder);
  const own = typeof node.props.testID === 'string' ? [node.props.testID as string] : [];
  return [...own, ...(node.children ?? []).flatMap((child) => testIdsInOrder(child as ReactTestRendererJSON))];
}

beforeEach(() => {
  jest.clearAllMocks();
  useSettingsStore.setState({ serverUrl: 'https://planner.test' });
  useAuthStore.setState({ jwt: 'scope-a' });
  resetAuthScopeForTest();
  plannerFolderTitleSaveCoordinator.reset();
  usePlannerStore.getState().resetForTest();
  usePlannerStore.getState().setSelectedFolderSnapshot(plannerFolder);
  useSessionStore.setState({ catalog: { folders: [folder], sessions: {} } });
  useUIStore.setState({
    activeSection: { kind: 'project', folderId: 'task-1', projectPageId: 'task-1' },
    mainPaneViews: {},
  });
});

test('가로에서는 폴더 안쪽 머리 없이 바깥 머리의 PAS 앞에 ☆과 •••를 둔다', async () => {
  const screen = render(<MainListPane ownsFolderHeader />);
  expect(screen.queryByTestId('task-workspace-tablet-header')).toBeNull();
  const header = screen.getByTestId('tablet-main-header');
  expect(within(header).getByTestId('task-workspace-tablet-title-read')).toBeTruthy();
  const order = testIdsInOrder(screen.toJSON() as ReactTestRendererJSON)
    .filter((id) => ['task-workspace-starred-toggle', 'folder-workspace-menu', 'tablet-persistent-entry'].includes(id));
  expect(order).toEqual(['task-workspace-starred-toggle', 'folder-workspace-menu', 'tablet-persistent-entry']);

  await act(async () => { fireEvent.press(within(header).getByTestId('task-workspace-starred-toggle')); });
  expect(mockSetFolderStarred).toHaveBeenCalledWith(expect.objectContaining({ folderId: 'task-1' }), true);
  fireEvent.press(within(header).getByTestId('folder-workspace-menu'));
  expect(mockOpenProjectMenu).toHaveBeenCalledWith(expect.objectContaining({
    folder: expect.objectContaining({ id: 'task-1' }),
    projectPageId: 'task-1',
  }));
  await settleTimers();
});

test('세로에서는 폴더 안쪽 머리를 그대로 두고 바깥 머리에는 ☆과 •••가 없다', async () => {
  const screen = render(<MainListPane />);
  const inner = screen.getByTestId('task-workspace-tablet-header');
  expect(within(inner).getByTestId('task-workspace-starred-toggle')).toBeTruthy();
  expect(within(inner).getByTestId('folder-workspace-menu')).toBeTruthy();
  const header = screen.getByTestId('tablet-main-header');
  expect(within(header).queryByTestId('task-workspace-starred-toggle')).toBeNull();
  expect(within(header).queryByTestId('folder-workspace-menu')).toBeNull();
  await settleTimers();
});
