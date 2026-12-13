import { act, fireEvent, render } from '@testing-library/react-native';
import { SearchScreen } from '../SearchScreen';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';

const originalFetch = global.fetch;

jest.mock('@expo/vector-icons/Ionicons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return ({ name, ...props }: { name: string }) =>
    React.createElement(Text, props, name);
});

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 400 ? 'Internal Server Error' : 'OK',
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as Response;
}

async function settleTimers(ms = 300, ticks = 12) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  useSearchStore.getState().reset();
  useSettingsStore.setState({ serverUrl: 'https://search.test' });
  useSessionStore.setState({
    sessions: {},
    catalog: { folders: [], sessions: {} },
    feedMembership: {},
    feedSessionIds: [],
  });
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

test('다시 시도를 누른 직후에는 0건 문구 대신 불러오는 중이다', async () => {
  let messageSearchCalls = 0;
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/admin/settings/search-index-retention')) {
      return Promise.resolve(jsonResponse({ days: 30 }));
    }
    if (url.includes('/cogito/search')) {
      messageSearchCalls += 1;
      return messageSearchCalls === 1
        ? Promise.resolve(jsonResponse({ detail: '공개 예시: 검색 요청 실패' }, 500))
        : new Promise<Response>(() => undefined);
    }
    return Promise.resolve(jsonResponse({}));
  }) as unknown as typeof fetch;
  useSearchStore.getState().setQuery('Alpha');

  const screen = render(
    <SearchScreen onOpenSession={jest.fn()} autoFocus={false} />,
  );
  await settleTimers();
  expect(screen.getByText('검색하지 못했습니다')).toBeTruthy();

  fireEvent.press(screen.getByLabelText('다시 시도'));
  expect(screen.queryByText('검색 결과가 없습니다')).toBeNull();
  expect(screen.getByTestId('search-row-skeleton')).toBeTruthy();
});

test('「이름과 폴더」 범위에서 결과가 있는 채 글자를 더 치면 0건 문구가 보이지 않는다', async () => {
  let sessionSearchCalls = 0;
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/admin/settings/search-index-retention')) {
      return Promise.resolve(jsonResponse({ days: 30 }));
    }
    if (url.includes('/api/sessions?')) {
      sessionSearchCalls += 1;
      return sessionSearchCalls === 1
        ? Promise.resolve(jsonResponse({
          sessions: [{
            agentSessionId: 'session-1',
            displayName: 'Alpha session',
            status: 'completed',
            createdAt: '2026-07-01T00:00:00.000Z',
            updatedAt: '2026-07-02T00:00:00.000Z',
          }],
        }))
        : new Promise<Response>(() => undefined);
    }
    return Promise.resolve(jsonResponse({}));
  }) as unknown as typeof fetch;
  useSearchStore.getState().setScope('sessions');
  useSearchStore.getState().setQuery('Alpha');

  const screen = render(
    <SearchScreen onOpenSession={jest.fn()} autoFocus={false} />,
  );
  await settleTimers();
  expect(screen.getByTestId('search-session-row')).toBeTruthy();

  fireEvent.changeText(screen.getByTestId('session-search-input'), 'Alphabet');
  expect(screen.queryByText('검색 결과가 없습니다')).toBeNull();
  expect(screen.getByTestId('search-row-skeleton')).toBeTruthy();
});
