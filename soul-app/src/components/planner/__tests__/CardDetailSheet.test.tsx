import { useAuthStore } from '../../../store/authStore';
import { useSettingsStore } from '../../../store/settingsStore';
import { useDraftStore } from '../../../store/draftStore';
let mockDevice = 'phone';
let mockPersistentHost: unknown = null;
jest.mock('../../../navigation/PersistentSessionContext', () => ({
  ...jest.requireActual('../../../navigation/PersistentSessionContext'),
  useOptionalPersistentSessionHost: () => mockPersistentHost,
}));
let mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDimensions }));
jest.mock('../../../theme', () => ({ ...jest.requireActual('../../../theme'), useDeviceType: () => mockDevice }));
jest.mock('expo-image-picker', () => ({ requestMediaLibraryPermissionsAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
import React from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { act, fireEvent, render, renderHook, userEvent, waitFor, within } from '@testing-library/react-native';
import { ActionSheetIOS, Alert, FlatList, ScrollView, StyleSheet } from 'react-native';
import type { CardCheckItem, CardDetail, CardDto } from '../../../api/cardTypes';
import { CARD_COMPLETION_UNDO_MS } from '../../../../../packages/wire-schema/src/persistent_report';
import { useCardStore } from '../../../store/cardStore';
import { useSessionStore } from '../../../store/sessionStore';
import { useNodeConnectivityStore } from '../../../store/nodeConnectivityStore';
import { FolderSessionHistory } from '../FolderSessionHistory';
import { useTokens } from '../../../theme';
import { ChatPaneMinimumBottomPaddingContext } from '../../split/ChatPane';
import { resolveChatComposerBottomGap, resolveChatPaneMinimumBottomPadding } from '../../split/tabletShellInsets';

jest.mock('../../events/CopyableAssistantMarkdown', () => ({ CopyableAssistantMarkdown: () => null }));
jest.mock('../PlannerMarkdownText', () => ({ PlannerMarkdownText: ({ markdown }: { markdown: string }) => require('react').createElement(require('react-native').Text, null, markdown) }));
jest.mock('react-native-webview', () => ({ WebView: (props: unknown) => require('react').createElement(require('react-native').View, props) }));
jest.mock('../../../hooks/usePlannerReads', () => ({ usePlannerFolderSessions: jest.fn(() => ({ data: null, loading: false, error: null })) }));
jest.mock('../../useSessionCardAnimation', () => ({ useSessionCardAnimation: () => {
  const { Animated } = require('react-native');
  return { pulse: new Animated.Value(0), shimmer: new Animated.Value(0), reducedMotion: true, appActive: true, animationEnabled: false };
} }));
jest.mock('../CardAssignmentSheet', () => ({ CardAssignmentSheet: () => null }));
import { CardCreateSheet } from '../CardCreateSheet';
import { CardDeskAdvance } from '../../cardDesk/CardDeskAdvance';
import { CardDetailContent } from '../CardDetailSheet';
import { PersistentSessionCardOverlay } from '../../persistent/PersistentSessionCardOverlay';
import { cardFixture } from '../../../test-support/cards';
import { DuoSideBandContext } from '../../../navigation/tabContract';
import { AppKeyboardAvoidingView } from '../../AppKeyboardAvoidingView';
import { usePhoneRailActions } from '../../../navigation/phoneRailActions';
import { useUIStore } from '../../../store/uiStore';
import { LayoutContinuityProvider, useLayoutContinuity } from '../../../navigation/LayoutContinuityContext';
import { setCardQuestionTarget } from '../CardQuestionBlock';
import { NavigationContext, NavigationRouteContext } from '@react-navigation/native';
// Updates left by the last step (VirtualizedList cell batches, debounce timers, mocked native
// promises) must settle inside act before RNTL's cleanup yields to the event loop.
const settleTimers = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
const openComposer = (screen: ReturnType<typeof render>, question = false) => fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText(question ? '다르게 답하기' : '지시 적기'));

// Count the real component boundaries without memoizing the test wrappers.
const mockRenders = { detail: 0, timeline: 0, sessions: 0, images: 0, rows: [] as string[] };
jest.mock('../../../hooks/useCardDetail', () => {
  const actual = jest.requireActual('../../../hooks/useCardDetail');
  return { useCardDetail: (...args: unknown[]) => { mockRenders.detail++; return actual.useCardDetail(...args); } };
});
jest.mock('../CardTimeline', () => {
  const actual = jest.requireActual('../CardTimeline');
  return { ...actual, CardTimeline: (props: unknown) => { mockRenders.timeline++; return require('react').createElement(actual.CardTimeline, props); } };
});
jest.mock('../FolderSessionHistory', () => {
  const actual = jest.requireActual('../FolderSessionHistory');
  return { FolderSessionHistory: (props: unknown) => { mockRenders.sessions++; return require('react').createElement(actual.FolderSessionHistory, props); } };
});
jest.mock('../../AttachmentImage', () => {
  const actual = jest.requireActual('../../AttachmentImage');
  return { ...actual, AttachmentImage: (props: unknown) => { mockRenders.images++; return require('react').createElement(actual.AttachmentImage, props); } };
});
jest.mock('../../events/UserMessage', () => {
  const actual = jest.requireActual('../../events/UserMessage');
  return { ...actual, UserMessage: (props: any) => { mockRenders.rows.push(props.event.id); return require('react').createElement(actual.UserMessage, props); } };
});
jest.mock('../../events/AssistantMessage', () => {
  const actual = jest.requireActual('../../events/AssistantMessage');
  return { ...actual, AssistantMessage: (props: any) => { mockRenders.rows.push(props.event.id); return require('react').createElement(actual.AssistantMessage, props); } };
});
const mockControlLocks = { input: [] as boolean[], header: [] as boolean[] };
jest.mock('../../chat/ChatComposer', () => {
  const actual = jest.requireActual('../../chat/ChatComposer');
  return { ChatComposer: (props: any) => {
    mockControlLocks.input.push(!!props.disabled);
    return require('react').createElement(actual.ChatComposer, props);
  } };
});
jest.mock('../../CompactTouchTarget', () => {
  const actual = jest.requireActual('../../CompactTouchTarget');
  return { CompactTouchTarget: (props: any) => {
    if (props.accessibilityLabel === '상태 변경') mockControlLocks.header.push(!!props.disabled);
    return require('react').createElement(actual.CompactTouchTarget, props);
  } };
});
function resetRenders() { mockRenders.detail = mockRenders.timeline = mockRenders.sessions = mockRenders.images = 0; mockRenders.rows = []; }

const card: CardDto = { id: 'card-1', folderId: 'folder-1', title: '요청 제목', request: '원문', brief: '# 경과',
  status: 'blocked', blockedKind: 'question', blockedDetail: '선택 필요', assigneeKind: 'agent', assigneeAgentId: 'agent-q',
  assigneeSessionId: null, assigneeUserId: null, nodeId: 'node-1', modelPreset: 'sol',
  positionKey: 'a', queuePositionKey: null, archived: false, version: 4, createdAt: '', updatedAt: '' };
const detail: CardDetail = { card, reports: [
  { id: 'latest', cardId: card.id, title: '최신 보고', body: '<p>최신</p>', format: 'html', createdAt: '2026-09-30' },
  { id: 'older', cardId: card.id, title: '이전 보고', body: '이전 본문', format: 'markdown', createdAt: '2026-09-29' },
], questions: [{ id: 'question-1', cardId: card.id, sessionId: 's1', text: '어떤 색?', options: ['파랑', '빨강'], answer: null, askedAt: '' }],
  sessions: [{ agentSessionId: 's1', displayName: '실행 세션', status: 'idle', createdAt: '', updatedAt: '' }] };

test('아이패드 작업대에서 되돌리기와 지시는 머물고 완료 성공은 다음 카드로 이동한다', async () => {
  mockDevice = 'tabletLandscape';
  mockDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
  const first = cardFixture({ id: 'review-1', title: '첫 검수', status: 'review', statusChangedAt: '2026-12-03T11:00:00Z' });
  const second = cardFixture({ id: 'review-2', title: '다음 검수', status: 'review', statusChangedAt: '2026-12-03T10:00:00Z' });
  const details = (id: string) => ({ card: id === first.id ? first : second, questions: [], reports: [], sessions: [] });
  const api = { getCard: jest.fn(async (id: string) => details(id)),
    setCardStatus: jest.fn(async () => ({ card: { ...first, status: 'done' as const } })) };
  const markSeen = jest.fn();
  const desk = { cards: [first, second], unreadIds: new Set([first.id, second.id]), markSeen, markAllSeen: jest.fn(), ready: true, loading: false, error: null, refresh: jest.fn() };
  function Workspace() {
    const [selected, setSelected] = React.useState<string | null>(first.id);
    return <PersistentSessionCardOverlay api={api as any} cardId={selected} sessionId="pas" cardDesk={desk as any}
      onSelectCard={setSelected} onClose={() => setSelected(null)} bottomSafeAreaInset={0} />;
  }
  const screen = render(<Workspace />);
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('완료')).toBeTruthy());
  jest.useFakeTimers();
  fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('완료'));
  fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('되돌리기'));
  await act(async () => { jest.advanceTimersByTime(CARD_COMPLETION_UNDO_MS); });
  expect(api.setCardStatus).not.toHaveBeenCalled();
  expect(within(screen.getByTestId('card-detail-header')).getByText(/첫 검수/)).toBeTruthy();
  fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('지시 적기'));
  expect(screen.getByTestId('card-comment-composer')).toBeTruthy();
  expect(within(screen.getByTestId('card-detail-header')).getByText(/첫 검수/)).toBeTruthy();
  fireEvent.press(within(screen.getByTestId('card-composer-fold')).getByText('해제'));
  fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('완료'));
  await act(async () => { jest.advanceTimersByTime(CARD_COMPLETION_UNDO_MS); });
  expect(api.setCardStatus).toHaveBeenCalledTimes(1);
  expect(markSeen).toHaveBeenCalledWith(first.id);
  expect(markSeen).toHaveBeenCalledWith(second.id);
  await waitFor(() => expect(within(screen.getByTestId('card-detail-header')).getByText(/다음 검수/)).toBeTruthy());
  jest.useRealTimers();
});
function checkItem(id: number, display: CardCheckItem['display']): CardCheckItem {
  return {
    id, title: `항목 ${id}`, state: display === 'confirmed' || display === 'reported' ? 'done' : 'todo',
    result: null, evidence: [], caveat: null, rev: 1,
    confirmed: display === 'confirmed' ? { at: '2026-10-05T01:00:00Z', rev: 1 } : null,
    fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null, display,
  };
}

beforeEach(async () => {
  mockDevice = 'phone';
  mockPersistentHost = null;
  mockDimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
  await useAuthStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
  await useDraftStore.persist.rehydrate();
  useAuthStore.setState({ jwt: `header.${Buffer.from(JSON.stringify({ email: 'card@example.com' })).toString('base64url')}.signature` });
  useSettingsStore.setState({ serverUrl: 'https://card.example' });
  useDraftStore.setState({ drafts: {} });
  useCardStore.setState({ rows: {}, details: {} });
  useUIStore.setState({ pendingCardQuestionFocus: null });
  useSessionStore.setState({ sessions: { s1: detail.sessions[0] } });
  useNodeConnectivityStore.getState().reset();
  setCardQuestionTarget(card.id, null);
  mockControlLocks.input = []; mockControlLocks.header = [];
});
afterEach(() => jest.restoreAllMocks());

test('항목이 있는 카드도 작업 이력부터 연다', async () => {
  const withItems = { ...detail, card: { ...card, items: [checkItem(1, 'todo')] } };
  const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(withItems) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('settings-segment-card-detail-comments').props.accessibilityState.selected).toBe(true));
});

test('작업 이력 끝에서 보고나 항목을 펼치면 끝으로 끌려가지 않는다', async () => {
  const scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {});
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  const withItems = { ...detail, questions: [], card: { ...card, items: [checkItem(1, 'confirmed')] } };
  const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(withItems) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-fold-report-older')).toBeTruthy());
  const scroll = screen.getByTestId('card-detail-scroll');
  const atEnd = (content: number) => act(() => scroll.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: content - 600 }, contentSize: { width: 390, height: content }, layoutMeasurement: { width: 390, height: 600 } } }));
  const grow = async (content: number) => {
    await settleTimers();
    scrollToEnd.mockClear();
    scrollTo.mockClear();
    act(() => scroll.props.onContentSizeChange(390, content));
    await settleTimers();
  };
  const layout = (height: number) => act(() => scroll.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } }));
  act(() => scroll.props.onContentSizeChange(390, 1200));
  layout(600);
  atEnd(1200);
  layout(650);
  fireEvent.press(screen.getByTestId('card-fold-report-older'));
  atEnd(1000);
  await grow(2400);
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(scrollTo).not.toHaveBeenCalled();
  atEnd(2400);
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-items'));
  fireEvent.press(screen.getByTestId('card-check-item-1-expand'));
  await grow(2800);
  expect(scrollToEnd).not.toHaveBeenCalled();
  screen.unmount();
});

test('작업 이력 끝에서 경과 묶음이나 경과 더 보기를 눌러도 끝으로 끌려가지 않는다', async () => {
  const scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {});
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  const milestone = (id: string, at: string) => ({ id, at, text: id, ask: null, turn: 'agent' as const });
  const a = milestone('이전 이정표', '2026-10-01T01:00:00Z'), b = milestone('최근 이정표', '2026-10-01T02:00:00Z');
  const entry = (id: number, at: string) => ({ sessionId: 's1', eventId: id, startedAt: at, at, text: `경과 ${id}`, truncated: false });
  const withProgress = { ...detail, nowHistory: [a, b], progress: { cardId: card.id, sessionIds: ['s1'],
    bundles: [{ milestone: a, entries: [1, 2, 3, 4, 5, 6].map(id => entry(id, a.at)) }, { milestone: b, entries: [entry(7, b.at)] }] } };
  const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(withProgress) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('이전 작업 6건')).toBeTruthy());
  const scroll = screen.getByTestId('card-detail-scroll');
  const atEnd = (content: number) => act(() => scroll.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: content - 600 }, contentSize: { width: 390, height: content }, layoutMeasurement: { width: 390, height: 600 } } }));
  const grow = async (content: number) => {
    await settleTimers();
    scrollToEnd.mockClear();
    scrollTo.mockClear();
    act(() => scroll.props.onContentSizeChange(390, content));
    await settleTimers();
  };
  act(() => scroll.props.onContentSizeChange(390, 1200));
  act(() => scroll.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } }));
  atEnd(1200);
  fireEvent.press(screen.getByLabelText('이전 작업 6건'));
  await grow(1600);
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(scrollTo).not.toHaveBeenCalled();
  atEnd(1600);
  const firstProgress = within(screen.getByTestId('card-progress-entry-1'));
  fireEvent(firstProgress.getByTestId('card-text-measure', { includeHiddenElements: true }), 'textLayout', { nativeEvent: { lines: [{}, {}, {}, {}] } });
  fireEvent.press(firstProgress.getByRole('button', { name: '더 보기' }));
  await grow(1700);
  expect(scrollToEnd).not.toHaveBeenCalled();
  screen.unmount();
});

test('작업 이력에서 항목 결과와 그림을 보고 확인한다', async () => {
  const reported = { ...checkItem(8, 'reported'), result: '작업 결과', evidence: [{ type: 'image' as const, url: 'https://example.test/photo.png', label: '검수 화면' }] };
  const current = { ...card, items: [reported] };
  const currentDetail = { ...detail, card: current };
  useCardStore.getState().putDetail(currentDetail);
  const confirmed = { ...reported, display: 'confirmed' as const, confirmed: checkItem(8, 'confirmed').confirmed };
  const saved = { ...current, version: current.version + 1, items: [confirmed] };
  const api = {
    getCard: jest.fn().mockResolvedValue(currentDetail),
    confirmCardItem: jest.fn(async () => {
      api.getCard.mockResolvedValue({ ...currentDetail, card: saved });
      return { card: saved, folderId: card.folderId };
    }),
  };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  expect(screen.getByTestId('card-evidence-strip')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('펼치기'));
  expect(screen.getByLabelText('검수 화면')).toBeTruthy();
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-items'));
  expect(screen.getByText('작업 결과')).toBeTruthy();
  expect(screen.getByTestId('card-check-item-8-evidence-images')).toBeTruthy();
  expect(screen.queryByTestId('card-item-checkbox-8-checkmark')).toBeNull();
  await act(async () => fireEvent.press(screen.getByLabelText('8 항목 8 확인')));
  expect(api.confirmCardItem).toHaveBeenCalledWith(card.id, 8, true);
  expect(screen.getByTestId('card-item-checkbox-8-checkmark')).toBeTruthy();
});

test('같은 방문의 배치 변경에는 탭을 유지하고 닫고 다시 열면 작업 이력이다', async () => {
  const withItems = { ...detail, card: { ...card, items: [checkItem(1, 'todo')] } };
  useCardStore.getState().putDetail(withItems);
  const pane = () => <CardDetailContent api={null} cardId={card.id} onClose={jest.fn()} />;
  const screen = render(<LayoutContinuityProvider>{pane()}</LayoutContinuityProvider>);
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-items'));
  screen.rerender(<LayoutContinuityProvider>{null}</LayoutContinuityProvider>);
  screen.rerender(<LayoutContinuityProvider>{pane()}</LayoutContinuityProvider>);
  expect(screen.getByTestId('settings-segment-card-detail-items').props.accessibilityState.selected).toBe(true);
  fireEvent.press(screen.getByLabelText('뒤로'));
  screen.rerender(<LayoutContinuityProvider>{null}</LayoutContinuityProvider>);
  screen.rerender(<LayoutContinuityProvider>{pane()}</LayoutContinuityProvider>);
  expect(screen.getByTestId('settings-segment-card-detail-comments').props.accessibilityState.selected).toBe(true);
});

test('마지막 두 작업은 바로 보이고 각각의 행을 유지한다', async () => {
  const milestone = { id: 'm', at: '2026-10-01T01:00:00Z', text: '이정표', ask: null, turn: 'agent' as const };
  const entry = { sessionId: 's1', eventId: 1, startedAt: milestone.at, at: milestone.at, text: '경과', truncated: false };
  useCardStore.getState().putDetail({ ...detail, nowHistory: [milestone], progress: { cardId: card.id, sessionIds: ['s1'], bundles: [{ milestone, entries: [entry] }] } });
  const screen = render(<CardDetailContent api={null} cardId={card.id} onClose={jest.fn()} />);
  expect(screen.queryByRole('button', { name: /이전 작업|중간 작업/ })).toBeNull();
  expect(screen.getByText(/이정표$/)).toBeTruthy();
  expect(screen.getByText('경과')).toBeTruthy();
  expect(screen.getByTestId('card-progress-row-1')).toBeTruthy();
});

test('가로 카드 상세는 데이터를 받기 전 탭 개수를 숨기고 받은 빈 개수는 표시한다', async () => {
  mockDevice = 'tablet';
  mockDimensions = { width: 1180, height: 820, scale: 1, fontScale: 1 };
  let resolve!: (value: CardDetail) => void;
  const api = { getCard: jest.fn(() => new Promise<CardDetail>(done => { resolve = done; })) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  expect(screen.queryByTestId('settings-segment-card-detail-sessions-count')).toBeNull();
  expect(screen.queryByTestId('settings-segment-card-detail-notes-count')).toBeNull();
  await act(async () => resolve({ ...detail, sessions: [], notes: [] }));
  await waitFor(() => expect(screen.getByTestId('settings-segment-card-detail-sessions-count').props.children).toBe(0));
  expect(screen.getByTestId('settings-segment-card-detail-notes-count').props.children).toBe(0);
});

test.each([false, true])('질문 알림은 항목이 있는 카드의 커멘트를 연다 (저장된 항목 탭: %s)', async saved => {
  const withItems = { ...detail, card: { ...card, items: [checkItem(1, 'todo')] } };
  const api = { getCard: jest.fn().mockResolvedValue(withItems) };
  const scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {});
  function Seed() {
    const continuity = useLayoutContinuity();
    const initialized = React.useRef(false);
    if (saved && !initialized.current) {
      initialized.current = true;
      continuity.setViewState(JSON.stringify(['card-view', card.id, continuity.getCardVisitKey(card.id)]), { tab: 'items', visit: null });
      continuity.setScrollPosition(JSON.stringify(['card', card.id]), { offsetY: 200 });
    }
    return null;
  }
  useUIStore.getState().requestCardQuestionFocus(card.id);
  const screen = render(<LayoutContinuityProvider><Seed /><CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} /></LayoutContinuityProvider>);
  await waitFor(() => expect(screen.getByTestId(saved ? 'card-check-item-1' : 'card-timeline')).toBeTruthy());
  expect(useUIStore.getState().pendingCardQuestionFocus).toBe(card.id);
  if (saved) expect(screen.queryByTestId('card-timeline')).toBeNull();
  act(() => screen.getByTestId('card-detail-dock').props.onLayout({ nativeEvent: { layout: { height: 56 } } }));
  await waitFor(() => expect(screen.getByTestId('card-timeline')).toBeTruthy());
  expect(screen.getByTestId('settings-segment-card-detail-comments').props.accessibilityState.selected).toBe(true);
  expect(screen.getByText('어떤 색?')).toBeTruthy();
  expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy();
  expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('빨강')).toBeTruthy();
  expect(useUIStore.getState().pendingCardQuestionFocus).toBeNull();
  act(() => screen.getByTestId('card-detail-scroll').props.onContentSizeChange(390, 1200));
  expect(scrollToEnd).not.toHaveBeenCalled();
  screen.unmount();
});

test('숨겨진 카드 상세는 질문 요청을 소비하지 않는다', async () => {
  const withItems = { ...detail, card: { ...card, items: [checkItem(1, 'todo')] } };
  useUIStore.getState().requestCardQuestionFocus(card.id);
  const screen = render(<CardDetailContent visible={false} api={{ getCard: jest.fn().mockResolvedValue(withItems) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-timeline')).toBeTruthy());
  act(() => screen.getByTestId('card-detail-dock').props.onLayout({ nativeEvent: { layout: { height: 56 } } }));
  expect(useUIStore.getState().pendingCardQuestionFocus).toBe(card.id);
  expect(screen.getByTestId('settings-segment-card-detail-comments').props.accessibilityState.selected).toBe(true);
  screen.unmount();
});

test('질문 알림이 없는 항목 카드도 작업 이력을 기본으로 연다', async () => {
  const withItems = { ...detail, card: { ...card, items: [checkItem(1, 'todo')] } };
  const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(withItems) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-timeline')).toBeTruthy());
  expect(screen.getByTestId('settings-segment-card-detail-comments').props.accessibilityState.selected).toBe(true);
  screen.unmount();
});
test('검증 대기 카드의 상세 제목 상태 글은 「검증 대기」다', async () => {
  const awaiting = { ...detail, card: { ...card, status: 'awaiting_verification' as const, blockedKind: null, blockedDetail: null } };
  const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(awaiting) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-detail-title')).toBeTruthy());
  expect(screen.getByText('검증 대기')).toBeTruthy();
});

test('카드 상세 제목은 첨부 안내 글처럼 한글 낱말 단위로 줄을 넘긴다', async () => {
  const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(detail) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-detail-title')).toBeTruthy());

  expect(screen.getByTestId('card-detail-title').props.lineBreakStrategyIOS).toBe('hangul-word');
});

test('제목과 양 끝 단추가 내용 끝선에 맞는 스타일을 쓴다', async () => {
  const api = { getCard: jest.fn().mockResolvedValue(detail) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-detail-complete-visual')).toBeTruthy());
  const tokens = renderHook(() => useTokens()).result.current;
  const overhang = (tokens.hitTarget.min - tokens.foundation.iconFrame.compact) / 2;
  const title = screen.getByTestId('card-detail-title');
  const titleStyle = StyleSheet.flatten(title.props.style);
  const controls = StyleSheet.flatten(screen.getByTestId('panel-header-controls').props.style);
  expect({flex: titleStyle.flex, flexGrow: titleStyle.flexGrow, maxWidth: titleStyle.maxWidth, lines: title.props.numberOfLines,
    left: controls.marginLeft, right: controls.marginRight,
  }).toEqual({ flex: undefined, flexGrow: undefined, maxWidth: '100%', lines: 3, left: -overhang, right: -overhang });
});
test('상태와 동작은 윗줄, 제목은 온 폭 아랫줄에 놓인다', async () => {
  const api = { getCard: jest.fn().mockResolvedValue(detail) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-detail-complete-visual')).toBeTruthy());
  const controls = screen.getByTestId('panel-header-controls');
  const title = screen.getByTestId('panel-header-title');
  expect(within(controls).getByLabelText('상태 변경')).toBeTruthy();
  expect(within(controls).getByLabelText('완료')).toBeTruthy();
  expect(within(title).getByTestId('card-detail-title').props.numberOfLines).toBe(3);
  expect(StyleSheet.flatten(screen.getByTestId('card-detail-title-surface').props.style)).toMatchObject({ width: '100%', alignSelf: 'stretch' });
});
test('키보드가 열려도 현재 상황 칸 없이 입력 공간을 확보한다', async () => {
  const scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {});
  const withNow = { ...detail, card: { ...card, now: { text: '상황판', turn: 'user' as const, ask: '확인', updatedAt: card.updatedAt, sessionId: 's1' } } };
  const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(withNow) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-decide-bar')).toBeTruthy());
  expect(screen.queryByTestId('card-detail-now')).toBeNull();
  scrollToEnd.mockClear();
  const avoider = screen.UNSAFE_getByType(AppKeyboardAvoidingView);
  act(() => avoider.props.onOverlapChange(220));
  expect(screen.queryByTestId('card-detail-now')).toBeNull();
  expect(screen.getByTestId('card-detail-scroll')).toBeTruthy();
  expect(scrollToEnd).not.toHaveBeenCalled();
  act(() => avoider.props.onOverlapChange(0));
  expect(screen.queryByTestId('card-detail-now')).toBeNull();
});
test.each(['phone', 'tabletLandscape'])('%s 듀오 카드 상세 레일은 현재 탭만 숨기고 나머지 탭으로 이동한다', async (device) => {
  mockDevice = device;
  const onClose = jest.fn();
  const withItems: CardDetail = { ...detail, card: { ...card, items: [checkItem(1, 'todo')] },
    notes: [{ id: 'note-1', cardId: card.id, authorKind: 'agent', authorId: null,
      sessionId: 's1', kind: 'note', body: '노트 본문', createdAt: '' }] };
  const api = { getCard: jest.fn().mockResolvedValue(withItems) };
  const screen = render(<DuoSideBandContext.Provider value={true}>
    <CardDetailContent api={api as any} cardId={card.id} onClose={onClose} />
  </DuoSideBandContext.Provider>);
  await waitFor(() => expect(screen.getByTestId('card-timeline')).toBeTruthy());
  const titleSurface = screen.getByTestId('card-detail-title-surface');
  expect(StyleSheet.flatten(titleSurface.props.style)).toMatchObject({ width: '100%', alignSelf: 'stretch' });
  expect(screen.queryByTestId('card-detail-back-icon')).toBeNull();
  expect(screen.queryByTestId('settings-segment-card-detail-comments')).toBeNull();
  const actions = () => usePhoneRailActions.getState().overrides.at(-1)!.actions;
  expect(screen.getByTestId('card-detail-status-menu-visual')).toBeTruthy();
  expect(screen.getByTestId('card-detail-complete-visual')).toBeTruthy();
  expect(actions().map(action => action.id)).toEqual(['close', 'tab-items', 'tab-sessions', 'tab-notes']);
  act(() => actions().find(action => action.id === 'tab-items')!.onPress());
  expect(actions().map(action => action.id)).toEqual(['close', 'tab-comments', 'tab-sessions', 'tab-notes']);
  act(() => actions().find(action => action.id === 'tab-sessions')!.onPress());
  expect(screen.getByText('실행 세션')).toBeTruthy();
  expect(actions().map(action => action.id)).toEqual(['close', 'tab-comments', 'tab-items', 'tab-notes']);
  act(() => actions().find(action => action.id === 'tab-notes')!.onPress());
  expect(screen.getByTestId('card-notes')).toBeTruthy();
  expect(screen.getByText('노트 본문')).toBeTruthy();
  expect(actions().map(action => action.id)).toEqual(['close', 'tab-comments', 'tab-items', 'tab-sessions']);
  act(() => actions().find(action => action.id === 'tab-sessions')!.onPress());
  expect(screen.getByText('실행 세션')).toBeTruthy();
  act(() => actions().find(action => action.id === 'close')!.onPress());
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => fireEvent.press(screen.getByLabelText('상태 변경 메뉴')));
  await waitFor(() => expect(screen.getByTestId('card-status-menu')).toBeTruthy());
  await settleTimers();
});
test('상세 패널의 기존 상태 진입점에서 같은 색상 선택 메뉴를 연다', async () => {
  const colored = { ...detail, card: { ...card, color: 'blue' } };
  const api = { getCard: jest.fn().mockResolvedValue(colored) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('원문')).toBeTruthy());

  await act(async () => fireEvent.press(screen.getByLabelText('상태 변경')));
  await waitFor(() => expect(screen.getByLabelText('카드 색상: 하늘')).toBeTruthy());
  expect(screen.getByTestId('card-detail-back-icon').props.name).toBe('chevron-back');
  expect(api.getCard).toHaveBeenCalledWith(card.id);
});

test('카드 상세 커멘트 입력은 대화 입력과 같은 하단 여백 공식을 쓴다', async () => {
  const api = { getCard: jest.fn().mockResolvedValue({ ...detail, questions: [] }) };
  const mainScreen = render(<CardDetailContent inline api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(mainScreen.getByText('원문')).toBeTruthy());

  const tokens = renderHook(() => useTokens()).result.current;
  const mainBottom = StyleSheet.flatten(mainScreen.getByTestId('card-detail-dock').props.style).bottom;
  expect(mainBottom).toBe(resolveChatComposerBottomGap(
    resolveChatPaneMinimumBottomPadding(undefined, 0, tokens.tabletShell.outerInset),
    tokens.spacing.sm,
  ));
  mainScreen.unmount();

  const pasSafeArea = 20;
  const pasScreen = render(
    <ChatPaneMinimumBottomPaddingContext.Provider value={pasSafeArea}>
      <CardDetailContent inline api={api as any} cardId={card.id} onClose={jest.fn()} />
    </ChatPaneMinimumBottomPaddingContext.Provider>,
  );
  await waitFor(() => expect(pasScreen.getByText('원문')).toBeTruthy());

  const pasBottom = StyleSheet.flatten(pasScreen.getByTestId('card-detail-dock').props.style).bottom;
  expect(pasBottom).toBe(resolveChatComposerBottomGap(
    resolveChatPaneMinimumBottomPadding(pasSafeArea, 0, tokens.tabletShell.outerInset),
    tokens.spacing.sm,
  ));
});

test('질문 선택지는 누르면 바로 답을 보내고 덧붙이기 대상을 세우며 보고는 접혀 있다', async () => {
  const answered = { ...detail, questions: [{ ...detail.questions[0], answer: '파랑' }] };
  const api = { getCard: jest.fn().mockResolvedValueOnce(detail).mockResolvedValue(answered),
    answerCardQuestion: jest.fn().mockResolvedValue({ card, folderId: card.folderId }) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('원문')).toBeTruthy());
  expect(screen.queryByText('# 경과')).toBeNull();
  expect(screen.queryByTestId('card-report-html-latest')).toBeNull();
  fireEvent.press(screen.getByLabelText('report-latest 자세히'));
  expect(screen.getByTestId('card-report-html-latest')).toBeTruthy();
  await act(async () => fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')));
  expect(api.answerCardQuestion).toHaveBeenCalledWith(card.id, 'question-1',
    { mode: 'choice', option: '파랑', idempotencyKey: expect.any(String) });
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).queryByLabelText('파랑')).toBeNull());
  openComposer(screen);
  expect(screen.getByTestId('card-question-target')).toBeTruthy();
  expect(screen.getByText('덧붙이기: 파랑')).toBeTruthy();
  expect(screen.getByTestId('settings-segment-card-detail-comments').props.accessibilityState.selected).toBe(true);
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-sessions'));
  expect(screen.getByText('실행 세션')).toBeTruthy();
  await settleTimers();
});

test.each([true, false])('refreshes before advancing to another card (preview: %s)', async (opensPreview) => {
  const draft = { ...detail.questions[0], sessionId: null };
  const preview = { ...draft, id: 'preview', title: '전송 승인', options: ['보내기'] };
  const before = { ...detail, questions: [draft] };
  const after = { ...before, questions: [
    { ...draft, answer: '초안' },
    ...(opensPreview ? [preview] : []),
  ] };
  let submitted = false;
  const api = {
    getCard: jest.fn(async () => submitted ? after : before),
    answerCardQuestion: jest.fn(async () => {
      submitted = true;
      return { card, folderId: card.folderId };
    }),
  };
  const onSelect = jest.fn();
  const next = { ...card, id: 'next', positionKey: 'b' };
  const screen = render(
    <CardDeskAdvance cards={[card, next]} selectedCardId={card.id} active onSelect={onSelect} markSeen={jest.fn()}>
      <CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />
    </CardDeskAdvance>,
  );
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy());
  expect(screen.queryByLabelText('되묻기')).toBeNull();
  openComposer(screen, true);
  fireEvent.changeText(screen.getByTestId('chat-composer-text-input'), '초안');
  await act(async () => fireEvent.press(screen.getByLabelText('답 보내기')));
  if (opensPreview) {
    await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('보내기')).toBeTruthy());
    expect(onSelect).not.toHaveBeenCalled();
  } else {
    expect(onSelect).toHaveBeenCalledWith(next.id);
  }
  await settleTimers();
});

test('철회 질문을 표시하고 답 선택에서 건너뛴다', async () => {
  const withdrawn = { id: 'question-withdrawn', cardId: card.id, sessionId: 's1', text: '어느 안으로 할까요?', options: ['A안', 'B안'], answer: null,
    askedAt: '2026-10-02', withdrawnAt: '2026-10-03', withdrawalReason: '커멘트에서 B안으로 정해져 거둡니다' };
  const questions = [detail.questions[0], withdrawn];
  const api = { getCard: jest.fn().mockResolvedValue({ ...detail, questions }), answerCardQuestion: jest.fn().mockResolvedValue({ card, folderId: card.folderId }) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('원문')).toBeTruthy());

  expect(screen.getByText('철회됨')).toBeTruthy();
  expect(screen.getByTestId('card-question-withdrawal-question-question-withdrawn').props.children).toBe(withdrawn.withdrawalReason);
  expect(screen.getByLabelText('A안').props.accessibilityState).toMatchObject({ disabled: true });
  expect(screen.getByLabelText('B안').props.accessibilityState).toMatchObject({ disabled: true });
  expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy();

  openComposer(screen, true);
  fireEvent.changeText(screen.getByPlaceholderText('다르게 답하기'), '선택한 답');
  await act(async () => fireEvent.press(screen.getByLabelText('답 보내기')));
  expect(api.answerCardQuestion).toHaveBeenCalledWith(card.id, 'question-1',
    { mode: 'text', answer: '선택한 답', idempotencyKey: expect.any(String) });
});

test.each([1, 2])('열린 질문 %i건의 자유 답은 첫 질문으로 보내고 여러 질문일 때만 대상을 보인다', async count => {
  const first = { ...detail.questions[0], id: 'first', title: '먼저 물은 질문', text: '첫 질문 내용' };
  const second = { ...first, id: 'second', title: '나중에 물은 질문', text: '둘째 질문 내용' };
  const current = { ...detail, questions: [first, second].slice(0, count) };
  const api = { getCard: jest.fn().mockResolvedValue(current), answerCardQuestion: jest.fn().mockResolvedValue({ card, folderId: card.folderId }) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy());
  openComposer(screen, true);
  const notice = screen.queryByTestId('card-answer-target');
  const noticeText = notice ? within(notice).queryByText('답하기: 먼저 물은 질문') : null;
  const release = notice ? within(notice).queryByLabelText('대상 해제') : null;
  fireEvent.changeText(screen.getByPlaceholderText('다르게 답하기'), '자유 답변');
  await act(async () => fireEvent.press(screen.getByLabelText('답 보내기')));
  expect(api.answerCardQuestion).toHaveBeenCalledWith(card.id, 'first',
    { mode: 'text', answer: '자유 답변', idempotencyKey: expect.any(String) });
  if (count === 2) expect(noticeText).toBeTruthy();
  else expect(notice).toBeNull();
  expect(release).toBeNull();
});

test('첫 질문을 선택지로 답한 뒤 둘째 질문의 자유 답은 둘째 질문으로 저장한다', async () => {
  const first = { ...detail.questions[0], id: 'first', title: '먼저 물은 질문', text: '첫 질문 내용', options: ['파랑', '빨강'] };
  const second = { ...first, id: 'second', title: '나중에 물은 질문', text: '둘째 질문 내용', options: [] };
  const before = { ...detail, questions: [first, second] };
  const after = { ...detail, questions: [{ ...first, answer: '파랑' }, second] };
  let answered = false;
  const api = { getCard: jest.fn(async () => (answered ? after : before)),
    answerCardQuestion: jest.fn(async () => { answered = true; return { card, folderId: card.folderId }; }),
    addCardComment: jest.fn() };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy());

  await act(async () => fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')));
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).queryByLabelText('파랑')).toBeNull());

  openComposer(screen, true);
  fireEvent.changeText(screen.getByTestId('chat-composer-text-input'), '둘째 질문의 자유 답');
  await act(async () => fireEvent.press(screen.getByLabelText('답 보내기')));
  expect(api.answerCardQuestion).toHaveBeenCalledWith(card.id, 'second',
    { mode: 'text', answer: '둘째 질문의 자유 답', idempotencyKey: expect.any(String) });
  expect(api.addCardComment).not.toHaveBeenCalled();
});

test('탭 밖에서 보낸 뒤 안내는 불투명한 알약 표면으로 목록과 구분한다', async () => {
  const source = { ...detail, card: { ...card, status: 'running' as const, blockedKind: null }, questions: [] };
  const saved = { id: 'notice-comment', cardId: card.id, authorKind: 'user' as const,
    authorId: 'user', sessionId: null, kind: 'comment' as const, body: '보낸 커멘트', createdAt: '' };
  const api = { getCard: jest.fn().mockResolvedValue(source), addCardComment: jest.fn().mockResolvedValue(saved) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('원문')).toBeTruthy());
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-sessions'));
  openComposer(screen);
  fireEvent.changeText(screen.getByPlaceholderText('커멘트'), '보낸 커멘트');
  await act(async () => fireEvent.press(screen.getByLabelText('커멘트 보내기')));
  expect(api.addCardComment).toHaveBeenCalled();
  await waitFor(() => expect(screen.getByTestId('card-comment-send-notice-surface')).toBeTruthy());

  const tokens = renderHook(() => useTokens()).result.current;
  const surface = StyleSheet.flatten(screen.getByTestId('card-comment-send-notice-surface').props.style);
  expect(surface.backgroundColor).toBe(tokens.colors.warningBg);
  expect(surface.borderColor).toBe(tokens.colors.warning);
  expect(surface.borderWidth).toBe(StyleSheet.hairlineWidth);
  expect(surface.borderRadius).toBe(tokens.foundation.radius.capsule);
  expect(surface.height).toBe(tokens.controlHeight.chip + tokens.uiSpacing.xs + tokens.uiSpacing.xxs);
  await settleTimers();
});

test('탭을 오가도 이 상세에서 새로 확인한 항목은 확인함 묶음으로 옮기지 않는다', async () => {
  const items = [checkItem(1, 'confirmed'), checkItem(2, 'confirmed'), checkItem(3, 'todo')];
  const sourceCard = { ...card, items };
  const confirmedCard = { ...sourceCard, version: card.version + 1, items: items.map((item) => item.id === 3
    ? { ...item, display: 'confirmed' as const, confirmed: { at: '2026-10-05T01:00:00Z', rev: item.rev } }
    : item) };
  const api = {
    getCard: jest.fn().mockResolvedValue({ ...detail, card: sourceCard }),
    confirmCardItem: jest.fn().mockResolvedValue({ card: confirmedCard, folderId: card.folderId }),
  };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-items'));
  await waitFor(() => expect(screen.getByTestId('card-item-checkbox-3')).toBeTruthy());

  await act(async () => fireEvent.press(screen.getByLabelText('3 항목 3 확인')));
  await waitFor(() => expect(useCardStore.getState().details[card.id]?.card.items?.[2].display).toBe('confirmed'));
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-comments'));
  expect(screen.getByTestId('card-timeline')).toBeTruthy();
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-items'));

  expect(screen.getByTestId('card-check-item-3')).toBeTruthy();
  expect(screen.queryByText('확인함 3개')).toBeNull();
});

test('항목이 없는 카드의 커멘트 탭은 뒤늦게 항목이 와도 선택을 유지한다', async () => {
  const emptyCard = { ...card, items: [] };
  const api = { getCard: jest.fn().mockResolvedValue({ ...detail, card: emptyCard }) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-timeline')).toBeTruthy());
  expect(screen.getByTestId('settings-segment-card-detail-comments').props.accessibilityState.selected).toBe(true);

  act(() => useCardStore.getState().putMutationCard({ ...emptyCard, version: card.version + 1, items: [checkItem(1, 'todo')] }));

  expect(screen.getByTestId('settings-segment-card-detail-comments').props.accessibilityState.selected).toBe(true);
  expect(screen.getByTestId('settings-segment-card-detail-items').props.accessibilityState.selected).toBe(false);
  expect(screen.getByTestId('card-timeline')).toBeTruthy();
  expect(screen.queryByTestId('card-check-items')).toBeNull();
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-items'));
  expect(screen.getByTestId('card-check-items')).toBeTruthy();
});

test.each([{}, { inline: true }])('상세 완료는 되돌리기 시간이 지난 뒤 store를 갱신한다 %s', async (presentation) => {
  const reviewing = { ...detail, questions: [], card: { ...card, status: 'review' as const } };
  const done = { ...card, status: 'done' as const, version: card.version + 1 };
  const api = { getCard: jest.fn().mockResolvedValueOnce(reviewing).mockResolvedValueOnce(reviewing).mockResolvedValue({ ...reviewing, card: done }),
    setCardStatus: jest.fn().mockResolvedValue({ card: done, folderId: card.folderId }) };
  const onClose = jest.fn();
  const screen = render(<CardDetailContent {...presentation} api={api as any} cardId={card.id} onClose={onClose} />);
  await waitFor(() => expect(screen.getByText('원문')).toBeTruthy());
  expect(screen.getByLabelText('상태 변경')).toBeTruthy();
  expect(screen.getByText('검수 대기')).toBeTruthy();
  jest.useFakeTimers();
  await act(async () => fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('완료')));
  expect(api.setCardStatus).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(CARD_COMPLETION_UNDO_MS); });
  expect(api.setCardStatus).toHaveBeenCalledWith(card.id, 'done', card.version, expect.any(String), undefined);
  expect(useCardStore.getState().rows[card.id].status).toBe('done');
  expect(onClose).not.toHaveBeenCalled();
  jest.useRealTimers();
});

test('완료 저장 중·실패 시 상세를 유지하고 중복 저장을 막는다', async () => {
  const reviewing = { ...detail, questions: [], card: { ...card, status: 'review' as const } };
  let reject!: (error: Error) => void;
  const api = { getCard: jest.fn().mockResolvedValue(reviewing), setCardStatus: jest.fn(() => new Promise((_resolve, fail) => { reject = fail; })) };
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onClose = jest.fn();
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={onClose} />);
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('완료')).toBeTruthy());
  jest.useFakeTimers();
  await act(async () => { fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('완료')); });
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(CARD_COMPLETION_UNDO_MS); });
  expect(api.setCardStatus).toHaveBeenCalledTimes(1);
  await act(async () => reject(new Error('저장 실패')));
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByTestId('card-detail-container')).toBeTruthy();
  expect(alert).toHaveBeenCalledWith('카드 변경 실패', '저장 실패');
  jest.useRealTimers();
});

test('카드의 루트 1개·자식 33개를 폴더 정본 컴포넌트로 hydrate하고 트리·탐색을 보존한다', async () => {
  useSessionStore.setState({ sessions: {} });
  const sessions = Array.from({ length: 34 }, (_, index) => ({ agentSessionId: `run-${index}`, displayName: `세션 ${index}`, status: 'completed',
    createdAt: '2026-09-29T00:00:00Z', updatedAt: new Date(Date.UTC(2026, 8, 30, 0, index)).toISOString(), callerSessionId: index ? 'run-0' : null }));
  const api = { getCard: jest.fn().mockResolvedValue({ ...detail, sessions }),
    getSessionsByIds: jest.fn(async (ids: string[]) => sessions.filter(session => ids.includes(session.agentSessionId))) };
  const onClose = jest.fn();
  const onOpenSession = jest.fn();
  renderHook(() => useTokens());
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={onClose} onOpenSession={onOpenSession} />);
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-sessions'));
  await waitFor(() => expect(screen.getByTestId('card-sessions')).toBeTruthy());
  expect(screen.queryByText('31개 더')).toBeNull();
  const list = screen.UNSAFE_getByType(FlatList);
  expect(screen.queryByTestId('card-detail-scroll')).toBeNull();
  expect(list.props.data).toHaveLength(34);
  expect(list.props.data[0].session.updatedAt).toBe(sessions[0].updatedAt);
  const orderBefore = list.props.data.map((row: any) => row.session.agentSessionId);
  expect(orderBefore).toEqual(['run-0', ...sessions.slice(1).reverse().map(session => session.agentSessionId)]);
  expect(list.props.data[1].depth).toBe(1);
  const history = screen.UNSAFE_getByType(FolderSessionHistory);
  expect(history.props.sessionIds).toEqual(sessions.map((session) => session.agentSessionId));
  act(() => list.props.onViewableItemsChanged({ viewableItems: [{ item: list.props.data[0] }], changed: [] }));
  await waitFor(() => expect(screen.getByTestId('task-run-row-run-0')).toBeTruthy());
  expect(api.getSessionsByIds.mock.calls.flatMap(([ids]) => ids)).toContain('run-0');
  expect(api.getSessionsByIds.mock.calls.flatMap(([ids]) => ids)).not.toContain('run-33');
  const lastRow = screen.UNSAFE_getByType(FlatList).props.data.find((row: any) => row.session.agentSessionId === 'run-33');
  act(() => list.props.onViewableItemsChanged({ viewableItems: [{ item: lastRow }], changed: [] }));
  await waitFor(() => expect(useSessionStore.getState().sessions['run-33'].updatedAt).toBe(sessions[33].updatedAt));

  expect(screen.UNSAFE_getByType(FlatList).props.data.map((row: any) => row.session.agentSessionId)).toEqual(orderBefore);
  expect(StyleSheet.flatten(screen.getByTestId('task-run-depth-run-0').props.style).marginLeft).toBe(0);
  await userEvent.press(screen.getByTestId('task-run-row-run-0'));
  expect(onClose).not.toHaveBeenCalled();
  expect(onOpenSession).toHaveBeenCalledWith('run-0');

});

test('커멘트 초안은 실패와 상세 닫기 후 복원되고 성공할 때만 삭제된다', async () => {
  const resolvedDetail = { ...detail, questions: [] };
  const api = { getCard: jest.fn().mockResolvedValue(resolvedDetail),
    addCardComment: jest.fn().mockRejectedValueOnce(new Error('연결 실패')).mockResolvedValue({ id: 'saved-comment', cardId: card.id, body: '나중에 이어 쓸 내용', authorKind: 'user' }) };
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const props = { api: api as any, cardId: card.id, onClose: jest.fn() };
  const screen = render(<CardDetailContent {...props} />);
  await waitFor(() => expect(screen.getByText('원문')).toBeTruthy());
  openComposer(screen);
  fireEvent.changeText(screen.getByPlaceholderText('커멘트'), '나중에 이어 쓸 내용');
  await act(async () => fireEvent.press(screen.getByLabelText('커멘트 보내기')));
  expect(Object.values(useDraftStore.getState().drafts)).toContain('나중에 이어 쓸 내용');
  screen.unmount();
  const reopened = render(<CardDetailContent {...props} />);
  await waitFor(() => expect(reopened.getByTestId('card-decide-bar')).toBeTruthy());
  openComposer(reopened);
  await waitFor(() => expect(reopened.getByDisplayValue('나중에 이어 쓸 내용')).toBeTruthy());
  await act(async () => fireEvent.press(reopened.getByLabelText('커멘트 보내기')));
  expect(useDraftStore.getState().drafts).toEqual({});
});


test('카드 생성은 요청 본문만 복원하고 제목은 기존 빈 값으로 시작한다', async () => {
  useSettingsStore.setState({ nodeId: 'node-1', cardAssignments: {
    'https://card.example': { folderId: card.folderId, nodeId: 'node-1', agentId: 'agent-q', modelPreset: 'sol' },
  } });
  const api = {
    listNodes: jest.fn().mockResolvedValue({ nodes: [{ nodeId: 'node-1' }] }),
    listNodeAgents: jest.fn().mockResolvedValue({ agents: [{ id: 'agent-q', name: '라온빈', default_preset: 'sol' }] }),
    listModelPresets: jest.fn().mockResolvedValue({ model_presets: [{ id: 'sol', label: 'Quebec', available: true }] }),
    createCard: jest.fn().mockResolvedValue({ card, folderId: card.folderId }), getCard: jest.fn().mockResolvedValue(detail),
  };
  const props = { api: api as any, folderId: card.folderId, onClose: jest.fn() };
  const first = render(<CardCreateSheet {...props} />);
  fireEvent.changeText(first.getByLabelText('카드 제목'), '저장하지 않을 제목');
  fireEvent.changeText(first.getByLabelText('요청 원문'), '이어 쓸 긴 요청');
  first.unmount();
  const next = render(<CardCreateSheet {...props} />);
  expect(next.getByLabelText('카드 제목').props.value).toBe('');
  expect(next.getByLabelText('요청 원문').props.value).toBe('이어 쓸 긴 요청');
  expect(Object.values(useDraftStore.getState().drafts)).toEqual(['이어 쓸 긴 요청']);
  fireEvent.changeText(next.getByLabelText('카드 제목'), '제출 제목');
  await waitFor(() => expect(next.getByLabelText('카드 저장')).toBeEnabled());
  await act(async () => fireEvent.press(next.getByLabelText('카드 저장')));
  expect(api.createCard).toHaveBeenCalledWith(expect.objectContaining({ title: '제출 제목', request: '이어 쓸 긴 요청',
    nodeId: 'node-1', assignee: { kind: 'agent', agentId: 'agent-q' }, modelPreset: 'sol', queue: false, attachments: [] }));
  expect(useDraftStore.getState().drafts).toEqual({});
});


test.each([{}, {inline:true}])('완료 상세에서도 기존 메뉴로 사유 없이 재착수한다 %s',async presentation=>{
  const completed={...detail,card:{...card,status:'done' as const},reports:[],questions:[]};
  const api={getCard:jest.fn().mockResolvedValue(completed),executeCard:jest.fn().mockResolvedValue({card:{...completed.card,status:'running'},folderId:card.folderId,execution:{requestId:'resume-card',sessionId:'owner',state:'started'}})};
  const screen=render(<CardDetailContent {...presentation} api={api as any} cardId={card.id} onClose={jest.fn()}/>);
  await waitFor(()=>expect(screen.getByLabelText('상태 변경')).toBeTruthy());
  await act(async()=>fireEvent.press(screen.getByLabelText('상태 변경')));
  await waitFor(()=>expect(screen.getByLabelText('실행 중로 이동')).toBeTruthy());
  await act(async()=>fireEvent.press(screen.getByLabelText('실행 중로 이동')));
  expect(api.executeCard).toHaveBeenCalledWith(card.id,card.version,expect.any(String));
});


test('assigned settings disappear while native status/complete and sessions remain',async()=>{
 const assigned={...card,assigneeKind:'session' as const,assigneeSessionId:'s1'};
 const api={getCard:jest.fn().mockResolvedValue({...detail,card:assigned})};
 const screen=render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()}/>);
 await waitFor(()=>expect(screen.getByText('원문')).toBeTruthy());
 for(const label of ['폴더 변경','담당 변경','노드 변경','모델 변경'])expect(screen.queryByLabelText(label)).toBeNull();
 expect(screen.getByLabelText('상태 변경')).toBeTruthy();expect(screen.getByLabelText('완료')).toBeTruthy();expect(screen.queryByTestId('card-comment-composer')).toBeNull();
 openComposer(screen, true); expect(screen.getByTestId('card-comment-composer')).toBeTruthy();
 fireEvent.press(screen.getByTestId('settings-segment-card-detail-sessions'));
 expect(screen.getByTestId('card-sessions')).toBeTruthy();
 await settleTimers();
});

test('상세 헤더 상태 메뉴를 열어 기존 상태 선택기를 표시한다',async()=>{
 const api={getCard:jest.fn().mockResolvedValue(detail)};
 const screen=render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()}/>);
 await waitFor(()=>expect(screen.getByText('원문')).toBeTruthy());
 expect(screen.getByTestId('card-detail-status-menu-visual')).toBeTruthy();
 expect(screen.getByTestId('card-detail-complete-visual')).toBeTruthy();
 await act(async()=>fireEvent.press(screen.getByLabelText('상태 변경 메뉴')));
 await waitFor(()=>expect(screen.getByTestId('card-status-menu')).toBeTruthy());
});

test.each(['todo','queued','on_hold'] as const)('상세 %s 시작 버튼은 재생 아이콘을 보이고 running으로 전이한다',async status=>{
 jest.useFakeTimers();
 const source={...card,id:`start-detail-${status}`,status};const current={...detail,card:source,questions:[]};
 const result={card:{...source,status:'running',version:5},folderId:source.folderId,execution:{requestId:`detail-${status}`,sessionId:'owner',state:'pending'}};
 const api={getCard:jest.fn().mockResolvedValue(current),executeCard:jest.fn().mockResolvedValue(result),getCardExecution:jest.fn().mockResolvedValue({...result,execution:{...result.execution,state:'started'}})};
 const alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{}),onClose=jest.fn();
 const screen=render(<CardDetailContent api={api as any} cardId={source.id} onClose={onClose}/>);
 await waitFor(()=>expect(screen.getByTestId('card-detail-complete-visual')).toBeTruthy());
 expect(screen.getByTestId('card-detail-complete-visual').findByType(Ionicons).props.name).toBe('play');
 await act(async()=>fireEvent.press(screen.getByLabelText('시작하기')));
 expect(api.executeCard).toHaveBeenCalledTimes(1);expect(useCardStore.getState().rows[source.id].status).toBe('running');
 expect(screen.getByLabelText('시작 중…')).toBeTruthy();expect(onClose).not.toHaveBeenCalled();expect(alert).not.toHaveBeenCalled();
 await act(async()=>{await jest.advanceTimersByTimeAsync(1000);});
 expect(screen.queryByLabelText('시작 중…')).toBeNull();expect(onClose).not.toHaveBeenCalled();jest.useRealTimers();
});

function commentDetail(count: number): CardDetail {
  return { ...detail, reports: [], questions: [], comments: Array.from({ length: count }, (_, index) => ({
    id: `comment-${index}`, cardId: card.id, authorKind: 'user', authorId: 'user', sessionId: null, kind: 'comment',
    body: `내용 ${index}` + (index % 3 === 0 ? '\n\n![그림](https://card.example/image.png)' : ''), createdAt: `2026-10-01T00:00:${String(index).padStart(2, '0')}Z`,
  })) };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test.each([10, 50, 100])('커멘트 %i개에서 입력·줄바꿈·삭제는 상세와 기존 타임라인을 재실행하지 않는다', async count => {
  const current = commentDetail(count);
  const api = { getCard: jest.fn().mockResolvedValue(current) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('내용 1')).toBeTruthy());
  openComposer(screen);
  resetRenders();
  const input = screen.getByPlaceholderText('커멘트');
  for (const text of ['글', '글을 입력합니다\n두 번째 줄입니다', '']) fireEvent.changeText(input, text);
  expect(mockRenders).toEqual({ detail: 0, timeline: 0, sessions: 0, images: 0, rows: [] });
});

test('커멘트 접수 때 비우고 추가·저장 교체는 해당 항목만 렌더한다', async () => {
  const current = commentDetail(10), saved = deferred<any>();
  const api = { getCard: jest.fn().mockResolvedValue(current), addCardComment: jest.fn(() => saved.promise) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('내용 1')).toBeTruthy());
  openComposer(screen);
  fireEvent.changeText(screen.getByPlaceholderText('커멘트'), '새 커멘트');
  resetRenders();
  await act(async () => fireEvent.press(screen.getByLabelText('커멘트 보내기')));
  expect(screen.getByPlaceholderText('커멘트').props.value).toBe('');
  expect(useDraftStore.getState().drafts).toEqual({});
  expect(screen.getByPlaceholderText('커멘트').props.editable).toBe(false);
  expect([...new Set(mockRenders.rows)]).toHaveLength(1);
  expect(mockRenders.rows[0]).not.toMatch(/^comment-comment-/);
  resetRenders();
  await act(async () => saved.resolve({ ...current.comments![0], id: 'saved', body: '새 커멘트' }));
  expect([...new Set(mockRenders.rows)]).toEqual(['comment-saved']);
  openComposer(screen);
  expect(screen.getByPlaceholderText('커멘트').props.value).toBe('');
});

test('선택지 답변은 누르면 바로 저장하고 저장이 끝난 뒤에만 덧붙이기 대상을 세운다', async () => {
  const save = deferred<any>(), refresh = deferred<CardDetail>();
  const api = { getCard: jest.fn().mockResolvedValueOnce(detail).mockImplementation(() => refresh.promise), answerCardQuestion: jest.fn(() => save.promise) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy());
  await act(async () => fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')));
  expect(api.answerCardQuestion).toHaveBeenCalledWith(card.id, 'question-1',
    { mode: 'choice', option: '파랑', idempotencyKey: expect.any(String) });
  // 저장 결과를 받기 전에는 대상이 서지 않는다.
  expect(screen.queryByTestId('card-question-target')).toBeNull();
  expect(useDraftStore.getState().drafts).toEqual({});
  await act(async () => save.resolve({ card: { ...card, version: 5 }, folderId: card.folderId }));
  resetRenders();
  const updated = JSON.parse(JSON.stringify(detail));
  updated.card.version = 5;
  updated.questions[0].answer = '파랑'; updated.questions[0].answeredAt = '2026-10-05';
  await act(async () => refresh.resolve(updated));
  openComposer(screen);
  expect(screen.getByTestId('card-question-target')).toBeTruthy();
  expect(screen.getByText('덧붙이기: 파랑')).toBeTruthy();
  expect([...new Set(mockRenders.rows)].sort()).toEqual(['answer-question-1', 'question-question-1']);
});

test('선택 저장이 실패하면 덧붙이기 대상이 서지 않고 알림만 남는다', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const api = { getCard: jest.fn().mockResolvedValue(detail),
    answerCardQuestion: jest.fn().mockRejectedValue(new Error('연결 실패')) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy());
  await act(async () => fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')));
  expect(api.answerCardQuestion).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith('카드 변경 실패', '연결 실패');
  expect(screen.queryByTestId('card-question-target')).toBeNull();
});

test.each([false, true])('전송 실패는 원문을 복원하고 새 글이 있으면 합친다: %s', async hasNewText => {
  const saved = deferred<any>(), alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const api = { getCard: jest.fn().mockResolvedValue(commentDetail(10)), addCardComment: jest.fn(() => saved.promise) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('내용 1')).toBeTruthy());
  openComposer(screen);
  fireEvent.changeText(screen.getByPlaceholderText('커멘트'), '보낸 원문');
  await act(async () => fireEvent.press(screen.getByLabelText('커멘트 보내기')));
  expect(screen.getByPlaceholderText('커멘트').props.value).toBe('');
  // Model a new draft arriving while the native control is locked; editing stays disabled.
  if (hasNewText) act(() => screen.getByPlaceholderText('커멘트').props.onChangeText('새 글'));
  await act(async () => saved.reject(new Error('연결 실패')));
  expect(alert).toHaveBeenCalledWith('커멘트 저장 실패', '연결 실패');
  const text = hasNewText ? '보낸 원문\n\n새 글' : '보낸 원문';
  expect(screen.getByPlaceholderText('커멘트').props.value).toBe(text);
  expect(Object.values(useDraftStore.getState().drafts)).toEqual([text]);
});

test('내용이 같은 상세 재조회는 항목을 유지하고 변경된 커멘트만 표시한다', async () => {
  const current = commentDetail(10), api = { getCard: jest.fn().mockResolvedValue(current) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('내용 1')).toBeTruthy());
  resetRenders();
  await act(async () => useCardStore.getState().putDetail(JSON.parse(JSON.stringify(current))));
  expect(mockRenders.rows).toEqual([]);
  const changed = JSON.parse(JSON.stringify(current)); changed.comments[1].body = '수정된 내용';
  await act(async () => useCardStore.getState().putDetail(changed));
  expect(mockRenders.rows).toEqual(['comment-comment-1']);
  expect(screen.getByText('수정된 내용')).toBeTruthy();
});


test.each([false, true])('첨부 업로드·삭제·실패 복원은 입력창 경계에서 유지된다: 질문 %s', async question => {
  const current = { ...(question ? detail : commentDetail(10)), card: { ...card, assigneeSessionId: 's1' } };
  const saved = deferred<any>();
  const api = { getCard: jest.fn().mockResolvedValue(current), uploadAttachment: jest.fn().mockResolvedValue({ path: '/capture.png' }),
    addCardComment: jest.fn(() => saved.promise), answerCardQuestion: jest.fn(() => saved.promise) };
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation((_options, callback) => callback(1));
  const picker = require('expo-document-picker');
  const picked = { canceled: false, assets: [{ uri: 'file:///capture.png', name: 'capture.png', mimeType: 'image/png' }] };
  const selection = deferred<any>();
  picker.getDocumentAsync.mockReturnValueOnce(selection.promise).mockResolvedValue(picked);
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('원문')).toBeTruthy());
  const placeholder = question ? '다르게 답하기' : '커멘트';
  const sendLabel = question ? '답 보내기' : '커멘트 보내기';
  openComposer(screen, question);
  await act(async () => fireEvent.press(screen.getByTestId('chat-composer-attach-button')));
  expect(screen.getByPlaceholderText(placeholder).props.editable).toBe(false);
  await act(async () => selection.resolve(picked));
  await waitFor(() => expect(screen.getByLabelText('capture.png 첨부 제거')).toBeTruthy());
  expect(api.uploadAttachment).toHaveBeenCalledWith('s1', 'node-1', expect.objectContaining({ name: 'capture.png' }),
    { folderId: undefined, signal: expect.any(AbortSignal) });
  fireEvent.press(screen.getByLabelText('capture.png 첨부 제거'));
  expect(screen.queryByLabelText('capture.png 첨부 제거')).toBeNull();
  await act(async () => fireEvent.press(screen.getByTestId('chat-composer-attach-button')));
  await waitFor(() => expect(screen.getByLabelText('capture.png 첨부 제거')).toBeTruthy());
  fireEvent.changeText(screen.getByPlaceholderText(placeholder), '첨부 원문');
  await act(async () => fireEvent.press(screen.getByLabelText(sendLabel)));
  expect(screen.getByPlaceholderText(placeholder).props.value).toBe('');
  expect(screen.queryByLabelText('capture.png 첨부 제거')).toBeNull();
  await act(async () => saved.reject(new Error('첨부 저장 실패')));
  expect(screen.getByPlaceholderText(placeholder).props.value).toBe('첨부 원문');
  expect(screen.getByLabelText('capture.png 첨부 제거')).toBeTruthy();
  expect(Alert.alert).toHaveBeenCalledWith(question ? '카드 변경 실패' : '커멘트 저장 실패', '첨부 저장 실패');
});


test('카드 로딩 뒤 입력을 열고 첨부 안내를 표시한다', async () => {
  const load = deferred<CardDetail>();
  const api = { getCard: jest.fn(() => load.promise), addCardComment: jest.fn() };
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  expect(screen.queryByTestId('card-comment-composer')).toBeNull();
  expect(api.addCardComment).not.toHaveBeenCalled();
  expect(alert).not.toHaveBeenCalled();
  await act(async () => load.resolve(commentDetail(10)));
  openComposer(screen);
  expect(screen.getByPlaceholderText('커멘트').props.editable).toBe(true);
  fireEvent.changeText(screen.getByPlaceholderText('커멘트'), '받아오는 동안 친 글');
  expect(screen.getByPlaceholderText('커멘트').props.value).toBe('받아오는 동안 친 글');
  expect(screen.getByLabelText('커멘트 보내기').props.accessibilityState.disabled).toBe(false);
  resetRenders();
  fireEvent.changeText(screen.getByPlaceholderText('커멘트'), '받아오는 동안 친 글 이어서');
  expect(mockRenders).toEqual({ detail: 0, timeline: 0, sessions: 0, images: 0, rows: [] });
  fireEvent.press(screen.getByTestId('chat-composer-attach-button'));
  expect(alert).toHaveBeenCalledWith('곧 지원', '담당 세션이 연결되면 첨부를 올릴 수 있습니다.');
});

test('준비된 초안으로 상세를 열면 첫 렌더부터 머리 버튼과 입력창을 잠그지 않는다', () => {
  useCardStore.getState().putDetail(commentDetail(10));
  const load = deferred<CardDetail>();
  const screen = render(<CardDetailContent api={{ getCard: () => load.promise } as any} cardId={card.id} onClose={jest.fn()} />);
  openComposer(screen);
  expect(mockControlLocks.input.length).toBeGreaterThan(0);
  expect(mockControlLocks.header.length).toBeGreaterThan(0);
  expect(mockControlLocks.input.every(locked => !locked)).toBe(true);
  expect(mockControlLocks.header.every(locked => !locked)).toBe(true);
  expect(screen.getByPlaceholderText('커멘트').props.editable).toBe(true);
});

test('초안 저장소 준비 전에는 입력창 자체 busy가 입력과 전송을 막는다', () => {
  jest.spyOn(useDraftStore.persist, 'hasHydrated').mockReturnValue(false);
  useCardStore.getState().putDetail(commentDetail(10));
  const load = deferred<CardDetail>();
  const api = { getCard: () => load.promise, addCardComment: jest.fn() };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} />);
  openComposer(screen);
  expect(screen.getByPlaceholderText('커멘트').props.editable).toBe(false);
  fireEvent.changeText(screen.getByPlaceholderText('커멘트'), '저장소 준비 전 글');
  fireEvent.press(screen.getByLabelText('커멘트 보내기'));
  expect(useDraftStore.getState().drafts).toEqual({});
  expect(api.addCardComment).not.toHaveBeenCalled();
});

test('커멘트의 대상 줄은 사용자와 답 모두에 나오고 사라진 항목은 번호만 남는다', async () => {
  const source = { ...detail, reports: [], questions: [], card: { ...card, items: [checkItem(1, 'reported')] },
    comments: [
      { id: 'target-user', cardId: card.id, authorKind: 'user', authorId: 'u', sessionId: null, kind: 'comment', itemId: 1, body: '고쳐 주세요', createdAt: '' },
      { id: 'target-agent', cardId: card.id, authorKind: 'agent', authorId: 'a', sessionId: 's1', kind: 'comment', itemId: 99, body: '고치겠습니다', createdAt: '' },
      { id: 'plain', cardId: card.id, authorKind: 'user', authorId: 'u', sessionId: null, kind: 'comment', body: '일반 글', createdAt: '' },
    ] };
  const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(source) } as any} cardId={card.id} onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByTestId('card-timeline')).toBeTruthy());
  expect(screen.getByText('대상: 1 항목 1')).toBeTruthy();
  expect(screen.getByText('대상: 99')).toBeTruthy();
  expect(screen.getAllByTestId(/card-comment-item-target/)).toHaveLength(2);
});


test('머리 완료와 결재 바는 되돌리기와 저장을 함께 사용한다', async () => {
  const reviewing = { ...detail, questions: [], card: { ...card, status: 'review' as const,
    now: { text: '확인 끝', turn: 'user' as const, ask: '봐 주세요', updatedAt: card.updatedAt, sessionId: 's1' },
    items: [checkItem(1, 'confirmed')] } };
  const saved = deferred<any>();
  const api = { getCard: jest.fn().mockResolvedValue(reviewing), setCardStatus: jest.fn(() => saved.promise) };
  const onClose = jest.fn();
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={onClose} />);
  await waitFor(() => expect(screen.getByTestId('card-decide-bar')).toBeTruthy());
  jest.useFakeTimers();
  await act(async () => fireEvent.press(screen.getAllByLabelText('완료')[0]));
  expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('되돌리기')).toBeTruthy();
  expect(api.setCardStatus).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(CARD_COMPLETION_UNDO_MS); });
  expect(api.setCardStatus).toHaveBeenCalledTimes(1);
  await act(async () => saved.resolve({ card: { ...reviewing.card, status: 'done', version: card.version + 1 }, folderId: card.folderId }));
  expect(onClose).not.toHaveBeenCalled();
  jest.useRealTimers();
});

test('PAS 위에서 기본 카드 상세와 연결 세션 탭을 읽어도 활성 세션·표시 설정·채팅 이벤트를 바꾸지 않는다', async () => {
  const { useChatStore } = require('../../../store/chatStore');
  const { useUIStore } = require('../../../store/uiStore');
  useUIStore.setState({ activeSessionId: 'pas-preserved' });
  useChatStore.setState({ persistentDisplaySettingsBySession: { 'pas-preserved': { sessionId: 'pas-preserved', requestId: 27,
    settings: { show_character: true, animate_character: true, show_generation_separator: true, show_jev_candidates: true, turn_usage_mode: 'collapsed' } } } });
  const chatBefore = useChatStore.getState();
  const onOpenSession = jest.fn();
  const source = { ...detail, card: { ...card, assigneeKind: 'session' as const, assigneeSessionId: 's1' } };
  const api = { getCard: jest.fn().mockResolvedValue(source) };
  const screen = render(<CardDetailContent api={api as any} cardId={card.id} onClose={jest.fn()} onOpenSession={onOpenSession} />);
  await waitFor(() => expect(screen.getByTestId('card-detail-frame')).toBeTruthy());
  fireEvent.press(screen.getByTestId('settings-segment-card-detail-sessions'));
  await waitFor(() => expect(screen.getByTestId('task-run-row-s1')).toBeTruthy());
  expect(onOpenSession).not.toHaveBeenCalled();
  expect(useUIStore.getState().activeSessionId).toBe('pas-preserved');
  expect(useChatStore.getState()).toBe(chatBefore);
  fireEvent.press(screen.getByTestId('task-run-row-s1'));
  expect(onOpenSession).toHaveBeenCalledWith('s1');
  await settleTimers();
});

describe('선행 카드 묶음', () => {
  const deps = [
    { id: 'dep-done', number: 11, title: '끝난 선행', status: 'done' as const, archived: false, met: true },
    { id: 'dep-run', number: 12, title: '진행 중 선행', status: 'running' as const, archived: false, met: false },
  ];
  const withNow = { text: '상황판', turn: 'user' as const, ask: '확인', updatedAt: '', sessionId: 's1' };
  const childrenOrder = (screen: ReturnType<typeof render>, ids: string[]) => {
    const flat = JSON.stringify(screen.toJSON());
    return ids.map(id => flat.indexOf(id));
  };

  test('카드가 시작한 뒤에도 머리와 상황판 사이에 충족 수와 함께 남는다', async () => {
    const current = { ...detail, card: { ...card, status: 'running' as const, blockedKind: null, blockedDetail: null, now: withNow, dependsOn: deps } };
    const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(current) } as any} cardId={card.id} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('card-dependencies')).toBeTruthy());
    expect(screen.getByTestId('card-dependencies-count').props.children).toBe('1/2');
    const workGroup = screen.queryByLabelText(/중간 작업 \d+건/);
    if (workGroup) fireEvent.press(workGroup);
    const [header, group, now] = childrenOrder(screen, ['card-detail-header', 'card-dependencies"', '상황판']);
    expect(header).toBeLessThan(group);
    expect(group).toBeLessThan(now);
  });

  test('선행이 없으면 묶음이 없다', async () => {
    const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(detail) } as any} cardId={card.id} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('card-detail-title')).toBeTruthy());
    expect(screen.queryByTestId('card-dependencies')).toBeNull();
  });

  test('폰에서는 행을 누르면 CardDetail 화면으로 이동한다', async () => {
    const push = jest.fn();
    const current = { ...detail, card: { ...card, dependsOn: deps } };
    const screen = render(<NavigationContext.Provider value={{ push } as any}>
      <CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(current) } as any} cardId={card.id} onClose={jest.fn()} />
    </NavigationContext.Provider>);
    await waitFor(() => expect(screen.getByTestId('card-dependency-dep-run')).toBeTruthy());
    fireEvent.press(screen.getByTestId('card-dependency-dep-run'));
    expect(push).toHaveBeenCalledWith('CardDetail', { cardId: 'dep-run' });
  });

  test('태블릿에서는 행을 누르면 카드 덮개를 그 카드로 연다', async () => {
    mockDevice = 'tablet';
    mockDimensions = { width: 1180, height: 820, scale: 1, fontScale: 1 };
    useUIStore.setState({ selectedCardId: null });
    const current = { ...detail, card: { ...card, dependsOn: deps } };
    const screen = render(<CardDetailContent inline api={{ getCard: jest.fn().mockResolvedValue(current) } as any} cardId={card.id} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('card-dependency-dep-run')).toBeTruthy());
    fireEvent.press(screen.getByTestId('card-dependency-dep-run'));
    expect(useUIStore.getState().selectedCardId).toBe('dep-run');
  });

  test('키보드가 열리면 선행 묶음을 숨기고 닫히면 다시 보인다', async () => {
    const current = { ...detail, card: { ...card, dependsOn: deps } };
    const screen = render(<CardDetailContent api={{ getCard: jest.fn().mockResolvedValue(current) } as any} cardId={card.id} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('card-dependencies')).toBeTruthy());
    const avoider = screen.UNSAFE_getByType(AppKeyboardAvoidingView);
    act(() => avoider.props.onOverlapChange(220));
    expect(screen.queryByTestId('card-dependencies')).toBeNull();
    expect(screen.getByTestId('card-detail-scroll')).toBeTruthy();
    act(() => avoider.props.onOverlapChange(0));
    expect(screen.getByTestId('card-dependencies')).toBeTruthy();
    await settleTimers();
  });

  describe('선행 행을 누르면 지금 보이는 상세에서 열린다', () => {
    const open = async (options: { device: string; inline?: boolean; route?: string; host?: boolean; push?: jest.Mock }) => {
      mockDevice = options.device;
      if (options.device !== 'phone') mockDimensions = { width: 1180, height: 820, scale: 1, fontScale: 1 };
      const persistentOpen = jest.fn();
      mockPersistentHost = options.host ? { store: { getState: () => ({ selectedCardId: card.id, openCardOverlay: persistentOpen }) } } : null;
      useUIStore.setState({ selectedCardId: null });
      const overlay = jest.spyOn(useUIStore.getState(), 'openCardOverlay');
      const current = { ...detail, card: { ...card, dependsOn: deps } };
      const content = <CardDetailContent inline={options.inline} api={{ getCard: jest.fn().mockResolvedValue(current) } as any} cardId={card.id} onClose={jest.fn()} />;
      const screen = render(<NavigationContext.Provider value={{ push: options.push } as any}>
        <NavigationRouteContext.Provider value={options.route ? { key: 'route-key', name: options.route } as any : undefined}>{content}</NavigationRouteContext.Provider>
      </NavigationContext.Provider>);
      await waitFor(() => expect(screen.getByTestId('card-dependency-dep-run')).toBeTruthy());
      fireEvent.press(screen.getByTestId('card-dependency-dep-run'));
      await settleTimers();
      return { persistentOpen, overlay };
    };

    test('영구 세션 덮개 안의 상세는 영구 세션 덮개를 그 선행 id로 연다', async () => {
      const push = jest.fn();
      const { persistentOpen, overlay } = await open({ device: 'tablet', inline: true, host: true, push });
      expect(persistentOpen).toHaveBeenCalledWith('dep-run');
      expect(useUIStore.getState().selectedCardId).toBeNull();
      expect(push).not.toHaveBeenCalled();
      overlay.mockRestore();
    });

    test('태블릿 일반 덮개 안의 상세는 태블릿 덮개를 그 선행 id로 연다', async () => {
      const push = jest.fn();
      const { persistentOpen } = await open({ device: 'tablet', inline: true, push });
      expect(useUIStore.getState().selectedCardId).toBe('dep-run');
      expect(persistentOpen).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
    });

    test('태블릿에서 알림이나 링크로 연 CardDetail 모달 안에서는 그 위에 CardDetail을 쌓고 뒤의 덮개는 바꾸지 않는다', async () => {
      const push = jest.fn();
      const { persistentOpen } = await open({ device: 'tablet', inline: true, route: 'CardDetail', host: true, push });
      expect(push).toHaveBeenCalledWith('CardDetail', { cardId: 'dep-run' });
      expect(useUIStore.getState().selectedCardId).toBeNull();
      expect(persistentOpen).not.toHaveBeenCalled();
    });

    test('폰은 CardDetail 화면을 쌓는다', async () => {
      const push = jest.fn();
      const { persistentOpen } = await open({ device: 'phone', route: 'CardDetail', push });
      expect(push).toHaveBeenCalledWith('CardDetail', { cardId: 'dep-run' });
      expect(useUIStore.getState().selectedCardId).toBeNull();
      expect(persistentOpen).not.toHaveBeenCalled();
    });
  });

  test('상세 시작 단추도 미충족 선행을 한 번 묻고 취소하면 요청하지 않는다', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const source = { ...card, id: 'start-dep-detail', status: 'queued' as const, blockedKind: null, blockedDetail: null, assigneeSessionId: 'owner', dependsOn: deps };
    const api = { getCard: jest.fn().mockResolvedValue({ ...detail, card: source, questions: [] }), executeCard: jest.fn() };
    const screen = render(<CardDetailContent api={api as any} cardId={source.id} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('시작하기')).toBeTruthy());
    await act(async () => fireEvent.press(screen.getByLabelText('시작하기')));
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    expect(alert.mock.calls[0][1]).toBe('#12(실행 중)이 아직 충족되지 않았습니다. 기다리지 않고 지금 시작할까요?');
    await act(async () => { (alert.mock.calls[0][2] as any[]).find(button => button.text === '취소').onPress(); });
    expect(api.executeCard).not.toHaveBeenCalled();
    await settleTimers();
  });
});

test('detached runs remain in history without becoming the composer session', async()=>{
  mockDevice='phone';
  const loaded={...commentDetail(0),sessions:[],detachedSessions:detail.sessions};
  const api={getCard:jest.fn().mockResolvedValue(loaded)};
  const alert=jest.spyOn(Alert,'alert').mockImplementation(()=>{});
  const screen=render(<DuoSideBandContext.Provider value={true}>
    <CardDetailContent api={api as any} cardId={card.id} onClose={()=>{}} />
  </DuoSideBandContext.Provider>);
  await screen.findByTestId('card-timeline');
  expect(screen.queryByTestId('card-active-session-s1')).toBeNull();
  const tab=(id:string)=>act(()=>usePhoneRailActions.getState().overrides.at(-1)!.actions.find(a=>a.id===id)!.onPress());
  tab('tab-sessions');
  expect(screen.getByText('실행 세션')).toBeTruthy();
  expect(screen.getByText('연결 해제됨')).toBeTruthy();
  tab('tab-comments');
  openComposer(screen);
  fireEvent.press(screen.getByTestId('chat-composer-attach-button'));
  expect(alert).toHaveBeenCalledWith('곧 지원','담당 세션이 연결되면 첨부를 올릴 수 있습니다.');
  alert.mockRestore();
});

test('detail status menu can retry an unconfirmed stop after Detach moves the card to Todo', async () => {
  const running = cardFixture({ id: 'detach-detail', status: 'running', assigneeSessionId: 'owner' });
  const detached = { ...running, status: 'todo' as const, assigneeSessionId: null, version: running.version + 1 };
  let current = { ...detail, card: running, questions: [],
    detachAgents: { attached: 1, toStop: 1, stopUnconfirmed: 0 } };
  const api = {
    getCard: jest.fn(async () => current),
    detachCardAgents: jest.fn()
      .mockImplementationOnce(async () => {
        current = { ...current, card: detached, detachAgents: { attached: 0, toStop: 0, stopUnconfirmed: 1 } };
        return { card: detached, stopUnconfirmed: ['owner'] };
      })
      .mockImplementationOnce(async () => {
        current = { ...current, detachAgents: { attached: 0, toStop: 0, stopUnconfirmed: 0 } };
        return { card: detached, stopUnconfirmed: [] };
      }),
  };
  const screen = render(<DuoSideBandContext.Provider value={true}>
    <CardDetailContent api={api as any} cardId={running.id} onClose={jest.fn()} />
  </DuoSideBandContext.Provider>);
  const press = async (label: string) => {
    const button = await screen.findByLabelText(label);
    await act(async () => fireEvent.press(button));
  };

  await press('상태 변경 메뉴');
  await press('모든 에이전트 연결 해제');
  await press('모두 연결 해제');
  expect(await screen.findByText(/세션 1개의 중지가 확인되지 않았습니다/)).toBeTruthy();
  expect(useCardStore.getState().rows[running.id].status).toBe('todo');
  await press('다시 중지');
  await waitFor(() => expect(screen.queryByLabelText('다시 중지')).toBeNull());
  expect(api.detachCardAgents.mock.calls).toEqual([[running.id], [running.id]]);
});
