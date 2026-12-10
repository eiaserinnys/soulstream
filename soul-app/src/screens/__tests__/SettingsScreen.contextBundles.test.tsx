import { Alert, Text } from 'react-native';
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
type Reply = { status?: number; body?: unknown };
type Route = (body: any) => Reply;
const routes: Record<string, Route> = {};
const requests: Array<{ method: string; path: string; body: any }> = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => body === undefined ? '' : JSON.stringify(body),
});

const NODE_ATOM = '00000000-0000-4000-8000-0000000000a1';
const bundle = (bundle_id: string, description: string, version: number, atom_contexts: unknown[] = []) =>
  ({ bundle_id, description, atom_contexts, version, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' });
const existing = bundle('sample-a', '견본 번들 A 설명', 3, [{ node_id: NODE_ATOM, mode: 'full', titles_only: true, include_ids: true }]);
const bundles = [existing, bundle('sample-b', '', 1)];
const profile = {
  agent_id: 'sample-writer', name: '견본 작성자',
  context_bundles: [], atom_contexts: [], effective_atom_contexts: [], default_preset: null, aliases: [],
  allowed_tools: null, disallowed_tools: null, always_load_tools: [], claude_permission_mode: 'plan',
  backend: null, max_turns: null, context_scope: null, dedicated_purpose: null,
  claude_auto_memory_enabled: null, requires_trusted_execution: null,
  node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha' }],
  has_portrait: false, portrait: null, version: 7, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};
const source = (node_id: string, title: string, applies_when: Record<string, string[]> | null = null) =>
  ({ node_id, title, parent_title: '공통', applies_when, origin: { kind: 'profile' }, documents: [] });
const overview = (nodeId: string) => ({
  node_id: nodeId, collected_at: '2026-01-01T00:00:00Z',
  profiles: [
    { agent_id: 'sample-writer', display_name: '견본 작성자', status: 'ok', source: 'profile', sources: [source('n-rules', 'rules'), source('n-cond', '조건 지침', { card_role: ['member'] })] },
    { agent_id: 'sample-reviewer', display_name: '견본 검토자', status: 'ok', source: 'profile', sources: [source('n-rules', 'rules'), source('n-cond', '조건 지침', { card_role: ['member'] })] },
    { agent_id: 'sample-extra', display_name: nodeId === 'beta-node' ? '둘째 노드 프로필' : '견본 보조', status: 'ok', source: 'profile', sources: [source('n-own', '혼자 쓰는 지침')] },
  ],
});

beforeEach(() => {
  jest.restoreAllMocks();
  requests.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/context-bundles': () => ({ body: { bundles } }),
    'GET /api/agent-profiles': () => ({ body: { profiles: [profile] } }),
    'GET /api/agent-profiles/sample-writer': () => ({ body: profile }),
    'GET /api/nodes': () => ({ body: { nodes: [{ nodeId: 'alpha-node', status: 'connected' }, { nodeId: 'beta-node', status: 'connected' }] } }),
    'GET /api/nodes/alpha-node/agents': () => ({ body: { agents: [] } }),
    'GET /api/nodes/beta-node/agents': () => ({ body: { agents: [] } }),
    'GET /api/nodes/alpha-node/agents/context-overview': () => ({ body: overview('alpha-node') }),
    'GET /api/nodes/beta-node/agents/context-overview': () => ({ body: overview('beta-node') }),
    'GET /api/skill-guides': () => ({ body: { skills: [], catalogs: [] } }),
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
async function open(category?: string) {
  const screen = render(<SettingsScreen category={category as never}/>);
  await act(async () => {});
  return screen;
}
const writes = () => requests.filter(request => request.method !== 'GET');
const saveButton = (screen: Screen) => screen.getByTestId('settings-scope-save');
const value = (screen: Screen, testID: string) => screen.getByTestId(testID).props.value;

test('관리자에게만 목차의 에이전트 바로 뒤에 컨텍스트 번들이 보이고, 들어가면 번들 행의 ID와 설명과 버전이 보인다', async () => {
  const { agents, context_bundles, skills } = words.settings.tabs;
  const known = new Set<unknown>([agents.label, context_bundles.label, skills.label]);
  const toc = (screen: Screen) => screen.getByTestId('settings-category-sidebar').findAllByType(Text)
    .map(node => node.props.children).filter(label => known.has(label));
  const screen = await open();
  // 첫 「에이전트」는 묶음 이름이다.
  expect(toc(screen)).toEqual([agents.label, agents.label, context_bundles.label, skills.label]);
  await press(screen, 'settings-category-context-bundles');
  const first = screen.getByTestId('bundle-row-sample-a');
  expect(within(first).getByText('sample-a')).toBeTruthy();
  expect(within(first).getByText('견본 번들 A 설명 · v3')).toBeTruthy();
  expect(within(screen.getByTestId('bundle-row-sample-b')).getByText(`${words.agents.bundle.noDescription} · v1`)).toBeTruthy();
  expect(requests.filter(request => request.path === '/api/context-bundles')).toHaveLength(1);
  screen.unmount();

  routes['GET /api/auth/status'] = () => ({ body: { authenticated: true, user: { isAdmin: false } } });
  expect(toc(await open())).not.toContain(words.settings.tabs.context_bundles.label);
});

test('새 번들: ID, 설명, 조건이 있는 Atom 행을 넣어 저장하면 expected_version null의 PUT이 나가고 ID 칸이 잠긴다. 목록에 있는 ID는 저장이 막힌다', async () => {
  const saved = bundle('sample-new', '새 견본', 1, [{ node_id: NODE_ATOM, mode: 'full', applies_when: { source: ['slack', 'soul-app'] } }]);
  routes['PUT /api/context-bundles/sample-new'] = () => ({ body: saved });
  const screen = await open('context-bundles');
  await press(screen, 'bundle-new');

  fireEvent.changeText(screen.getByTestId('bundle-id'), 'sample-a');
  expect(screen.getByText(words['app-settings'].contextBundles.duplicateId)).toBeTruthy();
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(0);

  fireEvent.changeText(screen.getByTestId('bundle-id'), 'sample-new');
  expect(screen.queryByText(words['app-settings'].contextBundles.duplicateId)).toBeNull();
  fireEvent.changeText(screen.getByTestId('bundle-description'), '새 견본');
  await press(screen, 'bundle-atom-add');
  fireEvent.changeText(screen.getByTestId('bundle-atom-0-node'), NODE_ATOM);
  await press(screen, 'bundle-atom-0-conditions');
  fireEvent.changeText(screen.getByTestId('bundle-atom-0-condition-source'), 'slack, soul-app ,');
  fireEvent.changeText(screen.getByTestId('bundle-atom-0-condition-agent'), 'sample-writer');
  fireEvent.changeText(screen.getByTestId('bundle-atom-0-condition-agent'), '');
  await press(screen, 'settings-scope-save');

  expect(writes()).toEqual([{
    method: 'PUT', path: '/api/context-bundles/sample-new',
    body: { description: '새 견본', atom_contexts: [{ node_id: NODE_ATOM, mode: 'full', applies_when: { source: ['slack', 'soul-app'] } }], expected_version: null },
  }]);
  expect(screen.getByTestId('bundle-id').props.editable).toBe(false);
  expect(value(screen, 'bundle-id')).toBe('sample-new');
});

test('기존 번들: 읽은 version으로 저장하고 화면에 없는 Atom 키를 되보내며, 판 충돌이면 문구가 보이고 초안이 남는다', async () => {
  routes['PUT /api/context-bundles/sample-a'] = () => ({ status: 409, body: { detail: 'version conflict', code: 'context_bundle_version_conflict' } });
  const screen = await open('context-bundles');
  await press(screen, 'bundle-row-sample-a');
  expect(screen.getByTestId('bundle-id').props.editable).toBe(false);
  fireEvent.changeText(screen.getByTestId('bundle-description'), '고친 설명');
  await press(screen, 'settings-scope-save');

  expect(writes()).toEqual([{
    method: 'PUT', path: '/api/context-bundles/sample-a',
    body: { description: '고친 설명', atom_contexts: existing.atom_contexts, expected_version: 3 },
  }]);
  expect(screen.getByText(words.agents.bundle.conflict)).toBeTruthy();
  expect(value(screen, 'bundle-description')).toBe('고친 설명');
  expect(saveButton(screen).props.accessibilityState?.disabled).toBe(true);
});

test('지우기: 확인 뒤 expected_version을 실어 DELETE하고 204면 행이 빠진다. 쓰는 에이전트가 있으면 문구가 보이고 남는다', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const confirm = async () => {
    const buttons = alert.mock.calls.at(-1)![2]!;
    await act(async () => { buttons.find(button => button.style === 'destructive')!.onPress!(); });
  };
  routes['DELETE /api/context-bundles/sample-a'] = () => ({ status: 409, body: { detail: 'referenced', referenced_by: ['sample-writer', 'sample-reviewer'] } });
  const screen = await open('context-bundles');
  await press(screen, 'bundle-row-sample-a');
  await press(screen, 'bundle-delete');
  expect(writes()).toHaveLength(0);
  await confirm();
  expect(writes()).toEqual([{ method: 'DELETE', path: '/api/context-bundles/sample-a', body: { expected_version: 3 } }]);
  expect(screen.getByText(words.agents.bundle.referencedBy.replace('{{profiles}}', 'sample-writer, sample-reviewer'))).toBeTruthy();
  expect(value(screen, 'bundle-id')).toBe('sample-a');

  routes['DELETE /api/context-bundles/sample-a'] = () => ({ status: 204 });
  await press(screen, 'bundle-delete');
  await confirm();
  expect(screen.queryByTestId('bundle-row-sample-a')).toBeNull();
  expect(screen.getByTestId('bundle-row-sample-b')).toBeTruthy();
});

test('「번들 관리」는 컨텍스트 번들 목록으로 가고, 에이전트 초안이 바뀌었으면 버림 확인이 먼저 뜬다', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const openInstructions = async () => {
    const screen = await open('agents');
    await press(screen, 'agent-row-sample-writer');
    await press(screen, 'settings-segment-agent-tab-instructions');
    return screen;
  };
  const clean = await openInstructions();
  await press(clean, 'agent-bundle-manage');
  expect(alert).not.toHaveBeenCalled();
  expect(clean.getByTestId('bundle-row-sample-a')).toBeTruthy();
  clean.unmount();

  const dirty = await openInstructions();
  await press(dirty, 'agent-atom-add');
  await press(dirty, 'agent-bundle-manage');
  expect(alert).toHaveBeenCalledTimes(1);
  expect(dirty.queryByTestId('bundle-row-sample-a')).toBeNull();
  const buttons = alert.mock.calls[0][2]!;
  await act(async () => { buttons.find(button => button.style === 'destructive')!.onPress!(); });
  expect(dirty.getByTestId('bundle-row-sample-a')).toBeTruthy();
});

test('한눈에: 개요와 스킬 목록으로 프로필 열과 항상·조건부 칸이 보이고, 노드를 바꾸면 그 노드로 다시 읽는다', async () => {
  const screen = await open('context-bundles');
  expect(requests.some(request => request.path.endsWith('/context-overview'))).toBe(false);
  await press(screen, 'bundle-overview-open');
  expect(requests.filter(request => request.path.endsWith('/context-overview')).map(request => request.path)).toEqual(['/api/nodes/alpha-node/agents/context-overview']);
  for (const name of ['견본 작성자', '견본 검토자', '견본 보조']) expect(screen.getByText(name)).toBeTruthy();
  const cells = (row: string) => ['sample-writer', 'sample-reviewer', 'sample-extra'].map(profileId => {
    const cell = screen.getByTestId(`bundle-matrix-cell-${row}-${profileId}`);
    return within(cell).queryByText('●') ? '●' : within(cell).queryByText('○') ? '○' : '';
  });
  expect(cells('n-rules')).toEqual(['●', '●', '']);
  expect(cells('n-cond')).toEqual(['○', '○', '']);
  expect(cells('own-guides')).toEqual(['', '', '●']);
  expect(cells('own-skills')).toEqual(['', '', '']);

  await act(async () => { fireEvent.press(screen.getByLabelText(`${words.agents.assignment.executionNode}: alpha-node`)); });
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'beta-node' })); });
  expect(requests.filter(request => request.path.endsWith('/context-overview')).at(-1)!.path).toBe('/api/nodes/beta-node/agents/context-overview');
  expect(screen.getByText('둘째 노드 프로필')).toBeTruthy();
});
