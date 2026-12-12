jest.mock('expo-crypto', () => { let n = 0; return { randomUUID: jest.fn(() => `lang-op-${++n}`) }; });
jest.mock('expo-image-picker', () => ({ requestMediaLibraryPermissionsAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('../../components/planner/PlannerMarkdownText', () => ({
  PlannerMarkdownText: ({ markdown }: { markdown: string }) => require('react').createElement(require('react-native').Text, null, markdown),
}));
jest.mock('../../api/client', () => ({ createApiClient: jest.fn(() => mockApi) }));
jest.mock('../../hooks/useChatAttachments', () => ({
  useChatAttachments: () => ({ attachments: [], uploading: false, attachmentsReady: true,
    pickAttachment: jest.fn(), uploadAttachment: jest.fn(), removeAttachment: jest.fn(), clearAttachments: jest.fn() }),
}));
jest.mock('../../hooks/usePlannerActions', () => ({
  usePlannerActions: () => ({ createFolderSession: (...args: unknown[]) => mockCreateFolderSession(...args),
    renameFolder: jest.fn(), saveFolderDescription: jest.fn(), setFolderStarred: jest.fn(), createFolder: jest.fn() }),
}));
jest.mock('../../components/chat/ChatBody', () => ({ ChatBody: () => null }));
jest.mock('../../screens/SessionFilesScreen', () => ({ SessionFilesContent: () => null, FilesTitle: () => null, RefreshButton: () => null }));
jest.mock('../../components/split/SidebarPane', () => ({ SidebarPane: () => null }));
jest.mock('../../components/split/TabletSessionFeedPane', () => ({ TabletSessionFeedPane: () => null }));
jest.mock('../../components/split/TabletHomeComposerHost', () => ({ TabletHomeComposerHost: () => null }));
jest.mock('../../components/planner/FolderWorkspaceReadOverlay', () => ({ FolderWorkspaceReadOverlay: () => null }));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true, default: () => mockWindow,
}));

import { ActionSheetIOS } from 'react-native';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { DefaultTheme, NavigationContext, ThemeProvider } from '@react-navigation/native';
import { applyLanguage, formatAppDateTime } from '../appI18n';
import type { Language } from '../../../../packages/i18n/src/app';
import { parsePlannerFolder, type PlannerFolder } from '../../api/plannerTypes';
import { PlannerFolderRow } from '../../components/planner/PlannerFolderRow';
import { StarredFolderList } from '../../components/planner/StarredFolderList';
import { ProjectTreeSheet } from '../../components/planner/ProjectTreeSheet';
import { FolderWorkspace } from '../../components/planner/FolderWorkspace';
import { FolderSettingsForm, type FolderInheritedContext } from '../../components/planner/FolderSettingsForm';
import { PlannerAtomContextPicker } from '../../components/planner/PlannerAtomContextPicker';
import { NewFolderSheet } from '../../components/planner/NewFolderSheet';
import { SessionSuccessionSheet } from '../../components/planner/SessionSuccessionSheet';
import { SessionSuccessionDiagnosticFallback } from '../../components/planner/SessionSuccessionDiagnosticFallback';
import { createSessionSuccessionFailureRecord } from '../../lib/session-succession-diagnostics';
import { TwoPaneWithDrawer } from '../../components/split/TwoPaneWithDrawer';
import { MainListPane } from '../../components/split/MainListPane';
import { ChatPane } from '../../components/split/ChatPane';
import { formatLocalDateTime } from '../../hooks/usePlannerContextMenus';
import {
  buildFolderContextMenuActions,
  buildProjectContextMenuActions,
  buildProjectManagementMenuActions,
  buildSessionContextMenuActions,
} from '../../lib/planner-context-menu-model';
import { emptyFolderSettingsDraft } from '../../lib/folder-settings';
import { DuoSideBandContext, DuoTopBandContext } from '../../navigation/tabContract';
import { useAuthStore } from '../../store/authStore';
import { useDraftStore } from '../../store/draftStore';
import { usePlannerStore } from '../../store/plannerStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useUIStore } from '../../store/uiStore';

const OUT_OF_SCOPE = ['첨부 추가', '다이얼로그 닫기'];
const HANGUL = /[가-힣]/;
let mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 };
const mockCreateFolderSession = jest.fn();

function copyOf(tree: unknown): string[] {
  const copy: string[] = [];
  const walk = (node: any) => {
    if (node === null || node === undefined || typeof node === 'boolean') return;
    if (typeof node === 'string' || typeof node === 'number') { copy.push(String(node)); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const props = node.props ?? {};
    for (const key of ['accessibilityLabel', 'accessibilityHint', 'placeholder', 'aria-label', 'title']) {
      if (typeof props[key] === 'string') copy.push(props[key]);
    }
    if (typeof props.accessibilityValue?.text === 'string') copy.push(props.accessibilityValue.text);
    for (const action of props.accessibilityActions ?? []) if (action.label) copy.push(action.label);
    walk(node.children);
  };
  walk(tree);
  return copy;
}
type Screen = ReturnType<typeof render>;
const korean = (screen: Screen) => copyOf(screen.toJSON()).filter(value => HANGUL.test(value) && !OUT_OF_SCOPE.includes(value));
const text = (screen: Screen) => copyOf(screen.toJSON()).join('\n');
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

async function speak(language: Language) {
  await act(async () => { applyLanguage(language); });
}

const page = (id: string, title: string) => ({ id, title, version: 1, archived: false, metadata: {}, createdAt: '', updatedAt: '' });
const block = (pageId: string, id: string, blockType: string, blockText: string, properties: Record<string, unknown>) =>
  ({ id, pageId, parentId: null, positionKey: id, blockType, text: blockText, properties, collapsed: false });

const catalog = [
  { id: 'parent', name: 'Parent', sortOrder: 0, parentFolderId: null, projectPageId: 'parent-page', status: 'open', version: 1 },
  { id: 'folder-1', name: 'Sample folder', sortOrder: 1, parentFolderId: 'parent', projectPageId: 'page-1', status: 'open', version: 1 },
  { id: 'child', name: 'Child', sortOrder: 2, parentFolderId: 'folder-1', projectPageId: 'child-page', status: 'open', version: 1 },
] as any[];
const pageBlocks: Record<string, ReturnType<typeof block>[]> = {
  'parent-page': [
    block('parent-page', 'guidance', 'guidance', 'Parent instructions', { enabled: true, scope: 'project' }),
    block('parent-page', 'atom', 'atom_ref', '', { instance: 'atom', nodeId: 'n-root', nodeTitle: 'soulstream', depth: 5, titlesOnly: false }),
  ],
  'page-1': [
    block('page-1', 'body', 'paragraph', 'Folder description', {}),
    block('page-1', 'own-atom', 'atom_ref', '', { instance: 'atom', nodeId: 'n-own', nodeTitle: 'Design notes', depth: 2, titlesOnly: true }),
  ],
};
const presets = [{ id: 'sol', label: 'Quebec', backend: 'codex', available: true, reason: null, reason_label: null, resets_at: null,
  usage_warning: true, supported_efforts: ['low', 'high'], default_effort: 'high' }];

const mockApi: any = {
  getPage: jest.fn(async (pageId: string) => ({ page: page(pageId, 'Sample folder'), blocks: pageBlocks[pageId] ?? [], stateVector: 'sv' })),
  getPageSessionDefaults: jest.fn(async () => ({ agentId: 'agent-q', nodeId: 'node-1', modelPreset: 'sol', sourcePageId: 'parent-page', sourceBlockId: 'b' })),
  getPlannerFolder: jest.fn(async (folderId: string) => ({
    folder: catalog.find(folder => folder.id === folderId), page: page('page-1', 'Sample folder'), blocks: pageBlocks['page-1'], cards: [],
    subfolders: { items: [catalog[2]], nextCursor: 'more' }, sessions: { items: [], nextCursor: null },
  })),
  getFolderSnapshot: jest.fn(async () => ({ folder: catalog[1], cards: [] })),
  getFolderBoardItems: jest.fn(async () => []),
  getPlannerFolderSessions: jest.fn(async () => ({ items: [], nextCursor: null })),
  listCards: jest.fn(async () => ({ cards: [] })),
  listCompletedCards: jest.fn(async () => ({ cards: [], nextCursor: null })),
  listNodes: jest.fn(async () => ({ nodes: [{ nodeId: 'node-1' }] })),
  listNodeAgents: jest.fn(async () => ({ agents: [{ id: 'agent-q', name: 'Rowan', default_preset: 'sol' }] })),
  listModelPresets: jest.fn(async () => ({ model_presets: presets })),
  listAtomRootNodes: jest.fn(async () => ({ nodes: [{ id: 'n-root', title: 'soulstream' }] })),
  listAtomNodeChildren: jest.fn(async () => ({ children: [] })),
  getResumeAfterLimit: jest.fn(async () => ({ eligible: true, reason: null, schedule: null })),
};

const session = (id: string, displayName: string) => ({ agentSessionId: id, folderId: 'folder-1', displayName, nodeId: 'node-1',
  sessionType: 'interactive', status: 'completed', agentId: 'agent-q', modelPreset: 'sol', reasoningEffort: 'max',
  predecessorSessionId: null, reviewState: 'not_required', createdAt: '', updatedAt: '' });
const plannerFolder: PlannerFolder = {
  page: page('page-1', 'Sample folder'), blocks: pageBlocks['page-1'] as any, folderId: 'folder-1', folderSummary: null,
  status: 'open', assignee: '', contextCount: 0, progress: null, projectPageId: 'page-1', parentFolderId: 'parent',
  sessions: [session('s-prev', 'Previous work')], sessionIds: ['s-prev'],
};

const wire = (id: string, itemCounts: Record<string, number>, status = 'open') => ({
  page: { id: `${id}-page`, title: `Folder ${id}`, version: 1, archived: false, metadata: {}, created_at: '', updated_at: '' },
  folder: { id, name: `Folder ${id}`, status, archived: false, version: 1, parentFolderId: null } as any,
  itemCounts, itemTotal: 2, completedItemCount: 1, assignee: null,
});

beforeEach(async () => {
  mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 };
  mockCreateFolderSession.mockReset().mockRejectedValue(new Error('storage is full'));
  await useAuthStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
  await useDraftStore.persist.rehydrate();
  useAuthStore.setState({ jwt: null });
  useSettingsStore.setState({ serverUrl: 'https://planner.example', nodeId: 'node-1', cardIncludeCompleted: {} });
  useDraftStore.setState({ drafts: {} });
  usePlannerStore.getState().resetForTest();
  useSessionStore.setState({ sessions: { 's-prev': session('s-prev', 'Previous work') as any }, catalog: { sessions: {}, folders: catalog } });
  useUIStore.setState({ activeSection: { kind: 'daily', date: '2026-11-30' }, mainPaneViews: {}, activeSessionId: null,
    folderOverlayVisible: false, settingsVisible: false, cardBoardExpanded: false, floatingComposerBottomInset: 0 });
});
afterEach(async () => {
  await speak('ko');
});

describe.each(['en', 'ja'] as const)('%s planner screens', language => {
  beforeEach(() => speak(language));

  test('folder rows, starred folder list and project tree', () => {
    const rows = [wire('a', {}), wire('b', { running: 1 }), wire('c', { review: 1 }), wire('d', {}, 'completed')]
      .map(raw => ({ ...parsePlannerFolder(raw), contextCount: 2 }));
    const screen = render(<>
      {rows.map(folder => <PlannerFolderRow key={folder.page.id} folder={folder} />)}
      <PlannerFolderRow folder={rows[0]} parentNavigation />
      <StarredFolderList folders={rows.slice(0, 1)} loading={false} error={null} hasMore refreshRequired={false}
        onLoadMore={jest.fn()} />
      <StarredFolderList folders={rows.slice(0, 1)} loading={false} error={null} hasMore refreshRequired
        onLoadMore={jest.fn()} onRefresh={jest.fn()} />
      <StarredFolderList folders={[]} loading={false} error={null} hasMore={false} onLoadMore={jest.fn()} />
      <ProjectTreeSheet rows={[
        { folder: catalog[0], depth: 0, childCount: 1, hasChildren: true, isExpanded: true },
        { folder: catalog[1], depth: 1, childCount: 1, hasChildren: true, isExpanded: false },
        { folder: { ...catalog[2], projectPageId: null }, depth: 2, childCount: 0, hasChildren: false, isExpanded: false },
      ]} onToggle={jest.fn()} onOpen={jest.fn()} onLongPress={jest.fn()} onManage={jest.fn()} />
    </>);
    expect(korean(screen)).toEqual([]);
    if (language === 'en') expect(text(screen)).toContain('● Active');
  });

  test('folder workspace on a phone and a tablet', async () => {
    const screen = render(<FolderWorkspace api={mockApi} folderId="folder-1" folderPageId="page-1" onClose={jest.fn()}
      onOpenFolder={jest.fn()} cardDisplay={{ includeCompleted: true, onChange: jest.fn() }} />);
    await waitFor(() => expect(screen.getByTestId('folder-context-summary')).toBeTruthy());
    await settle();
    fireEvent.press(screen.getByTestId('task-workspace-title-edit-action'));
    expect(korean(screen)).toEqual([]);
    if (language === 'en') expect(text(screen)).toContain('Subfolders');
    screen.unmount();

    mockWindow = { width: 1024, height: 768, scale: 2, fontScale: 1 };
    const tablet = render(<FolderWorkspace api={mockApi} folderId="folder-1" folderPageId="page-1" onClose={jest.fn()} />);
    await waitFor(() => expect(tablet.getByTestId('folder-context-summary')).toBeTruthy());
    await settle();
    fireEvent.press(tablet.getByTestId('task-description-edit-action'));
    expect(korean(tablet)).toEqual([]);
  });

  test('folder settings form, its failed inheritance and the reference picker', async () => {
    const failed: FolderInheritedContext = { guidance: null, references: [], defaults: null, loading: false,
      defaultsLoading: false, chainFailed: true, defaultsFailed: true, retry: jest.fn() };
    const empty: FolderInheritedContext = { ...failed, chainFailed: false, defaultsFailed: false };
    const own = { ...emptyFolderSettingsDraft(), title: 'Sample', guidanceSource: 'own' as const, defaultsSource: 'own' as const,
      atomReferences: [{ blockId: null, instance: 'atom' as const, nodeId: 'n1', nodeTitle: 'Design notes', depth: 2, titlesOnly: true }] };
    const props = { api: mockApi, mode: 'edit' as const, parentName: 'Parent', hasParent: true, locked: false,
      onChange: jest.fn(), onDefaultsChange: jest.fn(), onAddReference: jest.fn(), onEditReference: jest.fn() };
    const screen = render(<>
      <FolderSettingsForm {...props} draft={emptyFolderSettingsDraft()} inherited={failed} onPickParent={jest.fn()} />
      <FolderSettingsForm {...props} draft={{ ...emptyFolderSettingsDraft(), defaultsSource: 'inherit' }} inherited={empty} />
      <FolderSettingsForm {...props} draft={own} inherited={empty} />
    </>);
    await settle();
    expect(korean(screen)).toEqual([]);
    screen.unmount();

    const picker = render(<PlannerAtomContextPicker visible api={mockApi} onClose={jest.fn()} onPicked={jest.fn()} />);
    await settle();
    fireEvent.press(picker.getByTestId('atom-picker-drill-n-root'));
    await settle();
    expect(korean(picker)).toEqual([]);
  });

  test('new folder and folder settings sheets', async () => {
    const sheet = jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => undefined);
    const screen = render(<NewFolderSheet visible api={mockApi} folders={catalog}
      target={{ kind: 'create', parentProjectPageId: 'page-1' }} onClose={jest.fn()} onSubmit={jest.fn().mockRejectedValue(new Error('storage is full'))} />);
    await settle();
    expect(korean(screen)).toEqual([]);
    fireEvent.press(screen.getByTestId('new-task-project-selection'));
    const [options] = sheet.mock.calls.at(-1)!;
    expect([options.title, ...options.options].filter(value => HANGUL.test(value ?? ''))).toEqual([]);
    fireEvent.changeText(screen.getByTestId('folder-settings-title'), 'Sample');
    await act(async () => { fireEvent.press(screen.getByTestId('new-task-submit')); });
    await settle();
    expect(korean(screen)).toEqual([]);
    screen.unmount();

    const edit = render(<NewFolderSheet visible api={mockApi} folders={catalog}
      target={{ kind: 'edit', folder: plannerFolder }} onClose={jest.fn()} onSave={jest.fn()} />);
    await settle();
    expect(korean(edit)).toEqual([]);
    if (language === 'en') expect(text(edit)).toContain('Folder settings');
    sheet.mockRestore();
  });

  test('session succession sheet', async () => {
    const screen = render(<SessionSuccessionSheet api={mockApi} folder={plannerFolder} predecessorSessionId="s-prev" visible
      onClose={jest.fn()} onCreated={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('succession-effort-use-default')).toBeTruthy());
    expect(korean(screen)).toEqual([]);
    fireEvent.press(screen.getByTestId('succession-effort-use-default'));
    await act(async () => { fireEvent.press(screen.getByTestId('succession-submit')); });
    await settle();
    expect(korean(screen)).toEqual([]);
    if (language === 'en') expect(text(screen)).toContain('Usage data delayed');
  });

  test('planner context menu models', () => {
    const run = jest.fn();
    const disabled = { enabled: false };
    const actions = [
      ...buildFolderContextMenuActions({ state: { starred: false, completed: true }, capability: { moveToProject: disabled },
        actions: { open: run, copyId: run, toggleStar: run, moveToProject: run, complete: run } }),
      ...buildFolderContextMenuActions({ state: { starred: true, completed: false },
        actions: { open: run, copyId: run, toggleStar: run, moveToProject: run, complete: run } }),
      ...buildProjectContextMenuActions({ completed: true, actions: { open: run, copyId: run, createFolder: run, setStatus: run } }),
      ...buildProjectContextMenuActions({ completed: false, actions: { open: run, copyId: run, createFolder: run, setStatus: run } }),
      ...buildProjectManagementMenuActions({ actions: { rename: run, archive: run } }),
      ...buildSessionContextMenuActions({ capability: { continueSession: disabled },
        actions: { copyId: run, continueSession: run, resumeAfterLimit: run, rename: run, moveToFolder: run, delete: run } }),
    ];
    expect(actions.flatMap(action => [action.label, action.disabledReason ?? '']).filter(value => HANGUL.test(value))).toEqual([]);
  });

  test('tablet two panes: rail, compact board menu and chat header', async () => {
    mockWindow = { width: 669, height: 951, scale: 2, fontScale: 1 };
    useUIStore.setState({ activeSection: { kind: 'project', folderId: 'folder-1', projectPageId: 'page-1' }, mainPaneViews: { 'folder-1': 'board' } });
    const screen = render(<ThemeProvider value={DefaultTheme}><DuoSideBandContext.Provider value={false}><DuoTopBandContext.Provider value={true}>
      <NavigationContext.Provider value={{ navigate: jest.fn() } as any}><TwoPaneWithDrawer /></NavigationContext.Provider>
    </DuoTopBandContext.Provider></DuoSideBandContext.Provider></ThemeProvider>);
    await settle();
    expect(screen.getByTestId('duo-top-band')).toBeTruthy();
    expect(korean(screen)).toEqual([]);
    for (const button of ['duo-main-menu', 'duo-main-feed']) {
      fireEvent.press(screen.getByTestId(button));
      expect(korean(screen)).toEqual([]);
    }
    screen.unmount();

    mockWindow = { width: 834, height: 1210, scale: 2, fontScale: 1 };
    const compact = render(<MainListPane paneWidth={390} />);
    await settle();
    fireEvent.press(compact.getByTestId('board-header-overflow-button'));
    expect(compact.getByTestId('board-header-overflow-menu')).toBeTruthy();
    expect(korean(compact)).toEqual([]);
    compact.unmount();

    const chat = render(<ChatPane sessionId="s-prev" onClose={jest.fn()} />);
    expect(korean(chat)).toEqual([]);
    fireEvent.press(chat.getByTestId('tablet-chat-close'));
    chat.unmount();
    const emptyChat = render(<ChatPane sessionId={null} />);
    expect(korean(emptyChat)).toEqual([]);
    if (language === 'en') expect(text(emptyChat)).toContain('Chat');
  });
});

test('an open folder workspace redraws when the language changes', async () => {
  const screen = render(<FolderWorkspace api={mockApi} folderId="folder-1" folderPageId="page-1" />);
  await waitFor(() => expect(screen.getByTestId('folder-context-summary')).toBeTruthy());
  await settle();
  expect(screen.getByText('하위 폴더')).toBeTruthy();
  expect(screen.getByText('변경사항 저장')).toBeTruthy();
  await speak('en');
  expect(screen.queryByText('하위 폴더')).toBeNull();
  expect(screen.getByText('Subfolders')).toBeTruthy();
  expect(korean(screen)).toEqual([]);
});

test('an open session succession sheet redraws when the language changes', async () => {
  const screen = render(<SessionSuccessionSheet api={mockApi} folder={plannerFolder} predecessorSessionId="s-prev" visible
    onClose={jest.fn()} onCreated={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('succession-effort-use-default')).toBeTruthy());
  expect(screen.getByText('무엇을 시작할까요?')).toBeTruthy();
  expect(screen.getByText('참고 자료 추가')).toBeTruthy();
  await speak('en');
  expect(screen.queryByText('무엇을 시작할까요?')).toBeNull();
  expect(screen.getByText('What should this session do?')).toBeTruthy();
  expect(korean(screen)).toEqual([]);
});

test('a folder workspace shows the status label instead of the status code', async () => {
  await speak('en');
  const read = mockApi.getPlannerFolder.getMockImplementation();
  mockApi.getPlannerFolder.mockImplementation(async (folderId: string) => ({ ...await read(folderId), cards: [{ id: 'card-1', status: 'review', archived: false }] }));
  try {
    const screen = render(<FolderWorkspace api={mockApi} folderId="folder-1" folderPageId="page-1" />);
    await waitFor(() => expect(screen.getByTestId('folder-context-summary')).toBeTruthy());
    await settle();
    const row = within(screen.getByTestId('task-workspace-status-row'));
    expect(row.getByText('Review')).toBeTruthy();
    expect(row.queryByText('review')).toBeNull();
  } finally {
    mockApi.getPlannerFolder.mockImplementation(read);
  }
});

test('the session diagnostic screen shows when it failed in the chosen format', async () => {
  await speak('en');
  const failure = createSessionSuccessionFailureRecord({ folderId: 'folder-1', folderPageId: 'page-1', projectPageId: 'page-1',
    phase: 'render', error: new Error('boom'), visible: true, predecessorSessionId: 's-prev', folderBlockCount: 0, folderSessionCount: 0 });
  const screen = render(<SessionSuccessionDiagnosticFallback visible api={mockApi} folder={plannerFolder} predecessorSessionId="s-prev"
    onClose={jest.fn()} onCreated={jest.fn()} failure={failure} />);
  expect(text(screen)).not.toMatch(/\d{4}-\d{2}-\d{2}T|\dZ\b/);
  expect(text(screen)).toContain(`Occurred · ${formatAppDateTime(new Date(failure.occurredAt))}`);
});

test('resume times follow the language with a 24-hour clock', async () => {
  const value = new Date(2030, 10, 30, 23, 5).toISOString();
  expect(formatLocalDateTime(value)).toBe('11월 30일 23:05');
  for (const language of ['en', 'ja', 'zh-Hans'] as const) {
    await speak(language);
    const formatted = formatLocalDateTime(value);
    expect(formatted).not.toMatch(HANGUL);
    expect(formatted).toContain('23:05');
    expect(formatted).not.toMatch(/AM|PM|午前|午後|下午|晚上/);
  }
});
