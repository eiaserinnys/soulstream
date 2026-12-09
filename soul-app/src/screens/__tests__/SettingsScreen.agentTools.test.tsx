import { Alert } from 'react-native';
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
type Reply = { status?: number; body: unknown };
type Route = (body: any) => Reply;
const routes: Record<string, Route> = {};
const requests: Array<{ method: string; path: string; body: any }> = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

const profile = (overrides: Record<string, unknown> = {}) => ({
  agent_id: 'sample-writer', name: '견본 작성자',
  context_bundles: [], atom_contexts: [], effective_atom_contexts: [], default_preset: null, aliases: [],
  allowed_tools: null, disallowed_tools: null, always_load_tools: [], claude_permission_mode: 'plan',
  backend: null, max_turns: null, context_scope: null, dedicated_purpose: null,
  claude_auto_memory_enabled: null, requires_trusted_execution: null,
  node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha' }],
  has_portrait: false, portrait: null, version: 7,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  ...overrides,
});
const savedBody = (overrides: Record<string, unknown> = {}) => ({
  name: '견본 작성자', atom_contexts: [], context_bundles: [], default_preset: null, aliases: [],
  allowed_tools: null, disallowed_tools: null, always_load_tools: [], claude_permission_mode: 'plan',
  backend: null, max_turns: null, context_scope: null, dedicated_purpose: null,
  claude_auto_memory_enabled: null, requires_trusted_execution: null,
  node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha' }],
  expected_version: 7,
  ...overrides,
});
const mcpProfile = (id: string, name: string) => ({ id, name, description: null, mcp_servers: [], hosted_tools: [], node_scope: [], version: 1 });
const mcpConfig = (bindings: unknown[] = []) => ({
  current_revision: 5, servers: [], profiles: [mcpProfile('sample-a', '견본 프로필 A'), mcpProfile('sample-b', '견본 프로필 B')], secrets: [], bindings,
  managed_nodes: ['alpha-node', 'beta-node'].map(node_id => ({ node_id, connected: true, central_sync_supported: true, applied_revision: 5, ack: null })),
});
const binding = (agent_id: string, node_id: string, mcp_profile_id: string, version: number) => ({ agent_id, node_id, mcp_profile_id, version });
const previewBody = {
  applied_mode: 'central', applied_revision: 5, current_revision: 5, effective_backend: 'claude', default_preset: null, isolation_enabled: false,
  normal: { runnable: true, servers: [
    { server_id: 'sample-one', name: '견본 서버 하나', type: 'stdio', included: true },
    { server_id: 'sample-two', name: '견본 서버 둘', type: 'sse', included: false, excluded_reason: '견본 제외 까닭' },
  ] },
  restricted: { runnable: true, servers: [] },
};
const PROFILE_PATH = '/api/agent-profiles/sample-writer';
const MCP_PATH = '/api/mcp/agents/sample-writer';

beforeEach(() => {
  jest.restoreAllMocks();
  requests.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/agent-profiles': () => ({ body: { profiles: [profile()] } }),
    [`GET ${PROFILE_PATH}`]: () => ({ body: profile() }),
    'GET /api/nodes': () => ({ body: { nodes: [{ nodeId: 'alpha-node', status: 'connected' }, { nodeId: 'beta-node', status: 'connected' }] } }),
    'GET /api/nodes/alpha-node/agents': () => ({ body: { agents: [{ id: 'sample-file-agent', name: '견본 파일 에이전트', source: 'yaml' }] } }),
    'GET /api/nodes/beta-node/agents': () => ({ body: { agents: [] } }),
    'GET /api/nodes/alpha-node/model-presets': () => ({ body: { model_presets: [] } }),
    'GET /api/nodes/beta-node/model-presets': () => ({ body: { model_presets: [] } }),
    'GET /api/mcp/config': () => ({ body: mcpConfig() }),
    [`PUT ${PROFILE_PATH}`]: body => ({ body: profile({ ...body, version: 8 }) }),
  } satisfies Record<string, Route>);
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, body });
    return reply(routes[`${method} ${path}`]?.(body) ?? { body: {} });
  }) as never;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

type Screen = ReturnType<typeof render>;
async function press(screen: Screen, testID: string) {
  await act(async () => { fireEvent.press(screen.getByTestId(testID)); });
}
async function pressLabel(screen: Screen, label: string) {
  await act(async () => { fireEvent.press(screen.getByLabelText(label)); });
}
async function openList() {
  const screen = render(<SettingsScreen category={'agents' as never} />);
  await act(async () => {});
  return screen;
}
async function openAgent(tab?: string) {
  const screen = await openList();
  await press(screen, 'agent-row-sample-writer');
  if (tab) await press(screen, `settings-segment-agent-tab-${tab}`);
  return screen;
}
const writes = () => requests.filter(request => request.method !== 'GET');
const writeNames = () => writes().map(request => `${request.method} ${request.path}`);
const isDisabled = (screen: Screen, testID: string) => screen.getByTestId(testID).props.accessibilityState?.disabled === true;
const confirmAlert = () => jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => buttons?.at(-1)?.onPress?.());

test('도구와 권한: 권한 모드를 고르고 허용 도구를 정리해 저장하면 PUT 본문에 정리된 목록이 실리고 「미설정」으로 바꾼 목록은 null이다', async () => {
  const screen = await openAgent('tools');
  expect(screen.getByText(words.agents.profile.toolLimit.summary)).toBeTruthy();

  await pressLabel(screen, '권한 모드: plan');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'acceptEdits' })); });

  await press(screen, 'settings-segment-agent-tools-allowed-custom');
  const add = async (text: string) => {
    fireEvent.changeText(screen.getByLabelText('허용 도구에 추가할 도구'), text);
    await pressLabel(screen, '허용 도구: 도구 추가');
  };
  await add('  SampleRead  ');
  await add('SampleRead');
  await add('Bash(git status)');
  await add('mcp__sample__alpha');
  expect(screen.getAllByLabelText('SampleRead 빼기')).toHaveLength(1);

  fireEvent.changeText(screen.getByLabelText('허용 도구 3개 중 찾기'), 'mcp__');
  expect(screen.queryByLabelText('SampleRead 빼기')).toBeNull();
  expect(screen.getByLabelText('mcp__sample__alpha 빼기')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('허용 도구 3개 중 찾기'), '');

  await pressLabel(screen, 'SampleRead 빼기');
  await press(screen, 'settings-segment-agent-tools-always-load-unset');
  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([{
    method: 'PUT', path: PROFILE_PATH,
    body: savedBody({ allowed_tools: ['Bash(git status)', 'mcp__sample__alpha'], always_load_tools: null, claude_permission_mode: 'acceptEdits' }),
  }]);
});

test('MCP: 두 관리 노드를 같은 프로필로 바꾸면 MCP PUT이 한 번 두 노드로 나가고, 서로 다르면 두 번 나가며 둘째 expected_revision은 첫 응답의 current_revision이다', async () => {
  routes[`PUT ${MCP_PATH}`] = body => ({ body: { current_revision: 6, bindings: body.node_ids.map((node_id: string) => binding('sample-writer', node_id, body.mcp_profile_id, 1)) } });
  const choose = async (screen: Screen, node: string, id: string) => {
    await press(screen, `agent-mcp-profile-${node}`);
    await press(screen, `agent-mcp-profile-${node}-option-${id}`);
  };

  const same = await openAgent('mcp');
  await choose(same, 'alpha-node', 'sample-a');
  await choose(same, 'beta-node', 'sample-a');
  await press(same, 'settings-scope-save');
  expect(writeNames()).toEqual([`PUT ${PROFILE_PATH}`, `PUT ${MCP_PATH}`]);
  expect(writes()[1].body).toEqual({ node_ids: ['alpha-node', 'beta-node'], mcp_profile_id: 'sample-a', expected_revision: 5 });
  same.unmount();

  requests.length = 0;
  const different = await openAgent('mcp');
  await choose(different, 'alpha-node', 'sample-a');
  await choose(different, 'beta-node', 'sample-b');
  await press(different, 'settings-scope-save');
  expect(writes().slice(1).map(request => request.body)).toEqual([
    { node_ids: ['alpha-node'], mcp_profile_id: 'sample-a', expected_revision: 5 },
    { node_ids: ['beta-node'], mcp_profile_id: 'sample-b', expected_revision: 6 },
  ]);
});

test('MCP PUT이 409면 충돌 문구와 새로 읽기가 보이고 프로필 변경은 저장된 채 남은 변경은 MCP뿐이며, 새로 읽기 뒤 MCP 초안이 사라진다', async () => {
  routes[`PUT ${MCP_PATH}`] = () => ({ status: 409, body: { code: 'MCP_REVISION_CONFLICT', message: 'conflict' } });
  const screen = await openAgent('mcp');
  await press(screen, 'agent-mcp-profile-alpha-node');
  await press(screen, 'agent-mcp-profile-alpha-node-option-sample-a');
  await press(screen, 'settings-segment-agent-tab-overview');
  fireEvent.changeText(screen.getByLabelText('이름'), '고친 이름');
  await press(screen, 'settings-scope-save');

  expect(writeNames()).toEqual([`PUT ${PROFILE_PATH}`, `PUT ${MCP_PATH}`]);
  expect(screen.getByText(words.mcp.saveConflict)).toBeTruthy();
  expect(screen.getByLabelText(words.agents.mcpTab.reload)).toBeTruthy();
  expect(screen.queryByTestId('settings-segment-agent-tab-overview-dot')).toBeNull();
  expect(screen.getByTestId('settings-segment-agent-tab-mcp-dot')).toBeTruthy();

  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(2);

  await pressLabel(screen, words.agents.mcpTab.reload);
  expect(screen.queryByText(words.mcp.saveConflict)).toBeNull();
  expect(screen.queryByTestId('settings-segment-agent-tab-mcp-dot')).toBeNull();
});

test('MCP 줄을 펼치면 서버별 포함과 제외 까닭이 보이고, 미리보기 503이면 끊김 문구와 다시 시도가, 설정 읽기 403이면 관리자 전용 문구가 보인다', async () => {
  routes[`GET ${MCP_PATH}/preview`] = () => ({ status: 503, body: { message: 'down' } });
  const screen = await openAgent('mcp');
  expect(requests.some(request => request.path.endsWith('/preview'))).toBe(false);

  await press(screen, 'agent-mcp-node-alpha-node');
  expect(screen.getByText(words.agents.node.disconnected)).toBeTruthy();
  routes[`GET ${MCP_PATH}/preview`] = () => ({ body: previewBody });
  await pressLabel(screen, words.mcp.retry);
  expect(screen.getByText('견본 서버 하나')).toBeTruthy();
  expect(screen.getByText('견본 제외 까닭')).toBeTruthy();
  expect(requests.filter(request => request.path.endsWith('/preview')).every(request => request.path === `${MCP_PATH}/preview`)).toBe(true);
  screen.unmount();

  routes['GET /api/mcp/config'] = () => ({ status: 403, body: { message: 'forbidden' } });
  const denied = await openAgent('mcp');
  expect(denied.getByText(words.mcp.adminOnly)).toBeTruthy();
  expect(denied.queryByTestId('agent-mcp-node-alpha-node')).toBeNull();
});

test('노드: 바인딩을 더하고 작업 폴더를 비운 채 저장하면 요청 없이 노드 탭에 오류가 보이고, 채워 저장하면 PUT node_bindings에 그 줄이 overrides 키 없이 실린다', async () => {
  const screen = await openAgent('nodes');
  await press(screen, 'agent-binding-add');
  await press(screen, 'agent-binding-node-2');
  expect(screen.queryByTestId('agent-binding-node-2-option-alpha-node')).toBeTruthy();
  await press(screen, 'agent-binding-node-2-option-beta-node');
  await press(screen, 'settings-segment-agent-tab-overview');
  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([]);
  expect(screen.getByText(words.agents.profile.binding.workspaceRequired)).toBeTruthy();

  fireEvent.changeText(screen.getByLabelText('작업 폴더 2'), '/sample/beta');
  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([{
    method: 'PUT', path: PROFILE_PATH,
    body: savedBody({ node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha' }, { node_id: 'beta-node', workspace_dir: '/sample/beta' }] }),
  }]);
});

test('노드 설정 에이전트는 개요와 MCP 탭만 열리고, 새 초안은 MCP 탭이 막힌다', async () => {
  const screen = await openList();
  await press(screen, 'agent-row-sample-file-agent');
  const locked = ['execution', 'tools', 'nodes'].map(name => isDisabled(screen, `settings-segment-agent-tab-${name}`));
  expect(locked).toEqual([true, true, true]);
  expect(isDisabled(screen, 'settings-segment-agent-tab-overview')).toBe(false);
  expect(isDisabled(screen, 'settings-segment-agent-tab-mcp')).toBe(false);
  await press(screen, 'settings-segment-agent-tab-tools');
  expect(screen.getByTestId('agent-portrait-choose')).toBeTruthy();
  await press(screen, 'settings-segment-agent-tab-mcp');
  expect(screen.getByTestId('agent-mcp-node-alpha-node')).toBeTruthy();
  screen.unmount();

  const created = await openList();
  await press(created, 'agent-create');
  expect(isDisabled(created, 'settings-segment-agent-tab-mcp')).toBe(true);
  expect(['overview', 'execution', 'tools', 'nodes'].map(name => isDisabled(created, `settings-segment-agent-tab-${name}`))).toEqual([false, false, false, false]);
});

test('「전용으로 분리」는 확인 뒤 fork true PUT이 바로 나가고, 저장하지 않은 변경이 있으면 막힌다', async () => {
  const bindings = [binding('sample-writer', 'alpha-node', 'sample-a', 3), binding('other-agent', 'beta-node', 'sample-a', 2)];
  routes['GET /api/mcp/config'] = () => ({ body: mcpConfig(bindings) });
  routes[`PUT ${MCP_PATH}`] = () => ({ body: { current_revision: 6, bindings: [binding('sample-writer', 'alpha-node', 'sample-a-copy', 1)] } });
  const alert = confirmAlert();
  const screen = await openAgent('mcp');
  expect(screen.getByText(/other-agent \(beta-node\)/)).toBeTruthy();

  await press(screen, 'agent-mcp-profile-beta-node');
  await press(screen, 'agent-mcp-profile-beta-node-option-sample-b');
  await press(screen, 'agent-mcp-fork-alpha-node');
  expect(alert).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);

  await pressLabel(screen, words.settings.discard);
  alert.mockClear();
  await press(screen, 'agent-mcp-fork-alpha-node');
  expect(alert).toHaveBeenCalledTimes(1);
  expect(writes()).toEqual([{
    method: 'PUT', path: MCP_PATH,
    body: { node_ids: ['alpha-node'], mcp_profile_id: 'sample-a', expected_version: 3, expected_revision: 5, fork: true },
  }]);
  expect(requests.filter(request => request.path === '/api/mcp/config').length).toBeGreaterThanOrEqual(2);
});
