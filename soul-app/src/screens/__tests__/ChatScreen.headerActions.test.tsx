const mockOpenSessionMenu = jest.fn();
const mockChatBody = jest.fn((_props: unknown) => null);
let mockIsFocused = true;

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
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
jest.mock('../../components/planner/SessionSuccessionHost', () => ({ SessionSuccessionHost: () => null }));

import { Keyboard, Platform, StyleSheet } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { act, fireEvent, render } from '@testing-library/react-native';
import type { Session } from '../../api/types';
import { DuoSideBandContext } from '../../navigation/tabContract';
import { usePhoneRailActions } from '../../navigation/phoneRailActions';
import {
  PhonePanelHistoryProvider,
  usePhonePanelHistory,
  type PhonePanelHistory,
} from '../../navigation/phonePanelHistory';
import { useSessionStore } from '../../store/sessionStore';
import { ChatScreen } from '../ChatScreen';

let capturedHistory: PhonePanelHistory | null = null;

beforeEach(() => {
  mockIsFocused = true;
  mockChatBody.mockClear();
});

function CaptureHistory() {
  capturedHistory = usePhonePanelHistory();
  return null;
}

test('session이 있는 phone Chat header menu는 44×44 touch target과 기존 동작을 보존한다', () => {
  useSessionStore.setState({
    sessions: {
      'session-1': {
        agentSessionId: 'session-1',
        displayName: '검수할 채팅',
        status: 'running',
        createdAt: '',
        updatedAt: '',
      } as Session,
    },
  });
  const navigation = {
    getParent: jest.fn(),
    navigate: jest.fn(),
    setOptions: jest.fn(),
    setParams: jest.fn(),
  };

  const screen = render(
    <PhonePanelHistoryProvider>
      <CaptureHistory />
      <ChatScreen
        route={{ key: 'chat', name: 'Chat', params: { sessionId: 'session-1' } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>,
  );

  expect(screen.getByTestId('phone-chat-title').props.children).toBe('검수할 채팅');
  const header = screen;
  const files = header.getByLabelText('세션 파일');
  const menu = header.getByLabelText('세션 메뉴');
  fireEvent.press(files);
  expect(navigation.navigate).toHaveBeenCalledWith('SessionFiles', { sessionId: 'session-1' });
  const style = StyleSheet.flatten(menu.props.style);
  expect(style.minWidth).toBeGreaterThanOrEqual(44);
  expect(style.minHeight).toBeGreaterThanOrEqual(44);
  expect(style.alignItems).toBe('center');
  expect(style.justifyContent).toBe('center');

  fireEvent.press(menu);
  expect(mockOpenSessionMenu).toHaveBeenCalledWith({ sessionId: 'session-1' });
});

test('카드 채팅의 긴 제목은 머리 단추를 위한 공간을 남기고 말줄임한다', () => {
  useSessionStore.setState({ sessions: { 'session-long': { agentSessionId: 'session-long', displayName: '아주 긴 카드 세션 이름 '.repeat(8), status: 'running', createdAt: '', updatedAt: '' } as Session } });
  const navigation = { getParent: jest.fn(), navigate: jest.fn(), setOptions: jest.fn(), setParams: jest.fn() };
  const screen = render(<PhonePanelHistoryProvider><ChatScreen route={{ key: 'chat-long', name: 'Chat', params: { sessionId: 'session-long', cardChat: true } } as any} navigation={navigation as any} /></PhonePanelHistoryProvider>);
  const title = screen.getByText('아주 긴 카드 세션 이름 '.repeat(8));
  expect(title.props.numberOfLines).toBe(3);
  expect(title.props.ellipsizeMode).toBe('tail');
  expect(title.props.lineBreakStrategyIOS).toBe('hangul-word');
});

test('header 선렌더 뒤 focus history가 바뀌어도 press 순간 최신 FolderTab으로 돌아간다', () => {
  useSessionStore.setState({
    sessions: {
      'session-1': {
        agentSessionId: 'session-1',
        displayName: '검수할 채팅',
        status: 'running',
        createdAt: '',
        updatedAt: '',
      } as Session,
    },
  });
  const navigate = jest.fn();
  const navigation = {
    getParent: jest.fn(() => ({ navigate })),
    navigate: jest.fn(),
    setOptions: jest.fn(),
    setParams: jest.fn(),
  };

  const screen = render(
    <PhonePanelHistoryProvider>
      <CaptureHistory />
      <ChatScreen
        route={{ key: 'chat', name: 'Chat', params: { sessionId: 'session-1' } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>,
  );
  const headerLeft = screen;
  expect(headerLeft.getByTestId('mock-chat-status-dot')).toBeTruthy();

  capturedHistory!.recordFocus('FolderTab');
  capturedHistory!.recordChatOpen();
  const back = headerLeft.getByLabelText('이전 패널로 돌아가기');
  const style = StyleSheet.flatten(back.props.style);
  expect(back.props.accessibilityHint).toBe('채팅을 열기 전에 보던 화면으로 돌아갑니다');
  expect(style.minWidth).toBeGreaterThanOrEqual(44);
  expect(style.minHeight).toBeGreaterThanOrEqual(44);
  expect(headerLeft.UNSAFE_getAllByType('Ionicons' as any)[0].props.name).toBe('chevron-back');

  fireEvent.press(back);

  expect(navigate).toHaveBeenCalledWith('FolderTab');
});

test('Chat route returnTab은 덮어쓴 panel history보다 우선해 header와 듀오 레일에서 사용된다', () => {
  useSessionStore.setState({
    sessions: {
      'session-1': {
        agentSessionId: 'session-1',
        displayName: '검수할 채팅',
        status: 'running',
        createdAt: '',
        updatedAt: '',
      } as Session,
    },
  });
  const navigate = jest.fn();
  const navigation = {
    getParent: jest.fn(() => ({ navigate })),
    navigate: jest.fn(),
    setOptions: jest.fn(),
    setParams: jest.fn(),
  };

  const phone = render(<PhonePanelHistoryProvider>
    <CaptureHistory />
    <ChatScreen route={{ key: 'chat-phone', name: 'Chat', params: { sessionId: 'session-1', returnTab: 'DailyTab' } } as any}
      navigation={navigation as any} />
  </PhonePanelHistoryProvider>);
  capturedHistory!.recordFocus('FolderTab');
  capturedHistory!.recordChatOpen();
  fireEvent.press(phone.getByTestId('chat-back-button'));
  expect(navigate).toHaveBeenLastCalledWith('DailyTab');
  phone.unmount();
  navigate.mockClear();

  render(<DuoSideBandContext.Provider value>
    <PhonePanelHistoryProvider>
      <CaptureHistory />
      <ChatScreen
        route={{ key: 'chat', name: 'Chat', params: { sessionId: 'session-1', returnTab: 'DailyTab' } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>
  </DuoSideBandContext.Provider>);

  capturedHistory!.recordFocus('FolderTab');
  capturedHistory!.recordChatOpen();
  const back = usePhoneRailActions.getState().overrides.at(-1)?.actions.find(action => action.id === 'back');
  act(() => back?.onPress());
  expect(navigate).toHaveBeenLastCalledWith('DailyTab');
});

test('세션이 없어지면 이전 세션의 머리 동작과 상태 점이 사라진다', () => {
  useSessionStore.setState({ sessions: { 'session-1': { agentSessionId: 'session-1', displayName: '대화', status: 'running', createdAt: '', updatedAt: '' } as Session } });
  const navigation = { getParent: jest.fn(), navigate: jest.fn(), setOptions: jest.fn(), setParams: jest.fn() };
  const route = { key: 'chat', name: 'Chat', params: { sessionId: 'session-1' } } as any;
  const screen = render(<PhonePanelHistoryProvider><ChatScreen route={route} navigation={navigation as any} /></PhonePanelHistoryProvider>);
  expect(screen.getByTestId('chat-back-button')).toBeTruthy();
  expect(screen.getByLabelText('세션 메뉴')).toBeTruthy();
  screen.rerender(<PhonePanelHistoryProvider><ChatScreen route={{ ...route, params: {} }} navigation={navigation as any} /></PhonePanelHistoryProvider>);
  expect(screen.queryByTestId('chat-back-button')).toBeNull();
  expect(screen.queryByTestId('mock-chat-status-dot')).toBeNull();
  expect(screen.queryByLabelText('세션 파일')).toBeNull();
  expect(screen.queryByLabelText('세션 메뉴')).toBeNull();
  expect(screen.getByText('피드에서 세션을 선택하세요')).toBeTruthy();
});

test.each([
  [true, true],
  [false, false],
])('phone focus=%s를 ChatBody active=%s로 전달한다', (focused, expectedActive) => {
  mockIsFocused = focused;
  useSessionStore.setState({
    sessions: {
      'session-1': {
        agentSessionId: 'session-1',
        displayName: '포커스 채팅',
        status: 'running',
        createdAt: '2026-09-07T00:00:00Z',
        updatedAt: '2026-09-07T00:00:00Z',
      },
    },
  });
  const navigation = {
    getParent: jest.fn(),
    navigate: jest.fn(),
    setOptions: jest.fn(),
    setParams: jest.fn(),
  };

  render(
    <PhonePanelHistoryProvider>
      <ChatScreen
        route={{ key: 'chat', name: 'Chat', params: { sessionId: 'session-1' } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>,
  );

  expect(mockChatBody).toHaveBeenLastCalledWith(
    expect.objectContaining({ sessionId: 'session-1', active: expectedActive }),
  );
});

test('스토리가 없는 세션의 듀오 레일 줄거리 액션은 선택을 해제하고 비활성화한다', () => {
  useSessionStore.setState({
    sessions: {
      'session-1': {
        agentSessionId: 'session-1',
        displayName: '줄거리 없는 세션',
        status: 'running',
        createdAt: '',
        updatedAt: '',
      } as Session,
    },
  });
  const navigation = {
    getParent: jest.fn(),
    navigate: jest.fn(),
    setOptions: jest.fn(),
    setParams: jest.fn(),
  };

  const screen = render(<DuoSideBandContext.Provider value>
    <PhonePanelHistoryProvider>
      <ChatScreen
        route={{ key: 'chat', name: 'Chat', params: { sessionId: 'session-1' } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>
  </DuoSideBandContext.Provider>);

  const bodyProps = mockChatBody.mock.calls.at(-1)?.[0] as {
    onStoryExpandedChange: (expanded: boolean) => void;
    onStoryAvailableChange: (available: boolean) => void;
  };
  act(() => {
    bodyProps.onStoryExpandedChange(true);
    bodyProps.onStoryAvailableChange(false);
  });

  const actions = usePhoneRailActions.getState().overrides.at(-1)?.actions ?? [];
  expect(actions.find(action => action.id === 'story')).toEqual(expect.objectContaining({
    selected: false,
    disabled: true,
  }));
  screen.unmount();
});

test('Chat focus hides the parent tab bar for keyboard events and restores it on hide and blur', () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const removeListener = jest.fn();
  const addListener = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    eventName: string,
    listener: (...args: any[]) => void,
  ) => {
    listeners.set(eventName, listener as (event: unknown) => void);
    return { remove: removeListener } as any;
  }) as any);
  let focusEffect: (() => void | (() => void)) | undefined;
  (useFocusEffect as jest.Mock).mockImplementation((effect: () => void | (() => void)) => {
    focusEffect = effect;
  });
  const setTabOptions = jest.fn();
  const navigation = {
    getParent: () => ({ setOptions: setTabOptions }),
    getState: () => ({ index: 0, routes: [{ key: 'chat-keyboard' }] }),
    navigate: jest.fn(),
    setOptions: jest.fn(),
    setParams: jest.fn(),
  };

  render(
    <PhonePanelHistoryProvider>
      <ChatScreen
        route={{ key: 'chat-keyboard', name: 'Chat', params: { sessionId: 'session-1' } } as any}
        navigation={navigation as any}
      />
    </PhonePanelHistoryProvider>,
  );
  const cleanup = focusEffect!();
  setTabOptions.mockClear();

  const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
  const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
  expect(listeners.has(showEvent)).toBe(true);
  expect(listeners.has(hideEvent)).toBe(true);
  listeners.get(showEvent)!({});
  expect(setTabOptions).toHaveBeenLastCalledWith({ tabBarStyle: { display: 'none' } });
  listeners.get(hideEvent)!({});
  expect(setTabOptions).toHaveBeenLastCalledWith({ tabBarStyle: { display: 'flex' } });

  if (typeof cleanup === 'function') cleanup();
  expect(setTabOptions).toHaveBeenLastCalledWith({ tabBarStyle: { display: 'flex' } });
  expect(removeListener).toHaveBeenCalledTimes(2);
  addListener.mockRestore();
  (useFocusEffect as jest.Mock).mockReset();
});

test('듀오 세션 메뉴는 접히는 action 대신 menu 성격으로 등록한다', () => {
  const navigate = jest.fn();
  const screen = render(<DuoSideBandContext.Provider value><PhonePanelHistoryProvider>
    <ChatScreen route={{ key: 'chat-menu', name: 'Chat', params: { sessionId: 'session-1' } } as any}
      navigation={{ getParent: jest.fn(), navigate, setOptions: jest.fn(), setParams: jest.fn() } as any} />
  </PhonePanelHistoryProvider></DuoSideBandContext.Provider>);
  expect(usePhoneRailActions.getState().overrides.at(-1)?.actions.find(action => action.id === 'menu')?.kind).toBe('menu');
  act(() => usePhoneRailActions.getState().overrides.at(-1)?.actions.find(action => action.id === 'files')?.onPress());
  expect(navigate).toHaveBeenCalledWith('SessionFiles', { sessionId: 'session-1' });
  screen.unmount();
});
