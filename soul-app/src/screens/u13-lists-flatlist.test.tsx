import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { FlatList } from 'react-native';
import type { PlannerFolder } from '../api/plannerTypes';
import type { Folder } from '../api/types';
import { CardDeskList } from '../components/cardDesk/CardDeskList';
import { PersistentSessionTaskList } from '../components/persistent/PersistentSessionTaskList';
import { CardBoard } from '../components/planner/CardBoard';
import { useAuthStore } from '../store/authStore';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { cardFixture } from '../test-support/cards';
import { ProjectListScreen } from './ProjectListScreen';
import { StarredFoldersScreen } from './StarredFoldersScreen';

const mockStarred = jest.fn();
jest.mock('../api/client', () => ({ createApiClient: jest.fn(() => ({})) }));
jest.mock('../hooks/usePlannerStarred', () => ({ usePlannerStarred: () => mockStarred() }));
jest.mock('../hooks/usePlannerActions', () => ({ usePlannerActions: () => ({}) }));
jest.mock('../hooks/usePlannerContextMenus', () => ({
  usePlannerContextMenus: () => ({ openProjectMenu: jest.fn(), openFolderMenu: jest.fn() }),
}));

const COUNT = 200;
const ids = Array.from({ length: COUNT }, (_, index) => String(index).padStart(3, '0'));
type Screen = ReturnType<typeof render>;

function expectVirtualized(screen: Screen, listTestID: string, rowTestID: RegExp) {
  expect(screen.UNSAFE_getAllByType(FlatList).map((list) => list.props.testID)).toContain(listTestID);
  const rows = screen.getAllByTestId(rowTestID);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.length).toBeLessThan(COUNT);
}

beforeEach(async () => {
  await AsyncStorage.clear();
  useSettingsStore.setState({ serverUrl: '', persistentSessionDevicePrefs: {} });
});

test('카드 작업대는 FlatList로 그리고 묶음 접기와 펼치기를 유지한다', async () => {
  const cards = ids.map((id) => cardFixture({ id, status: 'todo' }));
  const screen = render(<CardDeskList cards={cards} unreadIds={new Set()} selectedCardId={null} onSelect={jest.fn()} onMarkAllSeen={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-desk-group-todo')).toBeTruthy());

  expectVirtualized(screen, 'card-desk-scroll', /^card-desk-row-/);
  expect(screen.getByTestId('card-desk-group-container-todo')).toBeTruthy();
  expect(screen.getByTestId('card-desk-count-todo').props.children).toBe(`${COUNT}개`);
  fireEvent.press(screen.getByTestId('card-desk-group-todo'));
  expect(screen.queryAllByTestId(/^card-desk-row-/)).toHaveLength(0);
  fireEvent.press(screen.getByTestId('card-desk-group-todo'));
  expectVirtualized(screen, 'card-desk-scroll', /^card-desk-row-/);
});

test('카드 보드의 진행 열은 FlatList로 그리고 열 testID를 유지한다', () => {
  const cards = ids.map((id) => cardFixture({ id, status: 'review' }));
  const screen = render(<CardBoard api={null} phone={false} cards={cards} onOpen={jest.fn()} />);

  expectVirtualized(screen, 'card-board-scroll-review', /^postit-card-\d{3}$/);
  expect(screen.getByTestId('card-board-column-review')).toBeTruthy();
  expect(screen.getByTestId('card-board-count-review').props.children).toBe(COUNT);
});

test('PAS 카드 목록은 FlatList로 그리고 묶음 접기와 contentInset을 유지한다', () => {
  const cards = ids.map((id) => cardFixture({ id, status: 'running' }));
  const list = { cards, loading: false, error: null, refresh: jest.fn() } as never;
  const inset = { top: 56, bottom: 152 };
  const payload = Buffer.from(JSON.stringify({ email: 'person@example.test' })).toString('base64url');
  useAuthStore.setState({ jwt: `header.${payload}.signature` });
  useSettingsStore.setState({ serverUrl: 'https://u13.test' });
  const screen = render(<PersistentSessionTaskList api={null} list={list} onOpenCard={jest.fn()} contentInset={inset} />);

  expectVirtualized(screen, 'persistent-task-list', /^card-row-\d{3}-summary$/);
  expect(screen.getByTestId('persistent-task-group-running')).toBeTruthy();
  expect(screen.getByTestId('persistent-task-list').props.contentContainerStyle).toMatchObject({ paddingTop: inset.top, paddingBottom: inset.bottom });
  fireEvent.press(screen.getByTestId('persistent-task-group-header-running'));
  expect(screen.queryAllByTestId(/^card-row-\d{3}-summary$/)).toHaveLength(0);
  fireEvent.press(screen.getByTestId('persistent-task-group-header-running'));
  expectVirtualized(screen, 'persistent-task-list', /^card-row-\d{3}-summary$/);
});

test('프로젝트 목록은 FlatList로 그리고 접기와 고정 글래스, testID를 유지한다', () => {
  const folders: Folder[] = ids.map((id, index) => ({
    id: `folder-${id}`, name: `Folder ${id}`, parentFolderId: null, projectPageId: `page-${id}`, sortOrder: index,
  }));
  folders.push({ id: 'nested', name: 'Nested', parentFolderId: 'folder-000', projectPageId: 'nested-page', sortOrder: 0 });
  useSessionStore.setState({ catalog: { folders, sessions: {} } });
  const screen = render(<ProjectListScreen />);
  fireEvent(screen.getByTestId('project-list-root'), 'layout', { nativeEvent: { layout: { height: 844 } } });

  expectVirtualized(screen, 'project-list-scroll', /^project-card-content-/);
  expect(screen.getByTestId('project-tree-sheet')).toBeTruthy();
  expect(screen.getByTestId('project-list-glass-background')).toBeTruthy();
  expect(screen.queryByText('Nested')).toBeNull();
  fireEvent.press(screen.getByTestId('project-disclosure-folder-000'));
  expect(screen.getByText('Nested')).toBeTruthy();
});

test('별표 목록은 FlatList로 그리고 새로고침, 더 보기, testID를 유지한다', () => {
  const items: PlannerFolder[] = ids.map((id) => ({
    page: { id, title: `Starred ${id}`, version: 1, archived: false, metadata: { starred: true }, createdAt: '', updatedAt: '' },
    blocks: [], folderId: `task-${id}`, folderSummary: null, status: 'open', assignee: '',
    contextCount: 0, progress: null, projectPageId: null, sessions: [], sessionIds: [],
  }));
  const loadMore = jest.fn();
  mockStarred.mockReturnValue({
    data: { items, nextCursor: 'next' }, loading: false, error: null, refresh: jest.fn(), loadMore,
    moveFolderOrder: jest.fn(), reordering: false,
  });
  const screen = render(<StarredFoldersScreen />);

  expectVirtualized(screen, 'starred-task-scroll', /^starred-draggable-task-row-/);
  expect(screen.getByTestId('starred-task-sheet')).toBeTruthy();
  expect(screen.getByTestId('starred-task-scroll').props.refreshControl).toBeTruthy();
  expect(screen.getByTestId('starred-task-scroll').props.scrollEnabled).toBe(true);
  fireEvent.press(screen.getByTestId('starred-load-more'));
  expect(loadMore).toHaveBeenCalledTimes(1);
});
