import { Alert, type AlertButton } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';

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
type Call = { route: string; search: string; body: unknown };
const routes: Record<string, (call: Call) => Reply | Promise<Reply>> = {};
const calls: Call[] = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => (status === 204 ? '' : 'application/json') },
  json: async () => body, text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

const SESSION = '11111111-2222-4333-8444-555555555555';
const day = 24 * 60 * 60 * 1000;
const at = (offset: number) => new Date(Date.now() + offset * day).toISOString();
const sessions = [
  { session_id: SESSION, display_name: '공개 예시 세션', agent_name: 'agent-a', node_id: null, folder_id: null, agent_id: null, persistent: true, settings: {}, runtime: {} },
];
const inbound = (id: string, extra: Record<string, unknown> = {}) => ({
  id, label: `공개 예시 수신 ${id}`, target_session_id: SESSION, auth_mode: 'key', preamble: null, url: `https://example.test/hooks/${id}`,
  created_at: at(-3), expires_at: null, revoked_at: null, last_used_at: null, state: 'active', recent: { count_24h: 0, failed_24h: 0, last_received_at: null }, ...extra,
});
const outbound = (id: string, extra: Record<string, unknown> = {}) => ({
  id, label: `공개 예시 발신 ${id}`, target_session_id: SESSION, event_types: ['session.reply', 'session.failed'], url: `https://example.test/receive/${id}`,
  active: true, disabled_reason: null, consecutive_failures: 0, created_at: at(-3), updated_at: at(-3), recent_failures: 0, ...extra,
});
const delivery = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
  id, event_id: 1, event_type: 'session.reply', state, attempt_count: 0, next_attempt_at: at(0), last_status: null, last_error: null, created_at: at(-1), delivered_at: null, ...extra,
});
let outboundList: ReturnType<typeof outbound>[];

beforeEach(() => {
  calls.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  outboundList = [outbound('out-1')];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: false } } }),
    'GET /api/persistent-sessions': () => ({ body: { sessions, total: sessions.length, create_defaults: {} } }),
    'GET /api/webhooks/inbound': () => ({ body: [inbound('in-1')] }),
    'GET /api/webhooks/outbound': () => ({ body: { subscriptions: outboundList } }),
  });
  global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const call = { route: `${init?.method ?? 'GET'} ${url.pathname}`, search: url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return reply(await (routes[call.route]?.(call) ?? { body: {} }));
  }) as never;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

type Screen = ReturnType<typeof render>;
const sent = (route: string) => calls.filter(call => call.route === route);
const press = (screen: Screen, testID: string) => act(async () => { fireEvent.press(screen.getByTestId(testID)); });
const type = (screen: Screen, testID: string, value: string) => act(async () => { fireEvent.changeText(screen.getByTestId(testID), value); });
const confirm = async (alert: jest.SpyInstance, index: number) => act(async () => {
  (alert.mock.calls[index][2] as AlertButton[]).find(button => button.style === 'destructive')!.onPress!();
});
const deferred = () => { let resolve!: (value: Reply) => void; const promise = new Promise<Reply>(done => { resolve = done; }); return { promise, resolve }; };

async function open() {
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  await press(screen, 'settings-category-webhooks');
  return screen;
}
async function pickSession(screen: Screen, prefix: string) {
  await press(screen, `${prefix}-target`);
  await press(screen, `${prefix}-target-option-${SESSION}`);
}

test('들어오는 목록 읽기가 실패해도 나가는 구역의 행과 만들기 단추가 보이고 다시 시도는 실패한 구역에만 있다', async () => {
  routes['GET /api/webhooks/inbound'] = () => ({ status: 500, body: { detail: 'boom' } });
  const screen = await open();
  expect(screen.getByTestId('inbound-retry')).toBeTruthy();
  expect(screen.queryByTestId('outbound-retry')).toBeNull();
  expect(screen.getByTestId('outbound-row-out-1')).toBeTruthy();
  expect(screen.getByTestId('outbound-add')).toBeTruthy();
  expect(screen.getByTestId('inbound-add')).toBeTruthy();

  routes['GET /api/webhooks/inbound'] = () => ({ body: [inbound('in-1')] });
  const outboundReads = sent('GET /api/webhooks/outbound').length;
  await press(screen, 'inbound-retry');
  expect(screen.getByTestId('inbound-row-in-1')).toBeTruthy();
  expect(screen.queryByTestId('inbound-retry')).toBeNull();
  expect(sent('GET /api/webhooks/outbound')).toHaveLength(outboundReads);
});

test('들어오는 만들기는 공백뿐인 앞글과 제한 없는 기간을 null로 보내고, 방식별 1회 값을 보이며, 떠났다 다시 들어오면 값이 없다', async () => {
  const issued = { ...inbound('in-new'), label: '새 수신', secret: 'whsec_sample_secret_0001', key_url: 'https://example.test/hooks/in-new?key=sample' };
  routes['POST /api/webhooks/inbound'] = () => ({ status: 201, body: issued });
  const screen = await open();
  await press(screen, 'inbound-add');
  await pickSession(screen, 'inbound');
  await type(screen, 'inbound-label', '새 수신');
  await press(screen, 'inbound-preamble');
  await type(screen, 'inbound-preamble-input', '   ');
  await press(screen, 'inbound-create');
  expect(sent('POST /api/webhooks/inbound')[0].body).toEqual({
    target_session_id: SESSION, label: '새 수신', auth_mode: 'key', preamble: null, expires_in_seconds: null,
  });
  expect(screen.getByTestId('inbound-url').props.children).toBe(issued.url);
  expect(screen.getByTestId('inbound-secret').props.children).toBe(issued.secret);
  expect(screen.getByTestId('inbound-key-url').props.children).toBe(issued.key_url);

  const read = sent('GET /api/webhooks/inbound').length;
  await press(screen, 'inbound-close');
  expect(sent('GET /api/webhooks/inbound')).toHaveLength(read + 1);
  await press(screen, 'inbound-add');
  expect(screen.queryByTestId('inbound-url')).toBeNull();
  expect(screen.queryByText(issued.secret)).toBeNull();

  routes['POST /api/webhooks/inbound'] = () => ({ status: 201, body: { ...issued, auth_mode: 'signature', key_url: undefined } });
  await pickSession(screen, 'inbound');
  await type(screen, 'inbound-label', '서명 수신');
  await act(async () => { fireEvent.press(screen.getByLabelText('인증 방식: 키 (Authorization: Bearer)')); });
  await act(async () => { fireEvent.press(screen.getByLabelText('서명 (Standard Webhooks)')); });
  await press(screen, 'inbound-create');
  expect(sent('POST /api/webhooks/inbound')[1].body).toMatchObject({ auth_mode: 'signature' });
  expect(screen.getByTestId('inbound-url')).toBeTruthy();
  expect(screen.getByTestId('inbound-secret')).toBeTruthy();
  expect(screen.queryByTestId('inbound-key-url')).toBeNull();
});

test('들어오는 상세는 요청 20건을 읽어 상태 글을 보이고, 폐기는 확인 뒤 DELETE를 보내며 404도 성공으로 보아 목록으로 돌아간다', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  routes['GET /api/webhooks/inbound/in-1/requests'] = () => ({ body: { items: [
    { request_id: 'req-done', status: 'completed', session: { state: 'idle' }, received_at: at(-1) },
    { request_id: 'req-stuck', status: 'processing', session: { state: 'idle' }, received_at: at(-1) },
    { request_id: 'req-live', status: 'processing', session: { state: 'running' }, received_at: at(-1) },
  ] } });
  routes['DELETE /api/webhooks/inbound/in-1'] = () => ({ status: 404, body: { detail: 'not found' } });
  const screen = await open();
  await press(screen, 'inbound-row-in-1');
  expect(sent('GET /api/webhooks/inbound/in-1/requests')[0].search).toBe('?limit=20');
  expect(within(screen.getByTestId('inbound-request-req-done')).getByText('완료')).toBeTruthy();
  expect(within(screen.getByTestId('inbound-request-req-stuck')).getByText('마감 없이 멈춤')).toBeTruthy();
  expect(within(screen.getByTestId('inbound-request-req-live')).getByText('처리 중')).toBeTruthy();

  await press(screen, 'inbound-revoke');
  expect(sent('DELETE /api/webhooks/inbound/in-1')).toHaveLength(0);
  expect(String(alert.mock.calls[0][1])).toContain('공개 예시 수신 in-1');
  const read = sent('GET /api/webhooks/inbound').length;
  const outboundReads = sent('GET /api/webhooks/outbound').length;
  await confirm(alert, 0);
  expect(sent('DELETE /api/webhooks/inbound/in-1')).toHaveLength(1);
  expect(sent('GET /api/webhooks/inbound')).toHaveLength(read + 1);
  expect(sent('GET /api/webhooks/outbound')).toHaveLength(outboundReads);
  expect(screen.getByTestId('inbound-add')).toBeTruthy();
  expect(screen.queryByTestId('inbound-detail')).toBeNull();
  alert.mockRestore();
});

test('나가는 만들기는 https가 아니거나 소식이 없으면 요청하지 않고, challenge_failed는 주소 칸에 그 이유를 보이며 값이 남고, 성공하면 서명 비밀이 보인다', async () => {
  routes['POST /api/webhooks/outbound'] = () => ({ status: 422, body: { error: 'challenge_failed', reason: 'timeout' } });
  const screen = await open();
  await press(screen, 'outbound-add');
  await pickSession(screen, 'outbound');
  await type(screen, 'outbound-label', '새 발신');
  await type(screen, 'outbound-url', 'http://example.test/receive');
  await press(screen, 'outbound-create');
  expect(sent('POST /api/webhooks/outbound')).toHaveLength(0);

  await type(screen, 'outbound-url', 'https://example.test/receive');
  for (const event of ['reply', 'question', 'sessionFailed']) await press(screen, `outbound-event-${event}`);
  await press(screen, 'outbound-create');
  expect(sent('POST /api/webhooks/outbound')).toHaveLength(0);

  await press(screen, 'outbound-event-reply');
  await press(screen, 'outbound-create');
  expect(sent('POST /api/webhooks/outbound')[0].body).toEqual({
    target_session_id: SESSION, label: '새 발신', url: 'https://example.test/receive', event_types: ['session.reply'],
  });
  expect(within(screen.getByTestId('outbound-url-error')).getByText('주소가 10초 안에 답하지 않았습니다.')).toBeTruthy();
  expect(screen.getByTestId('outbound-url').props.value).toBe('https://example.test/receive');
  expect(screen.getByTestId('outbound-label').props.value).toBe('새 발신');

  routes['POST /api/webhooks/outbound'] = () => ({ status: 201, body: { subscription: outbound('out-new'), signing_secret: 'whsec_sample_secret_0002' } });
  await press(screen, 'outbound-create');
  expect(screen.getByTestId('outbound-secret').props.children).toBe('whsec_sample_secret_0002');
});

test('나가는 상세의 스위치는 응답 전에 바뀌고 PATCH {active}가 나가며, 실패하면 되돌아가고 오류 문구가 보인다', async () => {
  const gate = deferred();
  routes['GET /api/webhooks/outbound/out-1/deliveries'] = () => ({ body: { deliveries: [] } });
  routes['PATCH /api/webhooks/outbound/out-1'] = () => gate.promise;
  const screen = await open();
  await press(screen, 'outbound-row-out-1');
  expect(screen.getByTestId('outbound-active').props.value).toBe(true);
  await act(async () => { fireEvent(screen.getByTestId('outbound-active'), 'valueChange', false); });
  expect(screen.getByTestId('outbound-active').props.value).toBe(false);
  expect(sent('PATCH /api/webhooks/outbound/out-1')[0].body).toEqual({ active: false });
  await act(async () => { gate.resolve({ status: 500, body: { detail: 'boom' } }); });
  expect(screen.getByTestId('outbound-active').props.value).toBe(true);
  expect(screen.getByText('지금은 바꾸지 못했습니다. 다시 시도하세요.')).toBeTruthy();
});

test('재전송은 dead 행과 켜진 구독에서만 보이고 409면 꺼짐으로 바뀌며, 늦은 거르기 응답은 버리고, 삭제는 204 뒤 목록으로 돌아간다', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const slow = deferred();
  routes['GET /api/webhooks/outbound/out-1/deliveries'] = ({ search }) => {
    if (search === '?state=dead') return slow.promise;
    if (search === '?state=pending') return { body: { deliveries: [delivery('d-pending', 'pending')] } };
    return { body: { deliveries: [delivery('d-dead', 'dead', { last_status: 500 }), delivery('d-ok', 'delivered')] } };
  };
  routes['POST /api/webhooks/outbound/out-1/deliveries/d-dead/redeliver'] = () => {
    outboundList = [outbound('out-1', { active: false, disabled_reason: 'consecutive_failures' })];
    return { status: 409, body: { error: 'subscription_disabled' } };
  };
  routes['DELETE /api/webhooks/outbound/out-1'] = () => ({ status: 204 });
  const screen = await open();
  await press(screen, 'outbound-row-out-1');
  expect(screen.getByTestId('outbound-resend-d-dead')).toBeTruthy();
  expect(screen.queryByTestId('outbound-resend-d-ok')).toBeNull();

  await press(screen, 'outbound-resend-d-dead');
  expect(screen.getByTestId('outbound-active').props.value).toBe(false);
  expect(screen.getByText('꺼진 상태에서는 다시 보낼 수 없습니다.')).toBeTruthy();
  expect(screen.queryByTestId('outbound-resend-d-dead')).toBeNull();

  await press(screen, 'settings-segment-outbound-filter-dead');
  await press(screen, 'settings-segment-outbound-filter-pending');
  expect(screen.getByTestId('outbound-delivery-d-pending')).toBeTruthy();
  await act(async () => { slow.resolve({ body: { deliveries: [delivery('d-late', 'dead')] } }); });
  expect(screen.queryByTestId('outbound-delivery-d-late')).toBeNull();
  expect(screen.getByTestId('outbound-delivery-d-pending')).toBeTruthy();

  routes['GET /api/webhooks/outbound'] = () => ({ body: { subscriptions: [] } });
  await press(screen, 'outbound-delete');
  expect(sent('DELETE /api/webhooks/outbound/out-1')).toHaveLength(0);
  await confirm(alert, 0);
  expect(sent('DELETE /api/webhooks/outbound/out-1')).toHaveLength(1);
  expect(screen.getByTestId('outbound-add')).toBeTruthy();
  expect(screen.queryByTestId('outbound-row-out-1')).toBeNull();
  alert.mockRestore();
});
