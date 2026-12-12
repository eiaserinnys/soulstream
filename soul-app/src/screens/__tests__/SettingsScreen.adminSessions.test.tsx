import { ActionSheetIOS, Text } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsScreen } from '../SettingsScreen';

type Reply = { status?: number; body: unknown };
type Sent = { method: string; path: string; body: any };

const preset = (id: string, label: string, supported_efforts: string[] = ['low', 'high']) => ({
  id, label, backend: 'claude', supported_efforts, available: true,
  reason: null, reason_label: null, resets_at: null, usage_warning: false,
});
const presets = [preset('model-one', '모델 하나'), preset('model-two', '모델 둘'), preset('model-three', '모델 셋')];
const policy = {
  enabled: false, candidates: [], usageMaxAgeMs: 300000, sessionFolderId: null, systemFolderParentId: null,
};
const orchestration = (version: number) => ({ settings: { key: 'card_orchestration', policy, version, updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'admin' } });

let isAdmin = true;
let replies: Record<string, Reply>;
let sent: Sent[];

beforeEach(() => {
  isAdmin = true;
  sent = [];
  replies = {
    'GET /api/admin/settings/persistent-defaults': { body: { value: { model_preset: 'model-one', reasoning_effort: null, fallback_models: [] }, version: 7, source: 'settings' } },
    'GET /api/admin/settings/summaries': { body: { value: { turn: { enabled: false, model_presets: [] }, session: { enabled: false, model_presets: [] } }, version: 3, source: 'settings', updated_at: null, updated_by: null, selectable_preset_ids: ['model-one', 'model-two'] } },
    'GET /api/settings/card-dispatch': { body: { settings: { version: 2, nodeConcurrency: { default: 2 } } } },
    'GET /api/settings/card-orchestration': { body: orchestration(5) },
    'GET /api/persistent-sessions': { body: { sessions: [], total: 0, create_defaults: { node_id: 'node-a' } } },
    'GET /api/nodes/node-a/model-presets': { body: { model_presets: presets } },
    'GET /api/nodes': { body: { nodes: [{ nodeId: 'node-a' }] } },
    'GET /api/config': { body: { mode: 'single', nodeId: 'node-a' } },
  };
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({ method, path, body: JSON.parse(String(init?.body)) });
    const reply = path === '/api/auth/status'
      ? { body: { authenticated: true, user: { isAdmin } } }
      : replies[`${method} ${path}`] ?? { status: 404, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

afterEach(() => { jest.restoreAllMocks(); });

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

async function open(category?: string) {
  const screen = render(<SettingsScreen />);
  await settle();
  if (category) {
    fireEvent.press(screen.getByTestId(`settings-category-${category}`));
    await settle();
  }
  return screen;
}

type Screen = Awaited<ReturnType<typeof open>>;

/** The model field opens the native action sheet; choose the row that starts with the given name. */
function chooseModel(screen: Screen, field: string, name: string) {
  const sheet = jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementationOnce((options, done) => {
    done(options.options.findIndex(option => option.startsWith(name)));
  });
  fireEvent.press(screen.getByLabelText(new RegExp(`^${field}: `)));
  expect(sheet).toHaveBeenCalled();
}

const disabled = (screen: Screen, label: string) => Boolean(screen.getByRole('button', { name: label }).props.accessibilityState?.disabled);
const save = async (screen: Screen) => {
  fireEvent.press(screen.getByTestId('settings-scope-save'));
  await settle();
};

test('세션과 작업 묶음은 관리자에게만 세 항목을 순서대로 보인다', async () => {
  const words = ['영구 에이전트 세션', '영구 세션 기본 모델', '요약', '카드 실행', '반복 작업'];
  const shown = (screen: Screen) => screen.getByTestId('settings-category-sidebar').findAllByType(Text)
    .map(node => node.props.children).filter(value => words.includes(value));

  const admin = await open();
  expect(shown(admin)).toEqual(words);
  admin.unmount();

  isAdmin = false;
  const member = await open();
  expect(shown(member)).toEqual(['영구 에이전트 세션', '반복 작업']);
});

test('영구 세션 기본 모델은 바꾼 순서와 읽어 온 버전을 저장하고 끝에서는 이동과 더하기가 비활성이다', async () => {
  replies['PUT /api/admin/settings/persistent-defaults'] = { body: { value: { model_preset: 'model-two', reasoning_effort: null, fallback_models: [{ model_preset: 'model-one', reasoning_effort: null }] }, version: 8, source: 'settings' } };
  const screen = await open('persistent-defaults');

  fireEvent.press(screen.getByRole('button', { name: '대체 추가' }));
  chooseModel(screen, '대체 1 모델', '모델 둘');
  expect(disabled(screen, '기본 위로')).toBe(true);
  expect(disabled(screen, '기본 제거')).toBe(true);
  expect(disabled(screen, '대체 1 아래로')).toBe(true);
  fireEvent.press(screen.getByRole('button', { name: '대체 1 위로' }));
  await save(screen);

  expect(sent).toEqual([{ method: 'PUT', path: '/api/admin/settings/persistent-defaults', body: {
    value: { model_preset: 'model-two', reasoning_effort: null, fallback_models: [{ model_preset: 'model-one', reasoning_effort: null }] },
    expectedVersion: 7,
  } }]);
  expect(screen.getByText('저장했습니다.')).toBeTruthy();

  fireEvent.press(screen.getByRole('button', { name: '대체 추가' }));
  fireEvent.press(screen.getByRole('button', { name: '대체 추가' }));
  expect(disabled(screen, '대체 추가')).toBe(true);
});

test('요약은 빈 모델로 켠 저장을 막고 서버가 거절한 까닭을 보이며 모델은 다섯까지다', async () => {
  const screen = await open('summaries');

  fireEvent(screen.getByRole('switch', { name: '턴 요약 사용' }), 'valueChange', true);
  await save(screen);
  expect(sent).toEqual([]);
  expect(screen.getByText('턴 요약: 켜려면 모델을 하나 이상 골라 주세요.')).toBeTruthy();

  replies['PUT /api/admin/settings/summaries'] = { status: 400, body: { detail: { error: { code: 'SUMMARY_SETTINGS_INVALID', message: 'server message', issues: [
    { code: 'model_unsupported', params: { section: 'turn', model: 'model-one' } },
    { code: 'model_limit', params: { section: 'session', limit: 5 } },
  ] } } } };
  fireEvent.press(screen.getByRole('button', { name: '턴 요약 모델 추가' }));
  chooseModel(screen, '턴 요약 1번째 모델', '모델 하나');
  await save(screen);
  expect(screen.getByText('턴 요약에 model-one 모델을 쓸 수 없습니다.')).toBeTruthy();
  expect(screen.getByText('세션 요약 모델은 5개까지 고를 수 있습니다.')).toBeTruthy();
  expect(screen.getByLabelText('턴 요약 1번째 모델: 모델 하나')).toBeTruthy();

  for (let count = 1; count < 5; count += 1) fireEvent.press(screen.getByRole('button', { name: '턴 요약 모델 추가' }));
  expect(disabled(screen, '턴 요약 모델 추가')).toBe(true);
  expect(disabled(screen, '세션 요약 모델 추가')).toBe(false);
});

test('카드 실행에서 디스패치만 바꾸면 card-dispatch PUT 하나만 나간다', async () => {
  replies['PUT /api/settings/card-dispatch'] = { body: { settings: { version: 3, nodeConcurrency: { default: 4 }, reviewMeetsDependency: false, startReleasedDependents: false } } };
  const screen = await open('card-dispatch');

  fireEvent.changeText(screen.getByLabelText('기본값 동시 실행 상한'), '4');
  await save(screen);

  expect(sent).toEqual([{ method: 'PUT', path: '/api/settings/card-dispatch', body: {
    expectedVersion: 2, nodeConcurrency: { default: 4 }, reviewMeetsDependency: false, startReleasedDependents: false,
  } }]);
});

test('자동 배정만 충돌하면 디스패치 저장은 남고 다시 불러오기 전에는 자동 배정을 저장하지 않는다', async () => {
  replies['PUT /api/settings/card-dispatch'] = { body: { settings: { version: 3, nodeConcurrency: { default: 4 }, reviewMeetsDependency: false, startReleasedDependents: false } } };
  replies['PUT /api/settings/card-orchestration'] = { status: 409, body: { detail: { error: { code: 'CARD_ORCHESTRATION_VERSION_CONFLICT', message: 'conflict' } } } };
  const screen = await open('card-dispatch');
  const saveDisabled = () => Boolean(screen.getByTestId('settings-scope-save').props.accessibilityState?.disabled);

  fireEvent.changeText(screen.getByLabelText('기본값 동시 실행 상한'), '4');
  fireEvent(screen.getByRole('switch', { name: '자동 배정 켜기' }), 'valueChange', true);
  await save(screen);

  expect(sent.map(request => request.path)).toEqual(['/api/settings/card-dispatch', '/api/settings/card-orchestration']);
  expect(sent[1]!.body).toEqual({ expectedVersion: 5, policy: { ...policy, enabled: true } });
  expect(screen.getByText('다른 곳에서 먼저 바뀌었습니다. 다시 불러와 주세요.')).toBeTruthy();
  expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeTruthy();
  expect(screen.getByLabelText('기본값 동시 실행 상한').props.value).toBe('4');
  expect(screen.getByRole('switch', { name: '자동 배정 켜기' }).props.value).toBe(true);
  expect(saveDisabled()).toBe(true);

  replies['GET /api/settings/card-orchestration'] = { body: orchestration(6) };
  replies['PUT /api/settings/card-orchestration'] = { body: { settings: { ...orchestration(7).settings, policy: { ...policy, enabled: true } } } };
  fireEvent.press(screen.getByRole('button', { name: '다시 불러오기' }));
  await settle();
  expect(screen.queryByText('다른 곳에서 먼저 바뀌었습니다. 다시 불러와 주세요.')).toBeNull();
  sent = [];
  fireEvent(screen.getByRole('switch', { name: '자동 배정 켜기' }), 'valueChange', true);
  await save(screen);
  expect(sent).toEqual([{ method: 'PUT', path: '/api/settings/card-orchestration', body: { expectedVersion: 6, policy: { ...policy, enabled: true } } }]);
});
