const mockOpenSessionMenu = jest.fn();
const mockChatBody = jest.fn((_props: unknown) => null);
let mockIsFocused = true;

jest.mock('@react-navigation/elements', () => ({ useHeaderHeight: () => 44 }));
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: jest.fn(),
  useIsFocused: () => mockIsFocused,
}));
jest.mock('../../navigation/tabBarStyle', () => ({
  getDefaultTabBarStyle: () => ({ display: 'flex' }),
}));
jest.mock('../../hooks/usePlannerContextMenus', () => ({
  usePlannerContextMenus: () => ({
    openSessionMenu: mockOpenSessionMenu,
    sessionSuccession: null,
    closeSessionSuccession: jest.fn(),
  }),
}));
jest.mock('../../components/chat/ChatBody', () => ({
  ChatBody: (props: unknown) => mockChatBody(props),
}));
jest.mock('../../components/chat/StatusDot', () => {
  const ReactModule = require('react');
  const { View } = require('react-native');
  return {
    STATUS_DOT_SIZE: 8,
    StatusDot: () => ReactModule.createElement(View, { testID: 'mock-chat-status-dot' }),
  };
});
jest.mock('../../components/planner/SessionSuccessionHost', () => ({
  SessionSuccessionHost: () => null,
}));

import { act, fireEvent, render } from '@testing-library/react-native';
import type { Session } from '../../api/types';
import { PhonePanelHistoryProvider } from '../../navigation/phonePanelHistory';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import type { SessionSearchMatch, SessionSearchRow } from '../../../../packages/search-contract/src/session_search_rows';
import { ChatScreen } from '../ChatScreen';

const SEARCH_QUERY = '검색어';

beforeEach(() => {
  mockIsFocused = true;
  mockOpenSessionMenu.mockClear();
  mockChatBody.mockClear();
  useSearchStore.getState().reset();
  useSessionStore.setState({
    sessions: Object.fromEntries(
      ['session-a', 'session-b', 'session-c', 'session-d', 'session-e'].map((sessionId) => [
        sessionId,
        {
          agentSessionId: sessionId,
          displayName: sessionId,
          status: 'completed',
          createdAt: '',
          updatedAt: '',
        } as Session,
      ]),
    ),
  });
});

function match(eventId: number): SessionSearchMatch {
  return {
    event_id: eventId,
    event_type: 'user_message',
    excerpt: `일치 ${eventId}`,
    source: 'message',
  };
}

function row(sessionId: string, eventIds: number[]): SessionSearchRow {
  return {
    session_id: sessionId,
    session: null,
    matches: eventIds.map(match),
  };
}

const rootState = {
  index: 0,
  routes: [{
    name: 'FeedTab',
    state: { index: 1, routes: [{ name: 'Feed' }, { name: 'Search' }] },
  }],
};

function navigationMock() {
  const rootNavigate = jest.fn();
  const navigation = {
    getParent: () => ({
      navigate: rootNavigate,
      getRootState: () => rootState,
      getState: () => rootState,
    }),
    goBack: jest.fn(),
    navigate: jest.fn(),
    setOptions: jest.fn(),
    setParams: jest.fn(),
  };
  return { navigation, rootNavigate };
}

function renderChat(
  sessionId: string,
  navigation: ReturnType<typeof navigationMock>['navigation'],
  params: Record<string, unknown> = {},
) {
  return render(
    <PhonePanelHistoryProvider>
      <ChatScreen
        route={{ key: 'chat-search-band', name: 'Chat', params: { sessionId, ...params } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>,
  );
}

test('셋째 결과를 열면 세션 3/5이고 다음 세션은 첫 일치로 열리며 뒤로는 한 번에 검색 목록이다', () => {
  const rows = [
    row('session-a', [100]),
    row('session-b', [200]),
    row('session-c', [300, 301]),
    row('session-d', [400, 401]),
    row('session-e', [500]),
  ];
  useSearchStore.getState().startSearchExploration({
    query: SEARCH_QUERY,
    flowId: null,
    context: { rows, rowIndex: 2, matchIndex: 0 },
  });
  const { navigation, rootNavigate } = navigationMock();
  const screen = renderChat('session-c', navigation);

  expect(screen.getByText('세션 3/5')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('다음 세션'));

  expect(rootNavigate).toHaveBeenCalledTimes(1);
  expect(rootNavigate).toHaveBeenCalledWith('FeedTab', {
    screen: 'Chat',
    initial: false,
    params: { sessionId: 'session-d', returnTab: 'FeedTab', focusEventId: 400 },
  });
  expect(useSearchStore.getState().searchExploration?.context).toMatchObject({
    rowIndex: 3,
    matchIndex: 0,
  });
  expect(useSearchStore.getState().arrival).toMatchObject({
    sessionId: 'session-d',
    eventId: 400,
  });

  screen.rerender(
    <PhonePanelHistoryProvider>
      <ChatScreen
        route={{ key: 'chat-search-band', name: 'Chat', params: { sessionId: 'session-d', returnTab: 'FeedTab' } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>,
  );
  expect(screen.getByText('세션 4/5')).toBeTruthy();

  fireEvent.press(screen.getByTestId('chat-back-button'));
  expect(navigation.goBack).toHaveBeenCalledTimes(1);
  expect(rootNavigate).toHaveBeenLastCalledWith('FeedTab');
});

test('근거 시트에서 다른 일치를 고르면 도착 정보와 번호가 바뀌고 일치가 하나면 근거 단추가 없다', () => {
  const rows = [row('session-a', [11, 12, 13])];
  useSearchStore.getState().startSearchExploration({
    query: SEARCH_QUERY,
    flowId: null,
    context: { rows, rowIndex: 0, matchIndex: 1 },
  });
  const { navigation, rootNavigate } = navigationMock();
  const screen = renderChat('session-a', navigation);

  fireEvent.press(screen.getByLabelText('근거 2/3'));
  expect(screen.getByText('이 세션의 일치')).toBeTruthy();
  const matches = screen.getAllByTestId('search-band-evidence-match');
  expect(matches).toHaveLength(3);
  expect(matches[0]?.props.accessibilityState).toMatchObject({ selected: false });
  expect(matches[1]?.props.accessibilityState).toMatchObject({ selected: true });
  expect(matches[2]?.props.accessibilityState).toMatchObject({ selected: false });

  fireEvent.press(matches[2]!);

  expect(screen.queryByText('이 세션의 일치')).toBeNull();
  expect(rootNavigate).toHaveBeenCalledWith('FeedTab', {
    screen: 'Chat',
    initial: false,
    params: { sessionId: 'session-a', returnTab: 'FeedTab', focusEventId: 13 },
  });
  expect(useSearchStore.getState().searchExploration?.context.matchIndex).toBe(2);
  expect(useSearchStore.getState().arrival).toMatchObject({
    sessionId: 'session-a',
    eventId: 13,
  });
  expect(screen.getByText('근거 3/3')).toBeTruthy();

  act(() => {
    useSearchStore.getState().startSearchExploration({
      query: SEARCH_QUERY,
      flowId: null,
      context: { rows: [row('session-a', [11])], rowIndex: 0, matchIndex: 0 },
    });
  });
  expect(screen.getByText('세션 1/1')).toBeTruthy();
  expect(screen.queryByTestId('search-band-evidence')).toBeNull();
});

test('X를 누르거나 검색이 아닌 길로 대화를 열면 띠와 도착 정보가 사라진다', () => {
  const rows = [row('session-a', [11]), row('session-b', [21])];
  const seed = () => {
    useSearchStore.getState().startSearchExploration({
      query: SEARCH_QUERY,
      flowId: null,
      context: { rows, rowIndex: 0, matchIndex: 0 },
    });
    useSearchStore.getState().setArrival({
      sessionId: 'session-a',
      eventId: 11,
      eventType: 'user_message',
      query: SEARCH_QUERY,
    });
  };
  seed();
  const { navigation, rootNavigate } = navigationMock();
  const screen = renderChat('session-a', navigation);

  expect(screen.getByTestId('search-result-band')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('탐색 닫기'));

  expect(screen.queryByTestId('search-result-band')).toBeNull();
  expect(useSearchStore.getState().searchExploration).toBeNull();
  expect(useSearchStore.getState().arrival).toBeNull();
  expect(rootNavigate).not.toHaveBeenCalled();
  expect(navigation.goBack).not.toHaveBeenCalled();

  act(() => seed());
  screen.rerender(
    <PhonePanelHistoryProvider>
      <ChatScreen
        route={{ key: 'chat-search-band', name: 'Chat', params: { sessionId: 'session-b' } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>,
  );

  expect(screen.queryByTestId('search-result-band')).toBeNull();
  expect(useSearchStore.getState().searchExploration).toBeNull();
  expect(useSearchStore.getState().arrival).toBeNull();
});
