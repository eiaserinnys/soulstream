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
    sessionResults: [],
    sessionMatches: [],
    searchStatus: null,
    messageResults: [
      {
        sessionId: 'session-1',
        eventId: 45,
        eventType: 'thinking',
        matchSource: 'message',
        preview: '사고 결과',
        score: 1,
      },
      {
        sessionId: 'session-1',
        eventId: 46,
        eventType: 'user_message',
        matchSource: 'message',
        preview: '사용자 결과',
        score: 0.9,
      },
      {
        sessionId: 'session-1',
        eventId: 47,
        eventType: 'result',
        matchSource: 'message',
        preview: '응답 결과',
        score: 0.8,
      },
    ],
    navigationResults: [],
    loading: false,
    expansionPending: false,
    expansionFailed: false,
    error: null,
    hasMore: false,
    loadMore: jest.fn(),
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

  fireEvent.press(screen.getAllByTestId('search-message-result')[0]);
  expect(onOpenSession).toHaveBeenLastCalledWith('session-1', undefined);
  expect(useSearchStore.getState().arrival).toEqual({
    sessionId: 'session-1',
    eventId: null,
    eventType: 'thinking',
    query: '검색어',
  });

  fireEvent.press(screen.getAllByTestId('search-message-result')[1]);
  expect(onOpenSession).toHaveBeenLastCalledWith('session-1', 46);
  expect(useSearchStore.getState().arrival).toMatchObject({
    sessionId: 'session-1',
    eventId: 46,
    eventType: 'user_message',
    query: '검색어',
  });

  fireEvent.press(screen.getAllByTestId('search-message-result')[2]);
  expect(onOpenSession).toHaveBeenLastCalledWith('session-1', 47);
  expect(useSearchStore.getState().arrival).toMatchObject({
    sessionId: 'session-1',
    eventId: 47,
    eventType: 'result',
  });
});
