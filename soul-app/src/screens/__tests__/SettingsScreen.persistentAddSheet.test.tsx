let mockWindow = { width: 834, height: 1210, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockWindow,
}));
jest.mock('../../theme/useDeviceType', () => ({
  ...jest.requireActual('../../theme/useDeviceType'),
  useDeviceType: () => 'tabletPortrait',
}));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('../../api/client', () => ({
  createApiClient: () => new Proxy({
    listPersistentSessions: async () => ({ sessions: [], create_defaults: { node_id: 'test', preferred_agent_id: 'agent-q' } }),
  }, { get: (target, key) => (target as Record<PropertyKey, unknown>)[key] ?? (() => new Promise(() => undefined)) }),
}));
jest.mock('../../components/settings/PersistentSessionViews', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    PersistentSessionEditor: () => React.createElement(View, { testID: 'persistent-session-editor' }),
    PersistentSessionsList: () => React.createElement(View, { testID: 'persistent-session-list' }),
  };
});
jest.mock('../../components/AppModalSurface', () => ({ AppModalSurface: ({ children }: any) => <>{children}</> }));

import { act, render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { PersistentSessionProvider, usePersistentSessionHost } from '../../navigation/PersistentSessionContext';
import { useSettingsStore } from '../../store/settingsStore';
import { useAuthStore } from '../../store/authStore';

let host: ReturnType<typeof usePersistentSessionHost>;
function Probe() { host = usePersistentSessionHost(); return null; }

beforeEach(() => {
  useAuthStore.setState({ jwt: 'public.' + Buffer.from(JSON.stringify({ email: 'review@public.invalid' })).toString('base64url') + '.fixture' });
  useSettingsStore.setState({ serverUrl: 'https://public.invalid', persistentSessionDevicePrefs: {} });
});

test.each([
  [834, 1210],
  [1210, 834],
])('아이패드 %i×%i에서 영구 세션 추가 시트는 새 세션 편집기만 그리고 설정 아홉 항목 목록은 그리지 않는다', async (width, height) => {
  mockWindow = { width, height, scale: 1, fontScale: 1 };
  const screen = render(<PersistentSessionProvider><Probe /></PersistentSessionProvider>);
  await act(async () => { await host.requestEntry(jest.fn()); });

  expect(screen.getByTestId('persistent-session-editor')).toBeTruthy();
  expect(screen.queryByTestId('settings-sidebar-scroll')).toBeNull();
  expect(screen.queryByTestId('settings-category-display')).toBeNull();
  const index = screen.queryByTestId('settings-phone-index', { includeHiddenElements: true });
  expect(index === null || StyleSheet.flatten(index.props.style).display === 'none').toBe(true);
  screen.unmount();
});
