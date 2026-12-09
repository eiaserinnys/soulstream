import { Alert, type AlertButton } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true, default: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
jest.mock('../../theme/useDeviceType', () => ({
  TABLET_BREAKPOINT: 600, useDeviceType: () => 'phone', deviceTypeToBaseKey: () => 'phone',
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(undefined) }));

import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsScreen } from '../SettingsScreen';

type Reply = { status?: number; body: unknown };
type Call = { route: string; body: unknown };
const routes: Record<string, (call: Call) => Reply> = {};
const calls: Call[] = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

const SESSION = '11111111-2222-4333-8444-555555555555';
const OTHER = '66666666-7777-4888-8999-000000000000';
const day = 24 * 60 * 60 * 1000;
const at = (offset: number) => new Date(Date.now() + offset * day).toISOString();
const link = (id: string, extra: Record<string, unknown> = {}) => ({
  id, label: `공개 예시 ${id}`, target_session_id: SESSION, permissions: ['send', 'read_own'],
  created_at: at(-3), expires_at: at(1), revoked_at: null, last_used_at: null, ...extra,
});
const links = [
  link('link-active'),
  link('link-revoked', { revoked_at: at(-1) }),
  link('link-expired', { expires_at: at(-1) }),
];
const sessions = [
  { session_id: SESSION, display_name: '공개 예시 세션', agent_name: 'agent-a', node_id: null, folder_id: null, agent_id: null, persistent: true, settings: {}, runtime: {} },
  { session_id: OTHER, display_name: null, agent_name: 'agent-b', node_id: null, folder_id: null, agent_id: null, persistent: true, settings: {}, runtime: {} },
];
const URL_ONCE = 'https://example.test/x/ssxl_sampleprefix0000000000_sampletoken';

beforeEach(() => {
  calls.length = 0;
  jest.mocked(Clipboard.setStringAsync).mockClear();
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: false } } }),
    'GET /api/access-links': () => ({ body: links }),
    'GET /api/persistent-sessions': () => ({ body: { sessions, total: sessions.length, create_defaults: {} } }),
  });
  global.fetch = jest.fn(async (input: string, init?: RequestInit) => {
    const call = { route: `${init?.method ?? 'GET'} ${new URL(input).pathname}`, body: init?.body ? JSON.parse(String(init.body)) : undefined };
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

async function open() {
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  await press(screen, 'settings-category-access-links');
  return screen;
}
async function openEditor() {
  const screen = await open();
  await press(screen, 'access-link-add');
  return screen;
}
async function pickSession(screen: Screen, id: string) {
  await press(screen, 'access-link-target');
  await press(screen, `access-link-target-option-${id}`);
}

test('목록은 유효 링크와 지난 링크로 갈리고, 만들기 본문과 결과의 URL과 QR, 닫은 뒤 다시 들어오면 비어 있다', async () => {
  routes['POST /api/access-links'] = () => ({ status: 201, body: { id: 'link-new', url: URL_ONCE, label: '새 링크', target_session_id: SESSION, permissions: ['send', 'read_own', 'read_history'], expires_at: at(7) } });
  const screen = await open();
  expect(screen.getByTestId('access-link-row-link-active')).toBeTruthy();
  expect(screen.queryByTestId('access-link-row-link-revoked')).toBeNull();
  expect(within(screen.getByTestId('access-links-past')).getByText('2')).toBeTruthy();
  await press(screen, 'access-links-past');
  expect(screen.getByTestId('access-link-row-link-revoked')).toBeTruthy();
  expect(screen.getByTestId('access-link-row-link-expired')).toBeTruthy();
  expect(screen.queryByTestId('access-link-revoke-link-revoked')).toBeNull();

  await press(screen, 'access-link-add');
  await pickSession(screen, SESSION);
  await type(screen, 'access-link-label', '새 링크');
  await act(async () => { fireEvent.press(screen.getByText('7일')); });
  await press(screen, 'access-link-permission-read_history');
  const read = sent('GET /api/access-links').length;
  await press(screen, 'access-link-create');
  expect(sent('POST /api/access-links')[0].body).toEqual({
    target_session_id: SESSION, label: '새 링크', permissions: ['send', 'read_own', 'read_history'], expires_in_seconds: 604800,
  });
  expect(screen.getByTestId('access-link-url').props.children).toBe(URL_ONCE);
  expect(screen.getByTestId('access-link-qr')).toBeTruthy();

  await press(screen, 'access-link-close');
  expect(screen.queryByTestId('access-link-url')).toBeNull();
  expect(sent('GET /api/access-links')).toHaveLength(read + 1);
  await press(screen, 'access-link-add');
  expect(screen.queryByTestId('access-link-url')).toBeNull();
  expect(screen.queryByTestId('access-link-qr')).toBeNull();
});

test('복사는 URL 그대로 클립보드에 넣고, 404는 대상 칸에 422는 입력 확인 문구를 보이며 칸 값은 남는다', async () => {
  routes['POST /api/access-links'] = () => ({ status: 404, body: { detail: 'not found' } });
  const screen = await openEditor();
  await pickSession(screen, SESSION);
  await type(screen, 'access-link-label', '남는 이름');
  await press(screen, 'access-link-create');
  expect(within(screen.getByTestId('access-link-target-error')).getByText('이 세션을 찾지 못했거나 열 수 없습니다.')).toBeTruthy();
  expect(screen.getByTestId('access-link-label').props.value).toBe('남는 이름');

  routes['POST /api/access-links'] = () => ({ status: 422, body: { detail: 'invalid' } });
  await press(screen, 'access-link-create');
  expect(within(screen.getByTestId('access-link-create-result')).getByText('입력을 다시 확인하세요.')).toBeTruthy();
  expect(screen.getByTestId('access-link-label').props.value).toBe('남는 이름');

  routes['POST /api/access-links'] = () => ({ status: 201, body: { id: 'link-new', url: URL_ONCE, label: '남는 이름', target_session_id: SESSION, permissions: ['send', 'read_own'], expires_at: at(1) } });
  await press(screen, 'access-link-create');
  await press(screen, 'access-link-copy');
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(URL_ONCE);
});

test('폐기는 확인 뒤 DELETE를 보내고 404도 성공으로 보아 목록을 다시 읽으며, 500이면 그 행에 오류가 남는다', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  routes['DELETE /api/access-links/link-active'] = () => ({ status: 404, body: { detail: 'not found' } });
  const screen = await open();
  await press(screen, 'access-link-revoke-link-active');
  expect(sent('DELETE /api/access-links/link-active')).toHaveLength(0);
  expect(String(alert.mock.calls[0][1])).toContain('공개 예시 link-active');
  const read = sent('GET /api/access-links').length;
  await act(async () => { (alert.mock.calls[0][2] as AlertButton[]).find(button => button.style === 'destructive')!.onPress!(); });
  expect(sent('DELETE /api/access-links/link-active')).toHaveLength(1);
  expect(sent('GET /api/access-links')).toHaveLength(read + 1);

  routes['DELETE /api/access-links/link-active'] = () => ({ status: 500, body: { detail: 'boom' } });
  await press(screen, 'access-link-revoke-link-active');
  await act(async () => { (alert.mock.calls[1][2] as AlertButton[]).find(button => button.style === 'destructive')!.onPress!(); });
  expect(within(screen.getByTestId('access-link-revoke-error-link-active')).getByText('지금은 폐기하지 못했습니다. 다시 시도하세요.')).toBeTruthy();
  alert.mockRestore();
});

test('대상, 이름, 권한 중 하나가 비었거나 직접 입력 대상이 UUID가 아니면 만들기를 눌러도 요청이 나가지 않는다', async () => {
  const screen = await openEditor();
  await type(screen, 'access-link-label', '이름');
  await press(screen, 'access-link-create');
  expect(sent('POST /api/access-links')).toHaveLength(0);

  await pickSession(screen, 'manual');
  await type(screen, 'access-link-manual-id', 'not-a-uuid');
  await press(screen, 'access-link-create');
  expect(sent('POST /api/access-links')).toHaveLength(0);
  expect(screen.getByTestId('access-link-manual-error')).toBeTruthy();

  await type(screen, 'access-link-manual-id', OTHER);
  await type(screen, 'access-link-label', '');
  await press(screen, 'access-link-create');
  expect(sent('POST /api/access-links')).toHaveLength(0);

  await type(screen, 'access-link-label', '이름');
  await press(screen, 'access-link-permission-send');
  await press(screen, 'access-link-permission-read_own');
  await press(screen, 'access-link-create');
  expect(sent('POST /api/access-links')).toHaveLength(0);
});
