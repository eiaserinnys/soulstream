import { ActionSheetIOS } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve()) }));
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

const GIT = '/api/nodes/alpha-node/git';
const PUBLIC_KEY = 'ssh-ed25519 AAAAsample-public-key sample@alpha';
const repo = (name: string) => ({ name, origin_url: `git@example.test:sample/${name}.git`, branch: 'main', dirty: false });
const snapshot = (overrides: Record<string, unknown> = {}) => ({
  identity: { name: 'Sample Person', email: 'sample@example.test' },
  ssh: { state: 'ready', key_path: '/sample/.ssh/id_ed25519', public_key: PUBLIC_KEY },
  projects: { state: 'ready', root: '/sample/projects', repos: [repo('first-repo')] },
  clone: null,
  ...overrides,
});
const job = (state: string, overrides: Record<string, unknown> = {}) => ({
  clone_id: 'clone-1', repo_name: 'next-repo', url: 'https://example.test/sample/next-repo.git',
  state, error: null, started_at: '2026-01-01T00:00:00Z', finished_at: null, ...overrides,
});

beforeEach(() => {
  jest.restoreAllMocks();
  jest.mocked(Clipboard.setStringAsync).mockClear();
  requests.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/nodes': () => ({ body: { nodes: [
      { nodeId: 'old-node', status: 'connected', capabilities: {} },
      { nodeId: 'alpha-node', status: 'connected', capabilities: { node_git_setup_v1: true } },
      { nodeId: 'gone-node', status: 'disconnected', capabilities: { node_git_setup_v1: true } },
    ] } }),
    [`GET ${GIT}`]: () => ({ body: snapshot() }),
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
afterEach(() => { jest.useRealTimers(); });

async function open() {
  const screen = render(<SettingsScreen category={'git-repos' as never} />);
  await act(async () => {});
  return screen;
}
async function press(screen: ReturnType<typeof render>, testID: string) {
  await act(async () => { fireEvent.press(screen.getByTestId(testID)); });
}
const gitRequests = () => requests.filter(request => request.path.includes('/git'));

test('처음 연결 노드의 Git 설정이 보이고, 기능 없는 노드를 고르면 안내만 보이며 요청하지 않는다', async () => {
  let options: string[] = [];
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation((sheet, choose) => {
    options = [...sheet.options];
    choose(options.indexOf('old-node'));
  });
  const screen = await open();
  expect(screen.getByLabelText('이름').props.value).toBe('Sample Person');
  expect(screen.getByLabelText('이메일').props.value).toBe('sample@example.test');
  expect(screen.getByText(PUBLIC_KEY)).toBeTruthy();
  expect(screen.getByText('first-repo')).toBeTruthy();
  expect(screen.getByText('git@example.test:sample/first-repo.git')).toBeTruthy();

  const before = gitRequests().length;
  await press(screen, 'git-node-row');
  expect(options).toEqual(['alpha-node', 'old-node', '취소']);
  expect(screen.getByText('이 노드를 업데이트하면 쓸 수 있습니다.')).toBeTruthy();
  expect(screen.queryByLabelText('이름')).toBeNull();
  expect(screen.queryByText('first-repo')).toBeNull();
  expect(gitRequests()).toHaveLength(before);
  expect(requests.some(request => request.path.startsWith('/api/nodes/old-node/git'))).toBe(false);
});

test('이름과 메일은 저장 줄로 보내고, 메일 칸 오류는 그 칸 아래에 보이며 입력이 남는다', async () => {
  routes[`PUT ${GIT}/identity`] = () => ({ status: 422, body: { code: 'invalid_request', message: 'bad', field: 'email' } });
  const screen = await open();
  fireEvent.changeText(screen.getByLabelText('이름'), 'Next Person');
  fireEvent.changeText(screen.getByLabelText('이메일'), 'broken');
  await press(screen, 'settings-scope-save');

  expect(gitRequests().filter(request => request.method === 'PUT')).toEqual([
    { method: 'PUT', path: `${GIT}/identity`, body: { name: 'Next Person', email: 'broken' } },
  ]);
  expect(within(screen.getByTestId('git-field-email')).getByText('이메일 주소를 확인하세요.')).toBeTruthy();
  expect(within(screen.getByTestId('git-field-name')).queryByText('이메일 주소를 확인하세요.')).toBeNull();
  expect(screen.getByLabelText('이름').props.value).toBe('Next Person');
  expect(screen.getByLabelText('이메일').props.value).toBe('broken');
});

test('키가 없으면 만들고, 만든 공개 키를 복사한다', async () => {
  routes[`GET ${GIT}`] = () => ({ body: snapshot({ ssh: { state: 'missing', key_path: '/sample/.ssh/id_ed25519', public_key: null } }) });
  routes[`POST ${GIT}/ssh-key`] = () => ({ status: 201, body: snapshot() });
  const screen = await open();
  expect(screen.queryByText(PUBLIC_KEY)).toBeNull();
  await press(screen, 'git-create-key');

  expect(gitRequests().filter(request => request.method === 'POST').map(request => request.path)).toEqual([`${GIT}/ssh-key`]);
  expect(screen.getByText(PUBLIC_KEY)).toBeTruthy();
  await press(screen, 'git-copy-key');
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(PUBLIC_KEY);
  expect(screen.getByText('복사됨')).toBeTruthy();
});

test('접속 확인이 실패하면 까닭 문구가 보인다', async () => {
  routes[`POST ${GIT}/ssh-check`] = () => ({ body: { host: 'github.com', ok: false, reason: 'auth_failed', output: 'denied' } });
  const screen = await open();
  await press(screen, 'git-check');

  expect(gitRequests().find(request => request.path === `${GIT}/ssh-check`)?.body).toEqual({ host: 'github.com' });
  expect(screen.getByText('공개키가 저장소 서비스에 등록되어 있지 않습니다.')).toBeTruthy();
  expect(screen.queryByText('연결됨')).toBeNull();
});

test('클론은 2초 간격으로 조회해 완료와 실패를 보인다', async () => {
  jest.useFakeTimers();
  let state = job('running');
  let repos = [repo('first-repo')];
  routes[`GET ${GIT}`] = () => ({ body: snapshot({ projects: { state: 'ready', root: '/sample/projects', repos } }) });
  routes[`POST ${GIT}/clones`] = () => ({ status: 202, body: job('running') });
  routes[`GET ${GIT}/clones/clone-1`] = () => ({ body: state });
  const screen = await open();
  const polls = () => gitRequests().filter(request => request.path === `${GIT}/clones/clone-1`).length;
  const tick = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  fireEvent.changeText(screen.getByLabelText('원격 주소'), 'https://example.test/sample/next-repo.git');
  await press(screen, 'git-clone');
  expect(gitRequests().find(request => request.method === 'POST')?.body).toEqual({ url: 'https://example.test/sample/next-repo.git' });
  await tick(1900);
  expect(polls()).toBe(0);
  await tick(100);
  expect(polls()).toBe(1);

  state = job('done');
  repos = [repo('first-repo'), repo('next-repo')];
  await tick(2000);
  expect(screen.getByText('가져왔습니다: next-repo')).toBeTruthy();
  expect(screen.getByText('git@example.test:sample/next-repo.git')).toBeTruthy();
  await tick(6000);
  expect(polls()).toBe(2);

  state = job('failed', { error: { code: 'auth_failed', message: 'denied' } });
  fireEvent.changeText(screen.getByLabelText('원격 주소'), 'https://example.test/sample/next-repo.git');
  await press(screen, 'git-clone');
  await tick(2000);
  expect(screen.getByText('인증에 실패했습니다. 비공개 저장소는 SSH 주소(git@…)로 가져오세요.')).toBeTruthy();
  await tick(6000);
  expect(polls()).toBe(3);
});
