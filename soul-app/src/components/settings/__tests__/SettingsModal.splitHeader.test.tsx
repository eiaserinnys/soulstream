import { StyleSheet } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { SettingsModal } from '../SettingsModal';
import { createApiClient } from '../../../api/client';
import { useAuthStore } from '../../../store/authStore';
import { useSettingsStore } from '../../../store/settingsStore';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('../../../api/client', () => ({ createApiClient: jest.fn() }));
let mockDeviceType = 'tabletLandscape';
let mockDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDimensions }));
jest.mock('../../../theme/useDeviceType', () => ({ TABLET_BREAKPOINT: 600, useDeviceType: () => mockDeviceType, deviceTypeToBaseKey: (type: string) => type === 'phone' ? 'phone' : 'tablet' }));
const api = {
  listNodes: jest.fn().mockResolvedValue({ nodes: [] }),
  listNodeAgents: jest.fn().mockResolvedValue({ agents: [] }),
  listModelPresets: jest.fn().mockResolvedValue({ model_presets: [] }),
  getConfig: jest.fn().mockResolvedValue({ mode: 'single' }),
  getAuthStatus: jest.fn().mockResolvedValue({ authenticated: true, user: { isAdmin: true } }),
  listRecurringJobs: jest.fn().mockResolvedValue({ jobs: [] }),
};
beforeEach(() => {
  jest.clearAllMocks(); jest.mocked(createApiClient).mockReturnValue(api as any);
  useSettingsStore.setState({ serverUrl: 'https://settings.test' });
  useAuthStore.setState({ jwt: null });
});

async function open(device: string, width: number, height: number) {
  mockDeviceType = device;
  mockDimensions = { width, height, scale: 1, fontScale: 1 };
  const screen = render(<SettingsModal visible onClose={jest.fn()} />);
  await act(async () => {});
  fireEvent(screen.getByTestId('settings-safe-area'), 'layout', { nativeEvent: { layout: { width } } });
  return screen;
}

test('the wide layout splits the header into a list column header and a detail column header', async () => {
  const screen = await open('tabletLandscape', 1210, 834);
  const headerRow = screen.getByTestId('settings-header-row');
  const sidebarCell = within(headerRow).getByTestId('settings-header-sidebar-cell');
  const detailCell = within(headerRow).getByTestId('settings-header-detail-cell');
  expect(StyleSheet.flatten(sidebarCell.props.style).width).toBe(StyleSheet.flatten(screen.getByTestId('settings-sidebar-scroll').props.style).width);
  const sidebarHeader = within(sidebarCell).getByTestId('settings-sidebar-header');
  expect(sidebarHeader).toHaveTextContent('설정', { exact: true });
  expect(sidebarHeader.props.accessibilityRole).toBe('header');
  expect(within(sidebarCell).queryByTestId('settings-modal-header')).toBeNull();
  const detailHeader = within(detailCell).getByTestId('settings-modal-header');
  expect(detailHeader).toHaveTextContent('화면과 배경');
  expect(within(detailHeader).getByLabelText('설정 닫기')).toBeTruthy();
  expect(screen.getAllByTestId('settings-modal-header')).toHaveLength(1);

  fireEvent.press(screen.getByTestId('settings-category-recurring-jobs'));
  fireEvent.press(await screen.findByText('새 작업'));
  await act(async () => {});
  expect(within(screen.getByTestId('settings-modal-header')).getByLabelText('반복 작업 이전 화면으로 돌아가기')).toBeTruthy();
  expect(within(screen.getByTestId('settings-sidebar-header')).queryByLabelText('반복 작업 이전 화면으로 돌아가기')).toBeNull();
  expect(screen.getByTestId('settings-sidebar-header')).toHaveTextContent('설정', { exact: true });
});

test('the phone layout keeps one header without a list column header', async () => {
  const screen = await open('phone', 390, 844);
  expect(screen.queryByTestId('settings-sidebar-header')).toBeNull();
  expect(screen.getByTestId('settings-modal-header')).toHaveTextContent('설정');
});
