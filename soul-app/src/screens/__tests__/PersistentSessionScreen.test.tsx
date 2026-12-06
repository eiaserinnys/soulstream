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
        <TextInput key={props.sessionId} testID="persistent-draft" value={draft} onChangeText={setDraft} />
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
jest.mock('../../components/persistent/SwayCharacter', () => {
  const { View } = require('react-native');
  return { SwayCharacter: (props: any) => props.source ? <View testID="character-image" source={props.source} /> : null };
});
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

import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { PersistentSessionProvider, usePersistentSessionHost, useCardDeskVisibility } from '../../navigation/PersistentSessionContext';
import { PersistentSessionScreen } from '../PersistentSessionScreen';
import type { PersistentSessionScene } from '../../store/persistentSessionScene';
import type { StoreApi } from 'zustand';
import { BackHandler, Platform, StyleSheet, View } from 'react-native';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useUsageSummary } from '../../hooks/useUsageSummary';
import { useTokens } from '../../theme';
import type { CardDetail } from '../../api/cardTypes';
import { cardFixture } from '../../test-support/cards';
import { DuoSideBandContext, DuoTopBandContext, PhoneRailModeContext } from '../../navigation/tabContract';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { NavigationContainer } from '@react-navigation/native';
import { usePhoneRailActions } from '../../navigation/phoneRailActions';
import { usePlannerStore } from '../../store/plannerStore';
import { usePasContextMenu } from '../../components/persistent/usePasContextMenu';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { cardUnreadKey } from '../../hooks/useCardUnread';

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

test.each([
  ['agent-one', true],
  ['agent-other', false],
  [null, false],
])('장면 에이전트 %s의 캐릭터 목록 일치 여부로 이미지를 표시한다', async (agentId, expected) => {
  mockDevice = 'tabletLandscape';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 1180, height: 820, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 1180, 796);
    else if (this.props.testID === 'persistent-session-conversation') callback(350, 100, 480, 720);
  });
  const fetchCharacters = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => ({
    characters: [{ agent_id: 'agent-one', base_url: '/api/agent-characters/agent-one', motion: false }],
  }) } as Response);
  useSettingsStore.setState({ serverUrl: 'https://characters.example' });
  useAuthStore.setState({ jwt: 'fixture-token' });
  const view = render(<ScreenHarness />);
  act(() => {
    store.getState().open({ session_id: 'pas-character', agent_id: agentId, persistent: true } as any);
    const request = useChatStore.getState().beginPersistentDisplaySettingsLoad('pas-character');
    useChatStore.getState().finishPersistentDisplaySettingsLoad('pas-character', request, { show_character: true, animate_character: false,
      show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed' });
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout(
    { x: 0, y: 644, width: 480, height: 76 }, { x: 0, y: 20, width: 480, height: 56 }));
  await waitFor(() => expect(fetchCharacters).toHaveBeenCalledWith('https://characters.example/api/agent-characters',
    expect.objectContaining({ headers: { Authorization: 'Bearer fixture-token' } })));
  if (expected) {
    await waitFor(() => expect(view.getByTestId('character-image').props.source).toEqual({
      uri: 'https://characters.example/api/agent-characters/agent-one/still.png',
      headers: { Authorization: 'Bearer fixture-token' },
    }));
  } else {
    await act(async () => { await Promise.resolve(); });
    expect(view.queryByTestId('character-image')).toBeNull();
  }
  view.unmount(); fetchCharacters.mockRestore(); measure.mockRestore(); dimensions.mockRestore();
  useAuthStore.setState({ jwt: null }); mockDevice = 'phone';
});

test('아이패드 알림은 첫 미확인 카드를 읽음 처리 없이 작업대로 열고 보고 맥락을 보내지 않는다', async () => {
  mockDevice = 'tabletLandscape';
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width: 1180, height: 820, scale: 1, fontScale: 1 });
  const measure = jest.spyOn((View as any).prototype, 'measureInWindow').mockImplementation(function(this: any, callback: any) {
    if (this.props.testID === 'persistent-session-screen') callback(0, 24, 1180, 796);
    else if (this.props.testID === 'persistent-session-conversation') callback(350, 100, 480, 720);
  });
  const email = 'notice@example.com';
  const jwt = `e30.${Buffer.from(JSON.stringify({ email })).toString('base64')}.x`;
  useSettingsStore.setState({ serverUrl: 'https://notice.test' });
  useAuthStore.setState({ jwt });
  await AsyncStorage.setItem(cardUnreadKey('https://notice.test', email), JSON.stringify({ baseline: '2020-01-01T00:00:00Z', seen: {} }));
  const cards = [cardFixture({ id: 'review', status: 'review', title: '검수', statusChangedAt: '2026-01-02T00:00:00Z' }),
    cardFixture({ id: 'running', status: 'running', title: '진행', statusChangedAt: '2026-01-01T00:00:00Z' })];
  mockApi.listCards.mockResolvedValue({ cards });
  let unreadIds: ReadonlySet<string> = new Set();
  function CaptureUnread() { unreadIds = usePersistentSessionHost().cardDesk.unreadIds; return null; }
  const view = render(<PersistentSessionProvider><Capture /><CaptureUnread /><PersistentSessionScreen onHome={jest.fn()} /></PersistentSessionProvider>);
  act(() => {
    store.getState().open({ session_id: 'pas-notice', persistent: true } as any);
    const request = useChatStore.getState().beginPersistentDisplaySettingsLoad('pas-notice');
    useChatStore.getState().finishPersistentDisplaySettingsLoad('pas-notice', request, { show_character: true, animate_character: false,
      show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed' });
    view.getByTestId('persistent-session-screen').props.onLayout();
  });
  act(() => view.getByTestId('persistent-body-probe').props.onComposerLayout({ x: 0, y: 644, width: 480, height: 76 }, { x: 0, y: 20, width: 480, height: 56 }));
  await waitFor(() => expect(view.getByTestId('persistent-card-notice')).toBeTruthy());
  await waitFor(() => expect(view.getByText('새 변경 2건')).toBeTruthy());
  expect(view.queryByTestId('report-deck')).toBeNull();
  expect(view.queryByTestId('persistent-session-duo-reports')).toBeNull();
  expect(view.getByTestId('persistent-body-probe').props.getReportSendContext).toBeUndefined();
  fireEvent.press(view.getByTestId('persistent-card-notice'));
  expect(view.getByTestId('persistent-card-overlay-mock').props.cardId).toBe('running');
  await waitFor(() => expect(unreadIds.has('running')).toBe(true));
  const saved = JSON.parse((await AsyncStorage.getItem(cardUnreadKey('https://notice.test', email)))!);
  expect(saved.seen.running).toBeUndefined();
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
  useAuthStore.setState({ jwt: null });
  mockApi.listCards.mockResolvedValue({ cards: [] });
});

test('보고 푸시 진입은 지정된 PAS의 대화를 연다', async () => {
  mockDevice = 'phone';
  useSettingsStore.setState({ serverUrl: 'https://screen.test' });
  const sessions = [{ session_id: 'pas-current', persistent: true }, { session_id: 'pas-target', persistent: true }];
  mockApi.listPersistentSessions.mockResolvedValue({ sessions, create_defaults: null });
  let openReport: ((sessionId: string, onOpen: () => void) => void) | null = null;
  const onOpen = jest.fn();
  const view = render(<PersistentSessionProvider onReportOpenReady={open => { openReport = open; }}>
    <Capture /><PersistentSessionScreen onHome={jest.fn()} />
  </PersistentSessionProvider>);
  act(() => store.getState().open(sessions[0] as any));
  await act(async () => { openReport!('pas-target', onOpen); });
  await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
  expect(store.getState()).toMatchObject({ session: { session_id: 'pas-target' }, scene: 'conversation' });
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
    { session_id: 'pas-one', display_name: '라온빈', agent_name: '라온빈', agent_id: 'agent-q', node_id: 'node-a', persistent: true },
    { session_id: 'pas-two', display_name: '새마음', agent_name: '새마음', agent_id: 'agent-s', node_id: 'node-a', persistent: true },
  ];
  mockApi.listPersistentSessions.mockResolvedValue({ sessions, create_defaults: { node_id: 'node-a', preferred_agent_id: 'agent-q' } });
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
  act(() => body.props.onComposerLayout(
    { x: 0, y: 644, width: 480, height: 76 },
    { x: 0, y: 20, width: 480, height: 56 },
  ));
  const before = StyleSheet.flatten(view.getByTestId('persistent-session-character-seat').props.style);
  const line = StyleSheet.flatten(view.getByTestId('persistent-session-baseline').props.style);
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
      { id: 'scoped', label: 'Mike', remainingPercent: 41, resetAt: 1_900_000_000 },
      { id: 'codex', label: 'Codex', remainingPercent: 28, resetAt: 1_900_000_000 },
    ],
    loading: false, loadState: 'ready', evaluatedAtMs: 1_800_000_000_000, retry: jest.fn(),
  });
  const view = render(<ScreenHarness />);
  act(() => store.getState().open({ session_id: 'pas-usage', node_id: 'node-a', agent_name: '새마음 (PAS)', display_name: '관제', persistent: true } as any));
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
  expect(view.getByText('새마음 (PAS)')).toBeTruthy();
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
  act(() => store.getState().open({ session_id: 'pas-usage', node_id: 'node-a', agent_name: '새마음 (PAS)', display_name: '관제', persistent: true } as any));
  expect(view.queryByTestId('persistent-session-weekly-usage-toggle')).toBeNull();
  expect(view.queryByTestId('persistent-session-weekly-usage-seat')).toBeNull();
  expect(view.queryByTestId('persistent-session-weekly-usage')).toBeNull();
  expect(jest.mocked(useUsageSummary).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false, nodeId: 'node-a', selectedNodeId: 'node-b' });
  expect(useSettingsStore.getState().getPersistentSessionDevicePreference('https://usage.example', 'usage@example.com').showWeeklyUsage).toBe(true);
  expect(useSettingsStore.getState().getPersistentSessionDevicePreference('https://usage.example', 'usage@example.com').weeklyUsageNodeSelection)
    .toEqual({ configuredNodeId: 'node-a', selectedNodeId: 'node-b' });
  expect(view.getByText('새마음 (PAS)')).toBeTruthy();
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
  act(() => store.getState().open({ session_id: 'pas-duo', node_id: 'node-a', agent_name: '새마음', persistent: true } as any));
  act(() => view.getByTestId('persistent-session-screen').props.onLayout());
  const header = view.getByTestId('persistent-session-header');
  expect(view.getByText('새마음')).toBeTruthy();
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
  act(() => store.getState().open({ session_id: 'pas-settings', node_id: 'node-a', agent_name: '새마음', persistent: true } as any));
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
  act(() => store.getState().open({ session_id: 'pas-minimal', display_name: '세션 제목', agent_name: '라온빈', persistent: true } as any));

  const header = view.getByTestId('persistent-session-header');
  expect(view.getByText('라온빈')).toBeTruthy();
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
  expect(view.queryByTestId('persistent-session-card-panel')).toBeNull();
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-card-panel', { includeHiddenElements: true }).props.style)).toEqual(list);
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
  expect(StyleSheet.flatten(view.getByTestId('persistent-session-header').props.style))
    .toMatchObject({ height: 86, paddingTop: 10, paddingRight: 132 });
  expect(view.getByTestId('persistent-session-safe-area').props.edges)
    .toEqual({ top: 'off', right: 'additive', bottom: 'off', left: 'additive' });
  fireEvent.press(view.getByTestId('persistent-session-duo-tasks'));

  expect(store.getState().scene).toBe('cards');
  const panel = StyleSheet.flatten(view.getByTestId('persistent-session-card-panel').props.style);
  expect(panel).toMatchObject({ top: 86, maxHeight: 865 });
  expect(view.getByTestId('persistent-task-list-mock').props.contentInset).toEqual({ top: 56, bottom: 156 });
  fireEvent.press(view.getByTestId('choose-card'));
  expect(view.getByTestId('persistent-card-overlay-mock').props).toMatchObject({ sheetTop: 86, railBand: true });
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
});

test('듀오 폰 대화는 레일과 바닥 안전 여백을 중복하지 않는다', () => {
  mockDevice = 'phone';
  const view = render(<SafeAreaInsetsContext.Provider value={{ top: 24, bottom: 24, left: 0, right: 84 }}>
    <DuoSideBandContext.Provider value><PhoneRailModeContext.Provider value>
      <NavigationContainer><ScreenHarness /></NavigationContainer>
    </PhoneRailModeContext.Provider></DuoSideBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  act(() => store.getState().open({ session_id: 'pas-duo-phone', persistent: true } as any));
  expect(view.getByTestId('persistent-session-safe-area').props.edges)
    .toEqual({ top: 'additive', bottom: 'off', left: 'additive', right: 'off' });
  expect(view.getByTestId('persistent-body-probe').props.minimumBottomPadding).toBe(0);
  view.unmount();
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
  expect(view.getByTestId('persistent-task-list-mock').props.contentInset).toEqual({ top: 0, bottom: 208 });
  view.unmount(); measure.mockRestore(); dimensions.mockRestore();
  useAuthStore.setState({ jwt: null });
  useSettingsStore.setState({ serverUrl: '', persistentSessionDevicePrefs: {} } as never);
  if (originalIsPad) Object.defineProperty(Platform, 'isPad', originalIsPad);
  else Reflect.deleteProperty(Platform, 'isPad');
});
