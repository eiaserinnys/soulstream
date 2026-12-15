import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';

jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
  MediaTypeOptions: { Images: 'Images' },
}));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true, default: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
jest.mock('../../theme/useDeviceType', () => ({
  TABLET_BREAKPOINT: 600, useDeviceType: () => 'phone', deviceTypeToBaseKey: () => 'phone',
}));

import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsScreen } from '../SettingsScreen';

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
  context_bundles: ['sample-bundle'], atom_contexts: [{ node_id: '00000000-0000-4000-8000-000000000001', depth: 2 }],
  effective_atom_contexts: [], default_preset: 'sample-alpha', aliases: [{ id: 'writer', default_preset: 'sample-beta' }, 'scribe'],
  allowed_tools: ['SampleRead'], disallowed_tools: null, always_load_tools: [], claude_permission_mode: 'plan',
  backend: 'claude', max_turns: 30, context_scope: 'focused',
  claude_auto_memory_enabled: true, requires_trusted_execution: false, allow_host_and_knowledge: false,
  node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: { backend: 'codex' } }],
  has_portrait: false, portrait: null, version: 7,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  ...overrides,
});
const savedBody = (overrides: Record<string, unknown> = {}) => ({
  name: '견본 작성자', atom_contexts: [{ node_id: '00000000-0000-4000-8000-000000000001', depth: 2 }],
  context_bundles: ['sample-bundle'], default_preset: 'sample-alpha', aliases: [{ id: 'writer', default_preset: 'sample-beta' }, 'scribe'],
  allowed_tools: ['SampleRead'], disallowed_tools: null, always_load_tools: [], claude_permission_mode: 'plan',
  backend: 'claude', max_turns: 30, context_scope: 'focused',
  claude_auto_memory_enabled: true, requires_trusted_execution: false, allow_host_and_knowledge: false,
  node_bindings: [{ node_id: 'alpha-node', workspace_dir: '/sample/alpha', overrides: {} }],
  expected_version: 7,
  ...overrides,
});
const preset = (id: string, backend: string) => ({
  id, label: `Sample ${id}`, backend, available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
});
const PROFILE_PATH = '/api/agent-profiles/sample-writer';
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUg==';

beforeEach(() => {
  jest.restoreAllMocks();
  requests.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/agent-profiles': () => ({ body: { profiles: [profile()] } }),
    [`GET ${PROFILE_PATH}`]: () => ({ body: profile() }),
    'GET /api/nodes': () => ({ body: { nodes: [
      { nodeId: 'alpha-node', status: 'connected' }, { nodeId: 'beta-node', status: 'connected' }, { nodeId: 'gone-node', status: 'disconnected' },
    ] } }),
    'GET /api/nodes/alpha-node/agents': () => ({ body: { agents: [] } }),
    'GET /api/nodes/beta-node/agents': () => ({ body: { agents: [] } }),
    'GET /api/nodes/alpha-node/model-presets': () => ({ body: { model_presets: [preset('sample-alpha', 'claude')] } }),
    'GET /api/nodes/beta-node/model-presets': () => ({ body: { model_presets: [preset('sample-alpha', 'claude'), preset('sample-beta', 'codex')] } }),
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
async function openAgent() {
  const screen = await openList();
  await press(screen, 'agent-row-sample-writer');
  return screen;
}
const writes = () => requests.filter(request => request.method !== 'GET');

test('관리자에게만 「에이전트」 항목이 보이고, 고르면 개요와 실행 탭이 있는 상세로 들어가며, 고친 채 뒤로 가면 확인이 뜬다', async () => {
  const hidden = render(<SettingsScreen showAdmin={false} />);
  await act(async () => {});
  expect(hidden.queryByTestId('settings-category-agents')).toBeNull();
  hidden.unmount();

  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  await press(screen, 'settings-category-agents');
  await press(screen, 'agent-row-sample-writer');
  expect(screen.getByTestId('settings-segment-agent-tab-overview')).toBeTruthy();
  expect(screen.getByTestId('settings-segment-agent-tab-execution')).toBeTruthy();
  expect(screen.getByLabelText('이름').props.value).toBe('견본 작성자');

  fireEvent.changeText(screen.getByLabelText('이름'), '고친 이름');
  await press(screen, 'settings-modal-back');
  expect(alert).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('이름').props.value).toBe('고친 이름');
});

test('백엔드만 바꿔 저장하면 나머지 칸이 읽은 값 그대로 실리고, 「미설정」으로 바꾼 칸은 null이다', async () => {
  let version = 7;
  routes[`GET ${PROFILE_PATH}`] = () => ({ body: profile({ allow_host_and_knowledge: true }) });
  routes[`PUT ${PROFILE_PATH}`] = body => ({ body: profile({ ...body, version: ++version }) });
  const screen = await openAgent();
  await press(screen, 'settings-segment-agent-tab-execution');
  await pressLabel(screen, '백엔드: claude');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'codex' })); });
  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([{ method: 'PUT', path: PROFILE_PATH, body: savedBody({ backend: 'codex', allow_host_and_knowledge: true }) }]);

  await press(screen, 'settings-segment-agent-context-scope-unset');
  await press(screen, 'settings-scope-save');
  expect(writes()[1].body).toEqual(savedBody({ backend: 'codex', context_scope: null, allow_host_and_knowledge: true, expected_version: 8 }));
});

test('새로 만들기에서 ID나 이름이 비면 요청 없이 문구가 보이고, 채우면 expected_version null로 PUT 한다', async () => {
  routes['PUT /api/agent-profiles/sample-new'] = body => ({ body: profile({ ...body, agent_id: 'sample-new', version: 1 }) });
  const screen = await openList();
  await press(screen, 'agent-create');
  fireEvent.changeText(screen.getByLabelText('이름'), '새 견본');
  await press(screen, 'settings-scope-save');
  expect(writes()).toEqual([]);
  expect(screen.getByText('에이전트 ID와 이름을 입력하세요.')).toBeTruthy();

  fireEvent.changeText(screen.getByLabelText('에이전트 ID'), '  sample-new ');
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(1);
  expect(writes()[0]).toMatchObject({ method: 'PUT', path: '/api/agent-profiles/sample-new', body: { name: '새 견본', expected_version: null } });
});

test('PUT이 409면 입력이 남고 충돌 문구와 다시 불러오기가 보이며, 다시 불러오기 전에는 저장이 막힌다', async () => {
  routes[`PUT ${PROFILE_PATH}`] = () => ({ status: 409, body: { code: 'agent_profile_version_conflict' } });
  const screen = await openAgent();
  fireEvent.changeText(screen.getByLabelText('이름'), '고친 이름');
  await press(screen, 'settings-scope-save');

  expect(screen.getByText('다른 사용자가 먼저 수정했습니다. 최신 프로필을 다시 불러온 뒤 변경을 다시 적용하세요.')).toBeTruthy();
  expect(screen.getByLabelText('이름').props.value).toBe('고친 이름');
  await press(screen, 'settings-scope-save');
  expect(writes()).toHaveLength(1);

  routes[`GET ${PROFILE_PATH}`] = () => ({ body: profile({ name: '남이 고친 이름', version: 9 }) });
  await pressLabel(screen, '최신 버전 다시 불러오기');
  expect(screen.getByLabelText('이름').props.value).toBe('남이 고친 이름');
  expect(screen.queryByTestId('agent-result-reload')).toBeNull();
});

test('프로필 저장 뒤 초상 저장이 실패하면 오류 문구가 보이고 남은 변경은 초상 하나다', async () => {
  jest.mocked(ImagePicker.requestMediaLibraryPermissionsAsync).mockResolvedValue({ granted: true } as never);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///sample.png', base64: PNG_BASE64 }] } as never);
  routes[`PUT ${PROFILE_PATH}`] = body => ({ body: profile({ ...body, version: 8 }) });
  routes['PUT /api/agent-portraits/sample-writer'] = () => ({ status: 422, body: { detail: '견본 초상 저장 거절' } });
  const screen = await openAgent();
  fireEvent.changeText(screen.getByLabelText('이름'), '고친 이름');
  await press(screen, 'agent-portrait-choose');
  await press(screen, 'settings-scope-save');

  expect(writes().map(request => `${request.method} ${request.path}`)).toEqual([`PUT ${PROFILE_PATH}`, 'PUT /api/agent-portraits/sample-writer']);
  expect(writes()[1].body).toEqual({ data_base64: PNG_BASE64, mime: 'image/png' });
  expect(screen.getByText('견본 초상 저장 거절')).toBeTruthy();
  expect(screen.getByLabelText('이름').props.value).toBe('고친 이름');
  expect(screen.getByTestId('agent-portrait-preview')).toBeTruthy();

  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => buttons?.at(-1)?.onPress?.());
  await pressLabel(screen, '변경 버리기');
  expect(screen.queryByTestId('agent-portrait-preview')).toBeNull();
  expect(screen.getByLabelText('이름').props.value).toBe('고친 이름');
  expect(screen.queryByLabelText('변경 버리기')).toBeNull();
});

test('모델 고르기 목록은 연결된 두 노드 프리셋의 합집합이고, 한 노드 읽기가 실패하면 그 노드 이름과 다시 시도가 보인다', async () => {
  const screen = await openAgent();
  await press(screen, 'settings-segment-agent-tab-execution');
  await press(screen, 'agent-model-default');
  expect(screen.getByTestId('agent-model-option-sample-alpha')).toBeTruthy();
  expect(screen.getByTestId('agent-model-option-sample-beta')).toBeTruthy();
  expect(requests.some(request => request.path === '/api/nodes/gone-node/model-presets')).toBe(false);
  screen.unmount();

  const answer = routes['GET /api/nodes/beta-node/model-presets'];
  routes['GET /api/nodes/beta-node/model-presets'] = () => ({ status: 503, body: { detail: 'down' } });
  const failed = await openAgent();
  await press(failed, 'settings-segment-agent-tab-execution');
  await press(failed, 'agent-model-default');
  expect(failed.getByText('beta-node 목록을 읽지 못했습니다.')).toBeTruthy();
  expect(failed.getByTestId('agent-model-option-sample-alpha')).toBeTruthy();
  expect(failed.queryByTestId('agent-model-option-sample-beta')).toBeNull();

  routes['GET /api/nodes/beta-node/model-presets'] = answer;
  await press(failed, 'agent-model-retry');
  expect(failed.getByTestId('agent-model-option-sample-beta')).toBeTruthy();
  expect(failed.queryByText('beta-node 목록을 읽지 못했습니다.')).toBeNull();
});
