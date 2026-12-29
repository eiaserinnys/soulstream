import { ApiHttpError } from '../../../api/clientCore';
import { reportPlannerError } from '../projectManagement';
import { createReviewApi } from '../../../component-review/fixtures';
jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-document-picker', () => ({}));
const mockRenameFolder = jest.fn(async () => undefined);
const mockSaveFolderDescription = jest.fn(async () => undefined);
const mockSetFolderStarred = jest.fn(async () => undefined);
let mockDeviceType: 'phone' | 'tabletPortrait' = 'tabletPortrait';

jest.mock('../../../theme', () => ({
  ...jest.requireActual('../../../theme'),
  useDeviceType: () => mockDeviceType,
}));
jest.mock('../../../theme/useDeviceType', () => ({
  useDeviceType: () => mockDeviceType,
  deviceTypeToBaseKey: (device: string) => device === 'phone' ? 'phone' : 'tablet',
}));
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
jest.mock('../../../hooks/usePlannerReads', () => ({
  ...jest.requireActual('../../../hooks/usePlannerReads'),
  usePlannerPageDetail: () => ({ data: { blocks: [] }, loading: false, error: null }),
}));
jest.mock('../../../hooks/usePlannerActions', () => ({
  usePlannerActions: () => ({
    renameFolder: mockRenameFolder,
    saveFolderDescription: mockSaveFolderDescription,
    setFolderStarred: mockSetFolderStarred,
  }),
}));
jest.mock('../../../hooks/usePlannerContextMenus', () => ({
  usePlannerContextMenus: () => ({
    openSessionMenu: jest.fn(),
    sessionSuccession: null,
    closeSessionSuccession: jest.fn(),
  }),
}));
jest.mock('../FolderSessionHistory', () => ({ FolderSessionHistory: () => null }));
jest.mock('../SessionSuccessionSheet', () => ({ SessionSuccessionSheet: () => null }));
jest.mock('../SessionSuccessionHost', () => ({ SessionSuccessionHost: () => null }));

import { Alert, PixelRatio, StyleSheet } from 'react-native';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import type { PlannerFolder } from '../../../api/plannerTypes';
import { usePlannerStore } from '../../../store/plannerStore';
import { useSessionStore } from '../../../store/sessionStore';
import { FolderWorkspace } from '../FolderWorkspace';
import { plannerFolderTitleSaveCoordinator } from '../../../lib/planner-folder-title-save';
import { useDraftStore } from '../../../store/draftStore';
import { useAuthStore } from '../../../store/authStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { useUIStore } from '../../../store/uiStore';
import { resetAuthScopeForTest } from '../../../lib/auth-scope';
import { TABLET_SHELL_LAYOUT, useTokens } from '../../../theme';
import type { ApiClient } from '../../../api/client';
// Updates left by the last step (VirtualizedList cell batches, debounce timers, mocked native
// promises) must settle inside act before RNTL's cleanup yields to the event loop.
const settleTimers = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

const plannerFolder = {
  page: {
    id: 'task-1',
    title: '실제 업무 제목',
    metadata: {},
    version: 1,
    archived: false,
    createdAt: '',
    updatedAt: '',
  },
  blocks: [],
  folderId: 'task-1',
  folderSummary: null,
  status: 'open',
  assignee: '담당 미지정',
  contextCount: 0,
  progress: null,
  projectPageId: null,
  sessions: [],
  sessionIds: [],

} as PlannerFolder;

const folder = {
  id: 'task-1', name: '실제 업무 제목', sortOrder: 0,
  parentFolderId: null, projectPageId: 'task-1', settings: {},
  status: 'open' as const, version: 1, archived: false,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockDeviceType = 'tabletPortrait';
  useSettingsStore.setState({ serverUrl: 'https://planner.test' });
  useAuthStore.setState({ jwt: 'scope-a' });
  resetAuthScopeForTest();
  mockRenameFolder.mockReset().mockResolvedValue(undefined);
  mockSaveFolderDescription.mockReset().mockResolvedValue(undefined);
  mockSetFolderStarred.mockReset().mockResolvedValue(undefined);
  plannerFolderTitleSaveCoordinator.reset();
  usePlannerStore.getState().resetForTest();
  usePlannerStore.getState().setSelectedFolderSnapshot(plannerFolder);
  useSessionStore.setState({ catalog: { folders: [folder], sessions: {} } });
  useUIStore.setState({ todayDate: '2026-07-17' });
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('iPad 업무 제목은 공통 shell header 리듬을 쓴다', async () => {
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  const header = StyleSheet.flatten(
    screen.getByTestId('task-workspace-tablet-header').props.style,
  );

  expect(header).toEqual(expect.objectContaining({
    minHeight: TABLET_SHELL_LAYOUT.header.minHeight,
    paddingHorizontal: TABLET_SHELL_LAYOUT.header.paddingHorizontal,
    paddingVertical: TABLET_SHELL_LAYOUT.header.paddingVertical,
    alignItems: 'stretch',
    flexDirection: 'column',
  }));
  expect(header.height).toBeUndefined();
  await settleTimers();
});

test('태블릿 폴더 제목은 세 줄 읽기에서 시작하고 누르면 세 줄 제한 없이 자라는 입력을 연다', async () => {
  // fireEvent는 마지막 render의 트리에서만 동작하므로 토큰을 먼저 읽고 화면을 나중에 그린다.
  const { result: t } = renderHook(useTokens);
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  const lineHeight = t.current.foundation.typography.navigation.lineHeight;
  const verticalPadding = (t.current.hitTarget.min - lineHeight) / 2;
  const read = screen.getByTestId('task-workspace-tablet-title-read');
  expect(read.props.accessibilityRole).toBe('button');
  expect(read.props.accessibilityLabel).toBe('폴더 제목 실제 업무 제목');
  expect(read.props.accessibilityHint).toBe('이름을 편집합니다');
  const text = screen.getByTestId('task-workspace-tablet-title-text');
  expect(text.props.numberOfLines).toBe(3);
  expect(text.props.ellipsizeMode).toBe('tail');
  const readStyle = StyleSheet.flatten(read.props.style);
  expect(readStyle).toMatchObject({
    flex: 1,
    flexDirection: 'row',
    minHeight: t.current.hitTarget.min,
    paddingVertical: verticalPadding,
    marginTop: -verticalPadding,
  });
  const textStyle = StyleSheet.flatten(text.props.style);
  expect(textStyle).toMatchObject({ padding: 0 });
  expect(textStyle.paddingVertical).toBeUndefined();
  expect(textStyle.minHeight).toBeUndefined();
  expect(textStyle.maxHeight).toBeUndefined();
  expect(textStyle.height).toBeUndefined();
  expect(screen.queryByTestId('task-workspace-tablet-title')).toBeNull();

  fireEvent.press(read);

  const input = screen.getByTestId('task-workspace-tablet-title');
  const inputStyle = StyleSheet.flatten(input.props.style);
  expect(inputStyle).toMatchObject({
    minHeight: t.current.hitTarget.min,
    maxHeight: Number.POSITIVE_INFINITY,
    paddingVertical: verticalPadding,
    marginTop: -verticalPadding,
    paddingHorizontal: 0,
  });
  expect(inputStyle.height).toBeUndefined();
  expect(input.props.multiline).toBe(true);
  expect(input.props.autoFocus).toBe(true);
  await settleTimers();
});

test('빈 폴더 제목의 읽기 단추는 기본 접근성 이름을 쓴다', async () => {
  usePlannerStore.getState().setSelectedFolderSnapshot({
    ...plannerFolder, page: { ...plannerFolder.page, title: '' },
  });
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  expect(screen.getByTestId('task-workspace-tablet-title-read').props.accessibilityLabel).toBe('폴더 제목');
  await settleTimers();
});

test('편집 중 다른 폴더로 바꾸면 이전 초안을 저장하고 새 폴더는 읽기 상태로 연다', async () => {
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '첫 폴더 초안');
  const second = { ...plannerFolder, page: { ...plannerFolder.page, id: 'task-2', title: '두 번째 폴더' }, folderId: 'task-2' };
  await act(async () => {
    usePlannerStore.getState().setSelectedFolderSnapshot(second);
    useSessionStore.setState({ catalog: { folders: [folder, { ...folder, id: 'task-2', name: '두 번째 폴더', projectPageId: 'task-2' }], sessions: {} } });
    screen.rerender(<FolderWorkspace api={null} folderPageId="task-2" />);
  });
  expect(screen.queryByTestId('task-workspace-tablet-title')).toBeNull();
  expect(screen.getByTestId('task-workspace-tablet-title-read').props.accessibilityLabel).toBe('폴더 제목 두 번째 폴더');
  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledWith('task-1', '첫 폴더 초안'));
  await settleTimers();
});

test('phone 폴더 화면의 여섯 섹션은 같은 머리와 전경 텍스트 배치를 쓴다', async () => {
  mockDeviceType = 'phone';
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  const names = ['description', 'context', 'subfolders', 'cards', 'sessions'];
  const headers = names.map((name) => screen.getByTestId(`planner-section-header-${name}`));
  const disclosureHeaders = [
    screen.getByTestId('task-board-disclosure'),
  ];
  for (const header of [...headers, ...disclosureHeaders]) {
    expect(StyleSheet.flatten(header.props.style)).toMatchObject({ minHeight: 52, alignItems: 'center' });
  }
  expect(screen.queryByTestId('planner-section-header-documents')).toBeNull();
  const headerTitles = ['설명', '맥락', '하위 폴더', '카드', '보드', '세션'];
  const titleStyles = headerTitles.map((title) => StyleSheet.flatten(screen.getByText(title).props.style));
  for (const style of titleStyles.slice(1)) {
    expect(style.fontSize).toBe(titleStyles[0].fontSize);
    expect(style.fontWeight).toBe(titleStyles[0].fontWeight);
  }
  const input = screen.getByTestId('folder-description-input');
  expect(StyleSheet.flatten(input.props.style).color).toBeTruthy();
  expect(StyleSheet.flatten(input.props.style).opacity).toBeUndefined();
  const glass = screen.getByTestId('folder-description-glass');
  const foreground = screen.getByTestId('folder-description-foreground');
  expect(StyleSheet.flatten(glass.props.style).position).toBe('absolute');
  expect(StyleSheet.flatten(foreground.props.style).zIndex).toBeGreaterThan(
    StyleSheet.flatten(glass.props.style).zIndex ?? 0,
  );
  expect(foreground.findAllByType(input.type).includes(input)).toBe(true);
  expect(screen.queryByText('프로젝트 컨텍스트')).toBeNull();
  const labels = ['상태', '담당', '지침', '참고 자료', '기본 실행 환경'];
  const widths = labels.map((label) => StyleSheet.flatten(screen.getByText(label).props.style).width);
  expect(new Set(widths).size).toBe(1);
  await settleTimers();
});

test('폴더 설정의 기본 실행 환경은 노드·에이전트와 같은 표면에서 모델을 선택한다', async () => {
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);

  fireEvent.press(screen.getByText('설정'));
  expect(screen.getByText('폴더 설정')).toBeTruthy();
  expect(screen.queryByTestId('settings-segment-folder-defaults-own')).toBeNull();

  expect(screen.getByText('노드')).toBeTruthy();
  expect(screen.getByText('에이전트')).toBeTruthy();
  expect(screen.getByText('모델')).toBeTruthy();
  await settleTimers();
});

test('모델 목록 준비가 매달려도 기본 실행 환경이 있는 폴더 설정의 저장 버튼은 활성 상태를 유지한다', async () => {
  const assignedFolder = {
    ...plannerFolder,
    blocks: [{
      id: 'defaults',
      pageId: 'task-1',
      parentId: null,
      positionKey: 'a',
      blockType: 'session_defaults',
      text: '',
      properties: { agentId: 'agent-a', nodeId: 'node-a', scope: 'session' },
      collapsed: false,
    }],
  } as PlannerFolder;
  usePlannerStore.getState().setSelectedFolderSnapshot(assignedFolder);
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);

  fireEvent.press(screen.getByText('설정'));

  expect(screen.getByTestId('folder-defaults-fields')).toBeTruthy();
  expect(screen.getByTestId('new-task-submit').props.accessibilityState.disabled)
    .toBe(false);
  await settleTimers();
});

test('태블릿 header와 phone content가 같은 중요·오늘 토글 정본을 사용한다', async () => {
  const starredFolder = {
    ...plannerFolder,
    page: { ...plannerFolder.page, metadata: { starred: true } },
  } as PlannerFolder;
  usePlannerStore.setState({
    selectedFolderSnapshot: starredFolder,
  });
  const api = {
    getFolderBoardItems: jest.fn(() => new Promise(() => undefined)),
    getFolderSnapshot: jest.fn(() => new Promise(() => undefined)),
  } as unknown as ApiClient;
  const tabletScreen = render(<FolderWorkspace api={api} folderPageId="task-1" />);

  expect(tabletScreen.getByTestId('task-workspace-tablet-header')
    .findByProps({ testID: 'task-workspace-toggle-actions' })).toBeTruthy();
  expect(tabletScreen.getByLabelText('중요 폴더 지정 해제').props.accessibilityState)
    .toMatchObject({ selected: true });
  await act(async () => {
    fireEvent.press(tabletScreen.getByLabelText('중요 폴더 지정 해제'));
  });
  expect(mockSetFolderStarred).toHaveBeenCalledWith(starredFolder, false);

  tabletScreen.unmount();
  mockDeviceType = 'phone';
  const phoneScreen = render(<FolderWorkspace api={api} folderPageId="task-1" />);
  const scrollJson = findJsonByTestId(phoneScreen.toJSON(), 'task-workspace-scroll');
  expect(findJsonByTestId(scrollJson, 'task-workspace-details-group')).toBeTruthy();
  expect(phoneScreen.getByTestId('task-workspace-toggle-actions')).toBeTruthy();
  await settleTimers();
});

test('phone 기본 읽기는 native title만 소유하고 명시적 편집에서 취소·저장한다', async () => {
  mockDeviceType = 'phone';
  jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(2);
  const onTitleSaved = jest.fn();
  const screen = render(
    <FolderWorkspace
      api={null}
      folderPageId="task-1"
      onTitleSaved={onTitleSaved}
    />,
  );

  expect(screen.queryByTestId('task-workspace-title-heading')).toBeNull();
  const scrollJson = findJsonByTestId(screen.toJSON(), 'task-workspace-scroll');
  expect(findJsonByTestId(scrollJson, 'task-workspace-details-group')).toBeTruthy();
  expect(screen.getAllByTestId('folder-context-summary')).toHaveLength(1);
  expect(StyleSheet.flatten(
    screen.getByTestId('task-workspace-scroll').props.contentContainerStyle,
  )).toMatchObject({ padding: 20 });

  const editAction = screen.getByTestId('task-workspace-title-edit-action');
  expect(StyleSheet.flatten(editAction.props.style)).toMatchObject({
    minWidth: 44,
    minHeight: 44,
  });
  fireEvent.press(editAction);
  fireEvent.changeText(screen.getByTestId('task-workspace-title-heading'), '취소할 제목');
  fireEvent.press(screen.getByTestId('task-workspace-title-cancel-action'));

  expect(screen.queryByTestId('task-workspace-title-heading')).toBeNull();
  expect(mockRenameFolder).not.toHaveBeenCalled();

  fireEvent.press(screen.getByTestId('task-workspace-title-edit-action'));
  fireEvent.changeText(screen.getByTestId('task-workspace-title-heading'), '저장할 제목');
  await act(async () => {
    fireEvent.press(screen.getByTestId('task-workspace-title-save-action'));
  });

  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledWith('task-1', '저장할 제목'));
  expect(onTitleSaved).toHaveBeenCalledWith('저장할 제목');
  expect(screen.queryByTestId('task-workspace-title-heading')).toBeNull();
  await settleTimers();
});

test.each([
  ['title', '  실제 업무 제목  ', null, '실제 업무 제목'], ['title', '  새 제목  ', '새 제목', '새 제목'], ['title', '   ', null, null],
  ['workspace', '  실제 업무 제목  ', null, '실제 업무 제목'], ['workspace', '  새 제목  ', '새 제목', '새 제목'], ['workspace', '   ', null, null],
] as const)('%s 저장은 %p를 canonical title로 정규화한다', async (path, input, renamed, saved) => {
  mockDeviceType = 'phone';
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onTitleSaved = jest.fn();
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" onTitleSaved={onTitleSaved} />);
  fireEvent.press(screen.getByTestId('task-workspace-title-edit-action'));
  fireEvent.changeText(screen.getByTestId('task-workspace-title-heading'), input);
  if (path === 'workspace') fireEvent.changeText(screen.getByPlaceholderText('폴더 설명'), '설명 저장');
  await act(async () => fireEvent.press(screen.getByTestId(
    path === 'title' ? 'task-workspace-title-save-action' : 'task-workspace-save-action',
  )));
  if (renamed) expect(mockRenameFolder).toHaveBeenCalledWith('task-1', renamed);
  else expect(mockRenameFolder).not.toHaveBeenCalled();
  if (path === 'workspace') expect(mockSaveFolderDescription).toHaveBeenCalledWith(plannerFolder, '설명 저장');
  if (saved) {
    expect(onTitleSaved).toHaveBeenCalledWith(saved);
    expect(screen.queryByTestId('task-workspace-title-heading')).toBeNull();
  } else {
    expect(onTitleSaved).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('폴더 제목을 입력해 주세요.');
    expect(screen.getByTestId('task-workspace-title-heading')).toBeTruthy();
  }
  await settleTimers();
});

test.each([
  ['phone', 1, 44],
  ['phone', 2, 44],
  ['tabletPortrait', 1, 48],
  ['tabletPortrait', 2, 48],
] as const)('%s fontScale %s 업무 chrome은 grouped detail·context52·action%i·자연 확장을 유지한다', async (
  device,
  fontScale,
  actionSize,
) => {
  mockDeviceType = device;
  jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(fontScale);
  const screen = render(
    <FolderWorkspace
      api={null}
      folderPageId="task-1"
      onClose={device === 'phone' ? undefined : jest.fn()}
    />,
  );
  expect(screen.getByTestId('task-workspace-details-group')).toBeTruthy();
  expect(screen.getByTestId('folder-cards')).toBeTruthy();
  expect(screen.getByTestId('task-board-content')).toBeTruthy();
  expect(screen.queryByTestId('task-workspace-add-context')).toBeNull();
  expect(screen.queryByTestId('task-workspace-default-assignment-row')).toBeNull();
  for (const id of ['folder-context-guidance', 'folder-context-references', 'folder-context-defaults']) {
    const row = screen.getByTestId(id);
    expect(StyleSheet.flatten(row.props.style)).toMatchObject({ minHeight: 52, paddingVertical: 8 });
    expect(StyleSheet.flatten(row.props.style)).not.toHaveProperty('height');
  }
  const settings = screen.getByRole('button', { name: '설정' });
  expect(StyleSheet.flatten(settings.props.style)).toMatchObject({ minWidth: actionSize, minHeight: actionSize });
  const action = device === 'phone'
    ? screen.getByTestId('task-workspace-title-edit-action')
    : screen.getByTestId('task-workspace-close');
  expect(StyleSheet.flatten(action.props.style)).toMatchObject({
    minWidth: actionSize,
    minHeight: actionSize,
  });
  expect(StyleSheet.flatten(action.props.style)).not.toHaveProperty('height');

  await settleTimers();
});

test('같은 pageId의 A→B 전환은 제목·설명 draft를 이전 계정에서 승계하지 않는다', async () => {
  const described = {
    ...plannerFolder,
    blocks: [{
      id: 'description', pageId: 'task-1', parentId: null, positionKey: 'a',
      blockType: 'paragraph', text: 'A 서버 설명', properties: { role: 'description' },
      collapsed: false,
    }],
  } as PlannerFolder;
  usePlannerStore.getState().setSelectedFolderSnapshot(described);
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), 'A 미저장 제목');
  fireEvent.press(screen.getByTestId('task-description-edit-action'));
  fireEvent.changeText(screen.getByTestId('task-description-input'), 'A 미저장 설명');

  const scopeBFolder = {
    ...described,
    page: { ...described.page, title: 'B 서버 제목' },
    blocks: [{ ...described.blocks[0], text: 'B 서버 설명' }],
  } as PlannerFolder;
  await act(async () => {
    useAuthStore.getState().setJwt('scope-b');
    usePlannerStore.getState().setSelectedFolderSnapshot(scopeBFolder);
    await Promise.resolve();
  });

  expect(screen.getByDisplayValue('B 서버 제목')).toBeTruthy();
  expect(screen.queryByDisplayValue('A 미저장 제목')).toBeNull();
  fireEvent.press(screen.getByTestId('task-description-edit-action'));
  expect(screen.getByDisplayValue('B 서버 설명')).toBeTruthy();
  expect(screen.queryByDisplayValue('A 미저장 설명')).toBeNull();
  await settleTimers();
});

test('iPad 제목 focus 상태에서 헤더를 닫아도 최신 snapshot을 먼저 저장한다', async () => {
  const close = jest.fn();
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" onClose={close} />);
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  const title = screen.getByTestId('task-workspace-tablet-title');

  fireEvent.changeText(title, 'focus 상태 최신 제목');
  fireEvent.press(screen.getByTestId('task-workspace-close'));

  expect(close).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledWith('task-1', 'focus 상태 최신 제목'));
  await settleTimers();
});

test('dirty 저장이 없으면 외부 큐가 서버 제목 갱신을 가리지 않는다', async () => {
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);

  await act(async () => {
    usePlannerStore.getState().setSelectedFolderSnapshot({
      ...plannerFolder,
      page: { ...plannerFolder.page, title: '서버에서 갱신된 제목' },
    });
  });

  await waitFor(() => expect(screen.getByText('서버에서 갱신된 제목')).toBeTruthy());
  expect(mockRenameFolder).not.toHaveBeenCalled();
  await settleTimers();
});

test('iPad 업무 오버레이는 실제 제목 하나만 frameless 편집 헤더로 표시한다', async () => {
  const close = jest.fn();
  const screen = render(
    <FolderWorkspace api={null} folderPageId="task-1" onClose={close} />,
  );

  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  const title = screen.getByTestId('task-workspace-tablet-title');
  expect(title.props.value).toBe('실제 업무 제목');
  expect(screen.queryByTestId('task-workspace-title-heading')).toBeNull();
  expect(screen.queryByText('폴더 작업공간')).toBeNull();
  expect(screen.queryByText('폴더')).toBeNull();
  expect(screen.getByText('세션')).toBeTruthy();
  expect(StyleSheet.flatten(title.props.style).borderWidth).toBe(0);

  fireEvent.changeText(title, '변경 제목');
  await act(async () => fireEvent(title, 'blur'));
  expect(mockRenameFolder).toHaveBeenCalledWith('task-1', '변경 제목');

  fireEvent.press(screen.getByTestId('task-workspace-close'));
  expect(close).toHaveBeenCalledTimes(1);
  await settleTimers();
});

test('iPad 업무 설명은 markdown read에서만 보이고 편집 중 plain multiline으로 바뀐다', async () => {
  const described = {
    ...plannerFolder,
    blocks: [{
      id: 'description',
      pageId: 'task-1',
      parentId: null,
      positionKey: 'a',
      blockType: 'paragraph',
      text: '**업무 설명**',
      properties: { role: 'description' },
      collapsed: false,
    }],
  } as PlannerFolder;
  usePlannerStore.getState().setSelectedFolderSnapshot(described);
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);

  expect(screen.getByTestId('task-description-markdown')).toBeTruthy();
  fireEvent.press(screen.getByTestId('task-description-edit-action'));
  expect(screen.getByTestId('task-description-input').props.multiline).toBe(true);
  expect(screen.queryByTestId('task-description-markdown')).toBeNull();
  await settleTimers();
});

test('iPad 제목 저장 중 추가 입력은 제출 snapshot과 분리해 다음 dirty 값으로 보존한다', async () => {
  let release!: () => void;
  mockRenameFolder.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
    release = () => resolve(undefined);
  }));
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '첫 제출 제목');
  fireEvent(screen.getByTestId('task-workspace-tablet-title'), 'blur');
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '저장 중 추가 제목');
  await act(async () => { release(); });

  expect(mockRenameFolder).toHaveBeenCalledWith('task-1', '첫 제출 제목');
  expect(screen.getByDisplayValue('저장 중 추가 제목')).toBeTruthy();
  await settleTimers();
});

test('iPad 제목은 저장 중 재입력·재blur한 최신 snapshot을 직렬 후속 저장한다', async () => {
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  mockRenameFolder
    .mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      releaseFirst = () => resolve(undefined);
    }))
    .mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      releaseSecond = () => resolve(undefined);
    }));
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '첫 제출 제목');
  fireEvent(screen.getByTestId('task-workspace-tablet-title'), 'blur');
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '최신 제출 제목');
  fireEvent(screen.getByTestId('task-workspace-tablet-title'), 'blur');

  expect(mockRenameFolder).toHaveBeenCalledTimes(1);
  await act(async () => { releaseFirst(); });
  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledTimes(2));
  expect(mockRenameFolder).toHaveBeenNthCalledWith(2, 'task-1', '최신 제출 제목');
  expect(screen.getByText('최신 제출 제목')).toBeTruthy();

  await act(async () => { releaseSecond(); });
  await settleTimers();
});

test('iPad 제목 저장 실패는 최신 draft를 dirty로 남겨 다음 blur에서 재시도한다', async () => {
  mockRenameFolder
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce(undefined);
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '실패 후 남을 제목');
  await act(async () => { fireEvent(screen.getByTestId('task-workspace-tablet-title'), 'blur'); });
  expect(screen.getByText('실패 후 남을 제목')).toBeTruthy();

  // press가 만든 입력은 act가 끝나야 그려지므로 blur를 별도 act로 보낸다.
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  await act(async () => { fireEvent(screen.getByTestId('task-workspace-tablet-title'), 'blur'); });
  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledTimes(2));
  expect(mockRenameFolder).toHaveBeenNthCalledWith(2, 'task-1', '실패 후 남을 제목');
  await settleTimers();
});

test('iPad 제목 큐는 패널이 닫혀도 응답 역전을 막고 대기 중 최신 저장을 완주한다', async () => {
  let releaseFirst!: () => void;
  mockRenameFolder
    .mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      releaseFirst = () => resolve(undefined);
    }))
    .mockResolvedValueOnce(undefined);
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '느린 첫 제목');
  fireEvent(screen.getByTestId('task-workspace-tablet-title'), 'blur');
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '닫기 전 최신 제목');
  fireEvent(screen.getByTestId('task-workspace-tablet-title'), 'blur');
  screen.unmount();

  expect(mockRenameFolder).toHaveBeenCalledTimes(1);
  await act(async () => { releaseFirst(); });
  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledTimes(2));
  expect(mockRenameFolder).toHaveBeenNthCalledWith(2, 'task-1', '닫기 전 최신 제목');
});

test('첫 저장 중 닫기는 focus 중 최신 제목을 외부 큐에 남겨 후속 저장한다', async () => {
  let releaseFirst!: () => void;
  mockRenameFolder
    .mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      releaseFirst = () => resolve(undefined);
    }))
    .mockResolvedValueOnce(undefined);
  const close = jest.fn();
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" onClose={close} />);
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '첫 저장');
  fireEvent(screen.getByTestId('task-workspace-tablet-title'), 'blur');
  fireEvent.press(screen.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(screen.getByTestId('task-workspace-tablet-title'), '닫기 시 최신');
  fireEvent.press(screen.getByTestId('task-workspace-close'));
  screen.unmount();

  expect(close).toHaveBeenCalledTimes(1);
  await act(async () => { releaseFirst(); });
  await waitFor(() => expect(mockRenameFolder).toHaveBeenNthCalledWith(2, 'task-1', '닫기 시 최신'));
});

test('닫은 직후 다른 업무를 열어도 두 업무의 제목 큐가 서로 덮어쓰지 않는다', async () => {
  let releaseFirst!: () => void;
  mockRenameFolder
    .mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      releaseFirst = () => resolve(undefined);
    }))
    .mockResolvedValue(undefined);
  const first = render(<FolderWorkspace api={null} folderPageId="task-1" onClose={jest.fn()} />);
  fireEvent.press(first.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(first.getByTestId('task-workspace-tablet-title'), '첫 업무 최신');
  fireEvent.press(first.getByTestId('task-workspace-close'));
  first.unmount();

  const secondFolder = {
    ...plannerFolder,
    page: { ...plannerFolder.page, id: 'task-2', title: '두 번째 업무' },
    folderId: 'task-2',
  } as PlannerFolder;
  usePlannerStore.getState().setSelectedFolderSnapshot(secondFolder);
  useSessionStore.setState({ catalog: { folders: [{ ...folder, id: 'task-2', name: '두 번째 업무', projectPageId: 'task-2' }], sessions: {} } });
  const second = render(<FolderWorkspace api={null} folderPageId="task-2" onClose={jest.fn()} />);
  fireEvent.press(second.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(second.getByTestId('task-workspace-tablet-title'), '둘째 업무 최신');
  fireEvent.press(second.getByTestId('task-workspace-close'));

  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledWith('task-2', '둘째 업무 최신'));
  await act(async () => { releaseFirst(); });
  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledWith('task-1', '첫 업무 최신'));
  await settleTimers();
});

test('닫기 저장 실패는 remount 뒤 최신 draft와 재시도 상태를 보존한다', async () => {
  mockRenameFolder.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(undefined);
  const first = render(<FolderWorkspace api={null} folderPageId="task-1" onClose={jest.fn()} />);
  fireEvent.press(first.getByTestId('task-workspace-tablet-title-read'));
  fireEvent.changeText(first.getByTestId('task-workspace-tablet-title'), '실패한 닫기 제목');
  await act(async () => { fireEvent.press(first.getByTestId('task-workspace-close')); });
  first.unmount();

  usePlannerStore.getState().setSelectedFolderSnapshot(plannerFolder);
  const second = render(<FolderWorkspace api={null} folderPageId="task-1" onClose={jest.fn()} />);
  expect(second.getByText('실패한 닫기 제목')).toBeTruthy();
  fireEvent.press(second.getByTestId('task-workspace-close'));

  await waitFor(() => expect(mockRenameFolder).toHaveBeenCalledTimes(2));
  expect(mockRenameFolder).toHaveBeenLastCalledWith('task-1', '실패한 닫기 제목');
  await settleTimers();
});

test('iPad 설명 저장 중 추가 입력은 편집기를 닫지 않고 dirty로 유지한다', async () => {
  let release!: () => void;
  mockSaveFolderDescription.mockImplementationOnce(
    () => new Promise<undefined>((resolve) => { release = () => resolve(undefined); }),
  );
  const described = {
    ...plannerFolder,
    blocks: [{
      id: 'description', pageId: 'task-1', parentId: null, positionKey: 'a',
      blockType: 'paragraph', text: '서버 설명', properties: { role: 'description' },
      collapsed: false,
    }],
  } as PlannerFolder;
  usePlannerStore.getState().setSelectedFolderSnapshot(described);
  const screen = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  fireEvent.press(screen.getByTestId('task-description-edit-action'));
  fireEvent.changeText(screen.getByTestId('task-description-input'), '첫 제출 설명');
  fireEvent.press(screen.getByTestId('task-description-save-action'));
  fireEvent.changeText(screen.getByTestId('task-description-input'), '저장 중 추가 설명');

  await act(async () => { release(); });
  await waitFor(() => expect(mockSaveFolderDescription).toHaveBeenCalledWith(
    described,
    '첫 제출 설명',
  ));
  expect(screen.getByDisplayValue('저장 중 추가 설명')).toBeTruthy();
  expect(screen.getByTestId('task-description-save-action')).toBeTruthy();
  expect(screen.queryByTestId('task-description-markdown')).toBeNull();
  await settleTimers();
});

function findJsonByTestId(tree: any, testID: string): any {
  if (!tree) return null;
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const match = findJsonByTestId(child, testID);
      if (match) return match;
    }
    return null;
  }
  if (tree.props?.testID === testID) return tree;
  return findJsonByTestId(tree.children, testID);
}

test('폰에서 닫은 설명 초안은 태블릿 편집에 복원되고 취소하면 서버 값으로 돌아간다', async () => {
  await useAuthStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
  await useDraftStore.persist.rehydrate();
  useDraftStore.setState({ drafts: {} });
  useSettingsStore.setState({ serverUrl: 'https://planner.test' });
  useAuthStore.setState({ jwt: `header.${Buffer.from(JSON.stringify({ email: 'folder@example.com' })).toString('base64url')}.signature` });
  usePlannerStore.getState().setSelectedFolderSnapshot(plannerFolder);
  useSessionStore.setState({ catalog: { folders: [folder], sessions: {} } });
  mockDeviceType = 'phone';
  const phone = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  fireEvent.changeText(phone.getByTestId('folder-description-input'), '닫기 전에 쓴 설명');
  phone.unmount();
  mockDeviceType = 'tabletPortrait';
  const tablet = render(<FolderWorkspace api={null} folderPageId="task-1" />);
  fireEvent.press(tablet.getByTestId('task-description-edit-action'));
  expect(tablet.getByTestId('task-description-input').props.value).toBe('닫기 전에 쓴 설명');
  fireEvent.press(tablet.getByTestId('task-description-cancel-action'));
  expect(useDraftStore.getState().drafts).toEqual({});
  fireEvent.press(tablet.getByTestId('task-description-edit-action'));
  expect(tablet.getByTestId('task-description-input').props.value).toBe('');
  await settleTimers();
});

test.each([
  ['closed', false, false],
  ['read-only', true, false],
  ['home', true, true],
] as const)('folder description permissions for %s', async (name, canOpenPage, canEditPage) => {
  mockDeviceType = 'phone';
  useSessionStore.setState({ catalog: { folders: [folder], sessions: {}, folderLevels: { [folder.id]: 'view' } } });
  const getPage = jest.fn();
  const getPageSessionDefaults = jest.fn(async () => null);
  const api = {
    ...createReviewApi('normal'),
    getPlannerFolder: jest.fn(async () => ({
      folder, page: { ...plannerFolder.page, title: name }, canOpenPage, canEditPage,
      blocks: [], cards: [], sessions: { items: [], nextCursor: null }, subfolders: { items: [], nextCursor: null },
    })),
    getPage, getPageSessionDefaults,
  } as unknown as ApiClient;
  const screen = render(<FolderWorkspace api={api} folderPageId={folder.id} />);
  await waitFor(() => expect(screen.getByTestId('task-workspace-phone-title').props.children).toBe(name));
  expect(Boolean(screen.queryByTestId('planner-section-header-description'))).toBe(canOpenPage);
  expect(Boolean(screen.queryByTestId('folder-description-input'))).toBe(canEditPage);
  expect(Boolean(screen.queryByTestId('task-workspace-save-action'))).toBe(canEditPage);
  if (!canOpenPage) {
    expect(getPage).not.toHaveBeenCalled();
    expect(getPageSessionDefaults).not.toHaveBeenCalled();
    expect(screen.queryByTestId('folder-context-summary')).toBeNull();
  }
  await settleTimers();
});

test.each([
  [403, '이 폴더를 변경할 권한이 없습니다.'],
  [500, '변경사항을 저장할 수 없습니다.'],
] as const)('management and workspace hide HTTP %i details', async (status, message) => {
  const body = '{"error":{"code":"FOLDER_ACCESS_DENIED"}}';
  const error = new ApiHttpError(`HTTP ${status} — ${body}`, status, body);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  reportPlannerError('Archive')(error);
  expect(alert).toHaveBeenCalledWith('Archive', message);
  alert.mockClear();
  mockSetFolderStarred.mockRejectedValueOnce(error);
  usePlannerStore.setState({
    selectedFolderSnapshot: { ...plannerFolder, page: { ...plannerFolder.page, metadata: { starred: true } } },
  });
  const screen = render(<FolderWorkspace api={createReviewApi('normal')} folderPageId="task-1" />);
  await act(async () => { fireEvent.press(screen.getByLabelText('중요 폴더 지정 해제')); });
  expect(alert).toHaveBeenCalledWith(expect.any(String), message);
  alert.mockRestore();
});
