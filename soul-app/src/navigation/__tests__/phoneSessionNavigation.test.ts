import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { appDictionaries } from '../../../../packages/i18n/src/app';
import { StackActions } from '@react-navigation/native';
import {
  openPhoneCard,
  openPhoneChat,
  openPhoneFeed,
  openPreviousPhonePanel,
} from '../phoneSessionNavigation';
import { PhoneSessionFeedScreen, TabNavigator } from '../TabNavigator';
import { PersistentSessionProvider } from '../PersistentSessionContext';
import { getBottomTabCaptures, getNativeStackCaptures } from './navigationCaptureMock';

jest.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: require('./navigationCaptureMock').createNativeStackNavigatorCapture,
}));
jest.mock('@react-navigation/bottom-tabs', () => ({
  createBottomTabNavigator: require('./navigationCaptureMock').createBottomTabNavigatorCapture,
}));
jest.mock('../../hooks/useSessionsStream', () => ({ useSessionsStream: jest.fn() }));

jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useIsFocused: () => true,
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('../../screens/StarredFoldersScreen', () => ({ StarredFoldersScreen: () => null }));
jest.mock('../../screens/ProjectListScreen', () => ({ ProjectListScreen: () => null }));
jest.mock('../../screens/ChatScreen', () => ({ ChatScreen: () => null }));
jest.mock('../../screens/SettingsScreen', () => ({ SettingsScreen: () => null }));
jest.mock('../../components/planner/FolderWorkspace', () => ({ FolderWorkspace: () => null }));

jest.mock('../../screens/SessionFeedScreen', () => {
  const ReactModule = require('react');
  const { TouchableOpacity } = require('react-native');
  return {
    SessionFeedScreen: ({ onOpenSession }: { onOpenSession: (sessionId: string) => void }) => (
      ReactModule.createElement(TouchableOpacity, {
        testID: 'mock-session-feed-open',
        onPress: () => onOpenSession('session-1'),
      })
    ),
  };
});

describe('phone session navigation', () => {
  test('현재 stack의 부모 tab에서 FeedTab.Chat으로 이동한다', () => {
    const navigate = jest.fn();
    const getParent = jest.fn(() => ({ navigate }));

    expect(openPhoneChat({ getParent }, 'session-1')).toBe(true);
    expect(getParent).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('FeedTab', {
      screen: 'Chat', initial: false,
      params: { sessionId: 'session-1' },
    });
  });

  test('Chat stack의 부모 tab에서 FeedTab으로 이동한다', () => {
    const navigate = jest.fn();
    const getParent = jest.fn(() => ({ navigate }));

    expect(openPhoneFeed({ getParent })).toBe(true);
    expect(getParent).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('FeedTab');
  });

  test('지연 조회된 직전 root tab으로 이동하고 parent가 없으면 명시적으로 실패한다', () => {
    const navigate = jest.fn();

    expect(openPreviousPhonePanel({ getParent: () => ({ navigate }) }, 'FolderTab')).toBe(true);
    expect(navigate).toHaveBeenCalledWith('FolderTab');
    expect(openPreviousPhonePanel({ getParent: () => undefined }, 'FeedTab')).toBe(false);
  });

  test('피드와 데일리·별표·프로젝트 업무가 같은 ChatTab 경로를 공유한다', () => {
    const source = read('../TabNavigator.tsx');
    expect(source.match(/openPhoneChat\(navigation, sessionId\)/g)).toHaveLength(2);
    expect(source).not.toContain("getParent()?.getParent()?.navigate('ChatTab'");
  });

  test('폰 피드 화면에서 세션을 누르면 실제로 FeedTab.Chat에 도달한다', () => {
    const navigate = jest.fn();
    const screen = render(
      React.createElement(PhoneSessionFeedScreen, {
        navigation: { getParent: () => ({ navigate }) } as any,
        route: { key: 'feed', name: 'Feed' } as any,
      }),
    );

    fireEvent.press(screen.getByTestId('mock-session-feed-open'));

    expect(navigate).toHaveBeenCalledWith('FeedTab', {
      screen: 'Chat', initial: false,
      params: { sessionId: 'session-1' },
    });
  });

  test('폰 채팅 빈 상태는 왼쪽 패널을 언급하지 않고 피드 복귀 동작을 제공한다', () => {
    const source = read('../../screens/ChatScreen.tsx');
    expect(source).toContain("translate('app-shell:chatScreen.chooseASessionFromTheFeed')");
    expect(appDictionaries.ko['app-shell'].chatScreen.chooseASessionFromTheFeed).toBe('피드에서 세션을 선택하세요');
    expect(source).toContain('openPhoneFeed(navigation)');
    expect(source).not.toContain('<ChatBody sessionId={undefined} />');
  });

  test('폰 채팅 route는 네이티브 머리를 꺼 화면 안 머리와 두 겹이 되지 않는다', () => {
    render(React.createElement(PersistentSessionProvider, null, React.createElement(TabNavigator)));
    const feedTab = getBottomTabCaptures()[0].screens.find(screen => screen.name === 'FeedTab')!;
    render(React.createElement(PersistentSessionProvider, null, React.createElement(feedTab.component)));
    const feedScreens = getNativeStackCaptures()[2].screens;

    expect(feedScreens[4].name).toBe('Chat');
    expect(feedScreens[4].options.headerShown).toBe(false);
  });
});

function read(relativePath: string): string {
  return fs.readFileSync(path.resolve(__dirname, relativePath), 'utf8');
}

// These route contracts isolate screen bodies, including the new card detail route.
jest.mock('../../components/planner/CardDetailSheet', () => ({ CardDetailContent: () => null, CardDetailSheet: () => null }));

test.each(['DailyTab', 'FolderTab', 'PersistentTab', 'FeedTab', 'SettingsTab'])('실제 출발 %s가 Feed/Chat params에 보존되고 돌아갈 때 Chat을 pop한다', origin => {
  const navigate = jest.fn();
  const goBack = jest.fn();
  const navigation = { getParent: () => ({ navigate, getState: () => ({ index: 0, routes: [{ name: origin }] }) }), goBack };
  openPhoneChat(navigation, 'ordinary');
  expect(navigate).toHaveBeenCalledWith('FeedTab', { screen: 'Chat', initial: false, params: { sessionId: 'ordinary', returnTab: origin } });
  openPreviousPhonePanel(navigation, origin as any);
  expect(goBack).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenLastCalledWith(origin);
});
test('Feed/Chat에서 다른 세션을 열어도 원래 Folder 복귀 경로와 알림 usageEntry가 유지된다', () => {
  const navigate = jest.fn();
  const tabs = { navigate, getRootState: () => ({ index: 0, routes: [{ name: 'FeedTab', state: { index: 1, routes: [{ name: 'Feed' }, { name: 'Chat', params: { returnTab: 'FolderTab' } }] } }] }) };
  openPhoneChat({ getParent: () => tabs }, 'new-session', undefined, undefined, 'notification');
  expect(navigate).toHaveBeenCalledWith('FeedTab', { screen: 'Chat', initial: false, params: { sessionId: 'new-session', returnTab: 'FolderTab', usageEntry: 'notification' } });
});

function phoneCardRoot(activeTab: string, stack?: unknown) {
  const navigate = jest.fn();
  const dispatch = jest.fn();
  const root = {
    navigate,
    dispatch,
    getRootState: () => ({
      index: 0,
      routes: [{ name: activeTab, key: `${activeTab}-tab`, state: stack }],
    }),
  };
  return { root, navigate, dispatch };
}

describe('openPhoneCard', () => {
  test.each([
    ['DailyTab', 'Daily'],
    ['FolderTab', 'FolderList'],
    ['FeedTab', 'Feed'],
    ['SettingsTab', 'Settings'],
  ] as const)('활성 %s 스택에 CardDetail을 push한다', (tab, topRoute) => {
    const stack = { key: `${tab}-stack`, index: 0, routes: [{ name: topRoute }] };
    const { root, navigate, dispatch } = phoneCardRoot(tab, stack);

    openPhoneCard(root, 'card-1');

    expect(dispatch).toHaveBeenCalledWith({
      ...StackActions.push('CardDetail', { cardId: 'card-1' }),
      target: `${tab}-stack`,
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  test('PersistentTab은 카드 데스크가 아닌 단독 상세(cardDesk: false)를 현재 스택에 push한다', () => {
    const stack = { key: 'persistent-stack', index: 0, routes: [{ name: 'PersistentSession' }] };
    const { root, navigate, dispatch } = phoneCardRoot('PersistentTab', stack);

    openPhoneCard(root, 'card-1');

    expect(dispatch).toHaveBeenCalledWith({
      ...StackActions.push('CardDetail', { cardId: 'card-1', cardDesk: false }),
      target: 'persistent-stack',
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  test('PersistentTab 카드 데스크(cardDesk: true) 위 같은 카드 알림은 중복 생략하지 않고 단독 상세를 쌓는다', () => {
    const stack = {
      key: 'persistent-stack',
      index: 1,
      routes: [
        { name: 'PersistentSession' },
        { name: 'CardDetail', params: { cardId: 'card-1', cardDesk: true } },
      ],
    };
    const { root, dispatch } = phoneCardRoot('PersistentTab', stack);

    openPhoneCard(root, 'card-1');

    expect(dispatch).toHaveBeenCalledWith({
      ...StackActions.push('CardDetail', { cardId: 'card-1', cardDesk: false }),
      target: 'persistent-stack',
    });
  });

  test('하위 스택이 아직 초기화되지 않은 콜드 스타트에서는 활성 탭의 CardDetail로 navigate한다', () => {
    const { root, navigate, dispatch } = phoneCardRoot('DailyTab', undefined);

    openPhoneCard(root, 'card-1');

    expect(navigate).toHaveBeenCalledWith('DailyTab', {
      screen: 'CardDetail', initial: false, params: { cardId: 'card-1' },
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  test('dispatch가 없는 root는 하위 스택이 있어도 활성 탭의 CardDetail로 navigate한다', () => {
    const navigate = jest.fn();
    const stack = { key: 'feed-stack', index: 0, routes: [{ name: 'Feed' }] };

    openPhoneCard({
      navigate,
      getRootState: () => ({ index: 0, routes: [{ name: 'FeedTab', state: stack }] }),
    }, 'card-1');

    expect(navigate).toHaveBeenCalledWith('FeedTab', {
      screen: 'CardDetail', initial: false, params: { cardId: 'card-1' },
    });
  });

  test('getRootState가 없는 root는 DailyTab의 CardDetail로 fallback한다', () => {
    const navigate = jest.fn();

    openPhoneCard({ navigate }, 'card-1');

    expect(navigate).toHaveBeenCalledWith('DailyTab', {
      screen: 'CardDetail', initial: false, params: { cardId: 'card-1' },
    });
  });
});
