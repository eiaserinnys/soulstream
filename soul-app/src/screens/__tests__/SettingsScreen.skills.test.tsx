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
const requests: string[] = [];

const reply = ({ status = 200, body }: Reply) => ({
  ok: status < 400, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

const finding = (code: string, level: string) => ({ code, level, message: `${code} sample message` });
const lint = (findings: unknown[]) => ({ body_chars: 10, links: [], called_by: [], block_counts: {}, agent_count: 0, findings });
const skill = (name: string, findings: unknown[]) => ({
  name, description: `${name} description`, entry_node_id: `${name}-entry`, entry_card_id: `${name}-card`,
  body_node_id: `${name}-body`, lint: lint(findings),
});
const guides = (uploadedAt: string) => ({
  skills: [
    skill('alpha-quiet', []),
    skill('beta-wide', []),
    skill('gamma-warning', [finding('W1', 'warning')]),
    skill('delta-error', [finding('E1', 'error')]),
    skill('epsilon-info', [finding('I1', 'info')]),
  ],
  catalogs: [],
  report: { generated_at: uploadedAt, uploaded_at: uploadedAt, uploaded_by_session_id: null, verify_job_id: 'job-sample', findings: [] },
});

const document = (name: string, node = `${name}-entry`) => ({ node_id: node, card_id: `${name}-card`, title: name, depth: 0, chars: 20 });
const source = (title: string, mode: string, documents: unknown[]) => ({
  node_id: `${title}-node`, title, parent_title: 'Parent', origin: { kind: 'profile' }, applies_when: null,
  mode, depth: 0, chars: 20, token_estimate: null, status: 'ok', documents,
});
const profile = (id: string, sources: unknown[]) => ({ agent_id: id, display_name: `Profile ${id}`, source: 'db', status: 'ok', error: null, sources });
const overview = {
  node_id: 'node-sample', collected_at: null,
  profiles: [
    profile('one', [
      source('With body', 'full', [document('beta-wide'), { node_id: 'beta-wide-body', card_id: null, title: 'body', depth: 1, chars: 40 }]),
      source('Entry only', 'full', [document('delta-error')]),
      source('Titles only', 'titles', [document('beta-wide')]),
    ]),
    profile('two', [source('Entry only', 'full', [document('beta-wide')])]),
  ],
};

const LIST = 'GET /api/skill-guides';
const OVERVIEW = 'GET /api/nodes/node-sample/agents/context-overview';
const VERIFY = 'POST /api/skill-guides/verify';
const count = (route: string) => requests.filter(request => request === route).length;

beforeEach(() => {
  requests.length = 0;
  for (const key of Object.keys(routes)) delete routes[key];
  Object.assign(routes, {
    'GET /api/auth/status': () => ({ body: { authenticated: true, user: { isAdmin: true } } }),
    [LIST]: () => ({ body: guides('2026-01-01T00:00:00Z') }),
    'GET /api/nodes': () => ({ body: { nodes: [{ nodeId: 'node-sample', status: 'connected' }] } }),
    [OVERVIEW]: () => ({ body: overview }),
    'GET /api/skill-guides/beta-wide/body': () => ({ body: { name: 'beta-wide', body_node_id: 'beta-wide-body', markdown: '# Sample body text' } }),
    [VERIFY]: () => ({ status: 202, body: { job_id: 'job-sample' } }),
  });
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
    requests.push(route);
    return reply(routes[route]?.() ?? { body: {} });
  }) as never;
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

afterEach(() => { jest.useRealTimers(); });

async function open() {
  const screen = render(<SettingsScreen />);
  await act(async () => {});
  await act(async () => { fireEvent.press(screen.getByTestId('settings-category-skill-catalog')); });
  return screen;
}

type Screen = ReturnType<typeof render>;
const rowNames = (screen: Screen) => screen.getAllByTestId(/^skill-catalog-row-/)
  .map(row => String(row.props.testID).replace('skill-catalog-row-', ''))
  .filter((name, index, all) => all.indexOf(name) === index);
const press = (screen: Screen, testID: string) => act(async () => { fireEvent.press(screen.getByTestId(testID)); });

test('관리자에게만 항목이 보이고, 목록은 진단 무게, 프로필 수, 이름 순이며 경고 거르기가 경고 없는 것을 뺀다', async () => {
  const screen = await open();
  expect(rowNames(screen)).toEqual(['delta-error', 'gamma-warning', 'epsilon-info', 'beta-wide', 'alpha-quiet']);
  await act(async () => { fireEvent(screen.getByTestId('skill-warnings-only'), 'valueChange', true); });
  expect(rowNames(screen)).toEqual(['delta-error', 'gamma-warning']);
  screen.unmount();

  routes['GET /api/auth/status'] = () => ({ body: { authenticated: true, user: { isAdmin: false } } });
  const member = render(<SettingsScreen />);
  await act(async () => {});
  expect(member.queryByTestId('settings-category-skill-catalog')).toBeNull();
});

test('상세는 본문과 실린 방식을 보이고, 컨텍스트 개요가 실패하면 목록은 남고 쓰이는 곳에 다시 시도가 있다', async () => {
  const screen = await open();
  await press(screen, 'skill-catalog-row-beta-wide');
  expect(within(screen.getByTestId('skill-detail')).getByText('# Sample body text')).toBeTruthy();
  await press(screen, 'settings-segment-skill-pane-usage');
  const usage = within(screen.getByTestId('skill-usage'));
  expect(usage.getByText('본문까지')).toBeTruthy();
  expect(usage.getByText('이름과 설명만')).toBeTruthy();
  expect(usage.getByText('제목만')).toBeTruthy();
  screen.unmount();

  routes[OVERVIEW] = () => ({ status: 503, body: {} });
  const failing = await open();
  expect(rowNames(failing)).toHaveLength(5);
  await press(failing, 'skill-catalog-row-beta-wide');
  await press(failing, 'settings-segment-skill-pane-usage');
  expect(failing.getByText('프로필을 모으지 못했습니다.')).toBeTruthy();
  expect(failing.getByText('다시 시도')).toBeTruthy();
  routes[OVERVIEW] = () => ({ body: overview });
  await press(failing, 'skill-usage-retry');
  expect(within(failing.getByTestId('skill-usage')).getByText('본문까지')).toBeTruthy();
});

test('다시 검증은 202면 15초마다 읽다가 보고가 바뀌거나 항목을 떠나면 멈추고, 409면 작업이 없다고 알린다', async () => {
  jest.useFakeTimers();
  const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const screen = await open();
  await press(screen, 'skill-catalog-verify');
  expect(screen.getByText('검증 중')).toBeTruthy();
  const entered = count(LIST);
  await advance(15_000);
  expect(count(LIST)).toBe(entered + 1);
  routes[LIST] = () => ({ body: guides('2026-01-02T00:00:00Z') });
  await advance(15_000);
  expect(count(LIST)).toBe(entered + 2);
  expect(screen.getByText('다시 검증')).toBeTruthy();
  await advance(60_000);
  expect(count(LIST)).toBe(entered + 2);

  await press(screen, 'skill-catalog-verify');
  await press(screen, 'settings-modal-back');
  const left = count(LIST);
  await advance(60_000);
  expect(count(LIST)).toBe(left);

  routes[VERIFY] = () => ({ status: 409, body: { error: 'no_verify_job' } });
  await press(screen, 'settings-category-skill-catalog');
  await press(screen, 'skill-catalog-verify');
  expect(screen.getByText('검증 작업이 없습니다')).toBeTruthy();
});
