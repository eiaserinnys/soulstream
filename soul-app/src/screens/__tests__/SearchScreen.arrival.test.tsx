import { act, fireEvent, render } from '@testing-library/react-native';
import { SearchScreen } from '../SearchScreen';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';

const mockUseSessionSearch = jest.fn();

jest.mock('@expo/vector-icons/Ionicons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return ({ name, ...props }: { name: string }) =>
    React.createElement(Text, props, name);
});

jest.mock('../../hooks/useSessionSearch', () => ({
  useSessionSearch: () => mockUseSessionSearch(),
}));

beforeEach(() => {
  mockUseSessionSearch.mockReturnValue({
    rows: [{
      session_id: 'session-1',
      session: null,
      matches: [
        {
          event_id: 45,
          event_type: 'thinking',
          excerpt: '사고 결과',
          source: 'message',
        },
        {
          event_id: 46,
          event_type: 'user_message',
          excerpt: '사용자 결과',
          source: 'message',
        },
        {
          event_id: 47,
          event_type: 'result',
          excerpt: '응답 결과',
          source: 'message',
        },
      ],
    }],
    sessionResults: [],
    searchStatus: null,
    titlePendingSessionIds: ['session-1'],
    loading: false,
    expansionPending: false,
    expansionFailed: false,
    error: null,
    hasMore: false,
    loadMore: jest.fn(),
    retry: jest.fn(),
    searchFlowId: null,
  });
  useSettingsStore.setState({ serverUrl: 'https://search.test' });
  useSearchStore.getState().reset();
  useSearchStore.getState().setQuery('검색어');
  useSessionStore.getState().setSessions([{
    agentSessionId: 'session-1',
    displayName: '검색 세션',
    status: 'completed',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
  }]);
});

test('thinking 결과는 세션만 열고 나머지 결과는 해석된 eventId로 열어 도착 정보를 남긴다', async () => {
  const onOpenSession = jest.fn();
  const screen = render(
    <SearchScreen onOpenSession={onOpenSession} autoFocus={false} />,
  );
  await act(async () => {
    await Promise.resolve();
  });

  fireEvent.press(screen.getByTestId('search-session-row'));
  expect(onOpenSession).toHaveBeenLastCalledWith('session-1', undefined);
  expect(useSearchStore.getState().arrival).toMatchObject({
    sessionId: 'session-1',
    eventId: null,
    eventType: 'thinking',
    query: '검색어',
  });

  fireEvent.press(screen.getByTestId('search-session-row-expand'));
  const matches = screen.getAllByTestId('search-session-match');
  fireEvent.press(matches[1]!);
  expect(onOpenSession).toHaveBeenLastCalledWith('session-1', 46);
  expect(useSearchStore.getState().arrival).toMatchObject({
    sessionId: 'session-1',
    eventId: 46,
    eventType: 'user_message',
    query: '검색어',
  });

  fireEvent.press(matches[2]!);
  expect(onOpenSession).toHaveBeenLastCalledWith('session-1', 47);
  expect(useSearchStore.getState().arrival).toMatchObject({
    sessionId: 'session-1',
    eventId: 47,
    eventType: 'result',
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
});
