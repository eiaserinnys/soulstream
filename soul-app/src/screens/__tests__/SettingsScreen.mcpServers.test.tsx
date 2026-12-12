import { Alert, TextInput } from 'react-native';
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
const value = (screen: Screen, testID: string) => screen.getByTestId(testID).props.value;
const spyAlert = () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const confirm = async () => {
    const buttons = alert.mock.calls.at(-1)![2]!;
    await act(async () => { buttons.find(button => button.style === 'destructive')!.onPress!(); });
  };
  return { alert, confirm };
};
const savedServer = (id: string, body: any, version: number) => ({
  id, name: body.name ?? null, type: body.type, config: body.config, node_scope: body.node_scope,
  node_overrides: body.node_overrides, icon: body.icon, version,
});

test('새 서버: 참조 꼴 header 를 넣어 저장하면 expected_revision 본문으로 PUT하고 다시 읽어 ID가 잠긴다. 빈 ID와 있는 ID는 막힌다', async () => {
  routes['PUT /api/mcp/servers/sample-new'] = body => {
    const saved = savedServer('sample-new', body, 1);
    config = { ...config, current_revision: 6, servers: [...config.servers, saved] };
    return { body: { current_revision: 6, server: saved } };
  };
  const screen = await open();
  await press(screen, 'mcp-server-new');
  expect(value(screen, 'mcp-server-id')).toBe('');

  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);
  expect(screen.getByText(words.mcp.serverIdRequired)).toBeTruthy();

  fireEvent.changeText(screen.getByTestId('mcp-server-id'), 'sample-one');
  expect(screen.getByText(words.mcp.serverIdTaken)).toBeTruthy();
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);

  fireEvent.changeText(screen.getByTestId('mcp-server-id'), 'sample-new');
  expect(screen.queryByText(words.mcp.serverIdTaken)).toBeNull();
  fireEvent.changeText(screen.getByTestId('mcp-server-name'), '새 견본 서버');
  fireEvent.changeText(screen.getByTestId('mcp-server-url'), 'https://example.invalid/new-mcp');
  await press(screen, 'mcp-server-add-row');
  fireEvent.changeText(screen.getByTestId('mcp-server-unit-name-0'), 'X-Sample');
  fireEvent.changeText(screen.getByTestId('mcp-server-unit-reference-0'), 'sample-token');

  const reads = configReads();
  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([{
    method: 'PUT', path: '/api/mcp/servers/sample-new',
    body: {
      name: '새 견본 서버', type: 'streamable_http',
      config: { url: 'https://example.invalid/new-mcp', headers: { 'X-Sample': '{{secret:sample-token}}' } },
      node_scope: ['alpha-node', 'beta-node', 'gamma-node'], node_overrides: {}, icon: null, expected_revision: 5,
    },
  }]);
  expect(configReads()).toBe(reads + 1);
  expect(screen.getByTestId('mcp-server-id').props.editable).toBe(false);
  expect(value(screen, 'mcp-server-id')).toBe('sample-new');
});

test('기존 서버: icon과 node_overrides와 모르는 config 키를 그대로 되보내고 expected_version을 쓴다. 노드를 풀면 node_scope와 node_overrides에서 빠진다', async () => {
  routes['PUT /api/mcp/servers/sample-two'] = body => {
    const saved = savedServer('sample-two', body, (body.expected_version ?? 0) + 1);
    config = { ...config, current_revision: config.current_revision + 1, servers: config.servers.map((item: any) => item.id === 'sample-two' ? saved : item) };
    return { body: { current_revision: config.current_revision, server: saved } };
  };
  const screen = await openServer('sample-two');
  expect(screen.getByTestId('mcp-server-id').props.editable).toBe(false);
  expect(value(screen, 'mcp-server-id')).toBe('sample-two');
  expect(screen.getByTestId('mcp-server-icon')).toBeTruthy();
  fireEvent.changeText(screen.getByTestId('mcp-server-url'), 'https://example.invalid/mcp-link');

  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([{
    method: 'PUT', path: '/api/mcp/servers/sample-two',
    body: {
      name: '견본 서버 둘', type: 'streamable_http',
      config: {
        url: 'https://example.invalid/mcp-link',
        headers: { Authorization: 'Bearer {{secret:sample-token}}' },
        timeout: 12, future_key: { nested: true },
      },
      node_scope: ['alpha-node', 'beta-node'], node_overrides: { 'beta-node': betaOverride }, icon, expected_version: 1,
    },
  }]);

  await press(screen, 'mcp-server-node-beta-node');
  await press(screen, 'settings-scope-save');
  expect(writes().at(-1)).toEqual({
    method: 'PUT', path: '/api/mcp/servers/sample-two',
    body: {
      name: '견본 서버 둘', type: 'streamable_http',
      config: {
        url: 'https://example.invalid/mcp-link',
        headers: { Authorization: 'Bearer {{secret:sample-token}}' },
        timeout: 12, future_key: { nested: true },
      },
      node_scope: ['alpha-node'], node_overrides: {}, icon, expected_version: 2,
    },
  });
  for (const body of writes().map(request => request.body)) {
    expect(body).not.toHaveProperty('inline_secrets');
    expect(body).not.toHaveProperty('expected_revision');
  }
});

test('참조 검사: 없는 비밀과 문법에 안 맞는 이름은 그 행 문구로 막고 요청을 보내지 않는다. 비밀값 입력 칸과 비밀 요청이 없다', async () => {
  const screen = await openServer('sample-two');
  const reference = () => screen.getByTestId('mcp-server-unit-reference-0');
  fireEvent.changeText(reference(), 'sample-missing');
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);
  expect(screen.getByText(fill(words['app-settings'].mcpSettings.storedSecretMissing, { name: 'sample-missing' }))).toBeTruthy();

  fireEvent.changeText(reference(), 'not a reference name');
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);
  expect(screen.getByTestId('mcp-server-unit-error-0')).toHaveTextContent(words['app-settings'].mcpSettings.referenceNameInvalid);

  expect(requests.filter(request => request.path.startsWith('/api/mcp/secrets'))).toHaveLength(0);
  expect(screen.UNSAFE_queryAllByType(TextInput).every(input => !input.props.secureTextEntry)).toBe(true);
});

test('저장 충돌은 초안을 남기고 「새로 읽기」가 config를 다시 읽는다. 이름 중복은 충돌 문구가 아니다', async () => {
  routes['PUT /api/mcp/servers/sample-two'] = () => ({ status: 409, body: { code: 'MCP_SERVER_VERSION_CONFLICT', message: 'server version does not match' } });
  const screen = await openServer('sample-two');
  fireEvent.changeText(screen.getByTestId('mcp-server-url'), 'https://example.invalid/kept');
  await press(screen, 'settings-scope-save');
  expect(screen.getByText(words.mcp.saveConflict)).toBeTruthy();
  expect(value(screen, 'mcp-server-url')).toBe('https://example.invalid/kept');

  const reads = configReads();
  await press(screen, 'mcp-latest-reload');
  expect(configReads()).toBe(reads + 1);
  expect(value(screen, 'mcp-server-url')).toBe('https://example.invalid/kept');
  expect(screen.queryByText(words.mcp.saveConflict)).toBeNull();

  routes['PUT /api/mcp/servers/sample-two'] = () => ({ status: 409, body: { code: 'MCP_DUPLICATE_SERVER_NAME', message: 'duplicate name' } });
  await press(screen, 'settings-scope-save');
  expect(screen.getByText(words.mcp.duplicateTransportName)).toBeTruthy();
  expect(screen.queryByText(words.mcp.saveConflict)).toBeNull();
  expect(value(screen, 'mcp-server-url')).toBe('https://example.invalid/kept');
});

test('지우기: 확인 뒤 expected_version을 실어 DELETE하고 목록 서버 탭에서 빠진다. 쓰는 프로필이 있으면 이름이 보이고 서버는 남는다', async () => {
  const { alert, confirm } = spyAlert();
  routes['DELETE /api/mcp/servers/sample-two'] = () => ({ status: 409, body: { code: 'MCP_SERVER_INUSE', message: 'server is in use' } });
  const screen = await openServer('sample-two');
  await press(screen, 'mcp-server-delete');
  expect(alert).toHaveBeenCalledTimes(1);
  expect(writes()).toHaveLength(0);
  await confirm();
  expect(writes()).toEqual([{ method: 'DELETE', path: '/api/mcp/servers/sample-two?expected_version=1', body: undefined }]);
  expect(screen.getByText(fill(words.mcp.serverInUse, { profiles: '견본 기본' }))).toBeTruthy();
  expect(value(screen, 'mcp-server-id')).toBe('sample-two');
  screen.unmount();

  requests.length = 0;
  routes['DELETE /api/mcp/servers/sample-three'] = () => {
    config = { ...config, current_revision: 6, servers: config.servers.filter((item: any) => item.id !== 'sample-three') };
    return { body: { current_revision: 6 } };
  };
  const next = await openServer('sample-three');
  await press(next, 'mcp-server-delete');
  await confirm();
  expect(writes()).toEqual([{ method: 'DELETE', path: '/api/mcp/servers/sample-three?expected_version=1', body: undefined }]);
  expect(next.queryByTestId('mcp-server-row-sample-three')).toBeNull();
  expect(next.getByTestId('settings-segment-mcp-tab-servers').props.accessibilityState.selected).toBe(true);
});

test('서버 이력: target=server 로 읽고 되돌리기를 확인하면 expected_revision으로 POST한 뒤 config를 다시 읽는다', async () => {
  const { confirm } = spyAlert();
  routes['GET /api/mcp/revisions'] = () => ({ body: { revisions: [{ id: 41, target: 'server', target_id: 'sample-two', created_at: '2026-01-02T00:00:00Z' }] } });
  routes['POST /api/mcp/revisions/41/rollback'] = () => {
    config = { ...config, current_revision: 6, servers: config.servers.map((item: any) => item.id === 'sample-two' ? { ...item, name: '되돌린 서버', version: 2 } : item) };
    return { body: { current_revision: 6 } };
  };
  const screen = await openServer('sample-two');
  await press(screen, 'mcp-server-history');
  expect(requests.find(request => request.path === '/api/mcp/revisions')!.query).toBe('?target=server&target_id=sample-two');
  expect(screen.getByTestId('mcp-history-row-41')).toBeTruthy();
  await press(screen, 'mcp-history-restore-41');
  expect(writes()).toHaveLength(0);
  const reads = configReads();
  await confirm();
  expect(writes()).toEqual([{ method: 'POST', path: '/api/mcp/revisions/41/rollback', body: { expected_revision: 5 } }]);
  expect(configReads()).toBe(reads + 1);
  expect(screen.queryByTestId('mcp-history-row-41')).toBeNull();
  expect(screen.getByTestId('mcp-server-id')).toBeTruthy();
});

test('없는 비밀: 저장된 그대로인 참조는 다른 칸만 고쳐도 PUT 1건으로 그대로 보내고, 참조를 바꾸면 새 문구로 막는다', async () => {
  routes['PUT /api/mcp/servers/sample-stale'] = body => {
    const saved = savedServer('sample-stale', body, (body.expected_version ?? 0) + 1);
    config = { ...config, current_revision: config.current_revision + 1, servers: config.servers.map((item: any) => item.id === 'sample-stale' ? saved : item) };
    return { body: { current_revision: config.current_revision, server: saved } };
  };
  const screen = await openServer('sample-stale');
  expect(screen.getByTestId('mcp-server-unit-state-0')).toHaveTextContent(words.mcp.missingFromDb);
  expect(screen.queryByTestId('mcp-server-unit-error-0')).toBeNull();
  fireEvent.changeText(screen.getByTestId('mcp-server-url'), 'https://example.invalid/stale-link');
  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([{
    method: 'PUT', path: '/api/mcp/servers/sample-stale',
    body: {
      name: '견본 서버 넷', type: 'streamable_http',
      config: { url: 'https://example.invalid/stale-link', headers: { 'X-Stale': '{{secret:sample-gone}}' } },
      node_scope: ['alpha-node'], node_overrides: {}, icon: null, expected_version: 1,
    },
  }]);

  const reference = () => screen.getByTestId('mcp-server-unit-reference-0');
  fireEvent.changeText(reference(), 'sample-other-gone');
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(1);
  expect(screen.getByTestId('mcp-server-unit-error-0')).toHaveTextContent(
    fill(words['app-settings'].mcpSettings.storedSecretMissing, { name: 'sample-other-gone' }));
  expect(screen.queryByTestId('mcp-server-unit-state-0')).toBeNull();
});

test('대상 노드를 껐다 켜면 저장된 자리로 돌아와 초안이 남지 않고, 새 노드는 저장된 순서 끝에 붙는다', async () => {
  routes['PUT /api/mcp/servers/sample-two'] = body => {
    const saved = savedServer('sample-two', body, (body.expected_version ?? 0) + 1);
    config = { ...config, current_revision: config.current_revision + 1, servers: config.servers.map((item: any) => item.id === 'sample-two' ? saved : item) };
    return { body: { current_revision: config.current_revision, server: saved } };
  };
  const screen = await openServer('sample-two');
  await press(screen, 'mcp-server-node-alpha-node');
  await press(screen, 'mcp-server-node-alpha-node');
  expect(screen.queryByLabelText(words.settings.discard)).toBeNull();
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);

  await press(screen, 'mcp-server-node-gamma-node');
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(1);
  expect(writes()[0].body.node_scope).toEqual(['alpha-node', 'beta-node', 'gamma-node']);
  expect(writes()[0].body.node_overrides).toEqual({ 'beta-node': betaOverride });
});
