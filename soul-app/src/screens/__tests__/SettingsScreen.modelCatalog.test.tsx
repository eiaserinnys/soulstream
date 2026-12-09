import { act, fireEvent, render, within } from '@testing-library/react-native';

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
const routes: Record<string, () => Reply> = {};
const requests: Array<{ method: string; path: string }> = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

const CATALOG = '/api/admin/settings/model-catalog';
const rates = { input: 1.5, cache_read: 0.15, cache_write_5m: 1.875, cache_write_1h: 3, output: 7.5 };
const document = {
  schema_version: 1,
  groups: ['Sample group'],
  presets: [
    { id: 'sample-a', label: 'Sample A preset', backend: 'claude', model: 'sample-model-a', group: 'Sample group', provider: 'sample-provider' },
    { id: 'sample-b', label: '', backend: 'codex', model: 'sample-model-b' },
  ],
  models: [
    { model: 'sample-model-a', display_name: 'Sample Model A', provider: 'sample-provider', rates },
    { model: 'sample-model-b', provider: 'sample-provider', rates: null },
  ],
  price_snapshot: { currency: 'USD', unit: 'per_million_tokens', as_of: '2026-01-01' },
  persistent_defaults: { model_preset: 'sample-a' },
  task_defaults: { turn_summary: { model_preset: 'sample-b' }, turn_story: { model_preset: '' } },
};
const found = (id: string, backend: string, model: string, label: string) => ({ id, backend, model, label, nodes: ['alpha-node'] });
const discovered = [
  found('sample-a', 'other', 'other-model', 'Same id model'),
  found('other-id', 'codex', 'sample-model-b', 'Same backend model'),
  found('sample-new', 'claude', 'sample-model-new', 'Sample New Model'),
];

beforeEach(() => {
  requests.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    [`GET ${CATALOG}`]: () => ({ body: { value: document, version: 3 } }),
    [`GET ${CATALOG}/discovered`]: () => ({ body: { models: discovered } }),
  });
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    requests.push({ method, path });
    return reply(routes[`${method} ${path}`]?.() ?? { body: {} });
  }) as never;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

async function open() {
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  await act(async () => { fireEvent.press(screen.getByTestId('settings-category-model-catalog')); });
  return screen;
}

test('관리자에게만 항목이 보이고, 들어가면 프리셋, 발견 모델, 단가, 기본값이 보인다', async () => {
  const screen = await open();
  const presets = within(screen.getByTestId('model-catalog-presets'));
  expect(presets.getByText('Sample A preset')).toBeTruthy();
  expect(presets.getByText('sample-model-a')).toBeTruthy();
  expect(within(screen.getByTestId('model-catalog-discovered')).getByText('Sample New Model')).toBeTruthy();
  const prices = within(screen.getByTestId('model-catalog-prices'));
  expect(prices.getByText('Sample Model A')).toBeTruthy();
  expect(prices.getByText('7.5')).toBeTruthy();
  expect(prices.getByText('단가 없음')).toBeTruthy();
  const defaults = within(screen.getByTestId('model-catalog-defaults'));
  expect(defaults.getByText('sample-a')).toBeTruthy();
  expect(defaults.getByText('sample-b')).toBeTruthy();
  expect(defaults.getAllByText('지정 안 함')).toHaveLength(2);
  screen.unmount();

  routes['GET /api/auth/status'] = () => ({ body: { authenticated: true, user: { isAdmin: false } } });
  const member = render(<SettingsScreen />);
  await act(async () => {});
  expect(member.queryByTestId('settings-category-model-catalog')).toBeNull();
});

test('발견 목록은 프리셋과 겹치는 것을 빼고, 발견 요청이 실패해도 프리셋은 보이며 다시 시도가 있다', async () => {
  const screen = await open();
  const list = within(screen.getByTestId('model-catalog-discovered'));
  expect(list.getByText('Sample New Model')).toBeTruthy();
  expect(list.queryByText('Same id model')).toBeNull();
  expect(list.queryByText('Same backend model')).toBeNull();
  screen.unmount();

  routes[`GET ${CATALOG}/discovered`] = () => ({ status: 503, body: {} });
  const failing = await open();
  expect(within(failing.getByTestId('model-catalog-presets')).getByText('Sample A preset')).toBeTruthy();
  const failed = within(failing.getByTestId('model-catalog-discovered'));
  expect(failed.getByText('모델을 불러오지 못했습니다.')).toBeTruthy();

  routes[`GET ${CATALOG}/discovered`] = () => ({ body: { models: discovered } });
  await act(async () => { fireEvent.press(failed.getByTestId('model-catalog-discovered-retry')); });
  expect(within(failing.getByTestId('model-catalog-discovered')).getByText('Sample New Model')).toBeTruthy();
});

test('프리셋 행의 식별자 글은 골라 복사할 수 있고, 행을 누르면 펼쳐진다', async () => {
  const screen = await open();
  const row = within(screen.getByTestId('model-catalog-preset-0'));
  expect(row.getByText('sample-model-a').props.selectable).toBe(true);
  expect(row.getByText('Sample A preset').props.selectable).toBeFalsy();
  await act(async () => { fireEvent.press(row.getByText('sample-model-a')); });
  expect(within(screen.getByTestId('model-catalog-presets')).getByText('sample-provider')).toBeTruthy();
});

test('펼치고 접어도 GET 밖의 요청이 없고, 문서가 없으면 안내만 보인다', async () => {
  const screen = await open();
  expect(screen.queryByText('sample-provider')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId('model-catalog-preset-0')); });
  expect(within(screen.getByTestId('model-catalog-presets')).getByText('sample-provider')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByTestId('model-catalog-preset-0')); });
  expect(screen.queryByText('sample-provider')).toBeNull();
  expect(requests.filter(request => request.method !== 'GET')).toEqual([]);
  screen.unmount();

  routes[`GET ${CATALOG}`] = () => ({ body: { value: null, version: 0 } });
  const empty = await open();
  expect(empty.getByText('저장된 문서가 없습니다.')).toBeTruthy();
  expect(empty.queryByTestId('model-catalog-presets')).toBeNull();
  expect(empty.queryByText('새 문서 만들기')).toBeNull();
  expect(requests.filter(request => request.method !== 'GET')).toEqual([]);
});
