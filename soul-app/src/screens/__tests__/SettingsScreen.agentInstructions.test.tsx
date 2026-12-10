import { act, fireEvent, render, within } from '@testing-library/react-native';

import { appDictionaries } from '../../../../packages/i18n/src/app';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(undefined) }));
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

const NODE_A = '00000000-0000-4000-8000-0000000000a1';
const NODE_A2 = '00000000-0000-4000-8000-0000000000a2';
const NODE_B = '00000000-0000-4000-8000-0000000000b1';
const NODE_P = '00000000-0000-4000-8000-0000000000c1';
const NODE_NEW = '00000000-0000-4000-8000-0000000000d1';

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
  node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: {} }],
  expected_version: 7,
  ...overrides,
});
const bundle = (bundle_id: string, description: string, atom_contexts: unknown[]) => ({ bundle_id, description, atom_contexts, version: 1 });
const bundles = [
  bundle('sample-a', '견본 번들 A 설명', [{ node_id: NODE_A, mode: 'full' }, { node_id: NODE_A2, mode: 'index', depth: 1 }]),
  bundle('sample-b', '견본 번들 B 설명', [{ node_id: NODE_B, mode: 'full', applies_when: { backend: ['codex'] } }]),
  bundle('sample-c', '견본 번들 C 설명', []),
  bundle('sample-x', '', []),
];
const PROFILE_PATH = '/api/agent-profiles/sample-writer';
const PREVIEW_PATH = '/api/nodes/alpha-node/agents/context-preview';

const previewReply = (body: any): Reply => {
  const specs: any[] = body.atom_contexts ?? [{ node_id: NODE_P, mode: 'full' }];
  const sources = specs.map((context, index) => ({
    node_id: context.node_id, mode: context.mode, title: `견본 문서 ${index + 1}`, parent_title: null,
    status: context.applies_when?.backend && !context.applies_when.backend.includes(body.session.backend) ? 'filtered' : 'ok',
    chars: 100, token_estimate: null,
  }));
  return { body: {
    manifest: { sources }, assembled: '조립된 원문 첫 줄\n둘째 줄',
    sections: specs.map((_, index) => ({ spec_index: index, title: `견본 문서 ${index + 1}`, markdown: `본문 ${index + 1}` })), atom_base_url: null,
  } };
};

beforeEach(() => {
  jest.restoreAllMocks();
  requests.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/agent-profiles': () => ({ body: { profiles: [profile()] } }),
    [`GET ${PROFILE_PATH}`]: () => ({ body: profile() }),
    'GET /api/context-bundles': () => ({ body: { bundles } }),
    'GET /api/nodes': () => ({ body: { nodes: [
      { nodeId: 'alpha-node', status: 'connected' }, { nodeId: 'beta-node', status: 'connected' }, { nodeId: 'gone-node', status: 'disconnected' },
    ] } }),
    'GET /api/nodes/alpha-node/agents': () => ({ body: { agents: [{ id: 'sample-file-agent', name: '견본 파일 에이전트', source: 'yaml' }] } }),
    'GET /api/nodes/beta-node/agents': () => ({ body: { agents: [] } }),
    'GET /api/nodes/alpha-node/model-presets': () => ({ body: { model_presets: [] } }),
    'GET /api/nodes/beta-node/model-presets': () => ({ body: { model_presets: [] } }),
    [`PUT ${PROFILE_PATH}`]: body => ({ body: profile({ ...body, version: 8 }) }),
    [`POST ${PREVIEW_PATH}`]: previewReply,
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
async function openAgent(agent = 'sample-writer') {
  const screen = render(<SettingsScreen category={'agents' as never} />);
  await act(async () => {});
  await press(screen, `agent-row-${agent}`);
  await press(screen, 'settings-segment-agent-tab-instructions');
  return screen;
}
const writes = () => requests.filter(request => request.method !== 'GET');
const previews = () => requests.filter(request => request.path.endsWith('/context-preview'));
const bundleOrder = (screen: Screen) => screen.getAllByTestId('settings-order-row')
  .map(row => ['sample-x', 'sample-a', 'sample-b', 'sample-c'].find(id => within(row).queryByText(id)));
const dot = (screen: Screen) => screen.queryByTestId('settings-segment-agent-tab-instructions-dot');

test('지침: 시트로 번들 둘을 더하고 둘째를 위로 옮긴 뒤 하나를 빼고 저장하면 PUT context_bundles가 그 순서이고, 바뀐 점이 찍혔다가 저장 뒤 사라진다', async () => {
  routes[`GET ${PROFILE_PATH}`] = () => ({ body: profile({ context_bundles: ['sample-x'] }) });
  const screen = await openAgent();
  expect(dot(screen)).toBeNull();
  expect(screen.getByText('sample-x')).toBeTruthy();

  const add = async (id: string) => {
    await press(screen, 'agent-bundle-add');
    expect(screen.queryByTestId('agent-bundle-pick-option-sample-x')).toBeNull();
    await press(screen, `agent-bundle-pick-option-${id}`);
  };
  await add('sample-a');
  await add('sample-b');
  expect(bundleOrder(screen)).toEqual(['sample-x', 'sample-a', 'sample-b']);
  expect(screen.getByText('견본 번들 A 설명')).toBeTruthy();
  expect(dot(screen)).toBeTruthy();

  await pressLabel(screen, 'sample-b 위로');
  await pressLabel(screen, 'sample-x 제거');
  expect(bundleOrder(screen)).toEqual(['sample-b', 'sample-a']);

  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([{ method: 'PUT', path: PROFILE_PATH, body: savedBody({ context_bundles: ['sample-b', 'sample-a'] }) }]);
  expect(dot(screen)).toBeNull();
});

test('지침: Atom 행을 더해 UUID, mode, depth, 조건을 넣고 저장하면 PUT atom_contexts가 웹과 같은 꼴이고 읽어 온 행의 화면에 없는 키는 되보낸다', async () => {
  const existing = { node_id: NODE_A, mode: 'full', depth: 2, titles_only: true, include_ids: true };
  routes[`GET ${PROFILE_PATH}`] = () => ({ body: profile({ atom_contexts: [existing] }) });
  const screen = await openAgent();
  expect((screen.getByTestId('agent-atom-0-node').props.value)).toBe(NODE_A);

  await press(screen, 'agent-atom-add');
  fireEvent.changeText(screen.getByTestId('agent-atom-1-node'), NODE_NEW);
  await pressLabel(screen, '컨텍스트 2 모드: full');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'index' })); });
  fireEvent.changeText(screen.getByTestId('agent-atom-1-depth'), '4');

  expect(screen.queryByTestId('agent-atom-1-condition-source')).toBeNull();
  await press(screen, 'agent-atom-1-conditions');
  fireEvent.changeText(screen.getByTestId('agent-atom-1-condition-source'), 'slack, soul-app ,');
  fireEvent.changeText(screen.getByTestId('agent-atom-1-condition-agent'), 'sample-writer');
  fireEvent.changeText(screen.getByTestId('agent-atom-1-condition-backend'), 'claude');
  fireEvent.changeText(screen.getByTestId('agent-atom-1-condition-backend'), '');
  expect(screen.getByText(`${words.agents.context.callerSource} slack, soul-app · ${words.agents.agent} sample-writer`)).toBeTruthy();
  expect(dot(screen)).toBeTruthy();

  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([{
    method: 'PUT', path: PROFILE_PATH,
    body: savedBody({ atom_contexts: [existing, { node_id: NODE_NEW, mode: 'index', depth: 4, applies_when: { source: ['slack', 'soul-app'], agent: ['sample-writer'] } }] }),
  }]);
  expect(dot(screen)).toBeNull();
});

test('조립 결과: 노드 줄을 펼치면 그 노드로만 context-preview POST가 한 번 나가고 본문이 번들 순서대로 편 항목 뒤에 프로필 항목이며, 소스 줄과 「전체」 원문이 보인다', async () => {
  routes[`GET ${PROFILE_PATH}`] = () => ({ body: profile({
    context_bundles: ['sample-a', 'sample-b'], atom_contexts: [{ node_id: NODE_P, mode: 'full' }],
    node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha' }, { node_id: 'beta-node', workspace_dir: '/sample/beta' }],
  }) });
  const screen = await openAgent();
  expect(previews()).toHaveLength(0);

  await press(screen, 'agent-assembly-node-alpha-node');
  expect(previews()).toHaveLength(1);
  expect(previews()[0].path).toBe(PREVIEW_PATH);
  expect(previews()[0].body).toEqual({
    atom_contexts: [
      { node_id: NODE_A, mode: 'full' }, { node_id: NODE_A2, mode: 'index', depth: 1 },
      { node_id: NODE_B, mode: 'full', applies_when: { backend: ['codex'] } }, { node_id: NODE_P, mode: 'full' },
    ],
    session: { source: 'browser', backend: 'claude', agent: 'sample-writer' },
  });
  expect(screen.getByText('들어감 3 · 빠짐 1')).toBeTruthy();
  expect(screen.getByText(words.agents.assembly.filteredDetail.replace('{{condition}}', `${words.agents.context.backend} codex`))).toBeTruthy();
  expect(screen.queryByText('들어감')).toBeNull();
  expect(screen.getAllByText(words.agents.assembly.excluded)).toHaveLength(1);
  expect(screen.queryByTestId('agent-assembly-assembled-alpha-node')).toBeNull();

  await pressLabel(screen, '조립 호출 소스: browser');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'slack' })); });
  await pressLabel(screen, '조립 백엔드: claude');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'codex' })); });
  await pressLabel(screen, `조립 카드 역할: ${words.agents.assembly.noCard}`);
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: words.agents.assembly.member })); });
  expect(previews().every(request => request.path === PREVIEW_PATH)).toBe(true);
  expect(previews().at(-1)!.body.session).toEqual({ source: 'slack', backend: 'codex', card_role: 'member', agent: 'sample-writer' });
  expect(screen.getByText('들어감 4 · 빠짐 0')).toBeTruthy();

  await press(screen, 'agent-assembly-all-alpha-node');
  expect(screen.getByTestId('agent-assembly-assembled-alpha-node').props.children).toBe('조립된 원문 첫 줄\n둘째 줄');
});

test('조립 결과: 초안을 바꿔도 요청은 다시 나가지 않고 「다시 조립」을 누르면 바뀐 본문으로 나가며, 끊긴 노드 줄은 펼쳐지지 않고 미리보기가 실패하면 그 줄에 오류와 다시 시도가 보인다', async () => {
  routes[`GET ${PROFILE_PATH}`] = () => ({ body: profile({
    node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha' }, { node_id: 'gone-node', workspace_dir: '/sample/gone' }],
  }) });
  const screen = await openAgent();

  await press(screen, 'agent-assembly-node-gone-node');
  expect(previews()).toHaveLength(0);
  expect(screen.getByText(words.agents.node.disconnected)).toBeTruthy();
  expect(screen.queryByTestId('agent-assembly-rebuild-gone-node')).toBeNull();

  routes[`POST ${PREVIEW_PATH}`] = () => ({ status: 500, body: {} });
  await press(screen, 'agent-assembly-node-alpha-node');
  expect(screen.getByText(words.agents.assembly.error)).toBeTruthy();
  routes[`POST ${PREVIEW_PATH}`] = previewReply;
  await press(screen, 'agent-assembly-retry-alpha-node');
  expect(previews()).toHaveLength(2);
  expect(screen.queryByText(words.agents.assembly.error)).toBeNull();

  await press(screen, 'agent-atom-add');
  fireEvent.changeText(screen.getByTestId('agent-atom-0-node'), NODE_NEW);
  expect(previews()).toHaveLength(2);
  await press(screen, 'agent-assembly-rebuild-alpha-node');
  expect(previews()).toHaveLength(3);
  expect(previews()[2].body.atom_contexts).toEqual([{ node_id: NODE_NEW, mode: 'full' }]);
});

test('노드 설정 에이전트는 지침 탭에 조립 결과만 보이고 미리보기 본문이 agent_id와 session이다', async () => {
  const screen = await openAgent('sample-file-agent');
  expect(screen.queryByTestId('agent-bundle-add')).toBeNull();
  expect(screen.queryByTestId('agent-atom-add')).toBeNull();
  expect(requests.some(request => request.path === '/api/context-bundles')).toBe(false);

  await press(screen, 'agent-assembly-node-alpha-node');
  expect(previews()).toHaveLength(1);
  expect(previews()[0].body).toEqual({ agent_id: 'sample-file-agent', session: { source: 'browser', backend: 'claude', agent: 'sample-file-agent' } });
});
