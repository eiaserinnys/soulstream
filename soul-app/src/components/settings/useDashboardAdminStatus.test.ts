import { act, renderHook } from '@testing-library/react-native';
import { createApiClient } from '../../api/client';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { usePlannerAccess } from './useDashboardAdminStatus';

jest.mock('../../api/client', () => ({ createApiClient: jest.fn() }));

test('Planner access retries a temporary failure and applies the server answer', async () => {
  jest.useFakeTimers();
  const previousUrl = useSettingsStore.getState().serverUrl;
  const previousJwt = useAuthStore.getState().jwt;
  useSettingsStore.setState({ serverUrl: 'https://planner.test' });
  useAuthStore.setState({ jwt: 'test-jwt' });
  const getAuthStatus = jest.fn()
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ user: { canUsePlanner: true } });
  jest.mocked(createApiClient).mockReturnValue({ getAuthStatus } as never);
  const hook = renderHook(usePlannerAccess);
  try {
    await act(async () => {});
    expect(hook.result.current).toBeNull();
    await act(async () => { jest.advanceTimersByTime(5_000); });
    expect(hook.result.current).toBe(true);
    expect(getAuthStatus).toHaveBeenCalledTimes(2);
  } finally {
    hook.unmount();
    useAuthStore.setState({ jwt: previousJwt });
    useSettingsStore.setState({ serverUrl: previousUrl });
    jest.useRealTimers();
  }
});
