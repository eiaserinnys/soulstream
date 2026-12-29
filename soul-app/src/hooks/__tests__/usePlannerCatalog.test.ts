import { act, renderHook } from '@testing-library/react-native';
import type { ApiClient } from '../../api/client';
import { usePlannerStore } from '../../store/plannerStore';
import { usePlannerCatalog } from '../usePlannerCatalog';

test('mounted catalog consumers share the request and preserve the stars error on failure', async () => {
  const priorError = usePlannerStore.getState().error;
  usePlannerStore.getState().setError('starred', 'Stars unavailable');
  const getPlannerCatalog = jest.fn().mockRejectedValue(new Error('Catalog unavailable'));
  const api = { getPlannerCatalog } as unknown as ApiClient;
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const hook = renderHook(() => {
    usePlannerCatalog(api);
    usePlannerCatalog(api);
  });
  try {
    await act(async () => {});
    expect(getPlannerCatalog).toHaveBeenCalledTimes(1);
    expect(usePlannerStore.getState().error.starred).toBe('Stars unavailable');
  } finally {
    hook.unmount();
    warning.mockRestore();
    usePlannerStore.setState({ error: priorError });
  }
});
