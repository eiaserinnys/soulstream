import React from 'react';
import * as ReactNative from 'react-native';
import { StyleSheet, View } from 'react-native';
import {
  SafeAreaProvider,
  SafeAreaView,
  type Metrics,
} from 'react-native-safe-area-context';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { ThreePaneLayout } from '../ThreePaneLayout';
import { TwoPaneWithDrawer } from '../TwoPaneWithDrawer';
import { TabletSafeAreaFrame } from '../TabletSafeAreaFrame';
import { useUIStore } from '../../../store/uiStore';
import { useSearchStore } from '../../../store/searchStore';
import { DuoSideBandContext, DuoTopBandContext } from '../../../navigation/tabContract';
import { DefaultTheme, NavigationContext, ThemeProvider } from '@react-navigation/native';
import { usePhoneRailActions } from '../../../navigation/phoneRailActions';
import { AppKeyboardAvoidingView } from '../../AppKeyboardAvoidingView';
import { PersistentSessionProvider } from '../../../navigation/PersistentSessionContext';

const mockOpenPlannerSessionWorkspace = jest.fn();
const mockOpenFeedSessionCardWorkspace = jest.fn();

jest.mock('../../../navigation/TabletPersistentEntry', () => ({ TabletPersistentEntry: () => require('react').createElement(require('react-native').View, { testID: 'tablet-persistent-entry' }) }));
jest.mock('../SidebarPane', () => ({
  SidebarPane: ({ active }: { active?: boolean }) => require('react').createElement(require('react-native').View, { testID: 'planner-navigation', accessibilityState: { expanded: active } }),
}));
jest.mock('../MainListPane', () => ({
  MainListPane: ({ onMenuPress }: { onMenuPress?: () => void }) => require('react').createElement(
    require('react-native').TouchableOpacity,
    { testID: 'planner-main', onPress: onMenuPress },
  ),
}));
jest.mock('../Splitter', () => ({
  Splitter: ({ onWidthChange }: { onWidthChange: (width: number) => void }) => require('react').createElement(
    require('react-native').View,
    { testID: 'splitter', onWidthChange },
  ),
}));
jest.mock('../../../screens/SessionFeedScreen', () => ({
  SessionFeedScreen: ({ onOpenSession }: { onOpenSession?: (sessionId: string) => void }) => (
    require('react').createElement(
      require('react-native').TouchableOpacity,
      {
        testID: 'planner-sessions',
        onPress: () => onOpenSession?.('session-1'),
      },
    )
  ),
}));
jest.mock('../../planner/FolderWorkspaceReadOverlay', () => ({
  FolderWorkspaceReadOverlay: () => require('react').createElement(require('react-native').View, { testID: 'task-workspace-overlay' }),
}));
jest.mock('../../../lib/planner-folder-workspace', () => ({
  openPlannerSessionWorkspace: (...args: unknown[]) => mockOpenPlannerSessionWorkspace(...args),
  recordPlannerSessionView: jest.fn(),
}));
jest.mock('../../../lib/session-feed-card-workspace', () => ({
  openFeedSessionCardWorkspace: (...args: unknown[]) => mockOpenFeedSessionCardWorkspace(...args),
}));
jest.mock('../../../screens/SearchScreen', () => ({
  SearchScreen: ({ onOpenSession }: {
    onOpenSession: (sessionId: string, eventId?: number, storyOpenRequestId?: number) => void;
  }) => require('react').createElement(require('react-native').TouchableOpacity, {
    testID: 'planner-search-session',
    onPress: () => onOpenSession('search-session', 42, 9),
  }),
}));

describe('iPad v3 planner shell', () => {
  beforeEach(() => {
    mockOpenPlannerSessionWorkspace.mockClear();
    mockOpenFeedSessionCardWorkspace.mockClear();
    useSearchStore.getState().reset();
    useUIStore.setState({
      folderOverlayVisible: false,
      paneLeftWidth: 240,
      paneMiddleWidth: 480,
      paneMiddleWidthTwoPane: null,
      settingsVisible: false,
      cardBoardExpanded: false,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('듀오 세로 메인 도구는 검색, 설정, 서랍과 덮개 상태를 연결한다', () => {
    const previousWindow = ReactNative.Dimensions.get('window');
    const previousScreen = ReactNative.Dimensions.get('screen');
    ReactNative.Dimensions.set({ window: { width: 669, height: 951, scale: 1, fontScale: 1 }, screen: { width: 669, height: 951, scale: 1, fontScale: 1 } });
    useUIStore.setState({ activeSection: { kind: 'daily', date: '2026-10-31' }, mainPaneViews: {} });
    const screen = render(<ThemeProvider value={DefaultTheme}><DuoSideBandContext.Provider value={false}><DuoTopBandContext.Provider value={true}>
      <PersistentSessionProvider><NavigationContext.Provider value={{ navigate: jest.fn() } as any}><TwoPaneWithDrawer /></NavigationContext.Provider></PersistentSessionProvider>
    </DuoTopBandContext.Provider></DuoSideBandContext.Provider></ThemeProvider>);
    expect(screen.getByTestId('duo-top-band')).toBeTruthy();
    const navigation = within(screen.getByTestId('duo-top-band-navigation-capsule'));
    const items = navigation.UNSAFE_getAllByType(View).filter(node => ['duo-main-menu', 'duo-main-feed', 'tablet-persistent-entry', 'duo-main-settings'].includes(node.props.testID));
    expect(items.map(node => node.props.testID)).toEqual(['duo-main-menu', 'duo-main-feed', 'tablet-persistent-entry', 'duo-main-settings']);
    expect(screen.queryByTestId('tablet-feed-header')).toBeNull();
    // 기본 화면은 카드 보드가 전체 폭을 차지하고 피드 열과 스플리터를 상시 배치하지 않는다.
    expect(StyleSheet.flatten(screen.getByTestId('split-panel-main').props.style).flex).toBe(1);
    expect(screen.queryByTestId('splitter')).toBeNull();
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.importantForAccessibility).toBe('no-hide-descendants');
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.importantForAccessibility).toBe('no-hide-descendants');
    fireEvent.press(screen.getByTestId('duo-main-search'));
    expect(useSearchStore.getState().tabletActive).toBe(true);
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('auto');
    // 폴더 단추는 검색과 피드를 닫고 서랍을 열며, 같은 단추로 다시 닫는다.
    fireEvent.press(screen.getByTestId('duo-main-menu'));
    expect(useSearchStore.getState().tabletActive).toBe(false);
    expect(screen.getByTestId('planner-navigation').props.accessibilityState.expanded).toBe(true);
    expect(screen.getByTestId('duo-main-menu').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('auto');
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(false);
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.importantForAccessibility).toBe('auto');
    fireEvent.press(screen.getByTestId('duo-main-menu'));
    expect(screen.getByTestId('planner-navigation', { includeHiddenElements: true }).props.accessibilityState.expanded).toBe(false);
    expect(screen.getByTestId('duo-main-menu').props.accessibilityState.selected).toBe(false);
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    // 피드 단추는 피드 서랍을 열고, 그 상태에서 폴더 단추를 누르면 피드가 닫히고 폴더가 열린다.
    fireEvent.press(screen.getByTestId('duo-main-feed'));
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('auto');
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(false);
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.importantForAccessibility).toBe('auto');
    expect(screen.getByTestId('duo-main-feed').props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByTestId('duo-main-menu'));
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    expect(screen.getByTestId('duo-main-feed').props.accessibilityState.selected).toBe(false);
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('auto');
    // 바깥 어두운 배경을 탭하면 열린 서랍이 닫힌다.
    fireEvent.press(screen.getByTestId('duo-drawer-backdrop'));
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    expect(screen.getByTestId('duo-main-menu').props.accessibilityState.selected).toBe(false);
    expect(screen.getByTestId('duo-top-band')).toBeTruthy();
    // 검색으로 열린 피드 서랍은 설정이 열릴 때 함께 닫힌다.
    fireEvent.press(screen.getByTestId('duo-main-search'));
    expect(useSearchStore.getState().tabletActive).toBe(true);
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('auto');
    fireEvent.press(screen.getByTestId('duo-main-settings'));
    expect(useUIStore.getState().settingsVisible).toBe(true);
    expect(useSearchStore.getState().tabletActive).toBe(false);
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.importantForAccessibility).toBe('no-hide-descendants');
    expect(screen.queryByTestId('duo-top-band')).toBeNull();
    // Persisted setState returns an AsyncStorage promise at runtime. Do not
    // return it from synchronous act: that leaves an unawaited async scope.
    act(() => { useUIStore.setState({ settingsVisible: false, cardBoardExpanded: true }); });
    expect(screen.queryByTestId('duo-top-band')).toBeNull();
    act(() => { useUIStore.setState({ cardBoardExpanded: false }); });
    // 카드 보드 확대도 검색으로 열린 서랍을 닫는다.
    fireEvent.press(screen.getByTestId('duo-main-search'));
    expect(useSearchStore.getState().tabletActive).toBe(true);
    act(() => { useUIStore.setState({ cardBoardExpanded: true }); });
    expect(useSearchStore.getState().tabletActive).toBe(false);
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    act(() => { useUIStore.setState({ cardBoardExpanded: false }); });
    const folder = Symbol('folder');
    const detail = Symbol('detail');
    act(() => usePhoneRailActions.getState().pushOverride(folder, [{ id: 'extra', label: '추가 동작', icon: 'add', onPress: jest.fn() }], 'prepend'));
    expect(within(screen.getByTestId('duo-top-band-capsule')).getByTestId('duo-rail-action-extra')).toBeTruthy();
    expect(screen.queryByTestId('duo-rail-override')).toBeNull();
    act(() => usePhoneRailActions.getState().pushOverride(detail, [{ id: 'close', label: '닫기', icon: 'close', onPress: jest.fn() }]));
    expect(screen.queryByTestId('duo-top-band')).toBeNull();
    expect(screen.getByTestId('duo-rail-action-close')).toBeTruthy();
    act(() => { usePhoneRailActions.getState().removeOverride(detail); usePhoneRailActions.getState().removeOverride(folder); });
    screen.unmount();
    ReactNative.Dimensions.set({ window: previousWindow, screen: previousScreen });
  });

  it('듀오 띠는 보드 행동과 검색을 노출하고 프로젝트 기존 보기와 겹창에 맞춰 바뀐다', async () => {
    useUIStore.setState({ activeSection: { kind: 'daily', date: '2026-10-31' }, mainPaneViews: {} });
    const screen = render(<ThemeProvider value={DefaultTheme}><DuoSideBandContext.Provider value={true}><TwoPaneWithDrawer /></DuoSideBandContext.Provider></ThemeProvider>);
    expect(screen.getByTestId('duo-main-create')).toBeTruthy();
    expect(screen.getByTestId('duo-main-expand')).toBeTruthy();
    expect(screen.getByTestId('duo-main-completed').props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByTestId('duo-main-completed'));
    expect(screen.getByTestId('duo-main-completed').props.accessibilityState.selected).toBe(false);
    // 가로 듀오도 기본 화면은 스플리터 없이 보드가 전체 폭을 쓴다.
    expect(StyleSheet.flatten(screen.getByTestId('split-panel-main').props.style).flex).toBe(1);
    expect(screen.queryByTestId('splitter')).toBeNull();
    expect(screen.getByTestId('duo-main-menu')).toBeTruthy();
    fireEvent.press(screen.getByTestId('duo-main-feed'));
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('auto');
    expect(screen.getByTestId('duo-main-feed').props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByTestId('duo-main-feed'));
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    expect(screen.getByTestId('duo-main-feed').props.accessibilityState.selected).toBe(false);
    fireEvent.press(screen.getByLabelText('세션 검색'));
    expect(screen.getByLabelText('검색 닫기').props.accessibilityState.selected).toBe(true);
    expect(screen.queryByTestId('tablet-feed-header')).toBeNull();
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('auto');
    fireEvent.press(screen.getByLabelText('검색 닫기'));
    expect(useSearchStore.getState().tabletActive).toBe(false);
    expect(screen.getByTestId('duo-feed-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    await act(async () => { useUIStore.setState({ activeSection: { kind: 'project', folderId: 'folder-1', projectPageId: 'page-1' } }); });
    expect(screen.queryByTestId('duo-main-create')).toBeNull();
    expect(screen.getByTestId('duo-main-menu')).toBeTruthy();
    fireEvent.press(screen.getByTestId('duo-main-view'));
    expect(useUIStore.getState().mainPaneViews['folder-1']).toBe('board');
    expect(screen.getByTestId('duo-main-create')).toBeTruthy();
    await act(async () => { useUIStore.setState({ folderOverlayVisible: true }); });
    expect(screen.getByTestId('duo-main-band-capsule')).toBeTruthy();
    fireEvent.press(screen.getByTestId('duo-main-settings'));
    expect(useUIStore.getState().settingsVisible).toBe(true);
  });

  it('확대 보드와 설정 모달이 열리면 바깥 듀오 레일을 숨기고 닫으면 복원한다', () => {
    useUIStore.setState({ cardBoardExpanded: false, settingsVisible: false });
    const screen = render(<ThemeProvider value={DefaultTheme}><DuoSideBandContext.Provider value={true}><TwoPaneWithDrawer /></DuoSideBandContext.Provider></ThemeProvider>);
    expect(screen.getByTestId('duo-main-band')).toBeTruthy();
    act(() => { useUIStore.setState({ cardBoardExpanded: true }); });
    expect(screen.queryByTestId('duo-main-band')).toBeNull();
    act(() => { useUIStore.setState({ cardBoardExpanded: false, settingsVisible: true }); });
    expect(screen.queryByTestId('duo-main-band')).toBeNull();
    act(() => { useUIStore.setState({ settingsVisible: false }); });
    expect(screen.getByTestId('duo-main-band')).toBeTruthy();
  });

  it('인라인 폴더 행동과 루트 이동을 함께 표시하고 위쪽 상세를 닫으면 복원한다', () => {
    useUIStore.setState({ activeSection: { kind: 'project', folderId: 'folder-1', projectPageId: 'page-1' }, mainPaneViews: {}, cardBoardExpanded: false, settingsVisible: false });
    const folder = Symbol('inline-folder');
    const card = Symbol('card-detail');
    const screen = render(<ThemeProvider value={DefaultTheme}><DuoSideBandContext.Provider value={true}><TwoPaneWithDrawer /></DuoSideBandContext.Provider></ThemeProvider>);
    act(() => usePhoneRailActions.getState().pushOverride(folder, [{ id: 'starred', label: '중요 폴더', icon: 'star-outline', onPress: jest.fn() }], 'prepend'));
    expect(screen.getByTestId('duo-rail-action-starred')).toBeTruthy();
    expect(screen.getByTestId('duo-main-view')).toBeTruthy();
    expect(screen.getByTestId('duo-main-menu')).toBeTruthy();
    expect(screen.getByTestId('duo-main-search')).toBeTruthy();
    expect(screen.queryByTestId('tablet-persistent-entry')).toBeNull(); // 이 하니스에는 PAS host가 없다.
    act(() => usePhoneRailActions.getState().pushOverride(card, [{ id: 'close', label: '닫기', icon: 'close', onPress: jest.fn() }]));
    expect(screen.getByTestId('duo-rail-action-close')).toBeTruthy();
    expect(StyleSheet.flatten(screen.getByTestId('duo-main-band-capsule').props.style)).toMatchObject({ width: 48, height: 48 });
    expect(StyleSheet.flatten(screen.getByTestId('duo-rail-action-close').props.style)).toMatchObject({ width: 48, height: 48 });
    expect(screen.queryByTestId('duo-rail-action-starred')).toBeNull();
    expect(screen.queryByTestId('duo-main-menu')).toBeNull();
    act(() => usePhoneRailActions.getState().removeOverride(card));
    expect(screen.getByTestId('duo-rail-action-starred')).toBeTruthy();
    expect(screen.getByTestId('duo-main-menu')).toBeTruthy();
    act(() => usePhoneRailActions.getState().removeOverride(folder));
  });

  it('키보드가 올라오면 상단 뒤로와 하단 레일이 겹치지 않고 행동은 더 보기로 접힌다', () => {
    const previousWindow = ReactNative.Dimensions.get('window');
    const previousScreen = ReactNative.Dimensions.get('screen');
    ReactNative.Dimensions.set({ window: { width: 951, height: 669, scale: 1, fontScale: 1 }, screen: { width: 951, height: 669, scale: 1, fontScale: 1 } });
    useUIStore.setState({ activeSection: { kind: 'daily', date: '2026-10-31' }, mainPaneViews: {}, cardBoardExpanded: false, settingsVisible: false });
    const screen = render(<ThemeProvider value={DefaultTheme}><DuoSideBandContext.Provider value={true}><TwoPaneWithDrawer /></DuoSideBandContext.Provider></ThemeProvider>);
    const key = Symbol('detail');
    act(() => usePhoneRailActions.getState().pushOverride(key, [
      { id: 'close', label: '닫기', icon: 'close', onPress: jest.fn() },
      ...['one', 'two', 'three', 'four', 'five'].map(id => ({ id, label: id, icon: 'add' as const, onPress: jest.fn() })),
    ]));
    const avoider = screen.UNSAFE_getAllByType(AppKeyboardAvoidingView).find(node => node.props.onOverlapChange)!;
    act(() => avoider.props.onOverlapChange(300));
    expect(screen.getByTestId('duo-rail-back-capsule')).toBeTruthy();
    expect(StyleSheet.flatten(screen.getByTestId('duo-rail-back-capsule').props.style)).toMatchObject({ width: 48, height: 48 });
    expect(StyleSheet.flatten(screen.getByTestId('duo-rail-action-close').props.style)).toMatchObject({ width: 48, height: 48 });
    const band = StyleSheet.flatten(screen.getByTestId('duo-main-band').props.style);
    expect(band.bottom).toBe(300);
    expect(screen.queryByTestId('duo-main-actions-scroll')).toBeNull();
    expect(screen.getByTestId('duo-rail-action-more')).toBeTruthy();
    expect(screen.queryByTestId('duo-rail-action-five')).toBeNull();
    expect(StyleSheet.flatten(screen.getByTestId('duo-main-band-capsule').props.style).height).toBeLessThanOrEqual(669 - band.bottom - 200 - 56);
    act(() => usePhoneRailActions.getState().removeOverride(key));
    screen.unmount();
    ReactNative.Dimensions.set({ window: previousWindow, screen: previousScreen });
  });

  it('가로는 좌 내비·중앙 플래너·우 세션의 3열과 업무 오버레이를 공유한다', () => {
    const screen = render(<ThreePaneLayout />);

    expect(screen.getByTestId('planner-navigation')).toBeTruthy();
    expect(screen.getByTestId('planner-main')).toBeTruthy();
    expect(screen.getByTestId('planner-sessions')).toBeTruthy();
    expect(screen.getByTestId('split-panel-sidebar')).toBeTruthy();
    expect(screen.getByTestId('split-panel-main')).toBeTruthy();
    expect(screen.getByTestId('split-panel-session')).toBeTruthy();
    expect(screen.getByTestId('task-workspace-overlay')).toBeTruthy();
    expectPanelRadius(screen.getByTestId('split-panel-sidebar'), 24);
    expectPanelRadius(screen.getByTestId('split-panel-main'), 24);
    expectPanelRadius(screen.getByTestId('split-panel-session'), 24);
    const frame = screen.getByTestId('tablet-safe-area-frame');
    expect(frame.findByProps({ testID: 'planner-main' })).toBeTruthy();
    expect(frame.findByProps({ testID: 'task-workspace-overlay' })).toBeTruthy();

    fireEvent.press(screen.getByTestId('planner-sessions'));
    expect(mockOpenFeedSessionCardWorkspace).toHaveBeenCalledWith('session-1');
  });

  it('가로 검색대는 3열을 같은 행에 숨기고 목록·미리보기 두 칸을 세운다', () => {
    useSearchStore.getState().openTabletSearch();
    const screen = render(<ThreePaneLayout />);

    expect(screen.getByTestId('search-desk')).toBeTruthy();
    expect(screen.getByTestId('search-list-panel')).toBeTruthy();
    expect(screen.getByTestId('search-conversation-panel')).toBeTruthy();
    const origin = screen.getByTestId('search-desk-origin', { includeHiddenElements: true });
    expect(origin.props.pointerEvents).toBe('none');
    expect(origin.props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByTestId('planner-navigation', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('planner-main', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('planner-sessions', { includeHiddenElements: true })).toBeTruthy();
    expect(mockOpenPlannerSessionWorkspace).not.toHaveBeenCalled();
  });

  it('저장된 가운데 폭 700을 넓은 가로 행에서 그대로 렌더링한다', () => {
    useUIStore.setState({ paneMiddleWidth: 700 });
    const screen = render(<ThreePaneLayout />);
    fireLayout(screen, 1400);

    expect(StyleSheet.flatten(screen.getByTestId('split-panel-main').props.style).width).toBe(700);
  });

  it('가로 사이드바를 끌면 보이는 가운데 폭을 함께 저장해 되살아나지 않게 한다', async () => {
    useUIStore.setState({ paneLeftWidth: 240, paneMiddleWidth: 700 });
    const screen = render(<ThreePaneLayout />);
    fireLayout(screen, 1170);

    expect(StyleSheet.flatten(screen.getByTestId('split-panel-sidebar').props.style).width).toBe(240);
    expect(StyleSheet.flatten(screen.getByTestId('split-panel-main').props.style).width).toBe(606);

    const leftSplitter = screen.getAllByTestId('splitter')[0];
    await act(async () => leftSplitter.props.onWidthChange(200));

    expect(StyleSheet.flatten(screen.getByTestId('split-panel-sidebar').props.style).width).toBe(200);
    expect(StyleSheet.flatten(screen.getByTestId('split-panel-main').props.style).width).toBe(606);
    expect(useUIStore.getState()).toMatchObject({ paneLeftWidth: 200, paneMiddleWidth: 606 });
  });

  it('가로 사이드바 드래그는 예전 360pt 상한에서 멈추지 않는다', async () => {
    useUIStore.setState({ paneLeftWidth: 240, paneMiddleWidth: 280 });
    const screen = render(<ThreePaneLayout />);
    fireLayout(screen, 1400);

    const leftSplitter = screen.getAllByTestId('splitter')[0];
    await act(async () => leftSplitter.props.onWidthChange(500));

    expect(StyleSheet.flatten(screen.getByTestId('split-panel-sidebar').props.style).width).toBe(500);
    expect(useUIStore.getState().paneLeftWidth).toBe(500);
  });

  it.each([
    ['safe inset 없음', createMetrics(0, 0)],
    ['상단 31pt·하단 34pt', createMetrics(31, 34)],
  ])('%s에서도 메인 split과 absolute 오버레이는 같은 12pt 시각 여백 정본을 쓴다', (
    _label,
    metrics,
  ) => {
    const screen = renderWithMetrics(
      <TabletSafeAreaFrame>
        <View testID="main-content" />
        <View testID="overlay-content" />
      </TabletSafeAreaFrame>,
      metrics,
    );
    const frame = screen.getByTestId('tablet-safe-area-frame');
    expect(StyleSheet.flatten(frame.props.style).marginTop).toBe(metrics.insets.top);
    expect(StyleSheet.flatten(frame.props.style)).toEqual(
      expect.objectContaining({
        paddingTop: 12,
        paddingBottom: 12,
        paddingHorizontal: 12,
      }),
    );
    expect(screen.getByTestId('tablet-safe-area-content')).toBeTruthy();
    expect(frame.findByProps({ testID: 'main-content' })).toBeTruthy();
    expect(frame.findByProps({ testID: 'overlay-content' })).toBeTruthy();
  });

  it('세로는 좌 내비를 drawer로 축약하고 중앙·우 세션·업무 오버레이를 유지한다', () => {
    const screen = render(<TwoPaneWithDrawer />);

    // 닫힌 폴더 서랍은 접근성 트리에서 숨겨지므로 구조 확인은 숨은 요소를 포함해 조회한다.
    expect(screen.getByTestId('planner-navigation', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('planner-main')).toBeTruthy();
    expect(screen.getByTestId('planner-sessions')).toBeTruthy();
    expect(screen.getByTestId('split-panel-sidebar', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('split-panel-main')).toBeTruthy();
    expect(screen.getByTestId('split-panel-session')).toBeTruthy();
    expect(screen.getByTestId('task-workspace-overlay')).toBeTruthy();
    expectPanelRadius(screen.getByTestId('split-panel-sidebar', { includeHiddenElements: true }), 24);
    expectPanelRadius(screen.getByTestId('split-panel-main'), 24);
    expectPanelRadius(screen.getByTestId('split-panel-session'), 24);

    fireEvent.press(screen.getByTestId('planner-sessions'));
    expect(mockOpenFeedSessionCardWorkspace).toHaveBeenCalledWith('session-1');

    // 검색대가 서면 원래 2-pane과 폴더 서랍을 숨기고, 닫으면 돌아온다.
    fireEvent.press(screen.getByTestId('planner-main'));
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('auto');
    act(() => { useSearchStore.getState().openTabletSearch(); });
    expect(screen.getByTestId('search-desk')).toBeTruthy();
    expect(screen.getByTestId('search-desk-origin', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByTestId('search-desk-origin', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    expect(screen.getByTestId('duo-folder-drawer', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
    act(() => { useSearchStore.getState().closeTabletSearch(); });
    expect(screen.queryByTestId('search-desk')).toBeNull();
    expect(screen.getByTestId('search-desk-origin', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(false);
    expect(screen.getByTestId('planner-main')).toBeTruthy();
  });

  it('세로 저장 폭은 화면 절반보다 커도 현재 폭으로 렌더링한다', () => {
    jest.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue({
      width: 834,
      height: 1194,
      scale: 1,
      fontScale: 1,
    });
    useUIStore.getState().setPaneMiddleWidthTwoPane(480);
    const screen = render(<TwoPaneWithDrawer />);
    fireLayout(screen, 810);

    expect(480).toBeGreaterThan(Math.floor(834 * 0.5));
    expect(StyleSheet.flatten(screen.getByTestId('split-panel-main').props.style).width).toBe(480);
  });

  it.each([
    ['가로', ThreePaneLayout],
    ['세로', TwoPaneWithDrawer],
  ])('%s split 행은 스플리터를 내부에 가두고 업무 오버레이가 열리면 터치를 잠근다', (_label, Layout) => {
    useUIStore.setState({ folderOverlayVisible: true });

    const screen = render(React.createElement(Layout));
    const splitContent = screen.UNSAFE_getAllByType(View).find((node) =>
      StyleSheet.flatten(node.props.style).flexDirection === 'row'
        && node.props.pointerEvents === 'none',
    );

    expect(splitContent).toBeTruthy();
    expect(StyleSheet.flatten(splitContent!.props.style)).toEqual(
      expect.objectContaining({
        isolation: 'isolate',
        zIndex: 0,
      }),
    );
  });

  it.each([
    ['가로', ThreePaneLayout],
    ['세로', TwoPaneWithDrawer],
  ])('%s shell은 큰 bottom inset도 바깥 12pt 여백에 더하지 않는다', (_label, Layout) => {
    const screen = renderWithMetrics(
      React.createElement(Layout),
      createMetrics(31, 34),
    );
    const safeArea = screen.UNSAFE_getByType(SafeAreaView);
    const frame = screen.getByTestId('tablet-safe-area-frame');

    expect(safeArea.props.edges).toEqual(['left', 'right']);
    expect(StyleSheet.flatten(frame.props.style)).toEqual(expect.objectContaining({
      marginTop: 31,
      paddingTop: 12,
      paddingBottom: 12,
      paddingHorizontal: 12,
    }));
    expect(frame.findByProps({ testID: 'task-workspace-overlay' })).toBeTruthy();
  });
});

function createMetrics(top: number, bottom: number): Metrics {
  return {
    frame: { x: 0, y: 0, width: 1024, height: 1366 },
    insets: { top, bottom, left: 0, right: 0 },
  };
}

function renderWithMetrics(element: React.ReactElement, metrics: Metrics) {
  return render(
    <SafeAreaProvider initialMetrics={metrics}>
      {element}
    </SafeAreaProvider>,
  );
}

function fireLayout(screen: ReturnType<typeof render>, width: number) {
  const row = screen.UNSAFE_getAllByType(View).find((node) => {
    const style = StyleSheet.flatten(node.props.style);
    return style?.flexDirection === 'row';
  });
  if (!row) throw new Error('split 행의 onLayout을 찾지 못했습니다.');

  fireEvent(row, 'layout', {
    nativeEvent: { layout: { width, height: 800, x: 0, y: 0 } },
  });
}

function expectPanelRadius(
  node: { props: { style?: unknown } },
  radius: number,
) {
  expect(StyleSheet.flatten(node.props.style)).toEqual(expect.objectContaining({
    borderRadius: radius,
    borderTopLeftRadius: radius,
    borderTopRightRadius: radius,
    borderBottomLeftRadius: radius,
    borderBottomRightRadius: radius,
  }));
}
