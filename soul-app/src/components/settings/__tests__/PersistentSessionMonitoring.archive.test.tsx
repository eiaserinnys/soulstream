import { act, render } from '@testing-library/react-native';
import { PersistentSessionApiProvider } from '../persistentSessionApi';
import { PersistentSessionMonitoring } from '../PersistentSessionMonitoring';

const message = (id: number, eventType: string, payload: Record<string, unknown> = {}) => ({
  id,
  parent_event_id: null,
  event_type: eventType,
  payload,
  created_at: '2026-10-01T00:00:00Z',
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('getTimeline 첫 응답이 202 본문이면 오류 화면 없이 retryAfterMs 뒤 다시 받아 이력을 그린다', async () => {
  jest.useFakeTimers();
  let historyThawed = false;
  const getTimeline = jest.fn(async (_sessionId: string, params?: { eventTypes?: string[] }) => {
    const types = params?.eventTypes ?? [];
    if (types.length === 1 && types[0] === 'debug') {
      return { messages: [], next_cursor: null };
    }
    if (types.length === 1 && types[0] === 'generation_started') {
      return { messages: [message(1, 'generation_started', { generation: 3 })], next_cursor: null };
    }
    if (!historyThawed) {
      historyThawed = true;
      return { code: 'SESSION_ARCHIVE_THAWING', retryAfterMs: 2000 };
    }
    return { messages: [message(2, 'generation_started', { generation: 7 })], next_cursor: null };
  });
  const api = { getTimeline };

  const screen = render(
    <PersistentSessionApiProvider createApi={() => api as never}>
      <PersistentSessionMonitoring serverUrl="https://soul.test" sessionId="pas-1" />
    </PersistentSessionApiProvider>,
  );

  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(screen.queryByTestId('persistent-session-monitoring-retry')).toBeNull();
  expect(screen.queryByText('세대 7')).toBeNull();

  await act(async () => { await jest.advanceTimersByTimeAsync(2000); });

  expect(screen.getByText('세대 7')).toBeTruthy();
  expect(screen.queryByTestId('persistent-session-monitoring-retry')).toBeNull();
  const historyCalls = getTimeline.mock.calls.filter(([, params]) =>
    ((params as { eventTypes?: string[] } | undefined)?.eventTypes?.includes('complete') ?? false));
  expect(historyCalls).toHaveLength(2);
});
