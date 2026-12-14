jest.mock('expo-crypto', () => {
  let serial = 0;
  return { randomUUID: jest.fn(() => `band-arrival-${++serial}`) };
});
const mockOpenSessionMenu = jest.fn();
const mockRenderChatEventList = jest.fn();
const mockRequestOlder = jest.fn();
const mockHistoryOptions = jest.fn();
const mockHistoryState = {
  current: {
    historyLoading: false,
    reachedTop: false,
    mvcpEnabled: true,
    hasFetchError: false,
  },
};
const mockApiClient = {
  sessionEventsUrl: jest.fn(() => 'https://server.test/api/sessions/session-a/events'),
  getSessionsByIds: jest.fn().mockResolvedValue([]),
  getPersistentSession: jest.fn().mockResolvedValue({ session: { persistent: false, settings: {} } }),
  getSessionEvent: jest.fn(),
  intervene: jest.fn(),
};

jest.mock('@react-navigation/elements', () => ({ useHeaderHeight: () => 44 }));
jest.mock('@react-navigation/native', () => ({
  NavigationContext: require('react').createContext(null),
  useFocusEffect: jest.fn(),
  useIsFocused: () => true,
  createNavigationContainerRef: () => ({ isReady: () => false, navigate: jest.fn() }),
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
jest.mock('../../components/planner/SessionSuccessionHost', () => ({
  SessionSuccessionHost: () => null,
}));
jest.mock('../../components/chat/StatusDot', () => {
  const ReactModule = require('react');
  const { View } = require('react-native');
  return {
    STATUS_DOT_SIZE: 8,
    StatusDot: () => ReactModule.createElement(View, { testID: 'mock-chat-status-dot' }),
  };
});
jest.mock('../../components/chat/ChatEventList', () => {
  const ReactModule = require('react');
  const { View } = require('react-native');
  return {
    ChatEventList: (props: unknown) => {
      mockRenderChatEventList(props);
      return ReactModule.createElement(View, { testID: 'chat-event-list' });
    },
  };
});
jest.mock('../../components/chat/SessionStoryPanel', () => ({
  SessionStoryPanel: () => require('react').createElement(require('react-native').View, { testID: 'session-story-panel' }),
}));
jest.mock('../../components/chat/ChatComposer', () => {
  const ReactModule = require('react');
  const { TextInput, View } = require('react-native');
  return {
    ChatComposer: (props: any) => ReactModule.createElement(
      View,
      { testID: 'chat-composer' },
      ReactModule.createElement(TextInput, {
        testID: 'chat-composer-input',
        value: props.input,
        onChangeText: props.onChangeInput,
      }),
    ),
  };
});
jest.mock('../../components/chat/AttachmentChips', () => ({ AttachmentChips: () => null }));
jest.mock('../../components/chat/ChatInterruptButton', () => ({
  ChatInterruptButton: () => require('react').createElement(require('react-native').View, { testID: 'test-chat-interrupt' }),
}));
jest.mock('../../components/chat/RealtimeVoiceControls', () => ({
  RealtimeVoiceControls: () => null,
}));
jest.mock('../../components/chat/TypingIndicator', () => ({
  TypingIndicator: () => require('react').createElement(require('react-native').View, { testID: 'test-chat-running' }),
}));
jest.mock('../../components/events/EventRenderer', () => ({ EventRenderer: () => null }));
jest.mock('../../components/events/ToolEvent', () => ({ ToolEvent: () => null }));
jest.mock('../../components/events/EventContextMenu', () => ({ EventContextMenu: ({ children }: any) => children }));
jest.mock('../../hooks/useSSEStream', () => ({
  SESSION_EVENT_TYPES: ['history_sync'],
  useSSEStream: jest.fn(),
}));
jest.mock('../../api/client', () => ({ createApiClient: () => mockApiClient }));
jest.mock('../../hooks/useChatAttachments', () => ({
  useChatAttachments: () => ({
    attachments: [],
    uploading: false,
    attachmentsReady: true,
    pickAttachment: jest.fn(),
    removeAttachment: jest.fn(),
    clearAttachments: jest.fn(),
    restoreAttachments: jest.fn(),
  }),
}));
jest.mock('../../components/chat/useChatHistoryPagination', () => ({
  useChatHistoryPagination: (options: unknown) => {
    mockHistoryOptions(options);
    return {
      ...mockHistoryState.current,
      retryFromError: jest.fn(),
      requestOlder: mockRequestOlder,
      onScroll: jest.fn(),
      historyLoadingRef: { current: false },
    };
  },
}));
jest.mock('../../components/chat/useChatSendFlow', () => ({
  useChatSendFlow: () => ({ sending: false, sendError: null, handleSend: jest.fn() }),
}));

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import type { Session } from '../../api/types';
import { PhonePanelHistoryProvider } from '../../navigation/phonePanelHistory';
import { useChatStore } from '../../store/chatStore';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import type { SessionSearchMatch, SessionSearchRow } from '../../../../packages/search-contract/src/session_search_rows';
import { flushInAct } from '../../test-support/act';
import { ChatScreen } from '../ChatScreen';

const SEARCH_QUERY = '도착 검색어';

function match(eventId: number, eventType: string): SessionSearchMatch {
  return {
    event_id: eventId,
    event_type: eventType,
    excerpt: `일치 ${eventId}`,
    source: 'message',
  };
}

function row(sessionId: string, matches: SessionSearchMatch[]): SessionSearchRow {
  return { session_id: sessionId, session: null, matches };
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

function ChatRoute({
  sessionId,
  navigation,
  initialParams,
}: {
  sessionId: string;
  navigation: ReturnType<typeof navigationMock>['navigation'];
  initialParams: Record<string, unknown>;
}) {
  const [params, setParams] = React.useState<Record<string, unknown>>({ sessionId, ...initialParams });
  navigation.setParams.mockImplementation((next: Record<string, unknown>) => {
    setParams((previous) => ({ ...previous, ...next }));
  });
  React.useEffect(() => {
    setParams({ sessionId, ...initialParams });
  }, [sessionId]);
  return (
    <ChatScreen
      route={{ key: 'chat-search-band-arrival', name: 'Chat', params } as any}
      navigation={navigation as any}
    />
  );
}

function renderChat(
  sessionId: string,
  navigation: ReturnType<typeof navigationMock>['navigation'],
  params: Record<string, unknown> = {},
) {
  return render(
    <PhonePanelHistoryProvider>
      <ChatRoute sessionId={sessionId} navigation={navigation} initialParams={params} />
    </PhonePanelHistoryProvider>,
  );
}

function rerenderChat(
  screen: ReturnType<typeof renderChat>,
  sessionId: string,
  navigation: ReturnType<typeof navigationMock>['navigation'],
  params: Record<string, unknown> = {},
) {
  screen.rerender(
    <PhonePanelHistoryProvider>
      <ChatRoute sessionId={sessionId} navigation={navigation} initialParams={params} />
    </PhonePanelHistoryProvider>,
  );
}

let requestFrame: jest.SpyInstance;
let cancelFrame: jest.SpyInstance;

beforeEach(() => {
  mockOpenSessionMenu.mockClear();
  mockRenderChatEventList.mockClear();
  mockRequestOlder.mockClear();
  mockHistoryOptions.mockClear();
  mockHistoryState.current = {
    historyLoading: false,
    reachedTop: false,
    mvcpEnabled: true,
    hasFetchError: false,
  };
  requestFrame = jest.spyOn(global, 'requestAnimationFrame').mockImplementation((callback) => {
    callback(16);
    return 1;
  });
  cancelFrame = jest.spyOn(global, 'cancelAnimationFrame').mockImplementation(() => undefined);
  useSearchStore.getState().reset();
  useChatStore.setState({ eventsBySession: {}, streamingSlotsBySession: {} });
  useSettingsStore.setState({
    serverUrl: 'https://server.test',
    serverType: 'soul-server',
    nodeId: 'node-1',
  });
  useSessionStore.setState({
    sessions: Object.fromEntries(
      ['session-a', 'session-b', 'session-c', 'session-d'].map((sessionId) => [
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

afterEach(() => {
  requestFrame.mockRestore();
  cancelFrame.mockRestore();
});

test('완료 일치로 도착한 뒤 X를 누르면 다시 찾지 않고, 못 찾은 세션에서 다음 세션으로 옮겨도 안내가 먼저 나오지 않는다', async () => {
  const rows = [row('session-a', [match(42, 'result')]), row('session-b', [match(200, 'user_message')])];
  useSearchStore.getState().startSearchExploration({
    query: SEARCH_QUERY,
    flowId: null,
    context: { rows, rowIndex: 0, matchIndex: 0 },
  });
  useChatStore.getState().mergeEvents('session-a', [
    { id: '10', type: 'user_message', data: { text: '앞선 질문' } },
    { id: '40', type: 'assistant_message', data: { content: '앞선 답변' } },
    { id: '42', type: 'result', data: { output: '완료' } },
  ]);
  useSearchStore.getState().setQuery(SEARCH_QUERY);
  useSearchStore.getState().setArrival({
    sessionId: 'session-a',
    eventId: 42,
    eventType: 'result',
    query: SEARCH_QUERY,
  });
  const { navigation } = navigationMock();
  const screen = renderChat('session-a', navigation, { focusEventId: 42 });
  await flushInAct();

  expect(mockRenderChatEventList.mock.calls.at(-1)?.[0].highlightedItemKey).toBe('evt-40');
  expect(navigation.setParams).toHaveBeenCalledWith({ focusEventId: undefined });
  expect(mockRequestOlder).not.toHaveBeenCalled();

  fireEvent.press(screen.getByLabelText('탐색 닫기'));
  await flushInAct();

  expect(mockRenderChatEventList.mock.calls.at(-1)?.[0].highlightedItemKey).toBeNull();
  expect(mockRequestOlder).not.toHaveBeenCalled();
  expect(screen.queryByText('최근 3쪽에서 위치를 찾지 못했어요')).toBeNull();
  expect(navigation.setParams).toHaveBeenLastCalledWith({ focusEventId: undefined });

  mockHistoryState.current.reachedTop = true;
  act(() => {
    useSearchStore.getState().startSearchExploration({
      query: SEARCH_QUERY,
      flowId: null,
      context: { rows: [row('session-c', [match(998, 'result')])], rowIndex: 0, matchIndex: 0 },
    });
    useSearchStore.getState().setQuery(SEARCH_QUERY);
    useSearchStore.getState().setArrival({
      sessionId: 'session-c',
      eventId: 998,
      eventType: 'result',
      query: SEARCH_QUERY,
    });
  });
  rerenderChat(screen, 'session-c', navigation, { focusEventId: 999 });
  await flushInAct();
  expect(screen.getByText('최근 3쪽에서 위치를 찾지 못했어요')).toBeTruthy();

  fireEvent.press(screen.getByLabelText('탐색 닫기'));
  await flushInAct();
  expect(navigation.setParams).toHaveBeenLastCalledWith({ focusEventId: undefined });
  expect(screen.queryByText('최근 3쪽에서 위치를 찾지 못했어요')).toBeNull();

  mockHistoryState.current.reachedTop = false;
  mockRequestOlder.mockClear();
  rerenderChat(screen, 'session-d', navigation, { focusEventId: 200 });
  await flushInAct();

  expect(mockRequestOlder).not.toHaveBeenCalled();
  expect(mockHistoryOptions.mock.calls.at(-1)?.[0].anchorRequest).toEqual(
    expect.objectContaining({ sessionId: 'session-d', eventId: 200 }),
  );
  expect(screen.queryByText('최근 3쪽에서 위치를 찾지 못했어요')).toBeNull();
  expect(mockRenderChatEventList.mock.calls.at(-1)?.[0].highlightedItemKey).toBeNull();
});
