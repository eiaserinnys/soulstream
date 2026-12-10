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
type Reply = { status?: number; body: unknown };
type Route = (body: any) => Reply;
const routes: Record<string, Route> = {};
const requests: Array<{ method: string; path: string; body: any }> = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

const BETA_OVERRIDES = { context_scope: 'minimal' };
const profile = (extra: Record<string, unknown> = {}) => ({
  agent_id: 'sample-writer', name: '견본 작성자',
  context_bundles: [], atom_contexts: [], effective_atom_contexts: [], default_preset: null, aliases: [],
  allowed_tools: ['SampleRead'], disallowed_tools: null, always_load_tools: null, claude_permission_mode: null,
  backend: 'claude', max_turns: null, context_scope: null, dedicated_purpose: null,
  claude_auto_memory_enabled: null, requires_trusted_execution: null,
  node_bindings: [
    { node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: {} },
    { node_id: 'beta-node', workspace_dir: '/sample/beta', overrides: BETA_OVERRIDES },
  ],
  has_portrait: false, portrait: null, version: 7,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  ...extra,
});
const preset = (id: string, backend: string) => ({
  id, label: `Sample ${id}`, backend, available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
});
const PROFILE_PATH = '/api/agent-profiles/sample-writer';

function serve(value: ReturnType<typeof profile>) {
  routes['GET /api/agent-profiles'] = () => ({ body: { profiles: [value] } });
  routes[`GET ${PROFILE_PATH}`] = () => ({ body: value });
}

beforeEach(() => {
  jest.restoreAllMocks();
  requests.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/nodes': () => ({ body: { nodes: [
      { nodeId: 'alpha-node', status: 'connected' }, { nodeId: 'beta-node', status: 'connected' },
      { nodeId: 'gamma-node', status: 'connected' }, { nodeId: 'gone-node', status: 'disconnected' },
    ] } }),
    'GET /api/nodes/alpha-node/model-presets': () => ({ body: { model_presets: [preset('sample-alpha', 'claude')] } }),
    'GET /api/nodes/beta-node/model-presets': () => ({ body: { model_presets: [preset('sample-beta', 'codex')] } }),
    'GET /api/nodes/gamma-node/model-presets': () => ({ body: { model_presets: [] } }),
    [`PUT ${PROFILE_PATH}`]: body => ({ body: profile({ ...body, version: body.expected_version + 1 }) }),
  } satisfies Record<string, Route>);
  serve(profile());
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
async function openAgent(tab: string) {
  const screen = render(<SettingsScreen category={'agents' as never} />);
  await act(async () => {});
  await press(screen, 'agent-row-sample-writer');
  await press(screen, `settings-segment-agent-tab-${tab}`);
  return screen;
}
const puts = () => requests.filter(request => request.method === 'PUT').map(request => request.body.node_bindings);
const pill = (screen: Screen, field: string) => within(screen.getByTestId(`agent-scope-${field}`));
const same = words.agents.scope.same;
const follow = words.agents.scope.followDefault;

test('최대 턴 알약을 누르면 배치 노드마다 줄이 보이고, 한 노드에 넣은 값이 그 노드 overrides 로 저장되며 다른 바인딩은 읽은 값을 그대로 싣는다', async () => {
  const screen = await openAgent('execution');
  expect(pill(screen, 'max_turns').getByText(same)).toBeTruthy();
  expect(screen.queryByTestId('agent-scope-row-max_turns-alpha-node')).toBeNull();

  await press(screen, 'agent-scope-max_turns');
  expect(screen.getByTestId('agent-scope-row-max_turns-alpha-node')).toBeTruthy();
  expect(screen.getByTestId('agent-scope-row-max_turns-beta-node')).toBeTruthy();
  expect(screen.queryByTestId('agent-scope-row-max_turns-gamma-node')).toBeNull();

  fireEvent.changeText(screen.getByLabelText('alpha-node 최대 턴'), '12');
  expect(pill(screen, 'max_turns').getByText('노드별 다름 1')).toBeTruthy();
  expect(screen.getByTestId('settings-segment-agent-tab-execution-dot')).toBeTruthy();

  await press(screen, 'settings-scope-save');
  expect(puts()).toEqual([[
    { node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: { max_turns: 12 } },
    { node_id: 'beta-node', workspace_dir: '/sample/beta', overrides: BETA_OVERRIDES },
  ]]);
});

test('「기본값 따름」을 고르면 그 키만 빠지고 같은 바인딩의 다른 덮어쓰기는 남으며, 남은 것이 없으면 overrides 는 빈 객체다', async () => {
  serve(profile({ node_bindings: [
    { node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: { backend: 'codex', max_turns: 5 } },
    { node_id: 'beta-node', workspace_dir: '/sample/beta', overrides: { backend: 'codex' } },
  ] }));
  const screen = await openAgent('execution');
  await press(screen, 'agent-scope-backend');
  for (const node of ['alpha-node', 'beta-node']) {
    await pressLabel(screen, `${node} 백엔드: codex`);
    await act(async () => { fireEvent.press(screen.getByLabelText(follow)); });
  }
  expect(pill(screen, 'backend').getByText(same)).toBeTruthy();
  await press(screen, 'settings-scope-save');
  expect(puts()).toEqual([[
    { node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: { max_turns: 5 } },
    { node_id: 'beta-node', workspace_dir: '/sample/beta', overrides: {} },
  ]]);
});

test('모델 노드 줄의 시트에는 그 노드의 프리셋만 보이고, 끊긴 노드 줄의 시트에는 지금 값만 보인다', async () => {
  serve(profile({ node_bindings: [
    { node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: {} },
    { node_id: 'gone-node', workspace_dir: '/sample/gone', overrides: { default_preset: 'sample-gone' } },
  ] }));
  const screen = await openAgent('execution');
  await press(screen, 'agent-scope-default_preset');

  await press(screen, 'agent-scope-model-alpha-node');
  expect(screen.getByTestId('agent-model-option-sample-alpha')).toBeTruthy();
  expect(screen.queryByTestId('agent-model-option-sample-beta')).toBeNull();
  await press(screen, 'agent-model-close');

  await press(screen, 'agent-scope-model-gone-node');
  expect(screen.getByTestId('agent-model-option-sample-gone')).toBeTruthy();
  expect(screen.queryByTestId('agent-model-option-sample-alpha')).toBeNull();
  expect(screen.queryByTestId('agent-model-option-sample-beta')).toBeNull();
});

test('도구 목록을 「이 노드만 직접 정함」으로 바꾸면 위 값이 복사되어 저장되고, 「기본값 따름」으로 되돌리면 키가 빠진다', async () => {
  const screen = await openAgent('tools');
  await press(screen, 'agent-scope-allowed_tools');
  await press(screen, 'settings-segment-agent-scope-allowed_tools-alpha-node-custom');
  const list = within(screen.getByTestId('tool-list-allowed-alpha-node'));
  expect(list.getByLabelText('SampleRead 빼기')).toBeTruthy();

  fireEvent.changeText(screen.getByLabelText('alpha-node 허용 도구에 추가할 도구'), 'SampleWrite');
  await pressLabel(screen, 'alpha-node 허용 도구: 도구 추가');
  await press(screen, 'settings-scope-save');
  expect(puts()[0][0]).toEqual({ node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: { allowed_tools: ['SampleRead', 'SampleWrite'] } });

  await press(screen, 'settings-segment-agent-scope-allowed_tools-alpha-node-unset');
  await press(screen, 'settings-scope-save');
  expect(puts()[1][0]).toEqual({ node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: {} });
});

test('노드 탭은 덮어쓴 값을 보이고, 「배치」한 노드는 작업 폴더를 넣어야 저장되며, 값 행을 누르면 그 칸의 탭에 노드별 줄이 펼쳐진다', async () => {
  const screen = await openAgent('nodes');
  const beta = within(screen.getByTestId('agent-node-section-beta-node'));
  expect(within(screen.getByTestId('agent-node-value-beta-node-context_scope')).getByText('minimal')).toBeTruthy();
  expect(beta.getByText(words.agents.matrix.nodeOnly)).toBeTruthy();
  expect(within(screen.getByTestId('agent-node-section-gamma-node')).getByText(words.agents.matrix.unplaced)).toBeTruthy();

  await press(screen, 'agent-node-place-gamma-node');
  await press(screen, 'settings-scope-save');
  expect(puts()).toEqual([]);
  expect(screen.getByText(words.agents.profile.binding.workspaceRequired)).toBeTruthy();

  fireEvent.changeText(screen.getByLabelText('gamma-node 작업 폴더'), '/sample/gamma');
  await press(screen, 'settings-scope-save');
  expect(puts()).toEqual([[
    { node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: {} },
    { node_id: 'beta-node', workspace_dir: '/sample/beta', overrides: BETA_OVERRIDES },
    { node_id: 'gamma-node', workspace_dir: '/sample/gamma', overrides: {} },
  ]]);

  await press(screen, 'agent-node-value-beta-node-context_scope');
  expect(screen.getByTestId('agent-scope-row-context_scope-beta-node')).toBeTruthy();
});
