import { Alert } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import type { ApiClient } from '../../../api/client';
import type { Folder } from '../../../api/types';
import type { PlannerBlock, PlannerFolder } from '../../../api/plannerTypes';

jest.mock('expo-crypto', () => ({ randomUUID: () => 'uuid' }));
const mockRenameFolder = jest.fn().mockResolvedValue(undefined);
const mockSaveFolderDescription = jest.fn().mockResolvedValue(undefined);
const mockCreateFolder = jest.fn().mockResolvedValue({ folder: { id: 'created' } });
jest.mock('../../../hooks/usePlannerActions', () => ({
  usePlannerActions: () => ({
    renameFolder: mockRenameFolder,
    saveFolderDescription: mockSaveFolderDescription,
    createFolder: mockCreateFolder,
    createRootFolder: jest.fn(),
  }),
}));
jest.mock('../../../hooks/usePlannerStarred', () => ({
  usePlannerStarred: () => ({ data: { items: [], nextCursor: null }, loading: false, error: null }),
}));
jest.mock('../../../hooks/usePlannerContextMenus', () => ({
  usePlannerContextMenus: () => ({ openProjectMenu: jest.fn(), openFolderMenu: jest.fn() }),
}));
jest.mock('../../settings/SettingsModal', () => ({ SettingsModal: () => null }));

import { NewFolderSheet, type FolderSheetTarget } from '../NewFolderSheet';
import { useFolderSettingsActions } from '../folderSettingsActions';
import { SidebarPane } from '../../split/SidebarPane';
import { FolderContextSection } from '../FolderContextSection';
import { useSessionStore } from '../../../store/sessionStore';
import { useSettingsStore } from '../../../store/settingsStore';

const folders: Folder[] = [
  { id: 'root', name: '최상위', sortOrder: 0, parentFolderId: null, projectPageId: 'root-page' },
  { id: 'parent', name: '상위', sortOrder: 1, parentFolderId: 'root', projectPageId: 'parent-page' },
  { id: 'folder', name: '대시보드', sortOrder: 2, parentFolderId: 'parent', projectPageId: 'folder-page' },
];
const folderBlocks: PlannerBlock[] = [
  block('folder-page', 'body', 'paragraph', '설명', {}),
  block('folder-page', 'g1', 'guidance', '첫 지침', { enabled: true, scope: 'folder' }),
  block('folder-page', 'g2', 'guidance', '둘째 지침', { enabled: true, scope: 'project' }),
  block('folder-page', 'a1', 'atom_ref', '', { instance: 'atom', nodeId: 'n1', nodeTitle: '프론트엔드', depth: 2, titlesOnly: true, limit: 9, mode: 'index' }),
  block('folder-page', 'd1', 'session_defaults', '', { scope: 'session', agentId: 'agent-q', nodeId: 'node-m' }),
];
const pages: Record<string, PlannerBlock[]> = {
  'root-page': [block('root-page', 'root-atom', 'atom_ref', '', { instance: 'atom', nodeId: 'n-root', nodeTitle: 'soulstream', depth: 5, titlesOnly: false })],
  'parent-page': [block('parent-page', 'parent-guidance', 'guidance', '상위 폴더의 지침', { enabled: true, scope: 'project' })],
  'folder-page': folderBlocks,
};

let api: ApiClient & { applyPageOperations: jest.Mock; getPageSessionDefaults: jest.Mock };
beforeEach(() => {
  jest.clearAllMocks();
  useSettingsStore.setState({ serverUrl: 'https://planner.test', nodeId: '' });
  useSessionStore.setState({ catalog: { folders, sessions: {} } });
  api = {
    getPage: jest.fn(async (pageId: string) => ({
      page: { id: pageId, title: pageId, version: 3, archived: false, metadata: {}, createdAt: '', updatedAt: '' },
      blocks: pages[pageId] ?? [], stateVector: 'sv',
    })),
    getPageSessionDefaults: jest.fn(async (pageId: string) => pageId === 'parent-page'
      ? { agentId: 'agent-u', nodeId: 'node-m', modelPreset: null, sourcePageId: 'root-page', sourceBlockId: 'b' }
      : null),
    applyPageOperations: jest.fn().mockResolvedValue({}),
    listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-m' }] }),
    listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'agent-q', name: '라온빈' }, { id: 'agent-u', name: '새마음' }] }),
    listModelPresets: jest.fn().mockResolvedValue({ model_presets: [] }),
    listAtomRootNodes: jest.fn().mockResolvedValue({ nodes: [{ id: 'n2', title: 'UI 디자인 기준' }] }),
    listAtomNodeChildren: jest.fn().mockResolvedValue({ children: [] }),
  } as never;
});

function Harness({ target, onClose = jest.fn(), visible = true, renameAllowed }: { renameAllowed?: boolean; target: FolderSheetTarget; onClose?: () => void; visible?: boolean }) {
  const actions = useFolderSettingsActions(api);
  return <NewFolderSheet renameAllowed={renameAllowed} visible={visible} api={api} folders={folders} target={target}
    onClose={onClose} onSubmit={actions.createFolder} onSave={actions.saveFolderSettings} />;
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const operations = () => api.applyPageOperations.mock.calls[0]?.[1].operations;

test('물려받는 기본 실행 환경은 이름 조회가 끝나면 완성된 줄을 보여 준다', async () => {
  let releaseNodes!: () => void;
  const waiting = new Promise((resolve) => {
    releaseNodes = () => resolve({ nodes: [{ nodeId: 'node-m' }] });
  });
  (api.listNodes as jest.Mock).mockReturnValue(waiting);
  const screen = render(<Harness target={{ kind: 'create', parentProjectPageId: 'parent-page' }} />);
  await settle();
  expect(screen.queryByTestId('folder-settings-inherited-defaults')).toBeNull();
  expect(screen.getByTestId('folder-settings-inherited-defaults-loading')).toBeTruthy();
  expect(screen.getByTestId('folder-settings-inherited-guidance')).toHaveTextContent(/상위 폴더의 지침/);
  expect(screen.getByTestId('folder-reference-inherited-n-root')).toHaveTextContent(/soulstream/);
  await act(async () => { releaseNodes(); });
  await settle();
  expect(screen.queryByTestId('folder-settings-inherited-defaults-loading')).toBeNull();
  expect(screen.getByTestId('folder-settings-inherited-defaults')).toHaveTextContent(/새마음 · node-m/);
});

test('지침 블록이 여럿인 폴더를 열면 글 상자 하나에 이어 보이고, 저장하면 project 블록 하나로 바뀐다', async () => {
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  expect(screen.getByText('폴더 설정')).toBeTruthy();
  expect(screen.getByTestId('folder-settings-parent').props.children).toBe('상위');
  expect(screen.getByTestId('folder-settings-guidance').props.value).toBe('첫 지침\n\n둘째 지침');
  await act(async () => { fireEvent.press(screen.getByText('저장')); });
  expect(operations()).toEqual(expect.arrayContaining([
    { op: 'update_block_text', block_id: 'g1', text: '첫 지침\n\n둘째 지침' },
    { op: 'update_block_type_and_properties', block_id: 'g1', block_type: 'guidance', properties: { enabled: true, scope: 'project' } },
    { op: 'delete_block_subtree', block_id: 'g2' },
  ]));
  expect(operations()).not.toContainEqual(expect.objectContaining({ block_id: 'd1' }));
});

test('물려받기로 저장하면 지침과 기본 실행 환경 블록을 모두 지우고, 물려받은 값에는 가장 가까운 상위 이름이 붙는다', async () => {
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  fireEvent.press(screen.getByTestId('settings-segment-folder-guidance-inherit'));
  fireEvent.press(screen.getByTestId('settings-segment-folder-defaults-inherit'));
  await settle();
  expect(screen.getByText('상위 폴더의 지침')).toBeTruthy();
  expect(api.getPageSessionDefaults).toHaveBeenCalledWith('parent-page');
  expect(screen.getByText('새마음 · node-m')).toBeTruthy();
  expect(within(screen.getByTestId('folder-settings-inherited-defaults')).getByText('최상위')).toBeTruthy();
  expect(within(screen.getByTestId('folder-settings-inherited-guidance')).getByText('상위')).toBeTruthy();
  expect(screen.getByTestId('folder-reference-inherited-n-root')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByText('저장')); });
  expect(operations()).toEqual([
    { op: 'delete_block_subtree', block_id: 'g1' },
    { op: 'delete_block_subtree', block_id: 'g2' },
    { op: 'delete_block_subtree', block_id: 'd1' },
  ]);
});

test('기존 폴더에서 참고 자료를 고치면 limit과 mode를 보존하고, 빼고 더할 수 있다', async () => {
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  fireEvent.press(screen.getByTestId('folder-reference-n1'));
  await settle();
  expect(screen.getByText('참고 자료 고치기')).toBeTruthy();
  fireEvent.press(screen.getByTestId('settings-segment-atom-picker-depth-4'));
  fireEvent.press(screen.getByText('저장'));
  await settle();
  fireEvent.press(screen.getByTestId('folder-reference-add'));
  await settle();
  fireEvent.press(screen.getByTestId('atom-picker-select-n2'));
  fireEvent.press(screen.getByText('추가'));
  await settle();
  expect(screen.getByTestId('folder-reference-n2')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByText('저장')); });
  expect(operations()).toContainEqual({
    op: 'update_block_type_and_properties', block_id: 'a1', block_type: 'atom_ref',
    properties: { instance: 'atom', nodeId: 'n1', nodeTitle: '프론트엔드', depth: 4, titlesOnly: true, limit: 9, mode: 'index' },
  });
  expect(operations()).toContainEqual(expect.objectContaining({ op: 'create_block', block_type: 'atom_ref',
    properties: { instance: 'atom', nodeId: 'n2', nodeTitle: 'UI 디자인 기준', depth: 3, titlesOnly: false } }));
});

test('참고 자료 빼기는 그 블록을 지운다', async () => {
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  fireEvent.press(screen.getByTestId('folder-reference-n1-remove'));
  expect(screen.queryByTestId('folder-reference-n1')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByText('저장')); });
  expect(operations()).toContainEqual({ op: 'delete_block_subtree', block_id: 'a1' });
});

test('최상위 새 폴더는 상위 없이 같은 시트에서 한 번에 만든다', async () => {
  const createFolder = jest.fn().mockResolvedValue({ folder: { ...folders[0], id: 'new-root' } });
  (api as unknown as { plannerMutations: unknown }).plannerMutations = { createFolder };
  const onClose = jest.fn();
  const screen = render(<Harness target={{ kind: 'create', parentProjectPageId: null }} onClose={onClose} />);
  await settle();
  expect(screen.getByText('새 폴더')).toBeTruthy();
  expect(screen.queryByText('상위 폴더')).toBeNull();
  expect(screen.queryByTestId('settings-segment-folder-guidance-own')).toBeNull();
  expect(screen.queryByTestId('settings-segment-folder-defaults-own')).toBeNull();
  expect(screen.queryByText(/물려받을/)).toBeNull();
  expect(screen.getByTestId('folder-defaults-agent')).toBeDisabled();
  fireEvent.changeText(screen.getByTestId('folder-settings-title'), '새 프로젝트');
  fireEvent.changeText(screen.getByTestId('folder-settings-guidance'), '처음 지침');
  await act(async () => { fireEvent.press(screen.getByText('만들기')); });
  expect(createFolder).toHaveBeenCalledWith(expect.objectContaining({
    title: '새 프로젝트', folderId: null,
    initialContext: { guidance: '처음 지침', atomReferences: [] },
  }));
  expect(useSessionStore.getState().catalog.folders.map((folder) => folder.id)).toContain('new-root');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(mockCreateFolder).not.toHaveBeenCalled();
});

test('아이패드 사이드바의 새 프로젝트는 Alert.prompt 대신 새 폴더 시트를 연다', async () => {
  const prompt = jest.spyOn(Alert, 'prompt').mockImplementation(() => undefined);
  const screen = render(<SidebarPane />);
  fireEvent.press(screen.getByTestId('sidebar-new-root-folder'));
  await settle();
  expect(prompt).not.toHaveBeenCalled();
  expect(screen.getByText('새 폴더')).toBeTruthy();
  expect(screen.getByTestId('folder-settings-title')).toBeTruthy();
  prompt.mockRestore();
});

test('폴더 화면 맥락은 물려받은 값까지 표시 이름으로 요약하고, 실패하면 같은 틀에서 다시 시도한다', async () => {
  const openSettings = jest.fn();
  api.getPageSessionDefaults.mockResolvedValue({ agentId: 'agent-q', nodeId: 'node-m', modelPreset: null, sourcePageId: 'folder-page', sourceBlockId: 'd1' });
  const getPage = api.getPage as jest.Mock;
  const original = getPage.getMockImplementation()!;
  getPage.mockRejectedValueOnce(new Error('일시 실패'));
  const screen = render(<FolderContextSection api={api} folderId="folder" folderPageId="folder-page" folders={folders} active onOpenSettings={openSettings} />);
  await settle();
  expect(screen.getByText('맥락을 불러오지 못했습니다.')).toBeTruthy();
  expect(screen.queryByTestId('folder-context-guidance')).toBeNull();
  getPage.mockImplementation(original);
  fireEvent.press(screen.getByTestId('folder-context-failed-retry'));
  await settle();
  expect(screen.getByTestId('folder-context-guidance')).toHaveTextContent(/첫 지침\s+둘째 지침/);
  expect(screen.getByTestId('folder-context-references')).toHaveTextContent(/soulstream · 프론트엔드$/);
  expect(screen.getByTestId('folder-context-defaults')).toHaveTextContent(/라온빈 · node-m$/);
  expect(screen.queryByText('agent-q')).toBeNull();
  fireEvent.press(screen.getByText('설정'));
  expect(openSettings).toHaveBeenCalledTimes(1);
});

function plannerFolder(): PlannerFolder {
  return {
    page: { id: 'folder-page', title: '대시보드', version: 3, archived: false, metadata: {}, createdAt: '', updatedAt: '' },
    blocks: folderBlocks, folderId: 'folder', folderSummary: null, status: 'open', assignee: '',
    contextCount: 0, progress: null, projectPageId: 'folder-page', parentFolderId: 'parent', sessions: [], sessionIds: [],
  };
}

function block(pageId: string, id: string, blockType: string, text: string, properties: Record<string, unknown>): PlannerBlock {
  return { id, pageId, parentId: null, positionKey: id, blockType, text, properties, collapsed: false };
}

test('기본 실행 환경을 고른 뒤 참고 자료를 더해도 값이 남는다', async () => {
  const { ActionSheetIOS } = require('react-native');
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementationOnce(((_options: unknown, callback: (index: number) => void) => callback(2)) as never);
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  fireEvent.press(screen.getByTestId('folder-defaults-agent'));
  await settle();
  expect(within(screen.getByTestId('folder-defaults-agent')).getByText('새마음')).toBeTruthy();
  fireEvent.press(screen.getByTestId('folder-reference-add'));
  await settle();
  fireEvent.press(screen.getByTestId('atom-picker-select-n2'));
  fireEvent.press(screen.getByText('추가'));
  await settle();
  expect(within(screen.getByTestId('folder-defaults-agent')).getByText('새마음')).toBeTruthy();
  expect(screen.getByTestId('new-task-submit')).toBeEnabled();
  await act(async () => { fireEvent.press(screen.getByText('저장')); });
  expect(operations()).toContainEqual({
    op: 'update_block_type_and_properties', block_id: 'd1', block_type: 'session_defaults',
    properties: { agentId: 'agent-u', nodeId: 'node-m', scope: 'session' },
  });
  jest.restoreAllMocks();
});

test.each([
  ['꺼진 노드', false, 'agent-q'],
  ['노드 목록만 실패', true, '라온빈'],
] as const)('%s에서 폴더 요약과 편집 행에 에이전트를 표시한다', async (_scenario, agentsAvailable, agentLabel) => {
  const nodeId = 'offline-node';
  const folder = plannerFolder();
  const target = { kind: 'edit' as const, folder: { ...folder, blocks: folder.blocks.map((item) =>
    item.id === 'd1' ? { ...item, properties: { ...item.properties, nodeId } } : item) } };
  api.getPageSessionDefaults.mockResolvedValue({ agentId: 'agent-q', nodeId, modelPreset: null, sourcePageId: 'folder-page', sourceBlockId: 'd1' });
  let finishList!: () => void;
  const nodeList = new Promise<Awaited<ReturnType<ApiClient['listNodes']>>>((resolve, reject) => {
    finishList = () => agentsAvailable ? reject(new Error('노드 목록 조회 실패')) : resolve({ nodes: [{ nodeId: 'node-m' }] });
  });
  (api.listNodes as jest.Mock).mockReturnValue(nodeList);
  if (!agentsAvailable) {
    (api.listNodeAgents as jest.Mock).mockRejectedValue(new Error('404'));
    (api.listModelPresets as jest.Mock).mockRejectedValue(new Error('404'));
  }
  const screen = render(<>
    <Harness target={target} />
    <FolderContextSection api={api} folderId="folder" folderPageId="folder-page" folders={folders} active />
  </>);
  await settle();
  expect(within(screen.getByTestId('folder-defaults-node')).getByText(nodeId)).toBeTruthy();
  await act(async () => { finishList(); });
  await settle();
  expect(within(screen.getByTestId('folder-context-defaults')).getByText(`${agentLabel} · ${nodeId}`)).toBeTruthy();
  expect(within(screen.getByTestId('folder-defaults-agent')).getByText(agentLabel)).toBeTruthy();
  expect(screen.queryByText(/알 수 없/)).toBeNull();
});

test('저장이 실패하면 시트와 입력을 그대로 두고, 저장 연타는 한 번만 보낸다', async () => {
  let reject!: (cause: Error) => void;
  api.applyPageOperations.mockImplementationOnce(() => new Promise((_, no) => { reject = no; }));
  const onClose = jest.fn();
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} onClose={onClose} />);
  await settle();
  fireEvent.changeText(screen.getByTestId('folder-settings-guidance'), '고친 지침');
  act(() => { fireEvent.press(screen.getByTestId('new-task-submit')); fireEvent.press(screen.getByTestId('new-task-submit')); });
  await settle();
  expect(api.applyPageOperations).toHaveBeenCalledTimes(1);
  await act(async () => reject(new Error('연결 실패')));
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByText(/폴더를 저장하지 못했습니다/)).toBeTruthy();
  expect(screen.getByTestId('folder-settings-guidance').props.value).toBe('고친 지침');
  await act(async () => { fireEvent.press(screen.getByTestId('new-task-submit')); });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('폴더 설정 초안은 닫기와 실패 뒤 복원되고 저장에 성공하면 지운다', async () => {
  const { useDraftStore } = require('../../../store/draftStore');
  const { useAuthStore } = require('../../../store/authStore');
  await useAuthStore.persist.rehydrate(); await useSettingsStore.persist.rehydrate(); await useDraftStore.persist.rehydrate();
  useAuthStore.setState({ jwt: `header.${Buffer.from(JSON.stringify({ email: 'folder@example.com' })).toString('base64url')}.signature` });
  useDraftStore.setState({ drafts: {} });
  api.applyPageOperations.mockRejectedValueOnce(new Error('연결 실패'));
  const first = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  fireEvent.changeText(first.getByTestId('folder-settings-guidance'), '영속 지침 초안');
  await act(async () => { fireEvent.press(first.getByTestId('new-task-submit')); });
  expect(Object.values(useDraftStore.getState().drafts)).toContain('영속 지침 초안');
  first.unmount();
  const reopened = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  expect(reopened.getByTestId('folder-settings-guidance').props.value).toBe('영속 지침 초안');
  await act(async () => { fireEvent.press(reopened.getByTestId('new-task-submit')); });
  expect(Object.values(useDraftStore.getState().drafts)).not.toContain('영속 지침 초안');
  expect(api.applyPageOperations.mock.calls[1][1].operations).toContainEqual({ op: 'update_block_text', block_id: 'g1', text: '영속 지침 초안' });
});

test('영속 초안을 쓰는 폴더 설정에서 지침 출처를 바꾸거나 취소해도 기존 지침이 남는다', async () => {
  const { useDraftStore } = require('../../../store/draftStore');
  const { useAuthStore } = require('../../../store/authStore');
  await useAuthStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
  await useDraftStore.persist.rehydrate();
  const priorJwt = useAuthStore.getState().jwt;
  const priorDrafts = useDraftStore.getState().drafts;
  useSettingsStore.setState({ serverUrl: 'https://planner.test' });
  useAuthStore.setState({ jwt: `header.${Buffer.from(JSON.stringify({ email: 'guidance-toggle@example.com' })).toString('base64url')}.signature` });
  useDraftStore.setState({ drafts: {} });
  const target = { kind: 'edit' as const, folder: { ...plannerFolder(), blocks: folderBlocks.filter((item) => item.id !== 'g1') } };
  const getPage = api.getPage as jest.Mock;
  const readPage = getPage.getMockImplementation()!;
  getPage.mockImplementation(async (pageId: string) => {
    const result = await readPage(pageId);
    return pageId === 'folder-page' ? { ...result, blocks: target.folder.blocks } : result;
  });
  const onClose = jest.fn();
  const screen = render(<Harness target={target} onClose={onClose} />);
  const inherit = 'settings-segment-folder-guidance-inherit';
  const own = 'settings-segment-folder-guidance-own';
  try {
    await settle();
    expect(screen.getByTestId('folder-settings-guidance').props.value).toBe('둘째 지침');
    fireEvent.press(screen.getByTestId(inherit));
    expect(screen.queryByTestId('folder-settings-guidance')).toBeNull();
    fireEvent.press(screen.getByTestId(own));
    expect(screen.getByTestId('folder-settings-guidance').props.value).toBe('둘째 지침');

    fireEvent.press(screen.getByTestId(inherit));
    fireEvent.press(screen.getByTestId('new-task-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    screen.rerender(<Harness target={target} onClose={onClose} visible={false} />);
    screen.rerender(<Harness target={target} onClose={onClose} />);
    await settle();
    expect(screen.getByTestId(own).props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('folder-settings-guidance').props.value).toBe('둘째 지침');

    fireEvent.press(screen.getByTestId('folder-reference-n1-remove'));
    await act(async () => { fireEvent.press(screen.getByTestId('new-task-submit')); });
    expect(operations()).toEqual([{ op: 'delete_block_subtree', block_id: 'a1' }]);
  } finally {
    screen.unmount();
    useAuthStore.setState({ jwt: priorJwt });
    useDraftStore.setState({ drafts: priorDrafts });
  }
});

test('인증 범위가 바뀌면 열린 폴더 설정의 초안을 버린다', async () => {
  const { useAuthStore } = require('../../../store/authStore');
  const { resetAuthScopeForTest } = require('../../../lib/auth-scope');
  useAuthStore.setState({ jwt: 'scope-a' });
  resetAuthScopeForTest();
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  fireEvent.changeText(screen.getByTestId('folder-settings-guidance'), 'A 계정 미저장 초안');
  await act(async () => { useAuthStore.getState().setJwt('scope-b'); await Promise.resolve(); });
  await settle();
  expect(screen.queryByDisplayValue('A 계정 미저장 초안')).toBeNull();
  expect(api.applyPageOperations).not.toHaveBeenCalled();
});

test('직접 정하기로 바꾸면 이 폴더 값이 없을 때 물려받은 기본 실행 환경으로 채운다', async () => {
  (api.listNodes as jest.Mock).mockResolvedValue({ nodes: [{ nodeId: 'node-m', displayName: '공유 서버' }] });
  const folder = { ...plannerFolder(), blocks: folderBlocks.filter((item) => item.blockType !== 'session_defaults') };
  const screen = render(<Harness target={{ kind: 'edit', folder }} />);
  await settle();
  expect(screen.getByTestId('folder-settings-inherited-defaults')).toHaveTextContent(/새마음 · 공유 서버/);
  fireEvent.press(screen.getByTestId('settings-segment-folder-defaults-own'));
  await settle();
  expect(within(screen.getByTestId('folder-defaults-node')).getByText('공유 서버')).toBeTruthy();
  expect(within(screen.getByTestId('folder-defaults-agent')).getByText('새마음')).toBeTruthy();
  expect(screen.getByTestId('new-task-submit')).toBeEnabled();
  await act(async () => { fireEvent.press(screen.getByText('저장')); });
  expect(operations()).toContainEqual(expect.objectContaining({ block_type: 'session_defaults',
    properties: { agentId: 'agent-u', nodeId: 'node-m', scope: 'session' } }));
});

test('물려받는 값을 불러오지 못하면 자리마다 실패와 다시 시도를 두고 없다고 말하지 않는다', async () => {
  const getPage = api.getPage as jest.Mock;
  const original = getPage.getMockImplementation()!;
  getPage.mockImplementation(async (pageId: string) => { if (pageId === 'folder-page') return original(pageId); throw new Error('일시 실패'); });
  api.getPageSessionDefaults.mockRejectedValueOnce(new Error('일시 실패'));
  const folder = { ...plannerFolder(), blocks: [] };
  const screen = render(<Harness target={{ kind: 'edit', folder }} />);
  await settle();
  expect(screen.getByTestId('folder-settings-guidance-failed')).toHaveTextContent(/물려받은 지침을 불러오지 못했습니다/);
  expect(screen.getByTestId('folder-settings-references-failed')).toBeTruthy();
  expect(screen.getByTestId('folder-settings-defaults-failed')).toBeTruthy();
  expect(screen.queryByText(/없습니다/)).toBeNull();
  getPage.mockImplementation(original);
  fireEvent.press(screen.getByTestId('folder-settings-guidance-failed-retry'));
  await settle();
  expect(screen.queryByTestId('folder-settings-guidance-failed')).toBeNull();
  expect(screen.getByText('상위 폴더의 지침')).toBeTruthy();
  expect(screen.getByTestId('folder-settings-inherited-defaults')).toHaveTextContent(/새마음 · node-m/);
});

test('지침 글 상자를 비우고 저장하면 물려받기로 저장하고 저장 단추는 꺼지지 않는다', async () => {
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  fireEvent.changeText(screen.getByTestId('folder-settings-guidance'), '  ');
  expect(screen.getByTestId('folder-settings-guidance').props.placeholder).toBe('이 폴더에서 에이전트가 따를 지침');
  expect(screen.getByTestId('new-task-submit')).toBeEnabled();
  await act(async () => { fireEvent.press(screen.getByText('저장')); });
  expect(operations()).toEqual(expect.arrayContaining([
    { op: 'delete_block_subtree', block_id: 'g1' },
    { op: 'delete_block_subtree', block_id: 'g2' },
  ]));
});

test('피커는 노드를 불러오지 못하면 같은 카드에서 다시 시도한다', async () => {
  (api.listAtomRootNodes as jest.Mock).mockRejectedValueOnce(new Error('일시 실패'));
  const screen = render(<Harness target={{ kind: 'edit', folder: plannerFolder() }} />);
  await settle();
  fireEvent.press(screen.getByTestId('folder-reference-add'));
  await settle();
  expect(screen.getByTestId('atom-picker-failed')).toHaveTextContent(/자료를 불러오지 못했습니다/);
  fireEvent.press(screen.getByTestId('atom-picker-failed-retry'));
  await settle();
  expect(screen.getByTestId('atom-picker-select-n2')).toBeTruthy();
});

test('protected folder settings save the description without renaming', async () => {
  const folder = plannerFolder();
  const screen = render(<Harness target={{ kind: 'edit', folder }} renameAllowed={false} />);
  await settle();
  expect(screen.getByTestId('folder-settings-title').props.editable).toBe(false);
  fireEvent.changeText(screen.getByTestId('folder-settings-description'), 'Updated description');
  await act(async () => { fireEvent.press(screen.getByTestId('new-task-submit')); });
  expect(mockSaveFolderDescription).toHaveBeenCalledWith(folder, 'Updated description');
  expect(mockRenameFolder).not.toHaveBeenCalled();
});
