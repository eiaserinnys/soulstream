import { act, fireEvent, render } from '@testing-library/react-native';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true, default: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
jest.mock('../../theme/useDeviceType', () => ({
  TABLET_BREAKPOINT: 600, useDeviceType: () => 'phone', deviceTypeToBaseKey: () => 'phone',
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(true) }));

import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsScreen } from '../SettingsScreen';

type Reply = { status?: number; body?: unknown };
const routes: Record<string, () => Reply | Promise<Reply>> = {};
const calls: { route: string; body: unknown }[] = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

const RULES = 'GET /api/webhooks/inbound/in-1/rules';
const CHANGE = 'PATCH /api/webhooks/inbound/in-1/rules';
const SAVE_ERROR = '반응 규칙을 저장하지 못했습니다.';
const keys = ['type', 'action'];
const rules = {
  keys,
  new_rows_enabled: true,
  rows: [
    { values: [3, 'opened'], enabled: true, last_seen_at: '2026-01-02T03:04:00.000Z' },
    { values: ['issue', 'closed'], enabled: false, last_seen_at: null },
  ],
};
const inbound = (id: string, extra: Record<string, unknown> = {}) => ({
  id, label: `공개 예시 수신 ${id}`, target_session_id: '11111111-2222-4333-8444-555555555555', auth_mode: 'key', preamble: null,
  url: `https://example.test/hooks/${id}`, created_at: '2026-01-01T00:00:00.000Z', expires_at: null, revoked_at: null, last_used_at: null,
  state: 'active', recent: { count_24h: 0, failed_24h: 0, last_received_at: null }, ...extra,
});

beforeEach(() => {
  calls.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: false } } }),
    'GET /api/persistent-sessions': () => ({ body: { sessions: [], total: 0, create_defaults: {} } }),
    'GET /api/webhooks/inbound': () => ({ body: [inbound('in-1'), inbound('in-2', { state: 'revoked', revoked_at: '2026-01-02T00:00:00.000Z' })] }),
    'GET /api/webhooks/outbound': () => ({ body: { subscriptions: [] } }),
    'GET /api/webhooks/inbound/in-1/requests': () => ({ body: { items: [] } }),
    'GET /api/webhooks/inbound/in-2/requests': () => ({ body: { items: [] } }),
    [RULES]: () => ({ body: rules }),
  });
  global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
    const route = `${init?.method ?? 'GET'} ${new URL(input).pathname}`;
    calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return reply(await (routes[route]?.() ?? { body: {} }));
  }) as never;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

type Screen = ReturnType<typeof render>;
const sent = (route: string) => calls.filter(call => call.route === route);
const press = (screen: Screen, testID: string) => act(async () => { fireEvent.press(screen.getByTestId(testID)); });
const type = (screen: Screen, testID: string, value: string) => act(async () => { fireEvent.changeText(screen.getByTestId(testID), value); });
const flip = (screen: Screen, testID: string, value: boolean) => act(async () => { fireEvent(screen.getByTestId(testID), 'valueChange', value); });
const value = (screen: Screen, testID: string) => screen.getByTestId(testID).props.value;
const deferred = () => { let resolve!: (answer: Reply) => void; const promise = new Promise<Reply>(done => { resolve = done; }); return { promise, resolve }; };

async function openList() {
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  await press(screen, 'settings-category-webhooks');
  return screen;
}
async function openDetail() {
  const screen = await openList();
  await press(screen, 'inbound-row-in-1');
  return screen;
}

test('활성 상세는 규칙을 한 번 읽어 주소와 최근 요청 사이에 필드와 조합 행을 보인다', async () => {
  const screen = await openDetail();
  expect(sent(RULES)).toHaveLength(1);
  const order = screen.getAllByTestId(/^(inbound-detail-url|inbound-rules|inbound-requests-refresh)$/).map(node => node.props.testID);
  expect([...new Set(order)]).toEqual(['inbound-detail-url', 'inbound-rules', 'inbound-requests-refresh']);
  expect(value(screen, 'inbound-rules-field-0')).toBe('type');
  expect(value(screen, 'inbound-rules-field-1')).toBe('action');
  expect(screen.getByText('3 · opened')).toBeTruthy();
  expect(screen.getByText('issue · closed')).toBeTruthy();
  expect(screen.getByText(/^마지막 수신 /)).toBeTruthy();
  expect(screen.getByText('수신 기록 없음')).toBeTruthy();
  expect(value(screen, 'inbound-rules-row-0')).toBe(true);
  expect(value(screen, 'inbound-rules-row-1')).toBe(false);
});

test('행이 없으면 빈 문구를 보이고 폐기된 웹훅 상세에는 구역이 없다', async () => {
  routes[RULES] = () => ({ body: { keys: [], new_rows_enabled: true, rows: [] } });
  const screen = await openDetail();
  expect(screen.getByText('아직 조합이 없습니다')).toBeTruthy();

  const past = await openList();
  await press(past, 'inbound-past');
  await press(past, 'inbound-row-in-2');
  expect(past.getByTestId('inbound-detail')).toBeTruthy();
  expect(past.queryByTestId('inbound-rules')).toBeNull();
  expect(sent('GET /api/webhooks/inbound/in-2/rules')).toHaveLength(0);
});

test('shows failed inbound notices and only offers server-approved replay', async () => {
  const history = 'GET /api/webhooks/inbound/in-1/requests';
  const replay = 'POST /api/webhooks/inbound/in-1/requests/replay';
  const failed = {
    request_id: 'failed-request', status: 'failed', session: { state: 'error' },
    received_at: '2026-01-02T03:04:00.000Z', last_error: 'Execution admission failed',
  };
  routes[history] = () => ({ body: { items: [
    { ...failed, can_replay: true },
    { ...failed, request_id: 'unknown-request', last_error: 'runner_receipt_unknown' },
  ] } });
  routes[replay] = () => {
    routes[history] = () => ({ body: { items: [{ ...failed, status: 'accepted', last_error: undefined }] } });
    return { status: 202 };
  };
  const screen = await openDetail();
  expect(screen.getByText(/Execution admission failed/)).toBeTruthy();
  expect(screen.getByText(/runner_receipt_unknown/)).toBeTruthy();
  expect(screen.queryByTestId('inbound-replay-unknown-request')).toBeNull();
  await press(screen, 'inbound-replay-failed-request');
  expect(sent(replay)).toEqual([{ route: replay, body: { request_id: 'failed-request' } }]);
  expect(screen.queryByTestId('inbound-replay-failed-request')).toBeNull();
});

test('조합 행 스위치는 응답 전에 꺼지고, PATCH가 실패하면 다시 켜지며 오류 문구가 보인다', async () => {
  const gate = deferred();
  routes[CHANGE] = () => gate.promise;
  const screen = await openDetail();
  await flip(screen, 'inbound-rules-row-0', false);
  expect(value(screen, 'inbound-rules-row-0')).toBe(false);
  expect(sent(CHANGE).map(call => call.body)).toEqual([{ keys, values: [3, 'opened'], enabled: false }]);
  await act(async () => { gate.resolve({ status: 500, body: { detail: 'boom' } }); });
  expect(value(screen, 'inbound-rules-row-0')).toBe(true);
  expect(screen.getByText(SAVE_ERROR)).toBeTruthy();
});

test('새 조합에 반응을 끄면 new_rows_enabled를 보낸다', async () => {
  routes[CHANGE] = () => ({ body: { ...rules, new_rows_enabled: false } });
  const screen = await openDetail();
  await flip(screen, 'inbound-rules-new-rows', false);
  expect(sent(CHANGE).map(call => call.body)).toEqual([{ keys, new_rows_enabled: false }]);
  expect(value(screen, 'inbound-rules-new-rows')).toBe(false);
});

test('필드를 바꾸면 저장 단추와 안내가 보이고, 저장하면 previous_keys를 보내며 빈 행이 반영된다', async () => {
  routes[CHANGE] = () => ({ body: { keys: ['kind', 'action'], new_rows_enabled: true, rows: [] } });
  const screen = await openDetail();
  expect(screen.queryByTestId('inbound-rules-save-fields')).toBeNull();
  await type(screen, 'inbound-rules-field-0', 'kind');
  expect(screen.getByText('필드를 바꾸면 현재 조합이 지워집니다.')).toBeTruthy();
  await press(screen, 'inbound-rules-save-fields');
  expect(sent(CHANGE).map(call => call.body)).toEqual([{ keys: ['kind', 'action'], previous_keys: keys, new_rows_enabled: true }]);
  expect(screen.queryByTestId('inbound-rules-row-0')).toBeNull();
  expect(screen.getByText('아직 조합이 없습니다')).toBeTruthy();
  expect(screen.queryByTestId('inbound-rules-save-fields')).toBeNull();
});

test('조합 추가는 값을 JSON으로 읽어 지금 규칙의 새 조합 반응 값으로 보내고, 409면 규칙을 다시 읽고 오류 문구를 보인다', async () => {
  routes[RULES] = () => ({ body: { ...rules, new_rows_enabled: false } });
  routes[CHANGE] = () => ({ status: 409, body: { detail: 'Reaction keys changed' } });
  const screen = await openDetail();
  await press(screen, 'inbound-rules-add');
  await type(screen, 'inbound-rules-value-0', '3');
  await type(screen, 'inbound-rules-value-1', 'abc');
  await press(screen, 'inbound-rules-submit');
  expect(sent(CHANGE).map(call => call.body)).toEqual([{ keys, values: [3, 'abc'], enabled: false, create_only: true }]);
  expect(sent(RULES)).toHaveLength(2);
  expect(screen.getByText(SAVE_ERROR)).toBeTruthy();
});
