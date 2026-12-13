/** Real routers and navigation container; only OS views and product screen contents are substituted. */
jest.mock('../../../node_modules/@react-navigation/native-stack/lib/module/views/NativeStackView.native.js', () => jest.requireActual('../../../node_modules/@react-navigation/native-stack/lib/module/views/NativeStackView.js'));
jest.mock('react-native-screens', () => {
  const { View } = require('react-native');
  return { Screen: View, ScreenContainer: View, ScreenStack: View, ScreenStackItem: View,
    ScreenStackHeaderConfig: View, screensEnabled: () => false, enableScreens: jest.fn() };
});
jest.mock('../../hooks/useSessionsStream', () => ({ useSessionsStream: jest.fn() }));
jest.mock('../../hooks/useNodeConnectivityStream', () => ({ useNodeConnectivityStream: jest.fn() }));
jest.mock('../../components/UiUsageEventsHost', () => ({ UiUsageEventsHost: () => null }));
jest.mock('../PhoneCardHome', () => ({ PhoneCardHome: () => require('react').createElement(require('react-native').View, { testID: 'real-daily' }) }));
jest.mock('../../screens/FolderListScreen', () => ({ FolderListScreen: () => require('react').createElement(require('react-native').View, { testID: 'real-folder' }) }));
jest.mock('../../screens/SessionFeedScreen', () => ({ SessionFeedScreen: () => require('react').createElement(require('react-native').View, { testID: 'real-feed' }) }));
jest.mock('../../screens/SearchScreen', () => ({
  SearchScreen: (props: { onOpenSession(sessionId: string, eventId?: number): void }) =>
    require('react').createElement(
      require('react-native').Pressable,
      {
        testID: 'mock-search-result',
        onPress: () => props.onOpenSession('session-folder', 42),
      },
      require('react').createElement(require('react-native').Text, null, 'result'),
    ),
}));
jest.mock('../../screens/ChatScreen', () => ({ ChatScreen: () => require('react').createElement(require('react-native').View, { testID: 'real-chat' }) }));
jest.mock('../../screens/SettingsScreen', () => ({ SettingsScreen: () => null }));
jest.mock('../../components/planner/FolderWorkspace', () => ({ FolderWorkspace: () => null }));
jest.mock('../../components/split/SplitLayout', () => ({ SplitLayout: () => require('react').createElement(require('react-native').View, { testID: 'real-main' }) }));
jest.mock('../../screens/PersistentSessionScreen', () => ({ PersistentSessionScreen: () => null }));
jest.mock('../../lib/planner-folder-workspace', () => ({
  resolvePlannerSessionFolder: jest.fn(),
}));

import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { TabNavigator } from '../TabNavigator';
import { PersistentSessionProvider } from '../PersistentSessionContext';
import { buildPhoneState } from '../layoutNavigationState';
import { resolvePlannerSessionFolder } from '../../lib/planner-folder-workspace';

function folderTabTop(state: any): string | undefined {
  const tab = state?.routes?.find((route: any) => route.name === 'FolderTab');
  const routes = tab?.state?.routes ?? [];
  const index = tab?.state?.index ?? 0;
  return routes[index]?.name;
}

test('폴더가 있는 세션을 검색 목록에서 열고 뒤로를 누르면 검색 목록이 보이고 폴더 탭 화면은 바뀌지 않는다', async () => {
  (resolvePlannerSessionFolder as jest.Mock).mockResolvedValue({
    page: { id: 'folder-x', title: '폴더 X' },
  });
  const navigation = createNavigationContainerRef<any>();
  const view = render(
    <PersistentSessionProvider>
      <NavigationContainer
        ref={navigation}
        initialState={buildPhoneState({ originTab: 'FeedTab', kind: 'search' })}
      >
        <TabNavigator />
      </NavigationContainer>
    </PersistentSessionProvider>,
  );
  await waitFor(() => expect(navigation.isReady()).toBe(true));
  act(() => navigation.navigate('FolderTab'));
  await waitFor(() => expect(folderTabTop(navigation.getRootState())).toBe('FolderList'));
  act(() => navigation.navigate('FeedTab'));
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Search'));

  fireEvent.press(view.getByTestId('mock-search-result'));

  await waitFor(() => expect(navigation.getCurrentRoute()).toMatchObject({
    name: 'Chat',
    params: {
      sessionId: 'session-folder',
      focusEventId: 42,
      returnTab: 'FeedTab',
    },
  }));
  expect(resolvePlannerSessionFolder).not.toHaveBeenCalled();
  expect(folderTabTop(navigation.getRootState())).toBe('FolderList');

  act(() => navigation.goBack());

  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Search'));
  expect(folderTabTop(navigation.getRootState())).toBe('FolderList');
  view.unmount();
});
