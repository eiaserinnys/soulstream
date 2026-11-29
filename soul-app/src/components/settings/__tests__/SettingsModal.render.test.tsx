import React from 'react';
import { Alert, Modal, StyleSheet, Text } from 'react-native';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { useTokens } from '../../../theme';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
let mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDimensions }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('../../../api/client', () => ({ createApiClient: jest.fn() }));
import { SettingsSurface } from '../SettingsSurface';
import { SettingsModal } from '../SettingsModal';
import { createApiClient } from '../../../api/client';
import { useAuthStore } from '../../../store/authStore';
import { useSettingsStore } from '../../../store/settingsStore';
const api = {
  listNodes: jest.fn().mockResolvedValue({ nodes: [] }),
  listRecurringJobs: jest.fn().mockResolvedValue({ jobs: [] }),
  listNodeAgents: jest.fn().mockResolvedValue({ agents: [] }),
  listModelPresets: jest.fn().mockResolvedValue({ model_presets: [] }),
  getConfig: jest.fn().mockResolvedValue({ mode: 'single' }), getAuthStatus: jest.fn().mockResolvedValue({ authenticated: true, user: { isAdmin: true } }) };
beforeEach(() => { mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 }; jest.mocked(createApiClient).mockReturnValue(api as any); useAuthStore.setState({ jwt: null }); useSettingsStore.setState({ serverUrl: '' }); });
test('iPad page sheet bounds sibling sidebar/detail beneath its header', () => {
  mockDimensions.width = 1024;
  const screen = render(<SettingsModal visible onClose={jest.fn()}/>);
  expect(screen.UNSAFE_getByType(Modal).props.presentationStyle).toBe('pageSheet');
  expect(screen.getByTestId('settings-sidebar-scroll')).toBeTruthy();
  expect(screen.getByText('기록과 관리')).toBeTruthy();
  expect(screen.getByTestId('settings-detail-display')).toBeTruthy();
  expect(screen.getAllByTestId('settings-modal-header')).toHaveLength(1);
  expect(screen.getByTestId('settings-safe-area').props.edges).toEqual({
    top: 'off',
    right: 'off',
    bottom: 'off',
    left: 'off',
  });
  expect(screen.getByTestId('settings-modal-safe-area').props.edges).toEqual({
    top: 'off',
    right: 'additive',
    bottom: 'off',
    left: 'additive',
  });
  for (const column of ['settings-header-sidebar-cell', 'settings-header-detail-cell']) {
    expect(screen.getByTestId(column).props.edges).toEqual({ top: 'additive', right: 'off', bottom: 'off', left: 'off' });
  }
  expect(screen.getByTestId('settings-section-display').findAllByType(Text).some(text => text.props.children === '화면과 배경')).toBe(false);
  for (const surface of screen.UNSAFE_getAllByType(SettingsSurface)) expect(surface.props.flattened).toBe(true);
  expect(screen.UNSAFE_getByType(Modal).props.supportedOrientations).toEqual(['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']);
});
test('compact width opens the index, then returns from a detail without closing', () => {
  const onClose = jest.fn(); const screen = render(<SettingsModal visible onClose={onClose}/>);
  expect(screen.getByTestId('settings-phone-index')).toBeTruthy();
  fireEvent.press(screen.getByTestId('settings-category-connection'));
  expect(screen.getByTestId('settings-server-input')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('모든 설정으로 돌아가기'));
  expect(screen.getByTestId('settings-phone-index')).toBeTruthy(); expect(onClose).not.toHaveBeenCalled();
});

test('compact settings sheet keeps its index and save footer above the bottom inset', () => {
  const screen = render(<SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 24, left: 0, right: 0 }}>
    <SettingsModal visible onClose={jest.fn()} />
  </SafeAreaInsetsContext.Provider>);
  const index = screen.getByTestId('settings-phone-index');
  const padded = StyleSheet.flatten(index.props.contentContainerStyle).paddingBottom;
  screen.rerender(<SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
    <SettingsModal visible onClose={jest.fn()} />
  </SafeAreaInsetsContext.Provider>);
  expect(padded - StyleSheet.flatten(index.props.contentContainerStyle).paddingBottom).toBe(24);
  screen.rerender(<SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 24, left: 0, right: 0 }}>
    <SettingsModal visible onClose={jest.fn()} />
  </SafeAreaInsetsContext.Provider>);
  fireEvent.press(screen.getByTestId('settings-category-connection'));
  expect(StyleSheet.flatten(screen.getByTestId('settings-active-footer').parent!.parent!.props.style).paddingBottom).toBe(24);
});

test('the open-on-start switch writes an account and server local preference immediately', async () => {
  const payload = Buffer.from(JSON.stringify({ email: 'review@example.com', sub: 'review@example.com', exp: 2_000_000_000 })).toString('base64url');
  useAuthStore.setState({ jwt: `header.${payload}.signature` });
  useSettingsStore.setState({ serverUrl: 'https://soul.test', persistentSessionDevicePrefs: {} } as never);
  const screen = render(<SettingsModal visible onClose={jest.fn()}/>);
  fireEvent.press(screen.getByTestId('settings-category-display'));
  const toggle = screen.getByTestId('settings-persistent-session-open-on-start');
  expect(toggle.props.value).toBe(false);
  fireEvent(toggle, 'valueChange', true);
  await act(async () => {});
  screen.unmount();

  expect(useSettingsStore.getState().getPersistentSessionDevicePreference('https://soul.test', 'review@example.com'))
    .toEqual({
      openOnStart: true,
      lastSessionId: null,
      collapsedTaskGroups: ['todo'],
      showWeeklyUsage: false,
      weeklyUsageNodeSelection: null,
    });
});

import { LayoutContinuityProvider, useLayoutContinuity } from '../../../navigation/LayoutContinuityContext';
import { SETTINGS_WORKSPACE_CONTINUITY_KEY } from '../../../navigation/settingsWorkspaceContinuity';
import { SettingsScreen } from '../../../screens/SettingsScreen';

test('settings remount restores the recurring editor, name and prompt; discard clears both fields', async () => {
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  let memory!: ReturnType<typeof useLayoutContinuity>;
  function Seed() {
    const continuity = useLayoutContinuity();
    memory = continuity;
    React.useEffect(() => {
      continuity.setViewState(SETTINGS_WORKSPACE_CONTINUITY_KEY, {
        category: 'recurring-jobs', jobs: { kind: 'editor' }, persistent: { kind: 'list' },
      });
    }, [continuity]);
    return null;
  }
  const shell = (shown: boolean, explicit = false) => <LayoutContinuityProvider><Seed />
    {shown ? explicit ? <SettingsScreen category="connection" /> : <SettingsModal visible onClose={jest.fn()} /> : null}
  </LayoutContinuityProvider>;
  const view = render(shell(false));
  await act(async () => { view.rerender(shell(true)); });
  await waitFor(() => expect(view.getByLabelText('작업 내용').props.editable).toBe(true));
  fireEvent.changeText(view.getByLabelText('작업 이름'), '접어도 남는 작업');
  fireEvent.changeText(view.getByLabelText('작업 내용'), '접어도 남는 내용');
  await act(async () => { view.rerender(shell(false)); });
  mockDimensions = { ...mockDimensions, width: 669, height: 951 };
  await act(async () => { view.rerender(shell(true)); });
  expect(view.getByLabelText('작업 이름').props.value).toBe('접어도 남는 작업');
  expect(view.getByLabelText('작업 내용').props.value).toBe('접어도 남는 내용');
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  fireEvent.press(view.getByLabelText('변경 버리기'));
  const discard = alert.mock.calls[0][2]?.find(button => button.style === 'destructive');
  expect(discard).toBeDefined();
  act(() => { discard?.onPress?.(); });
  expect(view.getByLabelText('작업 이름').props.value).toBe('');
  expect(view.getByLabelText('작업 내용').props.value).toBe('');
  expect(memory.getViewState(JSON.stringify(['recurring-job-editor-draft', 'new']))).toBeUndefined();
  alert.mockRestore();
  await act(async () => { view.rerender(shell(false)); });
  await act(async () => { view.rerender(shell(true)); });
  expect(view.getByLabelText('작업 이름').props.value).toBe('');
  expect(view.getByLabelText('작업 내용').props.value).toBe('');
  await act(async () => { view.rerender(shell(false)); });
  await act(async () => { view.rerender(shell(true, true)); });
  expect(view.getByTestId('settings-server-input')).toBeTruthy();
  view.unmount();
});

test('변경 버리기 보조 단추는 link 글자를 쓴다', async () => {
  useSettingsStore.setState({ serverUrl: 'https://soul.test' });
  const tokens = renderHook(() => useTokens()).result.current;
  const screen = render(<SettingsScreen category="connection" showAdmin={false} />);
  fireEvent.changeText(screen.getByTestId('settings-server-input'), 'https://dirty.test');
  expect(await screen.findByLabelText('변경 버리기')).toBeTruthy();
  expect(StyleSheet.flatten(screen.getByText('변경 버리기').props.style).color)
    .toBe(tokens.colors.link);
});

test('a PAS entry opens the persistent editor and leaves where settings opens next untouched', async () => {
  const saved = { category: 'display', jobs: { kind: 'list' }, persistent: { kind: 'list' } };
  let memory!: ReturnType<typeof useLayoutContinuity>;
  function Seed() {
    const continuity = useLayoutContinuity();
    memory = continuity;
    React.useEffect(() => { continuity.setViewState(SETTINGS_WORKSPACE_CONTINUITY_KEY, saved); }, [continuity]);
    return null;
  }
  const shell = (entry: 'pas' | 'sidebar' | null) => <LayoutContinuityProvider><Seed />
    {entry === 'pas' ? <SettingsModal visible onClose={jest.fn()} category="persistent" initialPersistentDestination={{ kind: 'editor', sessionId: 'pas-1' }} />
      : entry === 'sidebar' ? <SettingsModal visible onClose={jest.fn()} /> : null}
  </LayoutContinuityProvider>;
  const view = render(shell(null));
  await act(async () => { view.rerender(shell('pas')); });
  expect(view.getByTestId('settings-persistent-editor-scroll')).toBeTruthy();
  expect(view.getByTestId('settings-modal-header')).toHaveTextContent(/영구 에이전트 세션/);
  await act(async () => { view.rerender(shell(null)); });
  expect(memory.getViewState(SETTINGS_WORKSPACE_CONTINUITY_KEY)).toEqual(saved);
  await act(async () => { view.rerender(shell('sidebar')); });
  expect(view.queryByTestId('settings-persistent-editor-scroll')).toBeNull();
  view.unmount();
});
