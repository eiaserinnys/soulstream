/** Routers and NavigationContainer are real; only OS views and product screen contents are substituted. */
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
jest.mock('../../screens/SearchScreen', () => ({ SearchScreen: () => null }));
jest.mock('../../screens/ChatScreen', () => ({ ChatScreen: () => require('react').createElement(require('react-native').View, { testID: 'real-chat' }) }));
jest.mock('../../screens/SettingsScreen', () => ({ SettingsScreen: () => null }));
jest.mock('../../components/planner/FolderWorkspace', () => ({ FolderWorkspace: () => null }));
jest.mock('../../components/planner/MarkdownDocumentContent', () => ({ MarkdownDocumentContent: () => null }));
jest.mock('../../components/planner/CardDetailSheet', () => ({ CardDetailContent: ({ cardId, onOpenSession }: { cardId: string; onOpenSession?: (id: string) => void }) => {
  const draft = require('../../hooks/usePersistentDraft').usePersistentDraft('card-comment', [cardId], '');
  const ReactModule = require('react');
  const { View, TextInput, Pressable } = require('react-native');
  return ReactModule.createElement(View, null,
    ReactModule.createElement(TextInput, { testID: 'card-draft', value: draft.value, editable: draft.ready, onChangeText: draft.setValue }),
    onOpenSession ? ReactModule.createElement(Pressable, { testID: 'open-card-session', onPress: () => onOpenSession('card-session') }) : null,
  );
} }));
jest.mock('../../components/split/SplitLayout', () => ({ SplitLayout: () => {
  const React = require('react');
  const cardId = require('../../store/uiStore').useUIStore((state: any) => state.selectedCardId);
  return React.createElement(require('react-native').View, { testID: 'real-main' },
    cardId ? React.createElement(require('../../components/planner/CardDetailSheet').CardDetailContent, { cardId }) : null);
} }));
jest.mock('../../screens/PersistentSessionScreen', () => ({ PersistentSessionScreen: () => null }));
jest.mock('../../api/client', () => ({ createApiClient: jest.fn(() => mockApi) }));

import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { createNavigationContainerRef } from '@react-navigation/native';
import { AdaptiveNavigationHost } from '../AdaptiveNavigationHost';
import { LayoutContinuityProvider, useLayoutContinuity } from '../LayoutContinuityContext';
import { PersistentSessionProvider, usePersistentSessionHost } from '../PersistentSessionContext';
import { useUIStore } from '../../store/uiStore';
import { useSearchStore } from '../../store/searchStore';
import { useDraftStore } from '../../store/draftStore';
import { usePersistentDraft } from '../../hooks/usePersistentDraft';
import { useContinuityScroll } from '../../hooks/useContinuityScroll';
import { useChatBottomFollow } from '../../components/chat/useChatBottomFollow';
import { View, Text, Pressable } from 'react-native';
import { SafeAreaInsetsContext, SafeAreaFrameContext } from 'react-native-safe-area-context';
import { useSettingsStore } from '../../store/settingsStore';
import { useAuthStore } from '../../store/authStore';
import { usePlannerStore } from '../../store/plannerStore';
import { useSessionStore } from '../../store/sessionStore';
import { resetPlannerSessionResolverForTest } from '../../lib/planner-folder-workspace';
import { openPreviousPhonePanel } from '../phoneSessionNavigation';

const mockApi = { getSessionsByIds: jest.fn(), listCards: jest.fn(), getPlannerFolder: jest.fn() };
beforeEach(() => {
  jest.clearAllMocks();
  useSettingsStore.setState({ serverUrl: 'https://continuity.test' });
  useAuthStore.setState({ jwt: null });
  useUIStore.setState(useUIStore.getInitialState());
  usePlannerStore.getState().resetForTest();
  useSessionStore.setState({ sessions: {}, catalog: { folders: [], sessions: {} } });
  resetPlannerSessionResolverForTest();
  mockApi.getSessionsByIds.mockImplementation(async (ids: string[]) => ids.map(agentSessionId => ({ agentSessionId, folderId: null })));
  mockApi.listCards.mockResolvedValue({ cards: [] });
});

test.each(['Chat', 'CardDetail', 'FolderWorkspace', 'MarkdownDocument', 'Settings', 'PersistentSession'] as const)(
  '%s survives phone → tablet portrait → landscape → phone', async target => {
    const navigation = createNavigationContainerRef<any>();
    let continuity!: ReturnType<typeof useLayoutContinuity>;
    let host!: ReturnType<typeof usePersistentSessionHost>;
    function Capture() { continuity = useLayoutContinuity(); host = usePersistentSessionHost(); return null; }
    const shell = (device: 'phone' | 'tabletPortrait' | 'tabletLandscape') =>
      <PersistentSessionProvider><LayoutContinuityProvider><Capture />
        <AdaptiveNavigationHost device={device} containerRef={navigation} />
      </LayoutContinuityProvider></PersistentSessionProvider>;
    useUIStore.getState().closeFolderOverlay();
    useUIStore.getState().closeSettings();
    useSearchStore.getState().closeTabletSearch();
    const view = render(shell('phone'));
    await waitFor(() => expect(navigation.isReady()).toBe(true));
    act(() => {
      if (target === 'Chat') navigation.navigate('FeedTab', { screen: 'Chat', params: { sessionId: 'session-a', returnTab: 'FeedTab' } });
      if (target === 'CardDetail') navigation.navigate('DailyTab', { screen: target, params: { cardId: 'card-a' } });
      if (target === 'FolderWorkspace') navigation.navigate('FolderTab', { screen: target, params: { folderPageId: 'page-a', folderTitle: '폴더', folderId: 'folder-a' } });
      if (target === 'MarkdownDocument') navigation.navigate('DailyTab', { screen: target, params: { documentId: 'doc-a' } });
      if (target === 'Settings') {
        continuity.setViewState(JSON.stringify(['settings','workspace']), { category: 'recurring-jobs', jobs: { kind: 'history', jobId: 'job-a' }, persistent: { kind: 'list' } });
        navigation.navigate('SettingsTab');
      }
      if (target === 'PersistentSession') {
        host.store.getState().open({ session_id: 'pas-a' } as any);
        host.store.getState().selectCard('pas-card');
        navigation.navigate('PersistentTab', { screen: 'CardDetail', params: { cardId: 'pas-card' } });
      }
    });
    await act(async () => { view.rerender(shell('tabletPortrait')); });
    await waitFor(() => expect(navigation.getRootState().routes[0].name).toBe('Main'));
    const tabletKey = navigation.getRootState().key;
    if (target === 'Chat') expect(useUIStore.getState()).toMatchObject({ activeSessionId: 'session-a', folderOverlayVisible: true });
    if (target === 'CardDetail') expect(useUIStore.getState().selectedCardId).toBe('card-a');
    if (target === 'FolderWorkspace') expect(useUIStore.getState().selectedFolderPageId).toBe('page-a');
    if (target === 'Settings') expect(useUIStore.getState().settingsVisible).toBe(true);
    view.rerender(shell('tabletLandscape'));
    expect(navigation.getRootState().key).toBe(tabletKey);
    view.rerender(shell('phone'));
    await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe(target === 'PersistentSession' ? 'CardDetail' : target));
    if (target === 'PersistentSession') expect(navigation.getCurrentRoute()?.params).toMatchObject({ cardId: 'pas-card' });
    if (target === 'Settings') expect(continuity.getViewState<any>(JSON.stringify(['settings','workspace'])).jobs.jobId).toBe('job-a');
    view.unmount();
  });

test.each(['DailyTab', 'FolderTab', 'PersistentTab'] as const)(
  '카드 세션에서 연 Chat은 %s 출발로 두 번 접었다 펴도 카드와 복귀 탭을 보존한다', async origin => {
    const navigation = createNavigationContainerRef<any>();
    let host!: ReturnType<typeof usePersistentSessionHost>;
    function Capture() { host = usePersistentSessionHost(); return null; }
    const shell = (device: 'phone' | 'tabletPortrait') =>
      <PersistentSessionProvider><LayoutContinuityProvider><Capture />
        <AdaptiveNavigationHost device={device} containerRef={navigation} />
      </LayoutContinuityProvider></PersistentSessionProvider>;
    const view = render(shell('phone'));
    await waitFor(() => expect(navigation.isReady()).toBe(true));

    if (origin === 'FolderTab') {
      act(() => navigation.navigate('FolderTab', { screen: 'FolderWorkspace', params: { folderPageId: 'page-a', folderTitle: '폴더', folderId: 'folder-a' } }));
      await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('FolderWorkspace'));
      act(() => navigation.navigate('FolderTab', { screen: 'CardDetail', params: { cardId: 'card-a' } }));
    } else if (origin === 'DailyTab') {
      act(() => navigation.navigate('DailyTab', { screen: 'CardDetail', params: { cardId: 'card-a' } }));
    } else {
      act(() => {
        host.store.getState().open({ session_id: 'pas-a' } as any);
        host.store.getState().selectCard('card-a');
        navigation.navigate('PersistentTab', { screen: 'CardDetail', params: { cardId: 'card-a' } });
      });
    }
    await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('CardDetail'));
    fireEvent.press(view.getByTestId('open-card-session'));
    await waitFor(() => expect(navigation.getCurrentRoute()).toMatchObject({
      name: 'Chat', params: { sessionId: 'card-session', returnTab: origin },
    }));

    for (let cycle = 0; cycle < 2; cycle += 1) {
      await act(async () => { view.rerender(shell('tabletPortrait')); });
      await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Main'));
      expect(useUIStore.getState()).toMatchObject({ selectedCardId: 'card-a', activeSessionId: 'card-session' });

      await act(async () => { view.rerender(shell('phone')); });
      await waitFor(() => expect(navigation.getCurrentRoute()).toMatchObject({
        name: 'Chat', params: { sessionId: 'card-session', returnTab: origin },
      }));
      const root = navigation.getRootState();
      const feed = root.routes.find((route: any) => route.name === 'FeedTab')!.state!;
      expect(feed.routes[feed.index!]!).toMatchObject({ name: 'Chat', params: { sessionId: 'card-session' } });
    }

    const chatReturnTab = (navigation.getCurrentRoute()?.params as { returnTab?: typeof origin } | undefined)?.returnTab ?? origin;
    act(() => openPreviousPhonePanel({ getParent: () => navigation, goBack: () => navigation.goBack() }, chatReturnTab));
    await waitFor(() => expect(navigation.getCurrentRoute()).toMatchObject({ name: 'CardDetail', params: { cardId: 'card-a' } }));
    expect(navigation.getRootState().routes[navigation.getRootState().index!].name).toBe(origin);

    act(() => navigation.goBack());
    const sourceRoute = origin === 'DailyTab' ? 'Daily' : origin === 'FolderTab' ? 'FolderWorkspace' : 'PersistentSession';
    await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe(sourceRoute));
    view.unmount();
  },
);

test('tablet overlay closure and a newer selection win over the old phone snapshot', async () => {
  const navigation = createNavigationContainerRef<any>();
  const shell = (device: 'phone' | 'tabletPortrait') => <PersistentSessionProvider><LayoutContinuityProvider>
    <AdaptiveNavigationHost device={device} containerRef={navigation} />
  </LayoutContinuityProvider></PersistentSessionProvider>;
  const view = render(shell('phone'));
  await waitFor(() => expect(navigation.isReady()).toBe(true));
  act(() => { navigation.navigate('FeedTab', { screen: 'Chat', params: { sessionId: 'old' } }); });
  await act(async () => { view.rerender(shell('tabletPortrait')); });
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Main'));
  act(() => { useUIStore.getState().openSessionOverlay('new'); });
  view.rerender(shell('phone'));
  await waitFor(() => expect(navigation.getCurrentRoute()?.params).toMatchObject({ sessionId: 'new' }));
  await act(async () => { view.rerender(shell('tabletPortrait')); });
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Main'));
  act(() => { useUIStore.getState().closeFolderOverlay(); });
  view.rerender(shell('phone'));
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Feed'));
  view.unmount();
});

test('검색어는 phone → tablet → phone 전환 뒤에도 남는다', async () => {
  const navigation = createNavigationContainerRef<any>();
  const shell = (device: 'phone' | 'tabletPortrait') => <PersistentSessionProvider><LayoutContinuityProvider>
    <AdaptiveNavigationHost device={device} containerRef={navigation} />
  </LayoutContinuityProvider></PersistentSessionProvider>;
  useSearchStore.getState().closeTabletSearch();
  const view = render(shell('phone'));
  await waitFor(() => expect(navigation.isReady()).toBe(true));
  act(() => { navigation.navigate('FeedTab', { screen: 'Search' }); });
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Search'));
  act(() => { useSearchStore.getState().setQuery('지도 검색'); });

  await act(async () => { view.rerender(shell('tabletPortrait')); });
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Main'));
  expect(useSearchStore.getState()).toMatchObject({ query: '지도 검색', tabletActive: true });

  await act(async () => { view.rerender(shell('phone')); });
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Search'));
  expect(useSearchStore.getState().query).toBe('지도 검색');

  act(() => { useSearchStore.getState().setQuery(''); });
  await act(async () => { view.rerender(shell('tabletPortrait')); });
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Main'));
  expect(useSearchStore.getState().query).toBe('');
  view.unmount();
});

test('unidentified draft and a reading scroll offset survive a composer remount', () => {
  (useDraftStore.persist as any).hasHydrated = () => true;
  let memory!: ReturnType<typeof useLayoutContinuity>;
  const list = { current: { scrollToOffset: jest.fn(), recordInteraction: jest.fn() } } as any;
  let follow!: ReturnType<typeof useChatBottomFollow>;
  function Composer() {
    const draft = usePersistentDraft('chat', ['session-a'], '');
    follow = useChatBottomFollow({ flatListRef: list, sessionId: 'session-a', bottomItemKey: 'last' });
    return <View><Text testID="draft">{draft.value}</Text><Pressable testID="edit" onPress={() => draft.setValue('작성 중')} /></View>;
  }
  function Capture() { memory = useLayoutContinuity(); return null; }
  const shell = (shown: boolean) => <LayoutContinuityProvider><Capture />{shown ? <Composer /> : null}</LayoutContinuityProvider>;
  const view = render(shell(true));
  fireEvent.press(view.getByTestId('edit'));
  act(() => { follow.onScrollBeginDrag(); follow.onScrollOffsetChange(330); });
  expect(memory.readScroll(JSON.stringify(['chat','session-a']))).toEqual({ offsetY: 330, followBottom: false });
  view.rerender(shell(false));
  list.current.scrollToOffset.mockClear();
  view.rerender(shell(true));
  expect(view.getByTestId('draft').props.children).toBe('작성 중');
  act(() => { follow.onContentSizeChange(2000); });
  expect(list.current.scrollToOffset).toHaveBeenCalledWith({ offset: 330, animated: false });
});

test('measured scroll owner waits for real content, clamps, and honors a new drag', () => {
  let memory!: ReturnType<typeof useLayoutContinuity>;
  let scroll!: ReturnType<typeof useContinuityScroll>;
  const scrollTo = jest.fn();
  function Capture() { memory = useLayoutContinuity(); return null; }
  function Probe({ ready }: { ready: boolean }) { scroll = useContinuityScroll('card', scrollTo, ready); return null; }
  const shell = (shown: boolean, ready = true) => <LayoutContinuityProvider><Capture />{shown ? <Probe ready={ready} /> : null}</LayoutContinuityProvider>;
  const view = render(shell(false));
  memory.writeScroll('card', { offsetY: 500 });
  view.rerender(shell(true, false));
  act(() => {
    scroll.onLayout({ nativeEvent: { layout: { height: 300 } } } as any);
    scroll.onContentSizeChange(500, 20);
    scroll.onScroll({ nativeEvent: { contentOffset: { y: 0 } } } as any);
  });
  expect(memory.readScroll('card')?.offsetY).toBe(500);
  act(() => { scroll.onContentSizeChange(500, 700); });
  view.rerender(shell(true));
  expect(scrollTo).toHaveBeenCalledWith(400);
  view.rerender(shell(false));
  view.rerender(shell(true));
  act(() => {
    scroll.onScrollBeginDrag();
    scroll.onScroll({ nativeEvent: { contentOffset: { y: 125 } } } as any);
  });
  expect(memory.readScroll('card')?.offsetY).toBe(125);
});

test.each(['card', 'folder'] as const)('%s detail wins after leaving chat and folding', async kind => {
  const navigation = createNavigationContainerRef<any>();
  let continuity!: ReturnType<typeof useLayoutContinuity>;
  function Capture() { continuity = useLayoutContinuity(); return null; }
  const shell = (device: 'phone' | 'tabletPortrait') =>
    <PersistentSessionProvider><LayoutContinuityProvider><Capture />
      <AdaptiveNavigationHost device={device} containerRef={navigation} />
    </LayoutContinuityProvider></PersistentSessionProvider>;
  useUIStore.getState().closeFolderOverlay();
  useUIStore.setState({ selectedFolderPageId: null });
  const view = render(shell('tabletPortrait'));
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Main'));
  const overlayKey = kind === 'card' ? 'detail-card' : 'detail-folder';
  act(() => {
    if (kind === 'card') useUIStore.getState().openCardOverlay(overlayKey, null);
    else useUIStore.getState().openFolderOverlay(overlayKey, null);
    continuity.setViewState(JSON.stringify(['folder-overlay', overlayKey]), 'chat');
    useUIStore.getState().setActiveSessionId('explicit-session');
  });
  expect(continuity.getLastLocation()?.kind).toBe('chat');
  act(() => {
    continuity.setViewState(JSON.stringify(['folder-overlay', overlayKey]), 'detail');
    useUIStore.setState({ overlaySessionExplicit: false });
  });
  expect(useUIStore.getState().activeSessionId).toBe('explicit-session');
  expect(continuity.getLastLocation()?.kind).toBe(kind === 'card' ? 'cardDetail' : 'folderWorkspace');
  view.rerender(shell('phone'));
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe(kind === 'card' ? 'CardDetail' : 'FolderWorkspace'));
  view.unmount();
});

test('an automatically selected card assignee remains supporting context when folded', async () => {
  const navigation = createNavigationContainerRef<any>();
  const shell = (device: 'phone' | 'tabletPortrait') => <PersistentSessionProvider><LayoutContinuityProvider>
    <AdaptiveNavigationHost device={device} containerRef={navigation} />
  </LayoutContinuityProvider></PersistentSessionProvider>;
  useUIStore.setState({ selectedFolderPageId: null });
  const view = render(shell('phone'));
  await waitFor(() => expect(navigation.isReady()).toBe(true));
  act(() => { navigation.navigate('DailyTab', { screen: 'CardDetail', params: { cardId: 'auto-card' } }); });
  await act(async () => { view.rerender(shell('tabletPortrait')); });
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Main'));
  act(() => { useUIStore.getState().initializeCardSessionSelection('auto-card', 'assignee'); });
  expect(useUIStore.getState()).toMatchObject({ activeSessionId: 'assignee', overlaySessionExplicit: false });
  view.rerender(shell('phone'));
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('CardDetail'));
  expect(navigation.getCurrentRoute()?.params).toMatchObject({ cardId: 'auto-card' });
  view.unmount();
});

test('a new explicit card-session request supersedes the remembered detail step', async () => {
  const navigation = createNavigationContainerRef<any>();
  let continuity!: ReturnType<typeof useLayoutContinuity>;
  function Capture() { continuity = useLayoutContinuity(); return null; }
  const shell = (device: 'phone' | 'tabletPortrait') =>
    <PersistentSessionProvider><LayoutContinuityProvider><Capture />
      <AdaptiveNavigationHost device={device} containerRef={navigation} />
    </LayoutContinuityProvider></PersistentSessionProvider>;
  useUIStore.setState({ selectedFolderPageId: null });
  const view = render(shell('tabletPortrait'));
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Main'));
  act(() => {
    useUIStore.getState().openCardOverlay('reopened-card');
    continuity.setViewState(JSON.stringify(['folder-overlay', 'reopened-card']), 'detail');
    useUIStore.setState({ overlaySessionExplicit: false });
  });
  expect(continuity.getLastLocation()?.kind).toBe('cardDetail');
  act(() => { useUIStore.getState().openCardOverlay('reopened-card', 'new-session'); });
  expect(continuity.getViewState(JSON.stringify(['folder-overlay', 'reopened-card']))).toBe('chat');
  expect(continuity.getLastLocation()).toMatchObject({ kind: 'chat', sessionId: 'new-session' });
  view.rerender(shell('phone'));
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('Chat'));
  expect(navigation.getCurrentRoute()?.params).toMatchObject({ sessionId: 'new-session' });
  view.unmount();
});

test('a delayed phone rail inset preserves the restored nested card stack and draft', async () => {
  const navigation = createNavigationContainerRef<any>();
  const shell = (device: 'phone' | 'tabletPortrait', right: number) =>
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width: device === 'phone' ? 466 : 669, height: device === 'phone' ? 678 : 951 }}>
      <SafeAreaInsetsContext.Provider value={{ top: 20, bottom: 20, left: 0, right }}>
        <PersistentSessionProvider><LayoutContinuityProvider>
          <AdaptiveNavigationHost device={device} containerRef={navigation} />
        </LayoutContinuityProvider></PersistentSessionProvider>
      </SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider>;
  const view = render(shell('tabletPortrait', 0));
  await waitFor(() => expect(navigation.isReady()).toBe(true));
  act(() => { useUIStore.getState().openCardOverlay('rail-card'); });
  await waitFor(() => expect(view.getByTestId('card-draft').props.editable).toBe(true));
  fireEvent.changeText(view.getByTestId('card-draft'), '접는 중에도 보존');
  expect(view.getByTestId('card-draft').props.value).toBe('접는 중에도 보존');
  view.rerender(shell('phone', 0));
  await waitFor(() => expect(navigation.getCurrentRoute()?.name).toBe('CardDetail'));
  const routeKey = navigation.getCurrentRoute()?.key;
  view.rerender(shell('phone', 84));
  await act(async () => {});
  expect(navigation.getCurrentRoute()).toMatchObject({ key: routeKey, name: 'CardDetail', params: { cardId: 'rail-card' } });
  expect(view.getByTestId('card-draft').props.value).toBe('접는 중에도 보존');
  view.unmount();
});

test('unfolding a feed chat resolves its linked folder through the real feed opener', async () => {
  mockApi.getSessionsByIds.mockResolvedValue([{
    agentSessionId: 'linked-feed', folderId: 'linked-folder', cardId: null,
    displayName: '연결 대화', status: 'completed', createdAt: '', updatedAt: '',
  }]);
  mockApi.getPlannerFolder.mockResolvedValue({
    folder: { id: 'linked-folder', name: '연결 폴더', parentFolderId: null, archived: false, status: 'open', version: 1 },
    page: { id: 'linked-page', title: '연결 폴더', metadata: {} }, blocks: [], cards: [],
    subfolders: { items: [], nextCursor: null }, sessions: { items: [], nextCursor: null },
  });
  const navigation = createNavigationContainerRef<any>();
  let memory!: ReturnType<typeof useLayoutContinuity>;
  function Capture() { memory = useLayoutContinuity(); return null; }
  const shell = (device: 'phone' | 'tabletPortrait') => <PersistentSessionProvider><LayoutContinuityProvider>
    <Capture />
    <AdaptiveNavigationHost device={device} containerRef={navigation} />
  </LayoutContinuityProvider></PersistentSessionProvider>;
  const view = render(shell('phone'));
  await waitFor(() => expect(navigation.isReady()).toBe(true));
  act(() => { navigation.navigate('FeedTab', { screen: 'Chat', params: { sessionId: 'linked-feed', focusEventId: 31, storyOpenRequestId: 77 } }); });
  await act(async () => { view.rerender(shell('tabletPortrait')); });
  await waitFor(() => expect(useUIStore.getState()).toMatchObject({
    selectedFolderPageId: 'linked-page', activeSessionId: 'linked-feed',
    folderOverlayVisible: true, sessionFolderResolution: null, focusEventId: 31, storyOpenRequestId: 77,
  }));
  expect(mockApi.getPlannerFolder).toHaveBeenCalledWith('linked-folder', { includeCompleted: false });
  expect(usePlannerStore.getState().selectedFolderSnapshot?.page.title).toBe('연결 폴더');
  expect(memory.getLastLocation()).toMatchObject({
    kind: 'chat', sessionId: 'linked-feed',
    folder: { folderPageId: 'linked-page', folderTitle: '연결 폴더', folderId: 'linked-folder' },
  });
  view.unmount();
});

test('partial list measurements retain the pending offset until the full content is available', () => {
  let memory!: ReturnType<typeof useLayoutContinuity>;
  let scroll!: ReturnType<typeof useContinuityScroll>;
  const key = JSON.stringify(['feed', 'global']);
  const scrollTo = jest.fn();
  function Capture() { memory = useLayoutContinuity(); return null; }
  function Probe() { scroll = useContinuityScroll(key, scrollTo); return null; }
  const shell = (shown: boolean) => <LayoutContinuityProvider><Capture />{shown ? <Probe /> : null}</LayoutContinuityProvider>;
  const view = render(shell(false));
  memory.writeScroll(key, { offsetY: 479 });
  view.rerender(shell(true));
  act(() => {
    scroll.onLayout({ nativeEvent: { layout: { height: 790 } } } as any);
    expect(scroll.onContentSizeChange(669, 796)).toBe(false);
    scroll.onScroll({ nativeEvent: { contentOffset: { y: 6 } } } as any);
  });
  expect(scrollTo).toHaveBeenLastCalledWith(6);
  expect(memory.readScroll(key)).toEqual({ offsetY: 479 });
  act(() => { expect(scroll.onContentSizeChange(669, 2000)).toBe(true); });
  expect(scrollTo).toHaveBeenLastCalledWith(479);
  act(() => { scroll.onScroll({ nativeEvent: { contentOffset: { y: 479 } } } as any); });
  expect(memory.readScroll(key)).toEqual({ offsetY: 479 });
});
