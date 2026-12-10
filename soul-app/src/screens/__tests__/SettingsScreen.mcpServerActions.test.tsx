import { act, fireEvent, render } from '@testing-library/react-native';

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

const node = (node_id: string, connected: boolean, applied_revision: number, ack: { revision: number } | null = null) =>
  ({ node_id, connected, central_sync_supported: true, applied_revision, ack });
const icon = { kind: 'symbol', name: 'search', color: 'node-tool' };
const betaOverride = { type: 'sse', config: { url: 'https://example.invalid/beta' } };
const server = (id: string, name: string, type: string, config: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ id, name, type, config, node_scope: ['alpha-node'], node_overrides: {}, icon: null, version: 1, ...extra });
const profile = (id: string, name: string, version: number, mcp_servers: string[]) =>
  ({ id, name, description: `${name} 설명`, mcp_servers, hosted_tools: [], node_scope: ['alpha-node'], version });
let config: any;
const initialConfig = () => ({
  current_revision: 5,
  servers: [
    server('sample-one', '견본 서버 하나', 'stdio', { command: 'sample-command', args: ['--sample'] }),
    server('sample-two', '견본 서버 둘', 'streamable_http',
      { url: 'https://example.invalid/mcp', headers: { Authorization: 'Bearer {{secret:sample-token}}' }, timeout: 12, future_key: { nested: true } },
      { node_scope: ['alpha-node', 'beta-node'], node_overrides: { 'beta-node': betaOverride }, icon }),
    server('sample-three', '견본 서버 셋', 'stdio', { command: 'sample-command' }),
    server('sample-stale', '견본 서버 넷', 'streamable_http',
      { url: 'https://example.invalid/stale', headers: { 'X-Stale': '{{secret:sample-gone}}' } }, { node_scope: ['alpha-node'] }),
  ],
  profiles: [profile('sample-base', '견본 기본', 3, ['sample-one', 'sample-two']), profile('sample-free', '견본 여분', 2, [])],
  secrets: [{ name: 'sample-token', updated_at: '2026-01-01T00:00:00Z', servers: ['sample-two'], profiles: [] }],
  bindings: [{ agent_id: 'sample-writer', node_id: 'alpha-node', mcp_profile_id: 'sample-base', version: 1 }],
  managed_nodes: [node('alpha-node', true, 5), node('beta-node', true, 2, { revision: 3 }), node('gamma-node', false, 5)],
});

beforeEach(() => {
  jest.restoreAllMocks();
  requests.length = 0;
  config = initialConfig();
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/mcp/config': () => ({ body: config }),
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
async function open() {
  const screen = render(<SettingsScreen category={'mcp' as never}/>);
  await act(async () => {});
  return screen;
}
async function openServer(serverId: string) {
  const screen = await open();
  await press(screen, `mcp-server-row-${serverId}`);
  return screen;
}
const writes = () => requests.filter(request => request.method !== 'GET').map(({ method, path, query, body }) => ({ method, path: path + query, body }));
const configReads = () => requests.filter(request => request.path === '/api/mcp/config').length;
const savedServer = (id: string, body: any, version: number) => ({
  id, name: body.name ?? null, type: body.type, config: body.config, node_scope: body.node_scope,
  node_overrides: body.node_overrides, icon: body.icon, version,
});

test('노드별 정의를 편집하고 저장된 정의를 되돌리거나 삭제한다', async () => {
  routes['PUT /api/mcp/servers/sample-two'] = body => {
    const saved = savedServer('sample-two', body, body.expected_version + 1);
    config = { ...config, servers: config.servers.map((item: any) => item.id === saved.id ? saved : item) };
    return { body: { server: saved, current_revision: 6 } };
  };
  const screen = await openServer('sample-two');
  await press(screen, 'mcp-server-override-toggle-beta-node');
  await press(screen, 'mcp-server-override-toggle-beta-node');
  expect(screen.queryByLabelText(words.settings.discard)).toBeNull();
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);
  await press(screen, 'mcp-server-override-toggle-alpha-node');
  fireEvent.changeText(screen.getByTestId('mcp-server-override-alpha-node-url'), 'https://example.invalid/override');
  await press(screen, 'settings-scope-save');
  expect(writes()[0].body.node_overrides).toEqual({
    'alpha-node': { name: '견본 서버 둘', type: 'streamable_http', config: { url: 'https://example.invalid/override', headers: { Authorization: 'Bearer {{secret:sample-token}}' }, timeout: 12, future_key: { nested: true } } },
    'beta-node': betaOverride,
  });
  expect(writes()[0].body.config).toEqual(initialConfig().servers[1].config);
  await press(screen, 'mcp-server-override-toggle-beta-node');
  await press(screen, 'settings-scope-save');
  expect(writes()[1].body.node_overrides).not.toHaveProperty('beta-node');
});

test('노드별 정의의 없는 비밀 참조는 행에서 알리고 저장하지 않는다', async () => {
  const screen = await openServer('sample-two');
  await press(screen, 'mcp-server-override-toggle-alpha-node');
  fireEvent.changeText(screen.getByTestId('mcp-server-override-alpha-node-unit-reference-0'), 'missing-secret');
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);
  expect(screen.getByTestId('mcp-server-override-alpha-node-unit-error-0')).toHaveTextContent(
    fill(words['app-settings'].mcpSettings.storedSecretMissing, { name: 'missing-secret' }));
});

test('연결 시험은 저장 여부에 맞는 본문과 결과 및 오류를 보인다', async () => {
  routes['POST /api/mcp/servers/test'] = () => ({ body: { ok: true, latency_ms: 42, tool_count: 2, tools: ['one', 'two'] } });
  const screen = await openServer('sample-two');
  await press(screen, 'mcp-server-test');
  expect(writes()[0]).toEqual({ method: 'POST', path: '/api/mcp/servers/test', body: { node_id: 'alpha-node', server_id: 'sample-two' } });
  expect(screen.getByText(fill(words.mcp.testSuccess, { latency: 42 }))).toBeTruthy();
  expect(screen.getByText(fill(words.mcp.toolCount, { count: 2 }))).toBeTruthy();
  fireEvent.changeText(screen.getByTestId('mcp-server-url'), 'https://example.invalid/edited');
  expect(screen.queryByText(fill(words.mcp.toolCount, { count: 2 }))).toBeNull();
  routes['POST /api/mcp/servers/test'] = () => ({ body: { ok: false, latency_ms: 12, error_stage: 'connect', error_message: 'MCP connect failed' } });
  await press(screen, 'mcp-server-test');
  expect(writes()[1].body).toEqual({ node_id: 'alpha-node', draft_server: {
    id: 'sample-two', name: '견본 서버 둘', type: 'streamable_http',
    config: { ...initialConfig().servers[1].config, url: 'https://example.invalid/edited' },
    node_scope: ['alpha-node', 'beta-node'], node_overrides: { 'beta-node': betaOverride },
  } });
  expect(screen.getByText(words.mcp.testConnectError)).toBeTruthy();
  routes['POST /api/mcp/servers/test'] = () => ({ status: 403, body: { code: 'MCP_PORTABLE_NODE', message: 'portable' } });
  await press(screen, 'mcp-server-test');
  expect(screen.getByText(words.mcp.portableNode)).toBeTruthy();
  expect(screen.queryByText(words.mcp.adminOnly)).toBeNull();
  expect(writes().filter(request => request.method === 'PUT')).toHaveLength(0);
});

test('새 서버를 두 프로필에 차례로 담고 중간 실패를 알리며 나중에를 지원한다', async () => {
  for (const id of ['sample-new', 'sample-later']) routes[`PUT /api/mcp/servers/${id}`] = body => {
    const saved = savedServer(id, body, 1);
    config = { ...config, servers: [...config.servers, saved] };
    return { body: { server: saved, current_revision: 6 } };
  };
  routes['PUT /api/mcp/profiles/sample-base'] = () => ({ body: {} });
  routes['PUT /api/mcp/profiles/sample-free'] = () => ({ status: 409, body: { code: 'MCP_PROFILE_VERSION_CONFLICT' } });
  const screen = await open();
  await press(screen, 'mcp-server-new');
  fireEvent.changeText(screen.getByTestId('mcp-server-id'), 'sample-new');
  fireEvent.changeText(screen.getByTestId('mcp-server-url'), 'https://example.invalid/new');
  await press(screen, 'settings-scope-save');
  await press(screen, 'mcp-add-profile-sample-base');
  await press(screen, 'mcp-add-profile-sample-free');
  const reads = configReads();
  await press(screen, 'mcp-add-selected-profiles');
  const profileWrites = writes().filter(request => request.path.startsWith('/api/mcp/profiles/'));
  expect(profileWrites).toEqual(initialConfig().profiles.map((p: any) => ({ method: 'PUT', path: `/api/mcp/profiles/${p.id}`, body: {
    name: p.name, description: p.description, mcp_servers: [...p.mcp_servers, 'sample-new'], hosted_tools: p.hosted_tools, expected_version: p.version,
  } })));
  expect(configReads()).toBe(reads + 1);
  expect(screen.getByText(words.mcp.partialProfileSave)).toBeTruthy();
  screen.unmount();
  const next = await open();
  await press(next, 'mcp-server-new');
  fireEvent.changeText(next.getByTestId('mcp-server-id'), 'sample-later');
  fireEvent.changeText(next.getByTestId('mcp-server-url'), 'https://example.invalid/later');
  await press(next, 'settings-scope-save');
  const count = writes().length;
  await press(next, 'mcp-add-profiles-later');
  expect(writes()).toHaveLength(count);
  expect(next.queryByText(words.mcp.chooseProfiles)).toBeNull();
});
