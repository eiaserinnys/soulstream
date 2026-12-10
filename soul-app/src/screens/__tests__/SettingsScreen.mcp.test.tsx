import { Alert, Text, TextInput } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';

import { appDictionaries } from '../../../../packages/i18n/src/app';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true, default: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
jest.mock('../../theme/useDeviceType', () => ({
  TABLET_BREAKPOINT: 600, useDeviceType: () => 'phone', deviceTypeToBaseKey: () => 'phone',
}));

import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsScreen } from '../SettingsScreen';

const words = appDictionaries.ko;
const fill = (text: string, values: Record<string, unknown>) =>
  Object.entries(values).reduce((result, [key, value]) => result.replace(`{{${key}}}`, String(value)), text);
type Reply = { status?: number; body?: unknown };
type Route = (body: any) => Reply;
const routes: Record<string, Route> = {};
const requests: Array<{ method: string; path: string; query: string; body: any }> = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => body === undefined ? '' : JSON.stringify(body),
});

const server = (id: string, name: string, type: string, config: Record<string, unknown>) =>
  ({ id, name, type, config, node_scope: ['alpha-node'], node_overrides: {}, icon: null, version: 1 });
const profile = (id: string, name: string, version: number, mcp_servers: string[], hosted_tools: unknown[] = []) =>
  ({ id, name, description: `${name} 설명`, mcp_servers, hosted_tools, node_scope: ['alpha-node'], version });
const node = (node_id: string, connected: boolean, applied_revision: number, ack: { revision: number } | null = null) =>
  ({ node_id, connected, central_sync_supported: true, applied_revision, ack });
const hostedTools = [{ type: 'web_search', search_context_size: 'low' }];
let config: any;
const initialConfig = () => ({
  current_revision: 5,
  servers: [
    server('sample-one', '견본 서버 하나', 'stdio', { command: 'sample-command', args: ['--sample'] }),
    server('sample-two', '견본 서버 둘', 'streamable_http', { url: 'https://example.invalid/mcp', headers: { Authorization: 'Bearer {{secret:sample-token}}' } }),
    server('sample-three', '견본 서버 셋', 'stdio', { command: 'sample-command' }),
  ],
  profiles: [profile('sample-base', '견본 기본', 3, ['sample-one', 'sample-two'], hostedTools), profile('sample-free', '견본 여분', 2, [])],
  secrets: [{ name: 'sample-token', updated_at: '2026-01-01T00:00:00Z', servers: ['sample-two'], profiles: [] }],
  bindings: [{ agent_id: 'sample-writer', node_id: 'alpha-node', mcp_profile_id: 'sample-base', version: 1 }],
  managed_nodes: [node('alpha-node', true, 5), node('beta-node', true, 2, { revision: 3 }), node('gamma-node', false, 5)],
});
const agent = {
  agent_id: 'sample-writer', name: '견본 작성자',
  context_bundles: [], atom_contexts: [], effective_atom_contexts: [], default_preset: null, aliases: [],
  allowed_tools: null, disallowed_tools: null, always_load_tools: [], claude_permission_mode: 'plan',
  backend: null, max_turns: null, context_scope: null, dedicated_purpose: null,
  claude_auto_memory_enabled: null, requires_trusted_execution: null,
  node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha' }],
  has_portrait: false, portrait: null, version: 7, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};

beforeEach(() => {
  jest.restoreAllMocks();
  requests.length = 0;
  config = initialConfig();
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/mcp/config': () => ({ body: config }),
    'GET /api/agent-profiles': () => ({ body: { profiles: [agent] } }),
    'GET /api/agent-profiles/sample-writer': () => ({ body: agent }),
    'GET /api/nodes': () => ({ body: { nodes: [{ nodeId: 'alpha-node', status: 'connected' }] } }),
    'GET /api/nodes/alpha-node/agents': () => ({ body: { agents: [] } }),
  } satisfies Record<string, Route>);
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname: path, search: query } = new URL(url);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, query, body });
    return reply(routes[`${method} ${path}`]?.(body) ?? { body: {} });
  }) as never;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

type Screen = ReturnType<typeof render>;
async function press(screen: Screen, testID: string) {
  await act(async () => { fireEvent.press(screen.getByTestId(testID)); });
}
async function open(category?: string) {
  const screen = render(<SettingsScreen category={category as never}/>);
  await act(async () => {});
  return screen;
}
async function openProfile(profileId: string) {
  const screen = await open('mcp');
  await press(screen, 'settings-segment-mcp-tab-profiles');
  await press(screen, `mcp-profile-row-${profileId}`);
  return screen;
}
const writes = () => requests.filter(request => request.method !== 'GET').map(({ method, path, query, body }) => ({ method, path: path + query, body }));
const configReads = () => requests.filter(request => request.path === '/api/mcp/config').length;
const value = (screen: Screen, testID: string) => screen.getByTestId(testID).props.value;
const spyAlert = () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const confirm = async () => {
    const buttons = alert.mock.calls.at(-1)![2]!;
    await act(async () => { buttons.find(button => button.style === 'destructive')!.onPress!(); });
  };
  return { alert, confirm };
};

test('관리자에게만 목차의 컨텍스트 번들 바로 뒤에 MCP가 보이고, 들어가면 config 한 번으로 저장 리비전과 노드 줄이 보인다', async () => {
  const { context_bundles, mcp, skills } = words.settings.tabs;
  const known = new Set<unknown>([context_bundles.label, mcp.label, skills.label]);
  const toc = (screen: Screen) => screen.getByTestId('settings-category-sidebar').findAllByType(Text)
    .map(item => item.props.children).filter(label => known.has(label));
  const screen = await open();
  expect(toc(screen)).toEqual([context_bundles.label, mcp.label, skills.label]);
  await press(screen, 'settings-category-mcp');
  expect(screen.getByText(fill(words.mcp.storedRevision, { revision: 5 }))).toBeTruthy();
  const row = (nodeId: string) => within(screen.getByTestId(`mcp-node-${nodeId}`));
  expect(row('alpha-node').getByText(fill(words.mcp.revision, { revision: 5 }))).toBeTruthy();
  expect(row('beta-node').getByText(fill(words.mcp.pendingRevision, { revision: 3 }))).toBeTruthy();
  expect(row('gamma-node').getByText(words.mcp.offline)).toBeTruthy();
  expect(configReads()).toBe(1);
  screen.unmount();

  routes['GET /api/auth/status'] = () => ({ body: { authenticated: true, user: { isAdmin: false } } });
  expect(toc(await open())).not.toContain(mcp.label);
});

test('새 프로필: 저장 본문이 expected_revision이고 저장 뒤 config를 다시 읽는다. 있는 ID는 PUT 없이 막힌다', async () => {
  routes['PUT /api/mcp/profiles/sample-new'] = body => {
    const saved = { ...profile('sample-new', body.name, 1, body.mcp_servers), description: body.description };
    config = { ...config, current_revision: 6, profiles: [...config.profiles, saved] };
    return { body: { current_revision: 6, profile: saved } };
  };
  const screen = await open('mcp');
  await press(screen, 'settings-segment-mcp-tab-profiles');
  await press(screen, 'mcp-profile-new');

  fireEvent.changeText(screen.getByTestId('mcp-profile-id'), 'sample-base');
  expect(screen.getByText(words.mcp.profileIdTaken)).toBeTruthy();
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);

  fireEvent.changeText(screen.getByTestId('mcp-profile-id'), 'sample-new');
  expect(screen.queryByText(words.mcp.profileIdTaken)).toBeNull();
  fireEvent.changeText(screen.getByTestId('mcp-profile-name'), '새 견본');
  fireEvent.changeText(screen.getByTestId('mcp-profile-description'), '새 설명');
  await press(screen, 'mcp-profile-server-sample-one');
  await press(screen, 'mcp-profile-server-sample-two');
  const reads = configReads();
  await press(screen, 'settings-scope-save');

  expect(writes()).toEqual([{
    method: 'PUT', path: '/api/mcp/profiles/sample-new',
    body: { name: '새 견본', description: '새 설명', mcp_servers: ['sample-one', 'sample-two'], hosted_tools: [], expected_revision: 5 },
  }]);
  expect(configReads()).toBe(reads + 1);
  expect(screen.getByTestId('mcp-profile-id').props.editable).toBe(false);
  expect(value(screen, 'mcp-profile-id')).toBe('sample-new');
});

test('기존 프로필: 읽은 version과 hosted_tools를 되보내고, 판 충돌이면 초안이 남고 「새로 읽기」가 config를 다시 읽는다', async () => {
  routes['PUT /api/mcp/profiles/sample-base'] = () => ({ status: 409, body: { code: 'MCP_PROFILE_VERSION_CONFLICT', message: 'profile version does not match' } });
  const screen = await openProfile('sample-base');
  expect(screen.getByTestId('mcp-profile-id').props.editable).toBe(false);
  const discard = () => screen.queryByLabelText(words.settings.discard);
  await press(screen, 'mcp-profile-server-sample-one');
  expect(discard()).toBeTruthy();
  await press(screen, 'mcp-profile-server-sample-one');
  expect(discard()).toBeNull();
  await press(screen, 'mcp-profile-server-sample-three');
  await press(screen, 'mcp-profile-server-sample-one');
  await press(screen, 'mcp-profile-server-sample-one');
  fireEvent.changeText(screen.getByTestId('mcp-profile-name'), '고친 이름');
  await press(screen, 'settings-scope-save');

  expect(writes()).toEqual([{
    method: 'PUT', path: '/api/mcp/profiles/sample-base',
    body: { name: '고친 이름', description: '견본 기본 설명', mcp_servers: ['sample-one', 'sample-two', 'sample-three'], hosted_tools: hostedTools, expected_version: 3 },
  }]);
  expect(screen.getByText(words.mcp.saveConflict)).toBeTruthy();
  expect(value(screen, 'mcp-profile-name')).toBe('고친 이름');
  const reads = configReads();
  await press(screen, 'mcp-latest-reload');
  expect(configReads()).toBe(reads + 1);
  expect(value(screen, 'mcp-profile-name')).toBe('고친 이름');
  expect(screen.queryByText(words.mcp.saveConflict)).toBeNull();
});

test('지우기: 확인 뒤 expected_version을 실어 DELETE하고 목록에서 빠진다. 연결된 에이전트가 있으면 이름이 보이고 남는다', async () => {
  const { alert, confirm } = spyAlert();
  routes['DELETE /api/mcp/profiles/sample-base'] = () => ({ status: 409, body: { code: 'MCP_PROFILE_INUSE', message: 'profile is bound to agents' } });
  const screen = await openProfile('sample-base');
  await press(screen, 'mcp-profile-delete');
  expect(alert).toHaveBeenCalledTimes(1);
  expect(writes()).toHaveLength(0);
  await confirm();
  expect(writes()).toEqual([{ method: 'DELETE', path: '/api/mcp/profiles/sample-base?expected_version=3', body: undefined }]);
  expect(screen.getByText(fill(words.mcp.profileInUse, { agents: 'sample-writer (alpha-node)' }))).toBeTruthy();
  expect(value(screen, 'mcp-profile-id')).toBe('sample-base');
  screen.unmount();

  requests.length = 0;
  routes['DELETE /api/mcp/profiles/sample-free'] = () => {
    config = { ...config, current_revision: 6, profiles: config.profiles.filter((item: any) => item.id !== 'sample-free') };
    return { body: { current_revision: 6 } };
  };
  const next = await openProfile('sample-free');
  await press(next, 'mcp-profile-delete');
  await confirm();
  expect(writes()).toEqual([{ method: 'DELETE', path: '/api/mcp/profiles/sample-free?expected_version=2', body: undefined }]);
  expect(next.getByTestId('mcp-profile-row-sample-base')).toBeTruthy();
  expect(next.queryByTestId('mcp-profile-row-sample-free')).toBeNull();
});

test('이력: 행이 보이고, 되돌리기를 확인하면 expected_revision으로 POST한 뒤 config를 다시 읽는다', async () => {
  const { confirm } = spyAlert();
  routes['GET /api/mcp/revisions'] = () => ({ body: { revisions: [{ id: 41, target: 'profile', target_id: 'sample-base', created_at: '2026-01-02T00:00:00Z' }] } });
  routes['POST /api/mcp/revisions/41/rollback'] = () => {
    config = { ...config, current_revision: 6, profiles: [{ ...config.profiles[0], name: '되돌린 이름', version: 4 }, config.profiles[1]] };
    return { body: { current_revision: 6 } };
  };
  const screen = await openProfile('sample-base');
  await press(screen, 'mcp-profile-history');
  expect(requests.find(request => request.path === '/api/mcp/revisions')!.query).toBe('?target=profile&target_id=sample-base');
  expect(screen.getByTestId('mcp-history-row-41')).toBeTruthy();
  await press(screen, 'mcp-history-restore-41');
  expect(writes()).toHaveLength(0);
  const reads = configReads();
  await confirm();
  expect(writes()).toEqual([{ method: 'POST', path: '/api/mcp/revisions/41/rollback', body: { expected_revision: 5 } }]);
  expect(configReads()).toBe(reads + 1);
  expect(screen.queryByTestId('mcp-history-row-41')).toBeNull();
  expect(value(screen, 'mcp-profile-name')).toBe('되돌린 이름');
});

test('비밀: 목록과 보기에 이름, 저장됨, 쓰는 곳이 보이고 입력 칸이 없으며 비밀 요청을 보내지 않는다', async () => {
  const screen = await open('mcp');
  await press(screen, 'settings-segment-mcp-tab-secrets');
  const row = within(screen.getByTestId('mcp-secret-row-sample-token'));
  expect(row.getByText('sample-token')).toBeTruthy();
  expect(row.getByText('sample-two')).toBeTruthy();
  await press(screen, 'mcp-secret-row-sample-token');
  const view = within(screen.getByTestId('mcp-secret-view'));
  expect(view.getByText('sample-token')).toBeTruthy();
  expect(view.getByText(words.mcp.storedInDb)).toBeTruthy();
  expect(view.getByText(fill(words.mcp.usageServers, { servers: 'sample-two' }))).toBeTruthy();
  expect(screen.UNSAFE_queryAllByType(TextInput)).toHaveLength(0);
  expect(screen.queryByTestId('settings-scope-save')).toBeNull();
  expect(requests.filter(request => request.path.startsWith('/api/mcp/secrets'))).toHaveLength(0);
});

test('바로가기: 에이전트 MCP 탭에서 고른 프로필의 편집이 열리고(초안이 바뀌었으면 버림 확인), 연결 에이전트 줄은 그 에이전트의 MCP 탭을 연다', async () => {
  const { alert, confirm } = spyAlert();
  const openMcpTab = async () => {
    const screen = await open('agents');
    await press(screen, 'agent-row-sample-writer');
    await press(screen, 'settings-segment-agent-tab-mcp');
    return screen;
  };
  const clean = await openMcpTab();
  await press(clean, 'agent-mcp-edit-in-settings');
  expect(alert).not.toHaveBeenCalled();
  expect(value(clean, 'mcp-profile-id')).toBe('sample-base');
  await press(clean, 'mcp-profile-binding-sample-writer-alpha-node');
  expect(clean.getByTestId('agent-mcp-edit-in-settings')).toBeTruthy();
  expect(clean.getByTestId('settings-segment-agent-tab-mcp').props.accessibilityState.selected).toBe(true);
  clean.unmount();

  const dirty = await openMcpTab();
  await press(dirty, 'agent-mcp-profile-alpha-node');
  await press(dirty, 'agent-mcp-profile-alpha-node-option-sample-free');
  await press(dirty, 'agent-mcp-edit-in-settings');
  expect(alert).toHaveBeenCalledTimes(1);
  expect(dirty.queryByTestId('mcp-profile-id')).toBeNull();
  await confirm();
  expect(value(dirty, 'mcp-profile-id')).toBe('sample-base');
});
