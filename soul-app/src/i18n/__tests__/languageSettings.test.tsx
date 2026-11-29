import { act, fireEvent, render } from '@testing-library/react-native';
import { Alert, Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { resolveLanguage } from '../../../../packages/i18n/src/app';
import { createPreferencesEndpoints, DEFAULT_USER_PREFERENCES } from '../../api/preferencesEndpoints';
import { DisplaySettingsSection } from '../../components/settings/DisplaySettingsSection';
import { SettingsCategorySidebar } from '../../components/settings/SettingsCategorySidebar';
import { useSettingsStore } from '../../store/settingsStore';
import { useAuthStore } from '../../store/authStore';
import { AppLanguageProvider } from '../AppLanguageProvider';
import { appI18n, applyAccountLanguage, getAppLanguage, restoreAccountLanguage } from '../appI18n';

const mockAuthFetch = jest.fn();
jest.mock('../../api/client', () => ({
  createApiClient: () => require('../../api/preferencesEndpoints').createPreferencesEndpoints({
    base: 'https://soul.test',
    authFetch: mockAuthFetch,
    readJson: (response: { json(): Promise<unknown> }) => response.json(),
  }),
}));

function display() {
  return <DisplaySettingsSection
    flattened={false} appearance="dark" wallpaper={{ mode: 'bokeh' }}
    wallpaperPreviewSource={null} savingBackground={false}
    onAppearanceChange={() => undefined} onWallpaperModeChange={() => undefined}
    onPickBackground={() => undefined} onResetBackground={() => undefined}
  />;
}

beforeEach(() => {
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  mockAuthFetch.mockReset();
});

afterEach(async () => {
  useAuthStore.getState().clear();
  await AsyncStorage.clear();
  await appI18n.changeLanguage('ko');
  jest.restoreAllMocks();
});

test.each(['logout', 'switch accounts'] as const)('%s clears the stored account language', async (action) => {
  const view = render(<AppLanguageProvider><Text>Ready</Text></AppLanguageProvider>);
  await view.findByText('Ready');
  const token = (email: string) => `header.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.signature`;
  useAuthStore.getState().setJwt(token('first@example.test'));
  applyAccountLanguage('ja');
  expect(await AsyncStorage.getItem('last-account-language')).toBe('ja');
  if (action === 'logout') useAuthStore.getState().clear();
  else useAuthStore.getState().setJwt(token('second@example.test'));

  expect(await AsyncStorage.getItem('last-account-language')).toBeNull();
  expect(getAppLanguage()).toBe('ko');
  await restoreAccountLanguage();
  expect(getAppLanguage()).toBe('ko');
});

test.each([
  ['ja', 'zh-CN', 'ja'],
  [undefined, 'zh-CN', 'zh-Hans'],
  [undefined, 'unknown', 'en'],
])('resolves account %s and device %s as %s', (account, device, expected) => {
  expect(resolveLanguage(account, [device])).toBe(expected);
});

test('restores the last account language and replaces it with the server language', async () => {
  applyAccountLanguage('ja');
  await appI18n.changeLanguage('ko');
  await restoreAccountLanguage();
  expect(getAppLanguage()).toBe('ja');
  applyAccountLanguage('zh-Hans');
  expect(getAppLanguage()).toBe('zh-Hans');
  await appI18n.changeLanguage('ko');
  await restoreAccountLanguage();
  expect(getAppLanguage()).toBe('zh-Hans');
});

test('selecting a language rerenders settings immediately and writes just that key', async () => {
  let finish!: () => void;
  mockAuthFetch.mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ json: async () => ({ preferences: { language: 'ja' } }) });
  }));
  const screen = render(display());
  expect(screen.getByText('언어')).toBeTruthy();
  fireEvent.press(screen.getByTestId('settings-segment-language-ja'));
  expect(screen.getByText('言語')).toBeTruthy();
  expect(mockAuthFetch).toHaveBeenCalledWith('https://soul.test/api/user/preferences', expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ language: 'ja' }),
  }));
  await act(async () => finish());
});

test('a rejected language write restores the previous language and alerts the user', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockAuthFetch.mockRejectedValueOnce(new Error('offline'));
  const screen = render(display());
  await act(async () => fireEvent.press(screen.getByTestId('settings-segment-language-en')));
  expect(screen.getByText('언어')).toBeTruthy();
  expect(alert).toHaveBeenCalledWith('언어를 저장하지 못했습니다. 다시 시도해 주세요.');
});

test('saving display settings omits language even when the reader supplied it', async () => {
  mockAuthFetch.mockResolvedValue({ json: async () => ({ preferences: { ...DEFAULT_USER_PREFERENCES, language: 'en' } }) });
  const api = createPreferencesEndpoints({
    base: 'https://soul.test', authFetch: mockAuthFetch,
    readJson: async <T,>(response: Response) => response.json() as Promise<T>,
    requireOk: async () => undefined,
    buildQuery: () => '',
  });
  const response = await api.getUserPreferences();
  expect(response.preferences.language).toBe('en');
  await api.putUserPreferences(response.preferences);
  expect(JSON.parse(mockAuthFetch.mock.calls[1][1].body)).toEqual({
    ...DEFAULT_USER_PREFERENCES, clearBackground: false,
  });
});

test.each([
  ['en', 'Display and background'],
  ['ja', '画面と背景'],
  ['zh-Hans', '显示与背景'],
] as const)('%s translates the settings categories', async (language, label) => {
  await appI18n.changeLanguage(language);
  const screen = render(<SettingsCategorySidebar selected="display" showAdmin compact onSelect={() => undefined} />);
  expect(screen.getByText(label)).toBeTruthy();
  expect(JSON.stringify(screen.toJSON())).not.toMatch(/[가-힣]/);
});
