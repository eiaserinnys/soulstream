jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => 'MaterialCommunityIcons');
const mockOpenContentLink = jest.fn();
const mockApi = {
  listCards: jest.fn().mockResolvedValue({ cards: [] }), listCompletedCards: jest.fn().mockResolvedValue({ cards: [], nextCursor: null }),
  listPersistentSessions: jest.fn(),
  getCard: jest.fn(),
  getSessionsByIds: jest.fn(async () => []),
  setCardStatus: jest.fn(),
  dismissPersistentReport: jest.fn(),
  confirmCardItem: jest.fn(),
  addCardComment: jest.fn(),
  answerCardQuestion: jest.fn(),
};
jest.mock('../../hooks/useOpenContentLink', () => ({ useOpenContentLink: () => mockOpenContentLink }));
jest.mock('../../api/client', () => ({ createApiClient: () => mockApi }));
let mockDevice = 'phone';
let mockKeyboardLayout = false;
let mockObserveTaskList = false;
jest.mock('../../theme/useDeviceType', () => ({ useDeviceType: () => mockDevice, deviceTypeToBaseKey: (device: string) => device === 'phone' ? 'phone' : 'tablet' }));
jest.mock('../../components/chat/ChatBody', () => {
  const React = require('react'); const { View, TextInput } = require('react-native');
  const { AppKeyboardAvoidingView } = require('../../components/AppKeyboardAvoidingView');
  return { ChatBody: (props: any) => {
    const [draft, setDraft] = React.useState('');
    const latest = React.useRef(props);
    latest.current = props;
    const onOverlapChange = React.useCallback((overlap: number) => {
      // Yoga's padding response at the ChatBody boundary; the inset itself is
      // calculated by the production avoider from the native keyboard event.
      latest.current.onKeyboardOverlapChange?.(overlap);
      if (mockKeyboardLayout) latest.current.onComposerLayout(
        { x: 0, y: 644 - overlap, width: 480, height: 76 },
        { x: 0, y: 20, width: 480, height: 56 });
    }, []);
    React.useEffect(() => {
      if (!props.active || !props.sessionId) return undefined;
      const probe = (globalThis as any).__persistentChatConnectionProbe;
      probe.opens += 1;
      probe.connected = true;
      return () => { probe.closes += 1; probe.connected = false; };
    }, [props.active, props.sessionId]);
    return <View testID="persistent-body-probe" {...props}>
      <AppKeyboardAvoidingView testID="persistent-keyboard-probe" behavior="padding" onOverlapChange={onOverlapChange}>
        {props.reportView}<TextInput key={props.sessionId} testID="persistent-draft" value={draft} onChangeText={setDraft} />
      </AppKeyboardAvoidingView>
    </View>;
  } };
});
jest.mock('../../components/persistent/PersistentSessionTaskList', () => {
  const { Pressable, View } = require('react-native');
  const ObservedList = ({ list, onOpenCard }: any) => {
    if (!list) throw new Error('호스트 목록이 필요합니다');
    return <Pressable testID="choose-card" onPress={() => onOpenCard('card-1')} />;
  };
  return { PersistentSessionTaskList: ({ list, onOpenCard, visible = true, contentInset }: any) => <View testID="persistent-task-list-mock"
    contentInset={contentInset} style={{ display: visible ? 'flex' : 'none' }}>{mockObserveTaskList
      ? <ObservedList list={list} onOpenCard={onOpenCard} />
      : <Pressable testID="choose-card" onPress={() => onOpenCard('card-1')} />}</View> };
});
jest.mock('../../components/persistent/SwayCharacter', () => ({ SwayCharacter: () => null }));
jest.mock('../../components/persistent/PersistentSessionCardOverlay', () => {
  const { Pressable, View } = require('react-native');
  return { PersistentSessionCardOverlay: ({ cardId, sessionId, bottomSafeAreaInset, sheetTop, railBand, onClose }: any) => cardId ? <View testID="persistent-card-overlay-mock" cardId={cardId} sessionId={sessionId} bottomSafeAreaInset={bottomSafeAreaInset} sheetTop={sheetTop} railBand={railBand}>
    <Pressable testID="close-card-overlay" onPress={onClose} />
  </View> : null };
});
jest.mock('../../components/AppModalSurface', () => {
  const { View } = require('react-native');
  return { AppModalSurface: ({ visible, modalId, onRequestClose, onDismiss, children, surfaceTestID }: any) =>
    <View testID={surfaceTestID} visible={visible} modalId={modalId} onRequestClose={onRequestClose} onDismiss={onDismiss}>{children}</View> };
});
jest.mock('../../components/settings/SettingsModal', () => {
  const { View } = require('react-native');
  return { SettingsModal: (props: any) => props.visible ? <View testID="settings-modal-mock" {...props} /> : null };
});
jest.mock('../SettingsScreen', () => ({ SettingsScreen: () => null }));
jest.mock('../../hooks/useUsageSummary', () => ({ useUsageSummary: jest.fn() }));

import React from 'react';
import { act, fireEvent, render, renderHook, waitFor, within } from '@testing-library/react-native';
import { PersistentSessionProvider, usePersistentSessionHost, useCardDeskVisibility } from '../../navigation/PersistentSessionContext';
import { PersistentSessionScreen } from '../PersistentSessionScreen';
import type { PersistentSessionScene } from '../../store/persistentSessionScene';
import type { StoreApi } from 'zustand';
import { BackHandler, Keyboard, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useChatStore } from '../../store/chatStore';
import { useSessionStore } from '../../store/sessionStore';
import { reportReviewEntries } from '../../component-review/persistent-report-fixtures';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useUsageSummary } from '../../hooks/useUsageSummary';
import { useTokens } from '../../theme';
import { measurePersistentReports } from '../../test-utils/persistent-report-layout';
import type { CardDetail } from '../../api/cardTypes';
import { cardFixture } from '../../test-support/cards';
import type { PersistentReportEntry } from '../../../../packages/wire-schema/src/persistent_report';
import { DuoSideBandContext, DuoTopBandContext, PhoneRailModeContext } from '../../navigation/tabContract';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { NavigationContainer } from '@react-navigation/native';
import { usePhoneRailActions } from '../../navigation/phoneRailActions';
import { usePlannerStore } from '../../store/plannerStore';
import { usePasContextMenu } from '../../components/persistent/usePasContextMenu';

let store: StoreApi<PersistentSessionScene>;
function Capture() { store = usePersistentSessionHost().store; return null; }
function ScreenHarness({ active = true, show = true }: { active?: boolean; show?: boolean }) {
  return <PersistentSessionProvider><Capture />{show ? <PersistentSessionScreen active={active} onHome={jest.fn()} /> : null}</PersistentSessionProvider>;
}
beforeEach(() => {
  mockKeyboardLayout = false;
  mockObserveTaskList = false;
  mockOpenContentLink.mockReset();
  useSettingsStore.setState({ serverUrl: '' });
  const card = cardFixture({ id: 'card-531', number: 531, status: 'review', assigneeSessionId: 'pas-card-phone',
    now: { text: '검수 결과를 확인해 주세요.', turn: 'user', ask: '확인 항목도 살펴봐 주세요.', updatedAt: '2026-10-21T00:00:00Z', sessionId: 'pas-card-phone' } });
  mockApi.getCard.mockReset().mockResolvedValue({ card: { ...card, items: [] }, reports: [], questions: [], sessions: [], nowHistory: [], comments: [] } as CardDetail);
  mockApi.setCardStatus.mockReset().mockImplementation(async (_id: string, status: string, version: number) => ({
    folderId: card.folderId, card: { ...card, status, version: version + 1 },
  }));
  (globalThis as any).__persistentChatConnectionProbe = { opens: 0, closes: 0, connected: false };
  jest.mocked(useUsageSummary).mockReturnValue({ summary: null, node: null, gauges: [], loading: false, loadState: 'idle', evaluatedAtMs: 0, retry: jest.fn() });
});

test.each([false, true])('보고 알림은 지정한 장을 선택한다 (듀오: %s)', duo => {
  mockDevice = 'phone';
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 47, 390, 715);
    else if (this.props.testID === 'persistent-session-conversation') callback(20, 95, 350, 667);
  });
  const view = render(<DuoSideBandContext.Provider value={duo}><NavigationContainer><ScreenHarness /></NavigationContainer></DuoSideBandContext.Provider>);
  act(() => {
    store.getState().open({ session_id: 'pas-focus', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-focus', reportReviewEntries.slice(0, 2));
  });
  act(() => store.getState().focusReport(reportReviewEntries[1].key));
  expect(store.getState().pendingReportKey).toBeNull();
  if (duo) {
    expect(store.getState().scene).toBe('reports');
    expect(view.getByTestId('persistent-session-reports-panel')).toBeTruthy();
    act(() => view.getByTestId('persistent-session-screen').props.onLayout());
    const body = view.getByTestId('persistent-body-probe', { includeHiddenElements: true });
    act(() => body.props.onComposerLayout({ x: 0, y: 500, width: 350, height: 76 }, { x: 0, y: 20, width: 350, height: 56 }));
    const entry = view.getByTestId(`report-list-entry-${reportReviewEntries[1].key}`);
    act(() => entry.props.onLayout({ nativeEvent: { layout: { y: 620, height: 250 } } }));
    expect(scrollTo).toHaveBeenCalledWith({ y: 620, animated: false });
  } else {
    act(() => view.getByTestId('persistent-session-screen').props.onLayout());
    const body = view.getByTestId('persistent-body-probe');
    act(() => body.props.onComposerLayout({ x: 0, y: 500, width: 350, height: 76 }, { x: 0, y: 20, width: 350, height: 56 }));
    expect(body.props.reportView.props.index).toBe(1);
  }
  view.unmount();
  measure.mockRestore();
  scrollTo.mockRestore();
});

test('이미 없는 보고 키는 지우고 PAS에 머문다', () => {
  mockDevice = 'phone';
  const view = render(<ScreenHarness />);
  act(() => {
    store.getState().open({ session_id: 'pas-missing', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-missing', reportReviewEntries.slice(0, 2));
  });
  act(() => store.getState().focusReport('missing'));
  expect(store.getState()).toMatchObject({ pendingReportKey: null, scene: 'conversation', visible: true });
  view.unmount();
});

test('보고 진입은 현재 PAS보다 지정된 PAS를 먼저 열고 그 장을 선택한다', async () => {
  mockDevice = 'phone';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const sessions = [
    { session_id: 'pas-current', persistent: true, persistent_report: reportReviewEntries.slice(0, 2) },
    { session_id: 'pas-target', persistent: true, persistent_report: reportReviewEntries.slice(0, 2) },
  ];
  mockApi.listPersistentSessions.mockResolvedValue({ sessions, create_defaults: null });
  let openReport: ((sessionId: string, entryKey: string, onOpen: () => void) => void) | null = null;
  const onOpen = jest.fn();
  const view = render(<PersistentSessionProvider onReportOpenReady={open => { openReport = open; }}>
    <Capture /><PersistentSessionScreen onHome={jest.fn()} />
  </PersistentSessionProvider>);
  act(() => store.getState().open(sessions[0] as any));
  await act(async () => { openReport!('pas-target', reportReviewEntries[1].key, onOpen); });
  await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
  expect(store.getState()).toMatchObject({ session: { session_id: 'pas-target' }, pendingReportKey: null });
  view.unmount();
});
test('persistent session screen isolates native overlay stacking', () => {
  const view = render(<ScreenHarness />);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-screen').props.style).isolation).toBe('isolate');
});

test('카드를 누르면 바로 오버레이가 열리고 PAS ChatBody와 입력 draft는 그대로 유지된다', () => {
  mockDevice = 'tabletLandscape';
  (globalThis as any).__persistentChatConnectionProbe = { opens: 0, closes: 0, connected: false };
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => store.getState().open({ session_id: 'pas-1', display_name: '관제', persistent: true } as any));
  expect((globalThis as any).__persistentChatConnectionProbe).toMatchObject({ opens: 1, closes: 0, connected: true });
  fireEvent.changeText(view.getByTestId('persistent-draft'), '진행 중인 입력');
  fireEvent.press(view.getByTestId('persistent-session-tasks'));
  const body = view.getByTestId('persistent-body-probe', { includeHiddenElements: true });
  expect(body.props.active).toBe(true);
  expect(body.props.sessionId).toBe('pas-1');
  fireEvent.press(view.getByTestId('choose-card'));
  expect(view.getByTestId('persistent-card-overlay-mock').props.cardId).toBe('card-1');
  expect(store.getState().selectedCardId).toBe('card-1');
  expect(view.getByTestId('persistent-card-overlay-mock').props).toEqual(expect.objectContaining({ cardId: 'card-1', sessionId: 'pas-1' }));
  expect(view.getByTestId('persistent-card-overlay-mock').props.bottomSafeAreaInset)
    .toBe(body.props.minimumBottomPadding);
  expect(body.props.active).toBe(true);
  expect((globalThis as any).__persistentChatConnectionProbe).toMatchObject({ opens: 1, closes: 0, connected: true });
  expect(view.queryByTestId('persistent-summary-header')).toBeNull();
  expect(StyleSheet.flatten(view.getByTestId('persistent-task-list-mock', { includeHiddenElements: true }).props.style).display).toBe('none');
  expect(view.getByTestId('persistent-draft', { includeHiddenElements: true }).props.value).toBe('진행 중인 입력');
  fireEvent.press(view.getByTestId('close-card-overlay'));
  expect(store.getState().selectedCardId).toBeNull();
  expect(view.queryByTestId('persistent-card-overlay-mock')).toBeNull();
  expect(StyleSheet.flatten(view.getByTestId('persistent-task-list-mock').props.style).display).toBe('flex');
  act(() => store.getState().swipe('right'));
  expect(view.getByTestId('persistent-body-probe').props.active).toBe(true);
  expect(view.getByTestId('persistent-draft').props.value).toBe('진행 중인 입력');
  expect((globalThis as any).__persistentChatConnectionProbe).toMatchObject({ opens: 1, closes: 0, connected: true });
  view.unmount();
  expect((globalThis as any).__persistentChatConnectionProbe).toMatchObject({ opens: 1, closes: 1, connected: false });
});

test('복수 PAS가 열린 태블릿은 머리줄에서 다른 영구 세션을 고를 수 있다', async () => {
  mockDevice = 'tabletLandscape';
  useSettingsStore.setState({ serverUrl: 'https://screen.example' });
  const sessions = [
    { session_id: 'pas-one', display_name: '로젤린', agent_name: '로젤린', agent_id: 'roselin', node_id: 'node-a', persistent: true },
    { session_id: 'pas-two', display_name: '서소영', agent_name: '서소영', agent_id: 'seosoyoung', node_id: 'node-a', persistent: true },
  ];
  mockApi.listPersistentSessions.mockResolvedValue({ sessions, create_defaults: { node_id: 'node-a', preferred_agent_id: 'roselin' } });
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().setSessions(sessions as any);
    store.getState().open(sessions[0] as any);
  });

  expect(view.getByTestId('persistent-session-switch').props.accessibilityLabel).toBe('영구 세션 선택');
  fireEvent.press(view.getByTestId('persistent-session-switch'));
  await waitFor(() => expect(view.getByTestId('persistent-entry-pas-two')).toBeTruthy());
  expect(store.getState().session?.session_id).toBe('pas-one');
  view.unmount();
  mockDevice = 'phone';
});

test('듀오 태블릿은 입력창과 카드 패널에서 바닥 안전 여백을 중복하지 않는다', () => {
  mockDevice = 'tabletLandscape';
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 24, left: 0, right: 84 }}>
    <DuoSideBandContext.Provider value><NavigationContainer><ScreenHarness /></NavigationContainer></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => store.getState().open({ session_id: 'pas-tablet-duo', persistent: true } as any));
  expect(view.getByTestId('persistent-body-probe').props.minimumBottomPadding).toBe(0);
  fireEvent.press(view.getByTestId('persistent-session-duo-tasks'));
  expect(view.getByTestId('persistent-session-duo-tasks').props.accessibilityState.selected).toBe(true);
  const panel = StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style);
  expect(panel.paddingBottom).toBe(0);
  fireEvent.press(view.getByTestId('choose-card'));
  expect(view.getByTestId('persistent-card-overlay-mock').props.bottomSafeAreaInset).toBe(0);
  view.unmount();
});

test('phone report deck touch leaves page swipes to the deck and conversation swipes to the scene', () => {
  mockDevice = 'phone';
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 47, 390, 715);
    else if (this.props.testID === 'persistent-session-conversation') callback(20, 95, 350, 667);
  });
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-swipe', display_name: '관제', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-swipe', reportReviewEntries);
  });
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  const body = view.getByTestId('persistent-body-probe');
  act(() => body.props.onComposerLayout(
    { x: 0, y: 560, width: 350, height: 76 },
    { x: 0, y: 20, width: 350, height: 56 },
  ));
  const pager = body.props.reportView as React.ReactElement<{ onDeckTouch?: (active: boolean) => void }> | null;
  expect(pager).toBeTruthy();
  expect(pager?.props.onDeckTouch).toEqual(expect.any(Function));

  const screen = view.getByTestId('persistent-session-screen');
  const touchEvent = (timestamp: number, x: number, previousX: number) => ({
    nativeEvent: { touches: [{ identifier: 0, pageX: x, pageY: 0 }] },
    touchHistory: {
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: timestamp,
      numberActiveTouches: 1,
      touchBank: [{
        touchActive: true,
        currentPageX: x,
        currentPageY: 0,
        currentTimeStamp: timestamp,
        previousPageX: previousX,
        previousPageY: 0,
        previousTimeStamp: timestamp - 1,
        startPageX: previousX,
        startPageY: 0,
        startTimeStamp: 1,
      }],
    },
  });
  const beginSwipe = (timestamp: number) => {
    screen.props.onStartShouldSetResponderCapture(touchEvent(timestamp, 300, 300));
  };
  const moveShouldSet = (timestamp: number) => {
    const event = touchEvent(timestamp, 228, 300);
    screen.props.onMoveShouldSetResponderCapture(event);
    return { event, shouldSet: screen.props.onMoveShouldSetResponder(event) };
  };

  act(() => pager?.props.onDeckTouch?.(true));
  beginSwipe(1);
  expect(moveShouldSet(2).shouldSet).toBe(false);
  act(() => pager?.props.onDeckTouch?.(false));

  beginSwipe(3);
  const conversationSwipe = moveShouldSet(4);
  expect(conversationSwipe.shouldSet).toBe(true);
  screen.props.onResponderGrant(conversationSwipe.event);
  const released = touchEvent(5, 150, 228);
  screen.props.onResponderMove(released);
  act(() => screen.props.onResponderRelease(released));
  expect(store.getState().scene).toBe('cards');

  view.unmount();
  measure.mockRestore();
});

test('card report opens the card directly on iPhone and expands inline on iPad', async () => {
  const cardReport = { key: 'card_531', kind: 'see' as const, title: '검수 결과', card_numbers: [531], card_id: 'card-531',
    card_status: 'review', context: '결과를 확인해 주세요.', action: '', options: [], state: 'open' as const, answer: '', updated_at: '2026-10-21T00:00:00Z' };
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 47, 390, 715);
    else if (this.props.testID === 'persistent-session-conversation') callback(20, 95, 350, 667);
  });
  mockDevice = 'phone';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const phone = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-card-phone', display_name: '관제', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-card-phone', [cardReport]);
  });
  act(() => phone.getByTestId('persistent-session-screen').props.onLayout());
  const phoneBody = phone.getByTestId('persistent-body-probe');
  act(() => phoneBody.props.onComposerLayout({ x: 0, y: 560, width: 350, height: 76 }, { x: 0, y: 20, width: 350, height: 56 }));
  const phonePager = phone;
  measurePersistentReports(phonePager);
  await waitFor(() => expect(phonePager.getByTestId('report-title')).toBeTruthy());
  fireEvent.press(phonePager.getByTestId('report-title'), { stopPropagation: jest.fn() });
  await waitFor(() => expect(mockOpenContentLink).toHaveBeenCalledWith('/?card=card-531'));
  expect(phone.queryByTestId('persistent-session-report-card-sheet')).toBeNull();
  expect(mockOpenContentLink).toHaveBeenCalledTimes(1);
  phone.unmount();

  mockDevice = 'tabletLandscape';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 1180, height: 820, scale: 1, fontScale: 1 });
  const tabletMeasure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 1180, 796);
    else if (this.props.testID === 'persistent-session-conversation') callback(350, 100, 480, 720);
  });
  const tablet = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-card-tablet', display_name: '관제', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-card-tablet', [cardReport]);
  });
  act(() => tablet.getByTestId('persistent-session-screen').props.onLayout());
  const tabletBody = tablet.getByTestId('persistent-body-probe');
  act(() => tabletBody.props.onComposerLayout({ x: 0, y: 560, width: 480, height: 76 }, { x: 0, y: 20, width: 480, height: 56 }));
  const tabletPager = tablet;
  measurePersistentReports(tabletPager);
  await waitFor(() => expect(tabletPager.getByTestId('report-title')).toBeTruthy());
  fireEvent.press(tabletPager.getByTestId('report-title'));
  await waitFor(() => expect(tabletPager.getByTestId('persistent-report-card-expansion-card_531')).toBeTruthy());
  expect(tablet.queryByTestId('persistent-session-report-card-sheet')).toBeNull();
  tablet.unmount();
  tabletMeasure.mockRestore(); dimensions.mockRestore(); measure.mockRestore();
});

test('phone report resolves a single card number and navigates directly without a sheet', async () => {
  mockDevice = 'phone';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  mockApi.listCards.mockResolvedValue({ cards: [cardFixture({ id: 'card-531', number: 531 })] });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 47, 390, 715);
    else if (this.props.testID === 'persistent-session-conversation') callback(20, 95, 350, 667);
  });
  const report = { key: 'card_531', kind: 'see' as const, title: '검수 결과', card_numbers: [531],
    card_status: 'review', context: '결과를 확인해 주세요.', action: '', options: [], state: 'open' as const, answer: '', updated_at: 'now' };
  const onOpenPhoneCard = jest.fn();
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} onOpenPhoneCard={onOpenPhoneCard} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-card-number', display_name: '관제', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-card-number', [report]);
  });
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout(
    { x: 0, y: 560, width: 350, height: 76 }, { x: 0, y: 20, width: 350, height: 56 }));
  measurePersistentReports(view);
  await waitFor(() => expect(view.getByTestId('report-title')).toBeTruthy());
  fireEvent.press(view.getByTestId('report-title'), { stopPropagation: jest.fn() });
  await waitFor(() => expect(onOpenPhoneCard).toHaveBeenCalledWith('card-531'));
  expect(mockApi.listCards).toHaveBeenCalledWith(undefined, { includeCompleted: true });
  expect(view.queryByTestId('persistent-session-report-card-sheet')).toBeNull();
  expect(mockOpenContentLink).not.toHaveBeenCalled();
  view.unmount();
  measure.mockRestore();
});

test('blocked phone report still opens the card directly without a sheet', async () => {
  mockDevice = 'phone';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 47, 390, 715);
    else if (this.props.testID === 'persistent-session-conversation') callback(20, 95, 350, 667);
  });
  const blockedReport = { key: 'card_blocked', kind: 'see' as const, title: '막힌 카드', card_numbers: [531], card_id: 'card-531',
    card_status: 'blocked', context: '진행할 수 없습니다.', action: '', options: [], state: 'open' as const, answer: '', updated_at: 'now' };
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-blocked-phone', display_name: '관제', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-blocked-phone', [blockedReport]);
  });
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout(
    { x: 0, y: 560, width: 350, height: 76 }, { x: 0, y: 20, width: 350, height: 56 }));
  measurePersistentReports(view);
  await waitFor(() => expect(view.getByTestId('report-title')).toBeTruthy());
  fireEvent.press(view.getByTestId('report-title'), { stopPropagation: jest.fn() });
  await waitFor(() => expect(mockOpenContentLink).toHaveBeenCalledWith('/?card=card-531'));
  expect(view.queryByTestId('persistent-session-report-card-sheet')).toBeNull();
  view.unmount();
  measure.mockRestore();
});

test('iOS keyboard padding moves the expanded bubble inline without replacing its focused TextInput', async () => {
  mockDevice = 'tabletLandscape';
  mockKeyboardLayout = true;
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 1180, height: 820, scale: 1, fontScale: 1 });
  const listeners = new Map<string, Set<(event: any) => void>>();
  const keyboard = jest.spyOn(Keyboard, 'addListener').mockImplementation((name, callback) => {
    const callbacks = listeners.get(name) ?? new Set(); callbacks.add(callback); listeners.set(name, callbacks);
    return { remove: () => { callbacks.delete(callback); } } as ReturnType<typeof Keyboard.addListener>;
  });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 1180, 796);
    else if (['persistent-session-conversation', 'persistent-keyboard-probe'].includes(this.props.testID)) callback(350, 100, 480, 720);
  });
  const scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {});
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const view = render(<ScreenHarness />);
  const sessionId = 'pas-keyboard-card';
  act(() => {
    store.getState().open({ session_id: sessionId, persistent: true } as any);
    useSessionStore.getState().applyPersistentReport(sessionId, [{ key: 'card_keyboard', kind: 'see', title: '검수 결과',
      card_id: 'card-531', card_status: 'review', card_numbers: [531], context: '확인해 주세요.', action: '', options: [], state: 'open', answer: '', updated_at: 'now' }]);
    const request = useChatStore.getState().beginPersistentDisplaySettingsLoad(sessionId);
    useChatStore.getState().finishPersistentDisplaySettingsLoad(sessionId, request, { show_character: true, animate_character: false,
      show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed' });
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  fireEvent(view.getByTestId('persistent-keyboard-probe'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 480, height: 720 } } });
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout(
    { x: 0, y: 644, width: 480, height: 76 }, { x: 0, y: 20, width: 480, height: 56 }));
  expect(view.getByTestId('persistent-session-report-bubble-seat', { includeHiddenElements: true })).toBeTruthy();
  measurePersistentReports(view, { width: 318 });
  fireEvent.press(view.getByTestId('report-title'));
  await waitFor(() => expect(view.getByPlaceholderText('커멘트')).toBeTruthy());
  const input = view.getByPlaceholderText('커멘트');
  fireEvent(input, 'focus');
  fireEvent.changeText(input, '키보드가 떠도 유지되는 커멘트');
  act(() => {
    for (const callback of listeners.get(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow') ?? []) callback({
      duration: 250, easing: 'keyboard', isEventFromThisApp: true,
      endCoordinates: { screenX: 0, screenY: 422, width: 1180, height: 398 },
    });
  });
  expect(StyleSheet.flatten(view.getByTestId('persistent-keyboard-probe').props.style).paddingBottom).toBe(398);
  expect(view.getByTestId('persistent-body-probe').props.reportView).toBeTruthy();
  // A width change also goes through the real pager measurement path.
  measurePersistentReports(view, { width: 480, readingHeight: 1000 });
  const after = view.getByPlaceholderText('커멘트');
  expect(after === input).toBe(true);
  expect(after.props.value).toBe('키보드가 떠도 유지되는 커멘트');
  expect(view.getByTestId('report-title').props.accessibilityState.expanded).toBe(true);
  const deck = StyleSheet.flatten(view.getByTestId('report-deck').props.style);
  expect(deck.maxHeight).toBeLessThan(422 - 100);
  expect(within(view.getByTestId('report-scroll')).getByTestId('card-comment-composer')).toBeTruthy();
  await waitFor(() => expect(scrollToEnd).toHaveBeenCalled());
  view.unmount(); scrollToEnd.mockRestore(); measure.mockRestore(); keyboard.mockRestore(); dimensions.mockRestore();
});

test('열 크기가 같은 x 이동도 다시 실측해 몸 하단과 선 접점을 유지한다', () => {
  mockDevice = 'tabletLandscape';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 1180, height: 820, scale: 1, fontScale: 1 });
  let width = 1180;
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, width, 796);
    else if (this.props.testID === 'persistent-session-conversation') callback((width - 480) / 2, 100, 480, 720);
  });
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-1', display_name: '관제', persistent: true } as any);
    const request = useChatStore.getState().beginPersistentDisplaySettingsLoad('pas-1');
    useChatStore.getState().finishPersistentDisplaySettingsLoad('pas-1', request, { show_character: true, animate_character: true, show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed' });
  });
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  const body = view.getByTestId('persistent-body-probe');
  expect(body.props.reportView).toBeNull(); // No provisional band before composer/layout measurement.
  act(() => body.props.onComposerLayout(
    { x: 0, y: 644, width: 480, height: 76 },
    { x: 0, y: 20, width: 480, height: 56 },
  ));
  const before = StyleSheet.flatten(view.getByTestId('persistent-session-character-seat').props.style);
  const line = StyleSheet.flatten(view.getByTestId('persistent-session-baseline').props.style);
  act(() => useSessionStore.getState().applyPersistentReport('pas-1', reportReviewEntries));
  const bubble = view.getByTestId('persistent-session-report-bubble-seat', { includeHiddenElements: true });
  const character = view.getByTestId('persistent-session-character-seat');
  // Native pointerEvents=none portrait cannot own the report's hit frame.
  const hostParent = (node: typeof bubble) => {
    let parent = node.parent;
    while (parent && typeof parent.type !== 'string') parent = parent.parent;
    return parent;
  };
  // Compare identity as a boolean: printing a React tree on failure is unbounded.
  expect(hostParent(bubble) === hostParent(character)).toBe(true);
  expect(character.props.pointerEvents).toBe('none');
  expect(body.props.reportView).toBeNull();
  expect(StyleSheet.flatten(bubble.props.style).width).toBe(318);
  expect(before.width).toBe(152);
  expect(line.top).toBe(795);
  expect(before.top + before.height).toBe(line.top + 1);
  const toggle = StyleSheet.flatten(view.getByTestId('persistent-session-character-toggle-seat').props.style);
  expect(toggle.top + 48 / 2).toBeLessThan(line.top);
  expect(view.getByTestId('persistent-session-screen').props.onMoveShouldSetResponder).toBeUndefined();
  width = 0;
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-character-seat').props.style)).toEqual(before);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-baseline').props.style)).toEqual(line);
  width = 1340;
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  const after = StyleSheet.flatten(view.getByTestId('persistent-session-character-seat').props.style);
  expect(after.left).toBeGreaterThan(before.left);
  expect(after.width).toBe(152);
  view.unmount();
  measure.mockRestore();
  dimensions.mockRestore();
});

test('입력 줄과 대기 첨부가 anchor 안에서 늘어나도 캐릭터 기준선은 입력 밑줄에 고정된다', () => {
  mockDevice = 'tabletLandscape';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 1180, height: 820, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 1180, 796);
    else if (this.props.testID === 'persistent-session-conversation') callback(350, 100, 480, 720);
  });
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-baseline', display_name: '관제', persistent: true } as any);
    const request = useChatStore.getState().beginPersistentDisplaySettingsLoad('pas-baseline');
    useChatStore.getState().finishPersistentDisplaySettingsLoad('pas-baseline', request, {
      show_character: true, animate_character: true, show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed',
    });
  });
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  const body = view.getByTestId('persistent-body-probe');
  const reportLayout = (anchorY: number, boxY: number, boxHeight: number) => act(() => body.props.onComposerLayout(
    { x: 0, y: anchorY, width: 480, height: boxY + boxHeight },
    { x: 0, y: boxY, width: 480, height: boxHeight },
  ));

  reportLayout(600, 20, 56);
  const firstLine = StyleSheet.flatten(view.getByTestId('persistent-session-baseline').props.style);
  const firstBody = StyleSheet.flatten(view.getByTestId('persistent-session-character-seat').props.style);
  reportLayout(540, 80, 56);
  const secondLine = StyleSheet.flatten(view.getByTestId('persistent-session-baseline').props.style);
  const secondBody = StyleSheet.flatten(view.getByTestId('persistent-session-character-seat').props.style);

  expect(secondLine.top).toBe(firstLine.top);
  expect(secondBody.top + secondBody.height).toBe(firstBody.top + firstBody.height);
  expect(firstBody.top + firstBody.height).toBe(firstLine.top + 1);
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
});

test('태블릿 인라인 보고 장은 입력창 레이아웃과 키보드 겹침에 맞춰 안정적으로 제한된다', async () => {
  mockDevice = 'tabletLandscape';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 951, height: 669, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 951, 669);
    else if (this.props.testID === 'persistent-session-conversation') callback(350, 100, 480, 569);
  });
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  const sessionId = 'pas-inline-card';
  const report: PersistentReportEntry = { key: 'card_531', kind: 'see', title: '검수 결과', card_id: 'card-531',
    card_numbers: [531], context: '확인해 주세요.', action: '', options: [], state: 'open', answer: '', updated_at: 'now' };
  act(() => {
    store.getState().open({ session_id: sessionId, display_name: '관제', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport(sessionId, [report]);
    const request = useChatStore.getState().beginPersistentDisplaySettingsLoad(sessionId);
    useChatStore.getState().finishPersistentDisplaySettingsLoad(sessionId, request, {
      show_character: true, animate_character: false, show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed',
    });
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  const body = view.getByTestId('persistent-body-probe');
  const reportLayout = (anchorY: number) => act(() => body.props.onComposerLayout(
    { x: 0, y: anchorY, width: 480, height: 76 }, { x: 0, y: 20, width: 480, height: 56 },
  ));
  reportLayout(450);
  expect(view.queryByTestId('persistent-session-report-bubble-seat', { includeHiddenElements: true })).toBeNull();
  expect(view.getByTestId('persistent-session-report-inline-seat', { includeHiddenElements: true })).toBeTruthy();
  expect(view.getByTestId('persistent-session-character-seat')).toBeTruthy();
  measurePersistentReports(view, { width: 480, readingHeight: 100 });
  fireEvent.press(view.getAllByTestId('report-title')[0]);
  await waitFor(() => expect(view.getByTestId('persistent-report-card-expansion-card_531')).toBeTruthy());

  const beforeLine = StyleSheet.flatten(view.getByTestId('persistent-session-baseline').props.style).top;
  const beforeCharacter = StyleSheet.flatten(view.getByTestId('persistent-session-character-seat').props.style).top;
  const beforeDeck = StyleSheet.flatten(view.getByTestId('report-deck').props.style).maxHeight;
  const bandMargin = renderHook(() => useTokens()).result.current.uiSpacing.sm;
  expect(beforeDeck + bandMargin * 2).toBe(569 - 76);

  reportLayout(480);
  expect(StyleSheet.flatten(view.getByTestId('report-deck').props.style).maxHeight).toBe(beforeDeck);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-baseline').props.style).top).toBe(beforeLine);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-character-seat').props.style).top).toBe(beforeCharacter);

  act(() => body.props.onKeyboardOverlapChange(110));
  expect(StyleSheet.flatten(view.getByTestId('report-deck').props.style).maxHeight).toBe(beforeDeck - 110);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-baseline').props.style).top).toBe(beforeLine - 110);
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
});

test('아이패드 띠는 판을 다루는 동안 줄지 않고 판 밖 터치가 시작되면 지금 장 높이가 된다', () => {
  mockDevice = 'tabletLandscape';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 1180, height: 820, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 1180, 796);
    else if (this.props.testID === 'persistent-session-conversation') callback(350, 100, 480, 720);
  });
  // fireEvent은 마지막으로 render한 트리에만 이벤트를 보내므로 토큰 훅을 화면보다 먼저 읽는다.
  const md = renderHook(() => useTokens()).result.current.uiSpacing.md;
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  const sessionId = 'pas-band-hold';
  const longReport: PersistentReportEntry = { key: 'cq_long', kind: 'ask', title: '긴 질문', card_numbers: [], context: '긴 질문 내용', action: '', options: ['응'], state: 'open', answer: '', updated_at: 'long' };
  const shortReport: PersistentReportEntry = { key: 'card_short', kind: 'see', title: '한 줄 검수', card_numbers: [], context: '짧음', action: '', options: [], state: 'open', answer: '', updated_at: 'short' };
  act(() => {
    store.getState().open({ session_id: sessionId, display_name: '관제', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport(sessionId, [longReport, shortReport]);
    const request = useChatStore.getState().beginPersistentDisplaySettingsLoad(sessionId);
    useChatStore.getState().finishPersistentDisplaySettingsLoad(sessionId, request, {
      show_character: false, animate_character: false, show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed',
    });
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  const body = view.getByTestId('persistent-body-probe');
  act(() => body.props.onComposerLayout({ x: 0, y: 600, width: 480, height: 76 }, { x: 0, y: 20, width: 480, height: 56 }));
  const track = view.getByTestId('report-track', { includeHiddenElements: true });
  fireEvent(track, 'layout', { nativeEvent: { layout: { width: 480 } } });
  const readingHeights: Record<string, number> = { cq_long: 300, card_short: 40 };
  for (const sheet of view.getAllByTestId(/^report-sheet-/, { includeHiddenElements: true })) {
    const key = String(sheet.props.testID).replace('report-sheet-', '');
    fireEvent(sheet.findByProps({ testID: 'report-reading' }), 'layout', { nativeEvent: { layout: { height: readingHeights[key] ?? 0 } } });
    fireEvent(sheet.findAllByProps({ testID: 'report-footer' })[0], 'layout', { nativeEvent: { layout: { height: 80 } } });
  }
  const deck = () => view.getByTestId('report-deck', { includeHiddenElements: true });
  const height = () => StyleSheet.flatten(view.getByTestId('report-track').props.style).height;
  expect(height()).toBe(300 + md + 80);
  // 판 안 터치로 다루기를 시작하고 트랙을 넘기면 짧은 장으로 넘어가도 판이 줄지 않는다.
  fireEvent(deck(), 'touchStart');
  fireEvent(track, 'scroll', { nativeEvent: { contentOffset: { x: 480 } } });
  expect(height()).toBe(300 + md + 80);
  // 손을 떼도 다루기는 판 밖 터치가 시작될 때까지 이어진다.
  fireEvent(deck(), 'touchEnd');
  expect(height()).toBe(300 + md + 80);
  fireEvent(view.getByTestId('persistent-session-screen'), 'touchStart');
  expect(height()).toBe(40 + md + 80);
  // 짧은 장을 보는 채로 다시 판 안에서 다루면 긴 장으로 넘길 때 그만큼 자란다.
  fireEvent(deck(), 'touchStart');
  fireEvent(track, 'scroll', { nativeEvent: { contentOffset: { x: 0 } } });
  expect(height()).toBe(300 + md + 80);
  fireEvent(deck(), 'touchEnd');
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
});

test.each([
  [true, 'account-off-outline', '캐릭터 숨기기'],
  [false, 'account-outline', '캐릭터 표시'],
] as const)('캐릭터 %s 상태는 동작을 나타내는 사람 아이콘과 이름을 쓴다', (shown, icon, label) => {
  mockDevice = 'tabletLandscape';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 1180, height: 820, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 1180, 796);
    else if (this.props.testID === 'persistent-session-conversation') callback(350, 100, 480, 720);
  });
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: `pas-toggle-${shown}`, display_name: '관제', persistent: true } as any);
    const sessionId = `pas-toggle-${shown}`;
    const request = useChatStore.getState().beginPersistentDisplaySettingsLoad(sessionId);
    useChatStore.getState().finishPersistentDisplaySettingsLoad(sessionId, request, {
      show_character: shown, animate_character: true, show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed',
    });
  });
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout(
    { x: 0, y: 600, width: 480, height: 76 },
    { x: 0, y: 20, width: 480, height: 56 },
  ));

  expect(view.getByTestId('persistent-session-character-toggle-icon').props.name).toBe(icon);
  expect(view.getByLabelText(label)).toBeTruthy();
  expect(view.getByTestId('persistent-session-character-toggle').props.accessibilityState?.selected).toBeUndefined();
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
});

test('phone의 원고형 열은 공통 pageInset으로 본문과 입력의 가장자리를 지킨다', () => {
  mockDevice = 'phone';
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 47, 390, 715);
  });
  const view = render(<PersistentSessionProvider><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  const column = StyleSheet.flatten(view.getByTestId('persistent-session-conversation').props.style);
  expect(column.left).toBe(20);
  expect(column.width).toBe(350);
  expect(view.queryByTestId('persistent-session-character-seat')).toBeNull();
  view.unmount();
  measure.mockRestore();
});

test.each([
  ['tabletLandscape', 1194, 834, 'landscape'],
  ['tabletPortrait', 834, 1194, 'portrait'],
] as const)('%s는 사용량을 입력선에 맞추고 카드 목록과 간격을 둔다', (device, width, height, orientation) => {
  mockDevice = device;
  const frame = require('../../components/persistent/persistentSessionFrame').PERSISTENT_SESSION_FRAME;
  const tokenHook = renderHook(() => useTokens());
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
  const appTop = 24;
  const appHeight = height - appTop;
  const columns = frame[orientation];
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, appTop, width, appHeight);
    else if (this.props.testID === 'persistent-session-conversation') callback((width - columns.conversation) / 2, appTop + frame.header, columns.conversation, appHeight - frame.header);
  });
  const payload = Buffer.from(JSON.stringify({ email: 'usage@example.com', sub: 'usage@example.com', name: '사용자', exp: 2_000_000_000 })).toString('base64url');
  useAuthStore.setState({ jwt: `header.${payload}.signature` });
  useSettingsStore.setState({ serverUrl: 'https://usage.example', persistentSessionDevicePrefs: {} } as never);
  jest.mocked(useUsageSummary).mockReturnValue({
    summary: { nodes: [{ nodeId: 'node-a' }, { nodeId: 'node-b' }, { nodeId: 'node-c' }] } as any,
    node: { nodeId: 'node-a', fetchedAt: '2026-10-13T08:00:00Z' } as any,
    gauges: [
      { id: 'claude', label: 'Claude', remainingPercent: 73, resetAt: 1_900_000_000 },
      { id: 'fable', label: 'Fable', remainingPercent: 41, resetAt: 1_900_000_000 },
      { id: 'codex', label: 'Codex', remainingPercent: 28, resetAt: 1_900_000_000 },
    ],
    loading: false, loadState: 'ready', evaluatedAtMs: 1_800_000_000_000, retry: jest.fn(),
  });
  const view = render(<ScreenHarness />);
  act(() => store.getState().open({ session_id: 'pas-usage', node_id: 'node-a', agent_name: '서소영 (PAS)', display_name: '관제', persistent: true } as any));
  const toggle = view.getByTestId('persistent-session-weekly-usage-toggle');
  expect(toggle.props.accessibilityState?.selected).toBe(false);
  expect(jest.mocked(useUsageSummary).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false, nodeId: 'node-a', selectedNodeId: null });
  fireEvent.press(toggle);
  expect(useSettingsStore.getState().getPersistentSessionDevicePreference('https://usage.example', 'usage@example.com').showWeeklyUsage).toBe(true);
  expect(jest.mocked(useUsageSummary).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: true, nodeId: 'node-a', selectedNodeId: null });
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  const body = view.getByTestId('persistent-body-probe');
  const anchorHeight = 80;
  const anchorY = appHeight - frame.header - anchorHeight;
  act(() => body.props.onComposerLayout(
    { x: 0, y: anchorY, width: columns.conversation, height: anchorHeight },
    { x: 0, y: 24, width: columns.conversation, height: 56 },
  ));
  const lineY = frame.header + anchorY + 24 + 56 - 1;
  const usageSeat = view.getByTestId('persistent-session-weekly-usage-seat');
  const usageStyle = StyleSheet.flatten(usageSeat.props.style);
  expect(usageStyle.position).toBe('absolute');
  expect(usageStyle.right).toBe(20);
  expect(usageStyle.width).toBe(columns.tasks - 2 * tokenHook.result.current.uiSpacing.sm);
  expect(usageStyle.bottom).toBe(appHeight - lineY);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-conversation').props.style).top).toBe(frame.header);
  expect(view.getByText('소울스트림')).toBeTruthy();
  expect(view.getByText('서소영 (PAS)')).toBeTruthy();
  act(() => usageSeat.props.onLayout({ nativeEvent: { layout: { height: 138 } } }));
  fireEvent.press(view.getByTestId('persistent-session-tasks'));
  const panel = StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style);
  expect(panel.top).toBe(frame.header + 48);
  expect(panel.maxHeight).toBe(Math.max(0, lineY - 138 - 32 - panel.top));
  expect(panel.maxHeight).toBeLessThan(lineY - panel.top);
  fireEvent.press(view.getByLabelText('노드 바꾸기, 현재 node-a'));
  expect(useSettingsStore.getState().getPersistentSessionDevicePreference('https://usage.example', 'usage@example.com').weeklyUsageNodeSelection)
    .toEqual({ configuredNodeId: 'node-a', selectedNodeId: 'node-b' });
  expect(jest.mocked(useUsageSummary).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: true, nodeId: 'node-a', selectedNodeId: 'node-b' });
  fireEvent.press(view.getByTestId('persistent-session-weekly-usage-toggle'));
  expect(useSettingsStore.getState().getPersistentSessionDevicePreference('https://usage.example', 'usage@example.com').weeklyUsageNodeSelection)
    .toEqual({ configuredNodeId: 'node-a', selectedNodeId: 'node-b' });
  expect(view.queryByTestId('persistent-session-weekly-usage-seat')).toBeNull();
  view.unmount();
  tokenHook.unmount();
  measure.mockRestore();
  dimensions.mockRestore();
  useSettingsStore.setState({ serverUrl: '', persistentSessionDevicePrefs: {} } as never);
  useAuthStore.setState({ jwt: null });
});

test('phone hides saved weekly usage and passes a disabled request gate', () => {
  mockDevice = 'phone';
  const payload = Buffer.from(JSON.stringify({ email: 'usage@example.com', sub: 'usage@example.com', name: '사용자', exp: 2_000_000_000 })).toString('base64url');
  useAuthStore.setState({ jwt: `header.${payload}.signature` });
  useSettingsStore.setState({ serverUrl: 'https://usage.example', persistentSessionDevicePrefs: {} } as never);
  useSettingsStore.getState().setPersistentSessionShowWeeklyUsage('https://usage.example', 'usage@example.com', true);
  useSettingsStore.getState().setPersistentSessionWeeklyUsageNodeSelection('https://usage.example', 'usage@example.com',
    { configuredNodeId: 'node-a', selectedNodeId: 'node-b' });
  const view = render(<ScreenHarness />);
  act(() => store.getState().open({ session_id: 'pas-usage', node_id: 'node-a', agent_name: '서소영 (PAS)', display_name: '관제', persistent: true } as any));
  expect(view.queryByTestId('persistent-session-weekly-usage-toggle')).toBeNull();
  expect(view.queryByTestId('persistent-session-weekly-usage-seat')).toBeNull();
  expect(view.queryByTestId('persistent-session-weekly-usage')).toBeNull();
  expect(jest.mocked(useUsageSummary).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false, nodeId: 'node-a', selectedNodeId: 'node-b' });
  expect(useSettingsStore.getState().getPersistentSessionDevicePreference('https://usage.example', 'usage@example.com').showWeeklyUsage).toBe(true);
  expect(useSettingsStore.getState().getPersistentSessionDevicePreference('https://usage.example', 'usage@example.com').weeklyUsageNodeSelection)
    .toEqual({ configuredNodeId: 'node-a', selectedNodeId: 'node-b' });
  expect(view.getByText('서소영 (PAS)')).toBeTruthy();
  expect(view.queryByText('소울스트림')).toBeNull();
  view.unmount();
  useSettingsStore.setState({ serverUrl: '', persistentSessionDevicePrefs: {} } as never);
  useAuthStore.setState({ jwt: null });
});

test.each([
  ['가로', 'tabletLandscape', true, false, 951, 669, { top: 24, bottom: 24, left: 0, right: 84 }],
  ['세로', 'tabletPortrait', false, true, 669, 951, { top: 82, bottom: 24, left: 0, right: 0 }],
] as const)('듀오 PAS %s의 위쪽 홈은 홈 동작을 실행한다', (_name, device, side, top, width, height, insets) => {
  mockDevice = device;
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
  const onHome = jest.fn();
  const view = render(<SafeAreaInsetsContext.Provider value={insets}><DuoSideBandContext.Provider value={side}>
    <DuoTopBandContext.Provider value={top}><NavigationContainer><PersistentSessionProvider><Capture />
      <PersistentSessionScreen onHome={onHome} />
    </PersistentSessionProvider></NavigationContainer></DuoTopBandContext.Provider>
  </DuoSideBandContext.Provider></SafeAreaInsetsContext.Provider>);
  act(() => store.getState().open({ session_id: 'pas-home', persistent: true } as any));
  fireEvent.press(view.getByTestId('persistent-session-duo-home'));
  expect(onHome).toHaveBeenCalledTimes(1);
  if (top) {
    expect(view.queryByTestId('persistent-session-home')).toBeNull();
    expect(view.queryByTestId('persistent-session-appearance')).toBeNull();
    expect(view.queryByTestId('persistent-session-settings')).toBeNull();
  }
  view.unmount(); dimensions.mockRestore();
});

test('듀오 태블릿은 에이전트 머리줄과 띠 캡슐을 쓰고 설정 상태를 공유한다', () => {
  mockDevice = 'tabletLandscape';
  const payload = Buffer.from(JSON.stringify({ email: 'usage@example.com', sub: 'usage@example.com', name: '사용자', exp: 2_000_000_000 })).toString('base64url');
  useAuthStore.setState({ jwt: `header.${payload}.signature` });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 867, 500);
    else if (this.props.testID === 'persistent-session-conversation') callback(180, 24, 400, 500);
  });
  useSettingsStore.setState({ serverUrl: 'https://usage.example', persistentSessionDevicePrefs: {} } as never);
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 24, left: 0, right: 84 }}>
    <DuoSideBandContext.Provider value={true}><NavigationContainer><ScreenHarness /></NavigationContainer></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => store.getState().open({ session_id: 'pas-duo', node_id: 'node-a', agent_name: '서소영', persistent: true } as any));
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  const header = view.getByTestId('persistent-session-header');
  expect(view.getByText('서소영')).toBeTruthy();
  expect(StyleSheet.flatten(header.props.style).height).toBe(56);
  for (const testID of ['persistent-session-home', 'persistent-session-appearance', 'persistent-session-weekly-usage-toggle',
    'persistent-session-settings', 'persistent-session-tasks']) {
    expect(view.queryByTestId(testID)).toBeNull();
  }
  expect(view.getByLabelText('카드 목록 보기')).toBeTruthy();
  expect(view.getByLabelText('주간 사용량')).toBeTruthy();
  expect(view.getByLabelText('PAS 메뉴')).toBeTruthy();
  fireEvent.press(view.getByLabelText('카드 목록 보기'));
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-conversation').props.style).width).toBe(400);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style).top).toBe(56);
  fireEvent.press(view.getByLabelText('PAS 대화로 돌아가기'));
  fireEvent.press(view.getByLabelText('주간 사용량'));
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-conversation').props.style).width).toBe(400);
  expect(view.getByTestId('persistent-session-usage-column')).toBeTruthy();
  act(() => view.getByTestId('persistent-body-probe').props.onKeyboardOverlapChange(260));
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-duo-band').props.style).bottom).toBe(260);
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-usage-column').props.style).bottom).toBe(260);
  fireEvent.press(view.getByLabelText('카드 목록 보기'));
  expect(view.getByTestId('persistent-session-card-panel')).toBeTruthy();
  act(() => store.getState().setSettingsOpen(true));
  expect(store.getState().settingsOpen).toBe(true);
  expect(view.getByTestId('settings-modal-mock').props.initialPersistentDestination).toEqual({ kind: 'editor', sessionId: 'pas-duo' });
  act(() => view.getByTestId('settings-modal-mock').props.onClose());
  expect(store.getState().settingsOpen).toBe(false);
  view.unmount();
  measure.mockRestore();
  useSettingsStore.setState({ serverUrl: '', persistentSessionDevicePrefs: {} } as never);
  useAuthStore.setState({ jwt: null });
});

let pasMenu: ReturnType<typeof usePasContextMenu>;
function PasMenuProbe() { pasMenu = usePasContextMenu(); return null; }
test.each(['phone', 'tabletLandscape'])('%s: 영구 세션 설정 단추와 PAS 메뉴가 설정 창을 그 PAS 편집기로 연다', device => {
  mockDevice = device;
  const view = render(<NavigationContainer><PersistentSessionProvider><Capture />
    <PersistentSessionScreen active onHome={jest.fn()} /><PasMenuProbe />
  </PersistentSessionProvider></NavigationContainer>);
  act(() => store.getState().open({ session_id: 'pas-settings', node_id: 'node-a', agent_name: '서소영', persistent: true } as any));
  expect(view.queryByTestId('settings-modal-mock')).toBeNull();

  fireEvent.press(view.getByTestId('persistent-session-settings'));
  const opened = view.getByTestId('settings-modal-mock');
  expect(opened.props.category).toBe('persistent');
  expect(opened.props.initialPersistentDestination).toEqual({ kind: 'editor', sessionId: 'pas-settings' });
  act(() => opened.props.onClose());
  expect(view.queryByTestId('settings-modal-mock')).toBeNull();
  expect(view.getByTestId('persistent-session-screen')).toBeTruthy();

  const settingsItem = pasMenu.items().find(item => item.key === 'settings');
  expect(settingsItem?.label).toBe('영구 세션 설정');
  act(() => { settingsItem?.onSelect(); });
  const fromMenu = view.getByTestId('settings-modal-mock');
  expect(fromMenu.props.category).toBe('persistent');
  expect(fromMenu.props.initialPersistentDestination).toEqual({ kind: 'editor', sessionId: 'pas-settings' });
  view.unmount();
});

test('듀오 PAS 카드 상세가 열리면 PAS 띠에 카드 레일이 우선한다', () => {
  mockDevice = 'tabletLandscape';
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 24, left: 0, right: 84 }}>
    <DuoSideBandContext.Provider value={true}><NavigationContainer><ScreenHarness /></NavigationContainer></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => store.getState().open({ session_id: 'pas-duo', node_id: 'node-a', persistent: true } as any));
  const key = Symbol('detail');
  const close = jest.fn();
  act(() => usePhoneRailActions.getState().pushOverride(key, [{ id: 'close', label: '카드 닫기', icon: 'close', onPress: close }]));
  fireEvent.press(view.getByTestId('duo-rail-action-close'));
  expect(close).toHaveBeenCalledTimes(1);
  expect(view.queryByLabelText('카드 목록 보기')).toBeNull();
  act(() => usePhoneRailActions.getState().removeOverride(key));
  expect(view.getByLabelText('카드 목록 보기')).toBeTruthy();
});

test('인라인 폴더에서 진입한 듀오 PAS는 폴더 레일 대신 PAS 동작을 표시한다', () => {
  mockDevice = 'tabletLandscape';
  const folder = Symbol('background-folder');
  act(() => usePhoneRailActions.getState().pushOverride(folder, [{ id: 'create', label: '폴더 카드 추가', icon: 'add', onPress: jest.fn() }], 'prepend'));
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 24, left: 0, right: 84 }}>
    <DuoSideBandContext.Provider value={true}><NavigationContainer><ScreenHarness /></NavigationContainer></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => store.getState().open({ session_id: 'pas-duo', node_id: 'node-a', persistent: true } as any));
  expect(view.getByTestId('persistent-session-duo-tasks')).toBeTruthy();
  expect(view.getByTestId('persistent-session-duo-menu')).toBeTruthy();
  expect(view.queryByTestId('duo-rail-action-create')).toBeNull();
  const card = Symbol('pas-card');
  act(() => usePhoneRailActions.getState().pushOverride(card, [{ id: 'close', label: '카드 닫기', icon: 'close', onPress: jest.fn() }]));
  expect(view.getByTestId('duo-rail-action-close')).toBeTruthy();
  expect(view.queryByTestId('persistent-session-duo-tasks')).toBeNull();
  act(() => usePhoneRailActions.getState().removeOverride(card));
  expect(view.getByTestId('persistent-session-duo-tasks')).toBeTruthy();
  act(() => usePhoneRailActions.getState().removeOverride(folder));
});

test.each([
  ['아이패드 미니', true, false, 744, 1133, false, 172],
  ['띠 없는 듀오 안쪽 세로', false, false, 744, 1133, true, 146],
  ['듀오 띠와 겹치지 않는 대화 열', false, true, 1194, 834, true, 397],
] as const)('%s 사용량 열 판정', (_name, isPad, band, width, height, inColumn, left) => {
  mockDevice = height > width ? 'tabletPortrait' : 'tabletLandscape';
  const originalIsPad = Object.getOwnPropertyDescriptor(Platform, 'isPad');
  Object.defineProperty(Platform, 'isPad', { configurable: true, value: isPad });
  const payload = Buffer.from(JSON.stringify({ email: 'usage@example.com', exp: 2_000_000_000 })).toString('base64url');
  useAuthStore.setState({ jwt: `header.${payload}.signature` });
  useSettingsStore.setState({ serverUrl: 'https://usage.example', persistentSessionDevicePrefs: {} } as never);
  useSettingsStore.getState().setPersistentSessionShowWeeklyUsage('https://usage.example', 'usage@example.com', true);
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, width, height - 24);
    else if (this.props.testID === 'persistent-session-conversation') callback(left, 100, 400, height - 100);
  });
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 20, left: 0, right: band ? 84 : 0 }}>
    <DuoSideBandContext.Provider value={band}><NavigationContainer><ScreenHarness /></NavigationContainer></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => store.getState().open({ session_id: 'pas-usage-device', node_id: 'node-a', persistent: true } as any));
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout(
    { x: 0, y: height - 180, width: 400, height: 76 }, { x: 0, y: 20, width: 400, height: 56 }));
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-conversation').props.style).left).toBe(left);
  expect(!!view.queryByTestId('persistent-session-usage-column')).toBe(inColumn);
  expect(!!view.queryByTestId('persistent-session-weekly-usage-seat')).toBe(!inColumn);
  view.unmount();
  measure.mockRestore();
  if (originalIsPad) Object.defineProperty(Platform, 'isPad', originalIsPad);
  else Reflect.deleteProperty(Platform, 'isPad');
  useAuthStore.setState({ jwt: null });
  useSettingsStore.setState({ serverUrl: '', persistentSessionDevicePrefs: {} } as never);
});

test('PAS 헤더 액션은 테두리와 바탕 없는 원형 버튼 표면을 쓴다', () => {
  mockDevice = 'phone';
  const view = render(<PersistentSessionProvider><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  for (const testID of [
    'persistent-session-appearance-visual',
    'persistent-session-settings-visual',
    'persistent-session-tasks-visual',
  ]) {
    const style = StyleSheet.flatten(view.getByTestId(testID).props.style);
    expect(style.backgroundColor).toBe('transparent');
    expect(style.borderWidth).toBeUndefined();
    expect(style.borderColor).toBeUndefined();
    expect(style.borderRadius).toBeGreaterThan(0);
  }
  view.unmount();

  mockDevice = 'tabletLandscape';
  const tabletView = render(<PersistentSessionProvider><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  for (const testID of [
    'persistent-session-home-visual',
    'persistent-session-appearance-visual',
    'persistent-session-settings-visual',
  ]) {
    const style = StyleSheet.flatten(tabletView.getByTestId(testID).props.style);
    expect(style.backgroundColor).toBe('transparent');
    expect(style.borderWidth).toBeUndefined();
    expect(style.borderColor).toBeUndefined();
    expect(style.borderRadius).toBeGreaterThan(0);
  }
  tabletView.unmount();
});

test.each([
  ['phone', false],
  ['tabletLandscape', true],
  ['tabletPortrait', true],
] as const)('%s PAS 대화는 에이전트 이름과 하단 탐색에 맞는 Home만 표시한다', (device, showsHome) => {
  mockDevice = device;
  const onHome = jest.fn();
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={onHome} /></PersistentSessionProvider>);
  act(() => store.getState().open({ session_id: 'pas-minimal', display_name: '세션 제목', agent_name: '로젤린', persistent: true } as any));

  const header = view.getByTestId('persistent-session-header');
  expect(view.getByText('로젤린')).toBeTruthy();
  expect(header).toBeTruthy();
  if (showsHome) {
    const home = view.getByLabelText('홈으로 돌아가기');
    expect(home.props.testID).toBe('persistent-session-home');
    fireEvent.press(home);
    expect(onHome).toHaveBeenCalledTimes(1);
  } else {
    expect(view.queryByTestId('persistent-session-home')).toBeNull();
  }
  expect(view.getByTestId('persistent-body-probe').props.showSessionAuxiliary).toBe(false);
  expect(view.queryByText('세션 제목')).toBeNull();
  view.unmount();
});

test('phone 카드 목록은 제목과 같은 가장자리·종이 바탕을 유지하고 메인 카드 상세로 연다', () => {
  mockDevice = 'phone';
  const onOpenPhoneCard = jest.fn();
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} onOpenPhoneCard={onOpenPhoneCard} /></PersistentSessionProvider>);
  act(() => { store.getState().open({ session_id: 'pas-1' } as any); store.getState().toggleScene(); });
  const panel = StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style);
  const paper = StyleSheet.flatten(view.getByTestId('persistent-session-safe-area').props.style);
  expect(panel.paddingHorizontal).toBe(20);
  expect(panel.paddingTop).toBeGreaterThan(0);
  expect(panel.backgroundColor).toBe(paper.backgroundColor);
  fireEvent.press(view.getByTestId('choose-card'));
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style)).toEqual(panel);
  expect(onOpenPhoneCard).toHaveBeenCalledWith('card-1');
  expect(store.getState().selectedCardId).toBeNull();
  view.unmount();
});

test('PAS 화면과 폰 작업대가 모두 숨겨지면 목록 조회를 멈추고 복귀하면 한 번 읽는다', async () => {
  mockDevice = 'phone';
  mockObserveTaskList = true;
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  usePlannerStore.getState().resetForTest();
  mockApi.listCards.mockReset().mockResolvedValue({ cards: [] });
  const onOpenPhoneCard = jest.fn(); function PhoneDesk({ visible }: { visible: boolean }) { useCardDeskVisibility(visible); return null; }
  const screen = (active: boolean, desk = false) => <PersistentSessionProvider><Capture /><PersistentSessionScreen active={active} onHome={jest.fn()} onOpenPhoneCard={onOpenPhoneCard} /><PhoneDesk visible={desk} /></PersistentSessionProvider>;
  const view = render(screen(true));
  act(() => { store.getState().open({ session_id: 'pas-1' } as any); store.getState().toggleScene(); });
  await waitFor(() => expect(mockApi.listCards).toHaveBeenCalledTimes(1));
  fireEvent.press(view.getByTestId('choose-card'));
  expect(onOpenPhoneCard).toHaveBeenCalledWith('card-1');
  expect(store.getState().selectedCardId).toBeNull();
  view.rerender(screen(false, true)); act(() => usePlannerStore.getState().invalidate('card'));
  await waitFor(() => expect(mockApi.listCards).toHaveBeenCalledTimes(2));
  view.rerender(screen(false, false)); act(() => usePlannerStore.getState().invalidate('card'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
  expect(mockApi.listCards).toHaveBeenCalledTimes(2);
  view.rerender(screen(true)); await waitFor(() => expect(mockApi.listCards).toHaveBeenCalledTimes(3));
  view.unmount();
});

test.each([[1180, 820], [1194, 834], [820, 1180], [834, 1194]])('iPad %s×%s 목록 패널은 카드 오버레이 전후 같은 위치에 남는다', (width, height) => {
  mockDevice = height > width ? 'tabletPortrait' : 'tabletLandscape';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, width, height - 24);
  });
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => { view.getByTestId('persistent-session-screen').props.onLayout(); store.getState().open({ session_id: 'pas-1' } as any); store.getState().toggleScene(); });
  const list = StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style);
  expect(width - list.right - list.paddingHorizontal).toBe(width - 20);
  fireEvent.press(view.getByTestId('choose-card'));
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style)).toEqual(list);
  expect(view.getByTestId('persistent-card-overlay-mock').props.cardId).toBe('card-1');
  fireEvent.press(view.getByTestId('close-card-overlay'));
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style).right).toBe(list.right);
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
});

test('카드 오버레이가 열리면 작업 목록을 숨기고 닫으면 다시 보인다', () => {
  mockDevice = 'tabletLandscape';
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => { store.getState().open({ session_id: 'pas-1' } as any); store.getState().toggleScene(); });
  fireEvent.press(view.getByTestId('choose-card'));

  expect(StyleSheet.flatten(view.getByTestId('persistent-task-list-mock', { includeHiddenElements: true }).props.style).display).toBe('none');
  expect(view.getByTestId('persistent-card-overlay-mock')).toBeTruthy();
  fireEvent.press(view.getByTestId('close-card-overlay'));
  expect(StyleSheet.flatten(view.getByTestId('persistent-task-list-mock').props.style).display).toBe('flex');
  view.unmount();
});

test('태블릿 대화 장면의 PAS 카드 오버레이는 카드 목록 없이 열리고 back은 장면을 바꾸지 않고 닫는다', () => {
  mockDevice = 'tabletLandscape';
  const handlers: Array<() => boolean> = [];
  const addEventListener = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    handlers.push(handler as () => boolean);
    return { remove: jest.fn() } as any;
  });
  const view = render(<PersistentSessionProvider><Capture /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => store.getState().open({ session_id: 'pas-1', persistent: true } as any));
  act(() => store.getState().openCardOverlay('card-1'));
  expect(view.getByTestId('persistent-card-overlay-mock').props.cardId).toBe('card-1');
  expect(store.getState()).toMatchObject({ scene: 'conversation', selectedCardId: 'card-1' });
  expect(view.queryByTestId('persistent-session-card-panel')).toBeNull();
  let handled = false;
  act(() => { handled = handlers[handlers.length - 1](); });
  expect(handled).toBe(true);
  expect(store.getState()).toMatchObject({ scene: 'conversation', selectedCardId: null });
  expect(view.queryByTestId('persistent-card-overlay-mock')).toBeNull();
  view.unmount();
  addEventListener.mockRestore();
});

test('듀오 태블릿의 보고 장면은 대화 자리와 키보드 위를 덮고 목록에서 카드를 연다', async () => {
  mockDevice = 'tabletLandscape';
  useSettingsStore.setState({ serverUrl: 'https://screen.example' });
  const reportCardEntry = { ...reportReviewEntries[2], key: 'card_531', card_numbers: [531], title: '결과 카드' };
  mockApi.listCards.mockResolvedValue({ cards: [{ id: 'card-531', number: 531 }] } as any);
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 867, 621);
    else if (this.props.testID === 'persistent-session-conversation') callback(200, 24, 400, 621);
  });
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 24, left: 0, right: 84 }}>
    <DuoSideBandContext.Provider value><NavigationContainer><ScreenHarness /></NavigationContainer></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => {
    store.getState().open({ session_id: 'pas-report-duo', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-report-duo', [reportCardEntry]);
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  const body = view.getByTestId('persistent-body-probe');
  act(() => body.props.onComposerLayout({ x: 0, y: 500, width: 400, height: 76 }, { x: 0, y: 20, width: 400, height: 56 }));
  expect(body.props.reportView).toBeNull();
  expect(body.props.getReportSendContext('일반 메시지', null)).toEqual({});
  expect(view.queryByTestId('persistent-session-report-inline-seat', { includeHiddenElements: true })).toBeNull();
  expect(view.getByTestId('persistent-session-duo-reports').props.accessibilityState.disabled).toBe(false);
  expect(view.getByTestId('persistent-session-duo-reports-badge').props.children).toBe(1);
  fireEvent.press(view.getByTestId('persistent-session-duo-reports'));
  const before = StyleSheet.flatten(view.getByTestId('persistent-session-reports-cover').props.style);
  expect(before.top).toBe(StyleSheet.flatten(view.getByTestId('persistent-session-header').props.style).height);
  expect(before.width).toBe(StyleSheet.flatten(view.getByTestId('persistent-session-conversation').props.style).width);
  expect(before.left).toBe(StyleSheet.flatten(view.getByTestId('persistent-session-conversation').props.style).left);
  act(() => body.props.onKeyboardOverlapChange(110));
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-reports-cover').props.style).height).toBe(before.height - 110);
  fireEvent.press(view.getByTestId('report-title'));
  await waitFor(() => expect(store.getState()).toMatchObject({ scene: 'reports', selectedCardId: 'card-531' }));
  expect(mockApi.listCards).toHaveBeenCalledWith(undefined, { includeCompleted: true });
  expect(view.getByTestId('persistent-card-overlay-mock').props.sheetTop).toBe(0);
  fireEvent.press(view.getByTestId('close-card-overlay'));
  expect(store.getState()).toMatchObject({ scene: 'reports', selectedCardId: null });
  fireEvent.press(view.getByTestId('persistent-session-duo-tasks'));
  expect(store.getState().scene).toBe('cards');
  expect(view.queryByTestId('persistent-session-reports-cover')).toBeNull();
  view.unmount(); measure.mockRestore();
});

test('듀오 안쪽 세로는 상단 띠에 헤더와 레일을 놓고 보고 카드에서 카드 상세로 직행한다', () => {
  mockDevice = 'tabletPortrait';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 669, height: 951, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 82, 669, 869);
    else if (this.props.testID === 'persistent-session-conversation') callback(0, 168, 669, 783);
  });
  const entry = { ...reportReviewEntries[2], key: 'card_531', card_id: 'card-531', card_numbers: [531], title: '결과 카드' };
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 82, bottom: 24, left: 0, right: 0 }}>
    <DuoSideBandContext.Provider value={false}><DuoTopBandContext.Provider value>
      <NavigationContainer><ScreenHarness /></NavigationContainer>
    </DuoTopBandContext.Provider></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => {
    store.getState().open({ session_id: 'pas-top-band', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-top-band', [entry]);
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  const header = StyleSheet.flatten(view.getByTestId('persistent-session-header').props.style);
  expect(header).toMatchObject({ height: 86, paddingTop: 10, paddingRight: 132 });
  expect(view.getByTestId('persistent-session-safe-area').props.edges).toEqual({ top: 'off', right: 'additive', bottom: 'off', left: 'additive' });
  expect(view.queryByTestId('persistent-session-tasks')).toBeNull();
  expect(view.getByTestId('persistent-session-duo-reports')).toBeTruthy();
  expect(view.getByTestId('persistent-session-duo-tasks')).toBeTruthy();
  expect(view.getByTestId('persistent-session-duo-reports-badge').props.children).toBe(1);
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout(
    { x: 0, y: 700, width: 669, height: 76 }, { x: 0, y: 20, width: 669, height: 56 }));
  expect(view.getByTestId('persistent-body-probe').props.reportView).toBeNull();
  expect(view.queryByTestId('report-deck')).toBeNull();
  fireEvent.press(view.getByTestId('persistent-session-duo-reports'));
  const cover = view.getByTestId('persistent-session-reports-cover');
  expect(view.getByTestId('report-track').props.horizontal).toBeFalsy();
  measurePersistentReports(view);
  fireEvent.press(view.getByTestId('report-title'));
  expect(store.getState()).toMatchObject({ scene: 'reports', selectedCardId: 'card-531' });
  expect(view.getByTestId('persistent-card-overlay-mock').props.sheetTop).toBe(86);
  expect(view.getByTestId('persistent-card-overlay-mock').props.railBand).toBe(true);
  expect(view.queryByTestId('persistent-session-top-band-rail')).toBeNull();
  fireEvent.press(view.getByTestId('close-card-overlay'));
  expect(store.getState()).toMatchObject({ scene: 'reports', selectedCardId: null });
  expect(view.getByTestId('persistent-session-reports-cover')).toBeTruthy();
  expect(view.queryByTestId('persistent-session-top-band-rail')).toBeNull();
  expect(view.getByTestId('persistent-session-duo-band')).toBeTruthy();
  expect(cover).toBeTruthy();
  fireEvent.press(view.getByTestId('persistent-session-duo-reports'));
  expect(view.queryByTestId('persistent-session-reports-cover')).toBeNull();
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
});

test('듀오 안쪽 세로 카드 장면은 목록을 화면 끝까지 잇고 캡슐 자리만 안쪽 여백으로 비운다', () => {
  mockDevice = 'tabletPortrait';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 669, height: 951, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 0, 669, 951);
    else if (this.props.testID === 'persistent-session-conversation') callback(0, 86, 669, 865);
  });
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 82, bottom: 24, left: 0, right: 0 }}>
    <DuoSideBandContext.Provider value={false}><DuoTopBandContext.Provider value>
      <NavigationContainer><ScreenHarness /></NavigationContainer>
    </DuoTopBandContext.Provider></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => {
    store.getState().open({ session_id: 'pas-top-band-cards', persistent: true } as any);
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  fireEvent.press(view.getByTestId('persistent-session-duo-tasks'));

  expect(store.getState().scene).toBe('cards');
  const panel = StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style);
  expect(panel).toMatchObject({ top: 86, maxHeight: 865 });
  // 캡슐은 더보기 메뉴 + 카드 목록 + 보고 세 항목(높이 168)이고 화면 아래 32에 떠 있다.
  expect(view.getByTestId('persistent-task-list-mock').props.contentInset).toEqual({ top: 56, bottom: 208 });
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
});

test('듀오 안쪽 세로 주간 사용량 열도 카드 목록을 캡슐 뒤까지 잇는다', () => {
  mockDevice = 'tabletPortrait';
  const originalIsPad = Object.getOwnPropertyDescriptor(Platform, 'isPad');
  Object.defineProperty(Platform, 'isPad', { configurable: true, value: false });
  const payload = Buffer.from(JSON.stringify({ email: 'screen@example.com', exp: 2_000_000_000 })).toString('base64url');
  useAuthStore.setState({ jwt: `header.${payload}.signature` });
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  useSettingsStore.getState().setPersistentSessionShowWeeklyUsage('https://screen.test', 'screen@example.com', true);
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 669, height: 951, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 0, 669, 951);
    else if (this.props.testID === 'persistent-session-conversation') callback(0, 86, 669, 865);
  });
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 82, bottom: 24, left: 0, right: 0 }}>
    <DuoSideBandContext.Provider value={false}><DuoTopBandContext.Provider value>
      <NavigationContainer><ScreenHarness /></NavigationContainer>
    </DuoTopBandContext.Provider></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => {
    store.getState().open({ session_id: 'pas-top-band-usage', persistent: true, node_id: 'node-1' } as any);
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  fireEvent.press(view.getByTestId('persistent-session-duo-tasks'));

  expect(store.getState().scene).toBe('cards');
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-usage-column').props.style)).toMatchObject({
    top: 142,
    bottom: 0,
  });
  // 사용량이 붙으면 캡슐은 더보기 + 사용량 + 카드 목록 + 보고 네 항목(높이 220)이 된다.
  expect(view.getByTestId('persistent-task-list-mock').props.contentInset).toEqual({ top: 0, bottom: 260 });
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
  useAuthStore.setState({ jwt: null });
  useSettingsStore.setState({ serverUrl: '', persistentSessionDevicePrefs: {} } as never);
  if (originalIsPad) Object.defineProperty(Platform, 'isPad', originalIsPad);
  else Reflect.deleteProperty(Platform, 'isPad');
});

test('듀오 안쪽 세로는 보고가 없으면 보고 레일 버튼을 비활성화한다', () => {
  mockDevice = 'tabletPortrait';
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 82, bottom: 24, left: 0, right: 0 }}>
    <DuoSideBandContext.Provider value={false}><DuoTopBandContext.Provider value>
      <NavigationContainer><ScreenHarness /></NavigationContainer>
    </DuoTopBandContext.Provider></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => store.getState().open({ session_id: 'pas-top-band-empty', persistent: true } as any));
  expect(view.getByTestId('persistent-session-duo-reports').props.accessibilityState.disabled).toBe(true);
  view.unmount();
});


test('듀오 폰은 보고를 별도 판에 표시하고 보고가 없어지면 대화로 돌아온다', () => {
  mockDevice = 'phone';
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 382, 630);
    else if (this.props.testID === 'persistent-session-conversation') callback(20, 24, 342, 630);
  });
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 24, left: 0, right: 84 }}>
    <DuoSideBandContext.Provider value><PhoneRailModeContext.Provider value><NavigationContainer><ScreenHarness /></NavigationContainer></PhoneRailModeContext.Provider></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => {
    store.getState().open({ session_id: 'pas-report-phone', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-report-phone', reportReviewEntries.slice(0, 2));
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  const body = view.getByTestId('persistent-body-probe');
  expect(view.getByTestId('persistent-session-safe-area').props.edges).toEqual({
    top: 'additive', bottom: 'off', left: 'additive', right: 'off',
  });
  expect(body.props.minimumBottomPadding).toBe(0);
  act(() => body.props.onComposerLayout({ x: 0, y: 500, width: 342, height: 76 }, { x: 0, y: 20, width: 342, height: 56 }));
  expect(body.props.reportView).toBeNull();
  expect(body.props.getReportSendContext('일반 입력', null)).toEqual({});
  expect(body.props.getReportSendContext('선택', { key: 'app', option: '선택', text: '선택' }).contextItems[0].key).toBe('persistent_report_reply');
  expect(store.getState()).toMatchObject({ reportCount: 2, hasReports: true });
  act(() => store.getState().open({ session_id: 'pas-report-phone', persistent: true } as any));
  expect(store.getState()).toMatchObject({ reportCount: 2, hasReports: true });
  act(() => store.getState().toggleReports());
  expect(view.getByTestId('persistent-session-reports-panel')).toBeTruthy();
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-reports-panel').props.style)).toMatchObject({ top: 56, paddingBottom: 0 });
  expect(StyleSheet.flatten(view.getByTestId('report-deck').props.style).maxHeight).toBe(574);
  expect(StyleSheet.flatten(view.getByTestId('report-deck').props.style).marginBottom).toBe(0);
  expect(view.getAllByTestId(/^report-sheet-/)).toHaveLength(2);
  expect(view.getByTestId('report-track').props.horizontal).toBeFalsy();
  expect(view.getByTestId('report-track').props.pagingEnabled).toBeFalsy();
  expect(view.queryByTestId('report-page')).toBeNull();
  expect(view.queryByTestId('report-nav')).toBeNull();
  expect(view.getByTestId('persistent-session-conversation', { includeHiddenElements: true }).props.pointerEvents).toBe('none');
  expect(body.props.getReportSendContext('일반 입력', null).contextItems[0].key).toBe('persistent_report_visible');
  act(() => useSessionStore.getState().applyPersistentReport('pas-report-phone', []));
  expect(store.getState()).toMatchObject({ scene: 'conversation', reportCount: 0, hasReports: false });
  expect(view.queryByTestId('persistent-session-reports-panel')).toBeNull();
  view.unmount(); measure.mockRestore();
});


test('마지막 보고를 완료하면 실행 취소가 끝날 때까지 보고 장면을 유지한다', async () => {
  mockDevice = 'tabletLandscape';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 867, 621);
    else if (this.props.testID === 'persistent-session-conversation') callback(200, 24, 480, 621);
  });
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 24, left: 0, right: 84 }}>
    <DuoSideBandContext.Provider value><NavigationContainer><ScreenHarness /></NavigationContainer></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  const entry = { key: 'card_531', kind: 'see' as const, title: '검수 결과', card_id: 'card-531', card_status: 'review',
    card_numbers: [531], context: '확인해 주세요.', action: '', options: [], state: 'open' as const, answer: '', updated_at: 'now' };
  act(() => {
    store.getState().open({ session_id: 'pas-completion-duo', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-completion-duo', [entry]);
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout(
    { x: 0, y: 500, width: 480, height: 76 }, { x: 0, y: 20, width: 480, height: 56 }));
  fireEvent.press(view.getByTestId('persistent-session-duo-reports'));
  measurePersistentReports(view);
  jest.useFakeTimers();
  await act(async () => { fireEvent.press(view.getByText('완료')); });
  expect(store.getState()).toMatchObject({ scene: 'reports', reportCount: 0, hasReports: true });
  expect(view.getByTestId('report-undo')).toBeTruthy();
  expect(view.queryByTestId('persistent-session-duo-reports-badge')).toBeNull();
  act(() => { jest.advanceTimersByTime(5000); });
  expect(store.getState()).toMatchObject({ scene: 'conversation', reportCount: 0, hasReports: false });
  expect(view.getByTestId('persistent-session-duo-reports').props.accessibilityState.disabled).toBe(true);
  jest.useRealTimers();
  view.unmount(); measure.mockRestore();
});

// 카드 #1871: 폰의 보고 창은 내비게이터 화면이다. 여는 길(onOpenPhoneReportWindow)이 없으면 겹침 상태를 켜지 않아야 뒤로 가기가 삼켜지지 않는다.
test.each([true, false])('폰의 「보고 창 열기」는 겹침 상태를 켜지 않고, 여는 길이 있으면 그 안건으로 연다 (여는 길 있음: %s)', async hasOpener => {
  const cardReport = { key: 'card_531', kind: 'see' as const, title: '검수 결과', card_numbers: [531], card_id: 'card-531',
    card_status: 'review', context: '결과를 확인해 주세요.', action: '', options: [], state: 'open' as const, answer: '', updated_at: '2026-10-21T00:00:00Z' };
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 47, 390, 715);
    else if (this.props.testID === 'persistent-session-conversation') callback(20, 95, 350, 667);
  });
  const handlers: Array<() => boolean> = [];
  const addEventListener = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    handlers.push(handler as () => boolean);
    return { remove: jest.fn() } as any;
  });
  mockDevice = 'phone';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const onOpenPhoneReportWindow = jest.fn();
  const view = render(<PersistentSessionProvider><Capture />
    <PersistentSessionScreen onHome={jest.fn()} onOpenPhoneReportWindow={hasOpener ? onOpenPhoneReportWindow : undefined} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-card-phone', display_name: '관제', persistent: true } as any);
    useSessionStore.getState().applyPersistentReport('pas-card-phone', [cardReport]);
  });
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout({ x: 0, y: 560, width: 350, height: 76 }, { x: 0, y: 20, width: 350, height: 56 }));
  measurePersistentReports(view);
  await waitFor(() => expect(view.getByTestId('report-window-open')).toBeTruthy());
  fireEvent.press(view.getByTestId('report-window-open'), { stopPropagation: jest.fn() });
  if (hasOpener) expect(onOpenPhoneReportWindow).toHaveBeenCalledWith('card-531');
  let handled = true;
  act(() => { handled = handlers[handlers.length - 1](); });
  expect(handled).toBe(false);
  view.unmount();
  addEventListener.mockRestore();
  measure.mockRestore();
});
