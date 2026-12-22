import { Alert, type AlertButton } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true, default: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
jest.mock('../../theme/useDeviceType', () => ({
  TABLET_BREAKPOINT: 600, useDeviceType: () => 'phone', deviceTypeToBaseKey: () => 'phone',
}));
const mockOpenLink = jest.fn();
jest.mock('../../hooks/useOpenContentLink', () => ({ useOpenContentLink: () => mockOpenLink }));

import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsScreen } from '../SettingsScreen';

type Reply = { status?: number; body: unknown };
type Call = { route: string; url: URL; body: unknown };
const routes: Record<string, (call: Call) => Reply> = {};
const calls: Call[] = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

const logEvent = (eventId: string, extra: Record<string, unknown> = {}) => ({
  eventId, seq: 1, occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(),
  clientKind: 'browser', installId: 'sample-install-1', clientSessionKey: 'sample-key', appVersion: '1',
  type: 'view_open', target: null, from: null, entry: null, flowId: null, attrs: {}, ...extra,
});

const users = {
  users: [{ id:'user-a', email: 'sample.user@example.com', displayName: 'Sample User', isAdmin: false, roleIds: ['role-a'], createdAt: '2026-01-01T00:00:00Z', createdBy: null }],
  roles: [{ id: 'role-a', name: 'Sample Role A' }, { id: 'role-b', name: 'Sample Role B' }],
};

const storage = (extra: Record<string, unknown> = {}) => ({
  endpoint: 'https://sample.example.com', bucket: 'sample-bucket', accessKeyId: 'sample-key-id', secretAccessKeyConfigured: true, version: 3, ...extra,
});
const BOARD = '/api/admin/settings/board-r2';
const ATTACHMENT = '/api/admin/settings/attachment-r2';

beforeEach(() => {
  calls.length = 0;
  mockOpenLink.mockClear();
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/ui-events/installs': () => ({ body: { installs: [] } }),
    'GET /api/ui-events': () => ({ body: { events: [], nextCursor: null } }),
    'GET /api/admin/users': () => ({ body: users }),
    [`GET ${BOARD}`]: () => ({ body: storage() }),
    [`GET ${ATTACHMENT}`]: () => ({ body: storage({ secretAccessKeyConfigured: false }) }),
  });
  global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const call = { route: `${init?.method ?? 'GET'} ${url.pathname}`, url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return reply(routes[call.route]?.(call) ?? { body: {} });
  }) as never;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

type Screen = ReturnType<typeof render>;
const sent = (route: string) => calls.filter(call => call.route === route);
const press = (screen: Screen, testID: string) => act(async () => { fireEvent.press(screen.getByTestId(testID)); });
const type = (screen: Screen, testID: string, value: string) => act(async () => { fireEvent.changeText(screen.getByTestId(testID), value); });
const flip = (screen: Screen, testID: string, value: boolean) => act(async () => { fireEvent(screen.getByTestId(testID), 'valueChange', value); });
const save = (screen: Screen) => press(screen, 'settings-scope-save');

async function open(category: string, onClose?: () => void) {
  const screen = render(<SettingsScreen onClose={onClose} />);
  await act(async () => {});
  await press(screen, `settings-category-${category}`);
  return screen;
}

const localDay = (offset: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
};
const range = (offset: number) => ({
  from: localDay(offset).toISOString(),
  to: new Date(localDay(offset).getTime() + 24 * 60 * 60 * 1000 - 1).toISOString(),
});
const query = (call: Call) => Object.fromEntries(call.url.searchParams);

test('사용 로그는 오늘 범위로 읽고, 이전 날로 옮기면 다시 읽으며, 더 보기는 cursor로 다음 쪽을 잇는다', async () => {
  routes['GET /api/ui-events'] = ({ url }) => url.searchParams.get('cursor')
    ? { body: { events: [logEvent('second')], nextCursor: null } }
    : { body: { events: [logEvent('first')], nextCursor: 'sample-cursor' } };
  const screen = await open('usage-log');
  expect(query(sent('GET /api/ui-events')[0])).toEqual({ ...range(0), limit: '100' });
  expect(screen.getByTestId('usage-log-row-first')).toBeTruthy();
  expect(screen.getByTestId('usage-log-next').props.accessibilityState).toMatchObject({ disabled: true });
  const before = sent('GET /api/ui-events').length;
  await press(screen, 'usage-log-next');
  expect(sent('GET /api/ui-events')).toHaveLength(before);

  await press(screen, 'usage-log-previous');
  expect(query(sent('GET /api/ui-events')[before])).toEqual({ ...range(-1), limit: '100' });

  await press(screen, 'usage-log-more');
  expect(query(sent('GET /api/ui-events').at(-1)!)).toEqual({ ...range(-1), limit: '100', cursor: 'sample-cursor' });
  expect(screen.getByTestId('usage-log-row-first')).toBeTruthy();
  expect(screen.getByTestId('usage-log-row-second')).toBeTruthy();
  expect(screen.queryByTestId('usage-log-more')).toBeNull();
});

test('세션 대상 행을 누르면 설정을 닫고 링크를 열며, card 대상 행은 눌리지 않는다', async () => {
  routes['GET /api/ui-events'] = () => ({ body: { nextCursor: null, events: [
    logEvent('to-session', { target: { kind: 'session', id: 'sample-session-0001' } }),
    logEvent('to-card', { target: { kind: 'card', id: 'sample-card-0001' } }),
  ] } });
  const onClose = jest.fn();
  const screen = await open('usage-log', onClose);
  await press(screen, 'usage-log-row-to-card');
  expect(onClose).not.toHaveBeenCalled();
  expect(mockOpenLink).not.toHaveBeenCalled();
  await press(screen, 'usage-log-row-to-session');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(mockOpenLink).toHaveBeenCalledWith('/?session=sample-session-0001');
});

test('사용자 편집의 요청 본문, 관리자 켜기의 역할 잠금, 서버 detail 표시', async () => {
  routes['PUT /api/admin/role-assignments'] = () => ({ body: {success:true} });
  const screen = await open('users');
  expect(sent("POST /api/admin/users")).toHaveLength(0);
  const path = `PATCH /api/admin/users/${encodeURIComponent('sample.user@example.com')}`;
  routes[path] = () => ({ status: 400, body: { detail: 'At least one admin user is required' } });
  expect(screen.queryByTestId('user-email')).toBeNull();
  await press(screen, 'user-row-sample.user@example.com');
  await flip(screen, 'user-admin', true);
  expect(screen.getByTestId('user-role-role-b').props.accessibilityState).toMatchObject({ checked: false, disabled: true });
  await press(screen, 'user-role-role-b');
  await save(screen);
  expect(sent(path)[0].body).toEqual({ displayName: 'Sample User', isAdmin: true });
  expect(sent('PUT /api/admin/role-assignments')).toHaveLength(0);
  expect(within(screen.getByTestId('user-editor-result')).getByText('At least one admin user is required')).toBeTruthy();
});

test('사용자 삭제는 확인 뒤 DELETE 하고 목록으로 돌아가 다시 읽는다', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const path = `DELETE /api/admin/users/${encodeURIComponent('sample.user@example.com')}`;
  routes[path] = () => ({ body: { success: true } });
  const screen = await open('users');
  await press(screen, 'user-row-sample.user@example.com');
  await press(screen, 'user-delete');
  expect(sent(path)).toHaveLength(0);
  const read = sent('GET /api/admin/users').length;
  const buttons = alert.mock.calls[0][2] as AlertButton[];
  await act(async () => { buttons.find(button => button.style === 'destructive')!.onPress!(); });
  expect(sent(path)).toHaveLength(1);
  expect(screen.queryByTestId('user-delete')).toBeNull();
  expect(sent('GET /api/admin/users')).toHaveLength(read + 1);
  alert.mockRestore();
});

test('파일 저장소는 바뀐 구역만 PUT 하고, 비밀 키는 입력이나 삭제 때만 싣고, 409와 422를 알린다', async () => {
  routes[`PUT ${BOARD}`] = () => ({ body: storage({ version: 4 }) });
  routes[`PUT ${ATTACHMENT}`] = () => ({ body: storage({ version: 4 }) });
  const screen = await open('file-storage');
  const base = { endpoint: 'https://sample.example.com', bucket: 'sample-bucket', accessKeyId: 'sample-key-id' };

  await type(screen, 'storage-board-bucket', 'sample-next');
  await save(screen);
  expect(sent(`PUT ${BOARD}`)[0].body).toStrictEqual({ ...base, bucket: 'sample-next', expectedVersion: 3 });
  expect(sent(`PUT ${ATTACHMENT}`)).toHaveLength(0);

  await type(screen, 'storage-board-secretAccessKey', 'sample-secret');
  await save(screen);
  expect(sent(`PUT ${BOARD}`)[1].body).toStrictEqual({ ...base, expectedVersion: 4, secretAccessKey: 'sample-secret' });

  await flip(screen, 'storage-board-delete-secret', true);
  expect(screen.getByTestId('storage-board-secretAccessKey').props.editable).toBe(false);
  await save(screen);
  expect(sent(`PUT ${BOARD}`)[2].body).toStrictEqual({ ...base, expectedVersion: 4, secretAccessKey: '' });

  routes[`PUT ${BOARD}`] = () => ({ status: 409, body: { detail: { error: { code: 'R2_SETTINGS_CONFLICT', message: 'sample conflict' } } } });
  routes[`PUT ${ATTACHMENT}`] = () => ({ status: 422, body: { detail: { error: { code: 'R2_SETTINGS_INVALID', message: 'sample invalid' } } } });
  const read = sent(`GET ${BOARD}`).length;
  await type(screen, 'storage-board-bucket', 'sample-late');
  await type(screen, 'storage-attachment-bucket', 'x');
  await save(screen);
  expect(sent(`GET ${BOARD}`)).toHaveLength(read + 1);
  expect(within(screen.getByTestId('storage-board-result')).getByText('다른 관리자가 저장한 최신 설정을 불러왔습니다. 다시 확인해 주세요.')).toBeTruthy();
  expect(screen.getByTestId('storage-board-bucket').props.value).toBe('sample-bucket');
  expect(within(screen.getByTestId('storage-attachment-result')).getByText('파일 저장소 설정이 올바르지 않습니다.')).toBeTruthy();
  expect(screen.getByTestId('storage-attachment-bucket').props.value).toBe('x');
});

test.each([
  ['ok', '버킷에 접근할 수 있습니다.'],
  ['not_configured', '접속 정보가 모두 설정되지 않았습니다.'],
  ['access_failed', '버킷 접근에 실패했습니다. 권한과 접속 정보를 확인해 주세요.'],
])('파일 저장소 연결 확인 %s 은 사전 문구를 보인다', async (status, text) => {
  routes[`POST ${BOARD}/check`] = () => ({ body: { status, message: 'sample server message' } });
  const screen = await open('file-storage');
  await press(screen, 'storage-board-check');
  expect(sent(`POST ${BOARD}/check`)).toHaveLength(1);
  expect(within(screen.getByTestId('storage-board-result')).getByText(text)).toBeTruthy();
});

test('사용자에게 직접 부여한 역할을 제거한다', async () => {
  routes['PUT /api/admin/role-assignments'] = () => ({ body: {success:true} });
  const screen = await open('users');
  await press(screen, 'user-row-sample.user@example.com');
  await press(screen, 'user-role-role-a');
  await save(screen);
  expect(sent('PUT /api/admin/role-assignments')[0].body).toEqual({ principalKind:'user',principalId:'user-a',roleIds:[] });
});

test.each([false, true])('role conflict repeats the PUT only after confirmation (%s)', async confirmed => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const path = 'PUT /api/admin/role-assignments';
  routes[path] = ({ body }) => (body as { confirmContradictions?: boolean }).confirmContradictions
    ? { body: { success: true } }
    : { status: 409, body: { contradictions: [{ kind: 'duplicate-assignment' }] } };
  try {
    const screen = await open('users');
    await press(screen, 'user-row-sample.user@example.com');
    await press(screen, 'user-role-role-b');
    await save(screen);
    expect(sent(path)).toHaveLength(1);
    const buttons = alert.mock.calls.at(-1)?.[2];
    expect(buttons).toHaveLength(2);
    await act(async () => {
      buttons?.[confirmed ? 1 : 0]?.onPress?.();
    });
    expect(sent(path)).toHaveLength(confirmed ? 2 : 1);
    if (confirmed) expect(sent(path)[1].body).toMatchObject({ confirmContradictions: true, roleIds: ['role-a', 'role-b'] });
    else expect(screen.getByTestId('user-editor')).toBeTruthy();
  } finally {
    alert.mockRestore();
  }
});
