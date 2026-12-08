import { ActionSheetIOS } from 'react-native';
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
type Route = (body: any) => Reply | Promise<Reply>;
const routes: Record<string, Route> = {};
const writes: Array<{ path: string; body: any }> = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

const DEFAULT_NODE = '/api/admin/settings/default-execution-node';
const ISOLATION = '/api/admin/settings/session-isolation';

beforeEach(() => {
  jest.restoreAllMocks();
  writes.length = 0;
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    'GET /api/nodes': () => ({ body: { nodes: [
      { nodeId: 'alpha-node', status: 'connected', sessionCount: 3 },
      { nodeId: 'beta-node', status: 'connected', sessionCount: 1 },
      { nodeId: 'gone-node', status: 'disconnected', sessionCount: 0 },
    ] } }),
    'GET /api/usage/summary': () => ({ body: { nodes: [] } }),
    'GET /cogito/briefs': () => ({ body: { status: 'ok', nodes: [{ node_id: 'alpha-node', status: 'ok', data: { status: 'ok' } }] } }),
    [`GET ${DEFAULT_NODE}`]: () => ({ body: { value: { nodeId: 'gone-node' }, version: 7 } }),
    [`PUT ${DEFAULT_NODE}`]: (body: any) => ({ body: { value: body.value, version: body.expectedVersion + 1 } }),
    [`GET ${ISOLATION}`]: () => ({ body: { value: null, version: 0 } }),
    [`PUT ${ISOLATION}`]: (body: any) => ({ body: { value: body.value, version: body.expectedVersion + 1 } }),
  } satisfies Record<string, Route>);
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (method === 'PUT') writes.push({ path, body });
    return reply(await (routes[`${method} ${path}`]?.(body) ?? { body: {} }));
  }) as never;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

async function open(category: 'nodes' | 'node-placement') {
  const screen = render(<SettingsScreen category={category} />);
  await act(async () => {});
  return screen;
}

async function press(screen: ReturnType<typeof render>, testID: string) {
  await act(async () => { fireEvent.press(screen.getByTestId(testID)); });
}

test('연결 노드와 끊긴 노드가 각각 카드로 보이고 세션 수가 보인다', async () => {
  const screen = await open('nodes');
  expect(within(screen.getByTestId('node-card-alpha-node')).getByText('세션 3개')).toBeTruthy();
  expect(within(screen.getByTestId('node-card-beta-node')).getByText('세션 1개')).toBeTruthy();
  expect(within(screen.getByTestId('node-card-gone-node')).getByText('세션 0개')).toBeTruthy();
  expect(screen.getByLabelText('gone-node, 연결 안 됨')).toBeTruthy();
  expect(screen.getByLabelText('alpha-node, 연결됨')).toBeTruthy();
});

test('cogito 조회가 실패해도 노드 카드는 그대로이고 cogito 줄만 확인 못 함이다', async () => {
  routes['GET /cogito/briefs'] = () => ({ status: 403, body: { detail: 'forbidden' } });
  const screen = await open('nodes');
  for (const nodeId of ['alpha-node', 'beta-node', 'gone-node']) {
    const card = within(screen.getByTestId(`node-card-${nodeId}`));
    expect(card.getByText(nodeId)).toBeTruthy();
    expect(within(card.getByTestId(`node-cogito-${nodeId}`)).getByText('확인 못 함')).toBeTruthy();
  }
  expect(screen.queryByText('forbidden')).toBeNull();
});

test('기본 실행 노드는 끊긴 값을 표시와 함께 남기고, 자동 없는 시트에서 골라 읽은 버전으로 저장한다', async () => {
  let options: string[] = [];
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation((sheet, choose) => {
    options = [...sheet.options];
    choose(options.indexOf('beta-node'));
  });
  const screen = await open('node-placement');
  const row = () => screen.getByTestId('default-node-row');
  expect(row()).toHaveTextContent(/gone-node/);
  expect(row()).toHaveTextContent(/\(연결 안 됨\)/);

  await press(screen, 'default-node-row');
  expect(options).toEqual(['alpha-node', 'beta-node', '취소']);
  expect(row()).toHaveTextContent(/beta-node/);
  await press(screen, 'settings-scope-save');
  expect(writes).toEqual([{ path: DEFAULT_NODE, body: { value: { nodeId: 'beta-node' }, expectedVersion: 7 } }]);
});

test('격리 문서가 없으면 만들기로 빈 문서를 입력하고, 문법 오류는 저장을 막는다', async () => {
  const screen = await open('node-placement');
  await press(screen, 'isolation-create');
  const editor = () => screen.getByLabelText('격리 문서(JSON)');
  expect(JSON.parse(editor().props.value)).toEqual({
    additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [],
    nodes: {}, localMcp: [], excludedMcpServerNames: [],
  });

  fireEvent.changeText(editor(), '{ "nodes": ');
  expect(screen.getByText(/^JSON 문법 오류:/)).toBeTruthy();
  await press(screen, 'settings-scope-save');
  expect(writes).toEqual([]);
});

test('422 issues는 경로와 문구 줄로 보이고 입력한 글은 남는다', async () => {
  routes[`PUT ${ISOLATION}`] = () => ({ status: 422, body: { detail: { error: {
    code: 'SESSION_ISOLATION_INVALID', message: 'Invalid session isolation settings',
    issues: [{ path: ['nodes', 'alpha-node'], message: 'Expected an object' }, { path: ['localMcp'], message: 'Required' }],
  } } } });
  const screen = await open('node-placement');
  await press(screen, 'isolation-create');
  fireEvent.changeText(screen.getByLabelText('격리 문서(JSON)'), '{"nodes":{"alpha-node":1}}');
  await press(screen, 'settings-scope-save');
  expect(screen.getByText('nodes.alpha-node: Expected an object')).toBeTruthy();
  expect(screen.getByText('localMcp: Required')).toBeTruthy();
  expect(screen.getByLabelText('격리 문서(JSON)').props.value).toBe('{"nodes":{"alpha-node":1}}');
});

test('격리만 409면 기본 노드 저장은 남고, 새로 읽기 전에는 격리를 다시 보내지 않는다', async () => {
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation((sheet, choose) => choose(sheet.options.indexOf('alpha-node')));
  routes[`GET ${ISOLATION}`] = () => ({ body: { value: { nodes: {} }, version: 2 } });
  routes[`PUT ${ISOLATION}`] = () => ({ status: 409, body: { detail: { error: { code: 'SESSION_ISOLATION_CONFLICT', message: 'changed' } } } });
  const screen = await open('node-placement');
  await press(screen, 'default-node-row');
  fireEvent.changeText(screen.getByLabelText('격리 문서(JSON)'), '{"nodes":{},"mine":true}');
  await press(screen, 'settings-scope-save');

  expect(writes.map(write => write.path)).toEqual([DEFAULT_NODE, ISOLATION]);
  expect(screen.getByText('다른 곳에서 먼저 바뀌었습니다. 다시 불러와 주세요.')).toBeTruthy();
  expect(screen.getByTestId('isolation-reload')).toBeTruthy();
  expect(screen.getByTestId('default-node-row')).toHaveTextContent(/alpha-node/);
  expect(screen.getByText('저장했습니다.')).toBeTruthy();
  await press(screen, 'settings-scope-save');
  expect(writes).toHaveLength(2);
  expect(screen.getByLabelText('격리 문서(JSON)').props.value).toBe('{"nodes":{},"mine":true}');

  routes[`GET ${ISOLATION}`] = () => ({ body: { value: { nodes: {}, theirs: true }, version: 3 } });
  routes[`PUT ${ISOLATION}`] = (body: any) => ({ body: { value: body.value, version: 4 } });
  await press(screen, 'isolation-reload');
  fireEvent.changeText(screen.getByLabelText('격리 문서(JSON)'), '{"nodes":{}}');
  await press(screen, 'settings-scope-save');
  expect(writes[2]).toEqual({ path: ISOLATION, body: { value: { nodes: {} }, expectedVersion: 3 } });
});

test('정상 노드의 cogito 줄은 접혀 runtime 글이 없고, 누르면 그 노드만 펼쳐지며 새로 고침 뒤에도 펼친 채 남는다', async () => {
  const brief = (node_id: string) => ({ node_id, status: 'ok', data: { status: 'ok', sections: { runtime: { status: 'ok', data: {} } } } });
  routes['GET /cogito/briefs'] = () => ({ body: { status: 'ok', nodes: [brief('alpha-node'), brief('beta-node')] } });
  routes['POST /api/usage/refresh'] = () => ({ body: { nodes: [] } });
  const screen = await open('nodes');
  const runtimeOf = (nodeId: string) => within(screen.getByTestId(`node-cogito-${nodeId}`)).queryByText(/runtime\s+ok/);
  expect(runtimeOf('alpha-node')).toBeNull();
  expect(runtimeOf('beta-node')).toBeNull();

  await press(screen, 'node-cogito-toggle-alpha-node');
  expect(runtimeOf('alpha-node')).toBeTruthy();
  expect(runtimeOf('beta-node')).toBeNull();

  await press(screen, 'nodes-refresh');
  expect(runtimeOf('alpha-node')).toBeTruthy();
  expect(runtimeOf('beta-node')).toBeNull();
});
