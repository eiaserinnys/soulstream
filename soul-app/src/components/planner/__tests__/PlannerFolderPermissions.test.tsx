import { ActionSheetIOS } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { resetAuthScopeForTest } from '../../../lib/auth-scope';
import { useAuthStore } from '../../../store/authStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { useSessionStore } from '../../../store/sessionStore';
import { createPlannerMutationPort } from '../../../api/plannerMutationPort';
import { SessionSuccessionSheet } from '../SessionSuccessionSheet';
import { NewFolderSheet } from '../NewFolderSheet';
import { affectedFolder } from '../../../test-support/succession-sheet';
import { ProjectListScreen } from '../../../screens/ProjectListScreen';
jest.mock('../../../hooks/useChatAttachments', () => ({
  useChatAttachments: () => require('../../../test-support/succession-sheet').idleChatAttachments(),
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1', ios: { buildNumber: '9' } } },
}));
afterEach(() => {
  jest.restoreAllMocks();
});
beforeEach(async () => {
  await useAuthStore.getState().setJwt('u');
  resetAuthScopeForTest();
  useSettingsStore.setState({ nodeId: 'node-m', serverUrl: 'https://x.test' });
});

test.each([
  [false, false],
  [true, false],
  [undefined, undefined],
])('new session open=%s edit=%s', async (canOpenPage, canEditPage) => {
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => undefined);
  const base = affectedFolder();
  const folder = { ...base, blocks: [], canOpenPage, canEditPage };
  useSessionStore.setState({
    catalog: {
      folders: [{ id: folder.folderId, name: 'Shared', projectPageId: folder.page.id, sortOrder: 0 }],
      sessions: {},
      folderLevels: { [folder.folderId]: 'use' },
    },
  });
  const getPage = jest.fn(async () => {
    if (canOpenPage === false) throw new Error('page not found');
    return { page: folder.page, blocks: [], stateVector: '' };
  });
  const createSession = jest.fn(async () => ({ agentSessionId: 's-new' }));
  const raw: any = {
    getPage,
    createSession,
    getPageSessionDefaults: jest.fn(async () => null),
    applyPageOperations: jest.fn(async (_i: string, o: any) => ({
      page: { ...folder.page, version: 2 },
      blocks: [],
      tempIdMapping: { [o.operations[0].temp_id]: 'b1' },
    })),
    getPlannerFolder: jest.fn(async () => ({
      folder: { id: folder.folderId },
      canOpenPage,
      canEditPage,
      blocks: [],
    })),
    listNodes: jest.fn(async () => ({ nodes: [{ nodeId: 'node-m', status: 'online', sessionCount: 1 }] })),
    listNodeAgents: jest.fn(async () => ({
      agents: [{ id: 'q', name: 'Q', portraitUrl: null, backend: 'claude' }],
    })),
    listModelPresets: jest.fn(async () => ({ model_presets: [] })),
  };
  const api = { ...raw, plannerMutations: createPlannerMutationPort(raw) };
  const onCreated = jest.fn();
  const s = render(
    <SessionSuccessionSheet
      api={api}
      folder={folder}
      predecessorSessionId={null}
      visible
      onClose={jest.fn()}
      onCreated={onCreated}
    />,
  );
  await waitFor(() => expect(api.listNodeAgents).toHaveBeenCalled());
  fireEvent.press(s.getByTestId('succession-selection-agent'));
  act(() => (ActionSheetIOS.showActionSheetWithOptions as jest.Mock).mock.calls.slice(-1)[0][1](1));
  fireEvent.press(s.getByTestId('succession-submit'));
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith('s-new'));
  expect(createSession).toHaveBeenCalledTimes(1);
  if (canEditPage === false) {
    expect(raw.applyPageOperations).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledWith(
      expect.not.objectContaining({ pageAnchor: expect.anything() }),
    );
    if (!canOpenPage) expect(getPage).not.toHaveBeenCalled();
  } else {
    expect(raw.applyPageOperations).toHaveBeenCalledTimes(1);
  }
});

test('view-only row manage button', async () => {
  useSettingsStore.setState({ serverUrl: '' });
  useSessionStore.setState({
    catalog: {
      folders: [{ id: 'v', name: 'View', projectPageId: 'pv', sortOrder: 0 }],
      sessions: {},
      folderLevels: { v: 'view' },
      folderRootLevel: 'none',
    },
  });
  const s = render(<ProjectListScreen onOpenProject={jest.fn()} />);
  const button = s.queryByTestId('project-menu-v');
  expect(s.getByTestId('project-card-content-v')).toBeTruthy();
  expect(button).toBeNull();
});

test('new folder parent picker', async () => {
  const sheet = jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => undefined);
  const folders = [
    { id: 'e', name: 'CanEdit', projectPageId: 'pe', sortOrder: 0 },
    { id: 'v', name: 'ViewOnly', projectPageId: 'pv', sortOrder: 1 },
    { id: 'people', kind: 'people_root' as const, name: 'People', projectPageId: 'pp', sortOrder: 2 },
  ];
  useSessionStore.setState({
    catalog: {
      folders,
      sessions: {},
      folderLevels: { e: 'edit', v: 'view', people: 'manage' },
      folderRootLevel: 'none',
    },
  });
  const api: any = {
    getPlannerFolder: jest.fn(async () => ({ canOpenPage: false, blocks: [] })),
    listNodes: jest.fn(async () => ({ nodes: [] })),
    listNodeAgents: jest.fn(async () => ({ agents: [] })),
    listModelPresets: jest.fn(async () => ({ model_presets: [] })),
  };
  const s = render(
    <NewFolderSheet
      visible
      api={api}
      folders={folders}
      target={{ kind: 'create', parentProjectPageId: 'pe' }}
      onClose={jest.fn()}
    />,
  );
  fireEvent.press(await s.findByText('CanEdit'));
  const options = (sheet.mock.calls.slice(-1)[0]?.[0] as any)?.options;
  expect(options).toContain('CanEdit');
  expect(options).not.toContain('ViewOnly');
  expect(options).not.toContain('People');
});
