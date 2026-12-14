import { StyleSheet } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

let mockDimensions = { width: 390, height: 844, scale: 3, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDimensions }));
const mockOpen = jest.fn();
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn(), openAuthSessionAsync: (...args: unknown[]) => mockOpen(...args) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', digestStringAsync: jest.fn(async () => 'hash+/='), CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, CryptoEncoding: { BASE64: 'base64' } }));
import { LoginScreen } from '../LoginScreen';
import { useSettingsStore } from '../../store/settingsStore';
import { useAuthStore } from '../../store/authStore';
import { appI18n } from '../../i18n/appI18n';

beforeEach(() => {
  mockDimensions = { width: 390, height: 844, scale: 3, fontScale: 1 };
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  useAuthStore.setState({ jwt: null });
  mockOpen.mockReset();
  global.fetch = jest.fn(async (input: RequestInfo | URL) => String(input).endsWith('/api/auth/config')
    ? { ok: true, json: async () => ({ oidcProviders: [{ id: 'provider', name: 'Example' }] }) }
    : { ok: true, json: async () => ({ token: 'dashboard-token' }) }) as jest.Mock;
});
afterEach(async () => { await appI18n.changeLanguage('ko'); jest.restoreAllMocks(); });

test.each([['en', 'Sign in with Example'], ['ja', 'Exampleでログイン'], ['zh-Hans', '使用Example登录']] as const)('%s translates the login screen', async (language, label) => {
  await appI18n.changeLanguage(language);
  const screen = render(<LoginScreen />);
  expect(await screen.findByText(label)).toBeTruthy();
  expect(JSON.stringify(screen.toJSON())).not.toMatch(/[가-힣]/);
});

test('opens generic OIDC and exchanges the one-time code with the verifier', async () => {
  mockOpen.mockResolvedValue({ type: 'success', url: 'soulstream://oauth?code=one-time' });
  const screen = render(<LoginScreen />);
  fireEvent.press(await screen.findByTestId('login-action'));
  await waitFor(() => expect(useAuthStore.getState().jwt).toBe('dashboard-token'));
  expect(mockOpen).toHaveBeenCalledWith(expect.stringContaining('/api/auth/oidc/provider/start?native_challenge='), 'soulstream://oauth');
  expect(global.fetch).toHaveBeenCalledWith('https://soul.test/api/auth/oidc/native/exchange', expect.objectContaining({ method: 'POST', body: expect.stringContaining('one-time') }));
});

test('shows a retryable browser error', async () => {
  mockOpen.mockRejectedValueOnce(new Error('브라우저 실패'));
  const screen = render(<LoginScreen />);
  fireEvent.press(await screen.findByTestId('login-action'));
  expect((await screen.findByText('브라우저 실패')).props.accessibilityRole).toBe('alert');
  expect(screen.getByTestId('login-action').props.accessibilityState.disabled).toBe(false);
});

test('retries loading providers after a server error', async () => {
  const fetchMock = jest.fn()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ oidcProviders: [{ id: 'provider', name: 'Example' }] }) });
  global.fetch = fetchMock;
  const screen = render(<LoginScreen />);
  fireEvent.press(await screen.findByText('다시 시도'));
  expect(await screen.findByTestId('login-action')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test.each([
  ['phone/fontScale1', { width: 390, height: 844, scale: 3, fontScale: 1 }, 44],
  ['iPad/fontScale2', { width: 1024, height: 1366, scale: 2, fontScale: 2 }, 48],
] as const)('%s login keeps semantic inset, natural title expansion and hit target', async (_label, dimensions, hitTarget) => {
  mockDimensions = dimensions;
  const screen = render(<LoginScreen />);
  const action = StyleSheet.flatten((await screen.findByTestId('login-action')).props.style);
  const container = StyleSheet.flatten(screen.getByTestId('login-safe-area').props.style);
  expect(container).toMatchObject({ paddingHorizontal: 20 });
  expect(container).not.toHaveProperty('height');
  expect(action.minWidth).toBeGreaterThanOrEqual(hitTarget);
  expect(action.minHeight).toBeGreaterThanOrEqual(hitTarget);
  expect(action).not.toHaveProperty('height');
  expect(screen.getByText('Soulstream').props.allowFontScaling).not.toBe(false);
});
