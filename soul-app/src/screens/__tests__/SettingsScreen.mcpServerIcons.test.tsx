import { act, fireEvent, render } from '@testing-library/react-native';
import { appDictionaries } from '../../../../packages/i18n/src/app';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SettingsScreen } from '../SettingsScreen';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true, default: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
jest.mock('../../theme/useDeviceType', () => ({
  TABLET_BREAKPOINT: 600, useDeviceType: () => 'phone', deviceTypeToBaseKey: () => 'phone',
}));
const mockPick = jest.fn();
jest.mock('../../hooks/attachmentPickers', () => ({ ImagePicker: {
  MediaTypeOptions: { Images: 'images' },
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchImageLibraryAsync: (...args: unknown[]) => mockPick(...args),
} }));

const words = appDictionaries.ko;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const upload = { ref: 'sample-ref', content_hash: 'sample-hash', url: '/sample.png' };
const brands = [
  { slug: 'sampleone', title: 'Sample One', hex: '123456' },
  { slug: 'other', title: 'Other Brand', hex: 'abcdef' },
];
let requests: { method: string; path: string; body: any }[];
let config: any;
let brandFail: boolean;
let uploadFail: boolean;
let serial = 0;
const response = (body: unknown, status = 200) => ({
  ok: status < 400, status, statusText: '', headers: { get: () => 'application/json' },
  json: async () => body, text: async () => JSON.stringify(body),
});

beforeEach(() => {
  requests = [];
  brandFail = false;
  uploadFail = false;
  mockPick.mockReset();
  config = { current_revision: 1, profiles: [], secrets: [], bindings: [],
    managed_nodes: [{ node_id: 'node-a', connected: true, applied_revision: 1 }],
    servers: [
      { id: 'sampleone', name: 'Sample One', type: 'streamable_http', config: { url: 'https://example.invalid' }, node_scope: ['node-a'], node_overrides: {}, icon: { kind: 'symbol', name: 'search', color: 'node-user' }, version: 1 },
      { id: 'sample-empty', name: 'Empty', type: 'streamable_http', config: { url: 'https://example.invalid' }, node_scope: ['node-a'], node_overrides: {}, icon: null, version: 1 },
    ] };
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, body });
    if (path === '/api/auth/status') return response({ authenticated: true, user: { isAdmin: true } });
    if (path === '/api/mcp/config') return response(config);
    if (path === '/brand-icons/index.json') return response(brandFail ? {} : brands, brandFail ? 500 : 200);
    if (path === '/api/mcp/server-icons') return response(uploadFail ? {} : upload, uploadFail ? 400 : 200);
    if (method === 'PUT' && path.startsWith('/api/mcp/servers/')) {
      const id = path.split('/').pop();
      const server = { ...config.servers.find((item: any) => item.id === id), ...body, version: 2 };
      config = { ...config, servers: config.servers.map((item: any) => item.id === id ? server : item) };
      return response({ current_revision: 2, server });
    }
    return response({});
  }) as never;
  useSettingsStore.setState({ serverUrl: `https://sample-${serial++}.test` });
  useAuthStore.setState({ jwt: 'native-jwt' });
});

type Screen = ReturnType<typeof render>;
async function press(screen: Screen, id: string) { await act(async () => { fireEvent.press(screen.getByTestId(id)); }); }
async function open(id = 'sampleone') {
  const screen = render(<SettingsScreen category={'mcp' as never}/>);
  await act(async () => {});
  await press(screen, `mcp-server-row-${id}`);
  await press(screen, 'mcp-choose-icon');
  return screen;
}
async function mode(screen: Screen, value: string) {
  await press(screen, `settings-segment-mcp-icon-mode-${value}`);
  if (value === 'symbol') fireEvent(screen.getByTestId('mcp-icon-grid-container'), 'layout', { nativeEvent: { layout: { width: 328, height: 0, x: 0, y: 0 } } });
}
const savedIcon = () => requests.find(item => item.method === 'PUT')?.body.icon;
const uploads = () => requests.filter(item => item.path === '/api/mcp/server-icons');
async function save(screen: Screen) { await press(screen, 'mcp-icon-close'); await press(screen, 'settings-scope-save'); }

test('기호와 색을 골라 저장하고 색만 고르면 plug가 된다', async () => {
  let screen = await open();
  await mode(screen, 'symbol');
  await press(screen, 'mcp-icon-symbol-database');
  await press(screen, 'mcp-icon-color-node-tool');
  await save(screen);
  expect(savedIcon()).toEqual({ kind: 'symbol', name: 'database', color: 'node-tool' });
  screen.unmount();
  requests = [];
  screen = await open('sample-empty');
  await mode(screen, 'symbol');
  await press(screen, 'mcp-icon-color-node-tool');
  await save(screen);
  expect(savedIcon()).toEqual({ kind: 'symbol', name: 'plug', color: 'node-tool' });
});

test('브랜드 제안과 검색, 재진입 캐시와 저장', async () => {
  const screen = await open();
  await mode(screen, 'brand');
  expect(requests.filter(item => item.path === '/brand-icons/index.json')).toHaveLength(1);
  expect(screen.getByTestId('mcp-icon-brand-sampleone')).toBeTruthy();
  fireEvent.changeText(screen.getByTestId('mcp-brand-search'), 'Other');
  expect(screen.getByText('Other Brand')).toBeTruthy();
  expect(screen.queryByTestId('mcp-icon-brand-sampleone')).toBeNull();
  await press(screen, 'mcp-icon-brand-other');
  await press(screen, 'mcp-icon-close');
  await press(screen, 'mcp-choose-icon');
  await mode(screen, 'brand');
  expect(requests.filter(item => item.path === '/brand-icons/index.json')).toHaveLength(1);
  await save(screen);
  expect(savedIcon()).toEqual({ kind: 'brand', slug: 'other', hex: '#abcdef' });
});

test('브랜드 목록 실패 후에도 기호를 저장한다', async () => {
  brandFail = true;
  const screen = await open();
  await mode(screen, 'brand');
  expect(screen.getByText(words.mcp.brandLoadFailed)).toBeTruthy();
  await press(screen, 'mcp-icon-close');
  await press(screen, 'mcp-choose-icon');
  await mode(screen, 'brand');
  expect(requests.filter(item => item.path === '/brand-icons/index.json')).toHaveLength(2);
  brandFail = false;
  await press(screen, 'mcp-brand-retry');
  expect(requests.filter(item => item.path === '/brand-icons/index.json')).toHaveLength(3);
  expect(screen.queryByText(words.mcp.brandLoadFailed)).toBeNull();
  expect(screen.getByTestId('mcp-icon-brand-sampleone')).toBeTruthy();
  await mode(screen, 'symbol');
  await press(screen, 'mcp-icon-symbol-database');
  await save(screen);
  expect(savedIcon()).toEqual({ kind: 'symbol', name: 'database', color: 'node-user' });
});

test('머리글자로 되돌려 null을 저장한다', async () => {
  const screen = await open();
  await press(screen, 'mcp-icon-initial');
  await save(screen);
  expect(savedIcon()).toBeNull();
});

test('PNG를 올려 응답을 저장하고 크기 초과와 GIF는 요청 전에 거절한다', async () => {
  mockPick.mockResolvedValue({ canceled: false, assets: [{ uri: 'sample.png', base64: png }] });
  const screen = await open();
  await mode(screen, 'upload');
  await press(screen, 'mcp-icon-upload');
  expect(uploads().map(item => item.body)).toEqual([{ data_base64: png }]);
  await save(screen);
  expect(savedIcon()).toEqual({ kind: 'upload', ...upload });
  screen.unmount();
  requests = [];
  const next = await open('sample-empty');
  await mode(next, 'upload');
  for (const base64 of [png + 'A'.repeat(350000), 'R0lGODdh']) {
    mockPick.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'sample', base64 }] });
    await press(next, 'mcp-icon-upload');
    expect(next.getAllByText(words.mcp.imageLimits)).toHaveLength(1);
  }
  expect(uploads()).toHaveLength(0);
});

test('올리기 400은 오류를 보이고 초안은 바꾸지 않는다', async () => {
  uploadFail = true;
  mockPick.mockResolvedValue({ canceled: false, assets: [{ uri: 'sample.png', base64: png }] });
  const screen = await open();
  await mode(screen, 'upload');
  await press(screen, 'mcp-icon-upload');
  expect(screen.getByText(words.mcp.uploadFailed)).toBeTruthy();
  expect(screen.getByTestId('settings-scope-save').props.accessibilityState.disabled).toBe(true);
});
