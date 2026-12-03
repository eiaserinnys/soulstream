import React from 'react';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { CardBoardWorkspace, type CardBoardWorkspaceHandle } from '../CardBoardWorkspace';
import { StyleSheet, View } from 'react-native';
import type { Session } from '../../../api/types';
import { useCardStore } from '../../../store/cardStore';
import { cardFixture } from '../../../test-support/cards';
import { usePlannerStore } from '../../../store/plannerStore';
import { useSessionStore } from '../../../store/sessionStore';
import { useUIStore } from '../../../store/uiStore';
import { CardPanelOverlayFrame, FolderWorkspaceReadOverlay, resolveFolderPaneWidth, DuoTopBandRailScope } from '../FolderWorkspaceReadOverlay';
import { ChatPane } from '../../split/ChatPane';
import { retryPlannerSessionWorkspace } from '../../../lib/planner-folder-workspace';
import { coordinateFolderWorkspaceClose } from '../../../lib/planner-folder-title-save';
import { TABLET_SHELL_LAYOUT, useDeviceType } from '../../../theme';
import { DuoSideBandContext, DuoTopBandContext, DuoTopBandMainContext } from '../../../navigation/tabContract';
import { usePhoneRailActions } from '../../../navigation/phoneRailActions';
import { useDuoSideBand } from '../../../navigation/duoSideBand';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

let mockWindowDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
let mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
const mockOverlayChatMounted = jest.fn();
const mockOverlayChatUnmounted = jest.fn();
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockWindowDimensions,
}));

jest.mock('react-native-safe-area-context', () => {
  const mock = jest.requireActual('react-native-safe-area-context/jest/mock').default;
  return { ...mock, useSafeAreaInsets: () => mockInsets };
});

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('react-native-gesture-handler', () => ({ ...jest.requireActual('react-native-gesture-handler'), GestureHandlerRootView: require('react-native').View }));
jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => 'MaterialCommunityIcons');
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-image-picker', () => ({
  MediaTypeOptions: { Images: 'Images' },
  launchImageLibraryAsync: jest.fn(),
}));
jest.mock('react-native-webview', () => ({
  WebView: () => null,
}));

jest.mock('../CardDetailSheet', () => ({ CardDetailSheet: () => null, CardDetailContent: (props: any) => require('react').createElement(require('react-native').View, { ...props, testID: 'overlay-card-detail' }) }));

jest.mock('../../split/ChatPane', () => {
  const React = require('react');
  const ChatPaneMinimumBottomPaddingContext = React.createContext(undefined);
  return {
    ChatPaneMinimumBottomPaddingContext,
    ChatPane: (props: unknown) => {
      React.useEffect(() => {
        mockOverlayChatMounted();
        return () => mockOverlayChatUnmounted();
      }, []);
      const minimumBottomPadding = React.useContext(ChatPaneMinimumBottomPaddingContext);
      return React.createElement(
        require('react-native').View,
        { testID: 'overlay-chat', ...(props as object), minimumBottomPadding },
        (props as { headerLeading?: React.ReactNode }).headerLeading,
      );
    },
  };
});

jest.mock('../../../lib/planner-folder-workspace', () => ({
  retryPlannerSessionWorkspace: jest.fn(),
}));

jest.mock('../../../lib/planner-folder-title-save', () => {
  const actual = jest.requireActual('../../../lib/planner-folder-title-save');
  return {
    ...actual,
    coordinateFolderWorkspaceClose: jest.fn(actual.coordinateFolderWorkspaceClose),
  };
});

jest.mock('../FolderSessionHistory', () => ({
  FolderSessionHistory: () => require('react').createElement(
    require('react-native').View,
    { testID: 'task-run-history' },
  ),
}));

beforeEach(() => {
  mockWindowDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
  mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
  mockOverlayChatMounted.mockClear();
  mockOverlayChatUnmounted.mockClear();
  usePlannerStore.getState().resetForTest();
  useCardStore.setState({ rows: {}, details: {} });
  useSessionStore.setState({
    sessions: {
      'session-only': {
        agentSessionId: 'session-only',
        displayName: '독립 세션',
      } as Session,
    },
  });
  useUIStore.setState({
    selectedFolderPageId: null,
    selectedCardId: null,
    folderOverlayVisible: false,
    cardBoardExpanded: false,
    activeSessionId: null,
    focusEventId: null,
    initialCardSessionId: null,
    cardSessionSelectionHandled: false,
    sessionFolderResolution: null,
  });
  usePhoneRailActions.setState({ overrides: [] });
});

test('서버가 미소속으로 확인한 세션만 단독 채팅 안내를 렌더한다', () => {
  useUIStore.getState().openSessionOverlay('session-only');

  const screen = render(<FolderWorkspaceReadOverlay />);

  expect(screen.getByText('독립 세션')).toBeTruthy();
  expect(screen.getByText('이 세션은 폴더에 연결되어 있지 않아 세션 채팅만 표시합니다.')).toBeTruthy();
  expect(screen.queryByText(/캐시된 폴더 연결/)).toBeNull();
  expect(screen.getByTestId('overlay-chat')).toBeTruthy();
  expect(screen.getByTestId('overlay-chat').props.active).toBe(true);
  expect(screen.getByTestId('overlay-chat').props.minimumBottomPadding).toBeUndefined();
  expect(screen.queryByTestId('task-run-history')).toBeNull();
  expect(screen.getByLabelText('세션 패널 닫기')).toBeTruthy();
});

test('듀오 두 열의 단독 세션은 본문 닫기 대신 레일 닫기만 제공한다', async () => {
  mockWindowDimensions = { width: 951, height: 669, scale: 1, fontScale: 1 };
  mockInsets = { top: 0, bottom: 24, left: 0, right: 84 };
  useUIStore.getState().openSessionOverlay('session-only');
  const screen = render(<DuoSideBandContext.Provider value={true}><FolderWorkspaceReadOverlay /></DuoSideBandContext.Provider>);
  expect(screen.queryByLabelText('세션 패널 닫기')).toBeNull();
  const close = usePhoneRailActions.getState().overrides.at(-1)!.actions;
  expect(close.map(action => action.id)).toEqual(['close']);
  await act(async () => { await close[0].onPress(); });
  expect(useUIStore.getState().folderOverlayVisible).toBe(false);
});

test('카드 패널 프레임은 실제로 전달받은 하단 여백을 내부 ChatPane에 전달한다', () => {
  const screen = render(
    <CardPanelOverlayFrame visible width={TABLET_SHELL_LAYOUT.folderPane.maxWidth} onClose={jest.fn()} chatPaneMinimumBottomPadding={20}>
      <ChatPane active />
    </CardPanelOverlayFrame>,
  );

  expect(screen.getByTestId('overlay-chat').props.minimumBottomPadding).toBe(20);
});

test('카드 패널 시트는 전달받은 상단 오프셋만큼 시스템 영역 아래에서 시작한다', () => {
  const screen = render(
    <CardPanelOverlayFrame visible width={TABLET_SHELL_LAYOUT.folderPane.maxWidth} onClose={jest.fn()} sheetTop={82}>
      <ChatPane active />
    </CardPanelOverlayFrame>,
  );
  expect(StyleSheet.flatten(screen.getByTestId('task-workspace-sheet').props.style).top).toBe(82);
});

test('닫힌 카드 시트는 오른쪽 레일 칸을 포함해 화면 밖으로 이동한다', () => {
  const screen = render(
    <CardPanelOverlayFrame visible={false} width={585} sheetRight={84} onClose={jest.fn()}>
      <ChatPane active />
    </CardPanelOverlayFrame>,
  );
  const style = StyleSheet.flatten(screen.getByTestId('task-workspace-sheet').props.style);
  const translateX = style.transform[0].translateX as { __getValue?: () => number } | number;
  expect(style.right).toBe(84);
  expect(typeof translateX === 'number' ? translateX : translateX.__getValue?.()).toBe(669);
});

test('닫힌 카드 시트는 가장자리 뒤로 그림자를 비추지 않고, 열린 시트는 그림자를 유지한다', () => {
  const closed = render(
    <CardPanelOverlayFrame visible={false} width={585} sheetRight={84} onClose={jest.fn()}>
      <ChatPane active />
    </CardPanelOverlayFrame>,
  );
  expect(StyleSheet.flatten(closed.getByTestId('task-workspace-sheet').props.style).shadowOpacity).toBe(0);
  const open = render(
    <CardPanelOverlayFrame visible width={585} sheetRight={84} onClose={jest.fn()}>
      <ChatPane active />
    </CardPanelOverlayFrame>,
  );
  expect(StyleSheet.flatten(open.getByTestId('task-workspace-sheet').props.style).shadowOpacity).toBe(0.28);
});

test('상단 띠 레일 범위는 side band만 켜고 디바이스 판정은 유지한다', () => {
  function Probe({ testID }: { testID: string }) {
    return <View testID={testID} accessibilityLabel={`${useDuoSideBand()}|${useDeviceType()}`} />;
  }
  const screen = render(<SafeAreaInsetsContext.Provider value={{ top: 82, bottom: 24, left: 0, right: 0 }}>
    <DuoTopBandContext.Provider value>
      <Probe testID="outside-scope" />
      <DuoTopBandRailScope enabled><Probe testID="inside-scope" /></DuoTopBandRailScope>
    </DuoTopBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  const outside = screen.getByTestId('outside-scope').props.accessibilityLabel;
  const inside = screen.getByTestId('inside-scope').props.accessibilityLabel;
  expect(outside?.startsWith('false|')).toBe(true);
  expect(inside?.startsWith('true|')).toBe(true);
  expect(inside?.split('|')[1]).toBe(outside?.split('|')[1]);
});

test('상단 띠에서도 확대 보드 host는 오른쪽 레일을 켜지 않는다', () => {
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  mockInsets = { top: 82, bottom: 24, left: 0, right: 0 };
  useUIStore.getState().openSessionOverlay('session-only');
  useUIStore.setState({ cardBoardExpanded: true });
  const screen = render(<SafeAreaInsetsContext.Provider value={mockInsets}>
    <DuoTopBandContext.Provider value>
      <FolderWorkspaceReadOverlay host="board" />
    </DuoTopBandContext.Provider>
  </SafeAreaInsetsContext.Provider>);
  const sheet = StyleSheet.flatten(screen.getByTestId('task-workspace-sheet').props.style);
  expect(sheet.right).toBe(0);
  expect(usePhoneRailActions.getState().overrides).toHaveLength(0);
});

test('듀오 세로 메인의 확대 보드 안 폴더는 닫기와 폴더 단추를 유지한다', async () => {
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  mockInsets = { top: 82, bottom: 24, left: 0, right: 0 };
  useSessionStore.setState({ catalog: { folders: [{
    id: 'expanded-folder', name: '확대 보드 폴더', projectPageId: 'expanded-page', sortOrder: 0,
  }], sessions: {} } });
  const ref = React.createRef<CardBoardWorkspaceHandle>();
  const screen = render(<ThemeProvider value={DefaultTheme}>
    <SafeAreaInsetsContext.Provider value={mockInsets}>
      <DuoSideBandContext.Provider value={false}><DuoTopBandContext.Provider value>
        <DuoTopBandMainContext.Provider value>
          <CardBoardWorkspace ref={ref} api={null} externalHeader
            cardDisplay={{ includeCompleted: false, onChange: jest.fn() }} onOpen={jest.fn()} />
        </DuoTopBandMainContext.Provider>
      </DuoTopBandContext.Provider></DuoSideBandContext.Provider>
    </SafeAreaInsetsContext.Provider>
  </ThemeProvider>);
  await act(async () => { ref.current!.openExpanded(); });
  expect(useUIStore.getState().cardBoardExpanded).toBe(true);
  await act(async () => { useUIStore.getState().openFolderOverlay('expanded-page'); });
  const folder = within(screen.getByTestId('task-workspace-tablet-header'));
  expect(folder.getByLabelText('폴더 패널 닫기')).toBeTruthy();
  expect(folder.getByTestId('task-workspace-starred-toggle')).toBeTruthy();
  expect(folder.getByLabelText('폴더 메뉴')).toBeTruthy();
  expect(usePhoneRailActions.getState().overrides).toHaveLength(0);
  screen.unmount();
});

test('닫힌 overlay는 ChatPane mount 상태를 보존하되 active=false로 상세 연결을 막는다', () => {
  useUIStore.setState({
    activeSessionId: 'session-only',
    folderOverlayVisible: false,
  });

  const screen = render(<FolderWorkspaceReadOverlay />);

  expect(screen.getByTestId('overlay-chat')).toBeTruthy();
  expect(screen.getByTestId('overlay-chat').props.active).toBe(false);
});

test('cache miss 조회 중에는 거짓 미소속 문구 대신 중립 loading을 렌더한다', () => {
  useUIStore.getState().openResolvingSessionOverlay('session-only');

  const screen = render(<FolderWorkspaceReadOverlay />);

  expect(screen.getByTestId('session-task-loading')).toBeTruthy();
  expect(screen.getByText('폴더 연결을 확인하는 중입니다.')).toBeTruthy();
  expect(screen.queryByText(/연결되어 있지 않아/)).toBeNull();
});

test('resolver 실패는 재시도 가능한 오류로 격리한다', () => {
  useUIStore.getState().openSessionResolutionError('session-only', 17, '조회 실패', true);

  const screen = render(<FolderWorkspaceReadOverlay />);
  fireEvent.press(screen.getByTestId('session-task-retry'));

  expect(screen.getByText('조회 실패')).toBeTruthy();
  expect(retryPlannerSessionWorkspace).toHaveBeenCalledWith('session-only', 17, null);
  expect(screen.queryByText(/연결되어 있지 않아/)).toBeNull();
});

test('계약 위반처럼 재시도로 해소되지 않는 오류는 거짓 재시도 버튼을 숨긴다', () => {
  useUIStore.getState().openSessionResolutionError(
    'session-only',
    17,
    '앱과 서버의 업무 조회 규격이 맞지 않습니다. 앱 업데이트가 필요합니다.',
    false,
  );

  const screen = render(<FolderWorkspaceReadOverlay />);

  expect(screen.getByText('앱과 서버의 업무 조회 규격이 맞지 않습니다. 앱 업데이트가 필요합니다.'))
    .toBeTruthy();
  expect(screen.queryByTestId('session-task-retry')).toBeNull();
});

test('업무 오버레이 배경 닫기도 동일 close coordinator를 거친다', async () => {
  useUIStore.getState().openFolderOverlay('task-1');
  const screen = render(<FolderWorkspaceReadOverlay />);

  expect(screen.queryByTestId('task-workspace-backdrop-close')).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId('task-workspace-backdrop-close', { includeHiddenElements: true })); });

  expect(coordinateFolderWorkspaceClose).toHaveBeenCalledWith('task-1', expect.any(Function));
  expect(useUIStore.getState().folderOverlayVisible).toBe(false);
});

test('업무 오버레이 루트가 하위 콘텐츠보다 높은 modal 계층을 소유한다', () => {
  useUIStore.getState().openFolderOverlay('task-1');

  const screen = render(<FolderWorkspaceReadOverlay />);
  const overlay = screen.getByTestId('task-workspace-overlay');
  const style = StyleSheet.flatten(overlay.props.style);

  expect(style.position).toBe('absolute');
  expect(style.zIndex).toBeGreaterThan(0);
  expect(overlay.props.pointerEvents).toBe('auto');
});

test('피드에서 선택한 소속 세션은 담당 세션보다 우선하고 상세 지연 뒤에도 유지한다', async () => {
  const detail = cardDetail('card-feed', 'owner');
  useSessionStore.setState({ sessions: {
    owner: { agentSessionId: 'owner', displayName: '담당 세션' } as Session,
    child: { agentSessionId: 'child', displayName: '선택한 소속 세션' } as Session,
  } });
  useUIStore.getState().openCardOverlay('card-feed', 'child');

  const screen = render(<FolderWorkspaceReadOverlay />);
  expect(useUIStore.getState().activeSessionId).toBe('child');

  await act(async () => {
    useCardStore.getState().putDetail({ ...detail, card: { ...detail.card, title: '늦게 도착한 상세' } });
  });
  expect(useUIStore.getState().activeSessionId).toBe('child');

  await act(async () => {
    useUIStore.getState().openCardOverlay('card-feed', 'child-2');
  });
  expect(screen.getByTestId('overlay-card-detail')).toBeTruthy();
  expect(useUIStore.getState().activeSessionId).toBe('child-2');
});

test('피드 초기 세션을 소비한 뒤 수동 선택은 overlay 재마운트에도 유지한다', async () => {
  useCardStore.getState().putDetail(cardDetail('card-feed', 'owner'));
  useCardStore.getState().putDetail(cardDetail('card-owner', 'owner'));
  useUIStore.getState().openCardOverlay('card-feed', 'child');

  const firstMount = render(<FolderWorkspaceReadOverlay />);
  expect(useUIStore.getState().activeSessionId).toBe('child');

  await act(async () => useUIStore.getState().setActiveSessionId('owner'));
  expect(useUIStore.getState().activeSessionId).toBe('owner');

  firstMount.unmount();
  const afterRotation = render(<FolderWorkspaceReadOverlay />);

  expect(useUIStore.getState().activeSessionId).toBe('owner');

  afterRotation.unmount();
  await act(async () => useUIStore.getState().openCardOverlay('card-owner'));
  const normalOpen = render(<FolderWorkspaceReadOverlay />);
  expect(useUIStore.getState().activeSessionId).toBeNull();

  await act(async () => useUIStore.getState().setActiveSessionId('child'));
  normalOpen.unmount();
  render(<FolderWorkspaceReadOverlay />);

  expect(useUIStore.getState().activeSessionId).toBe('child');
});

test('일반 카드 열기는 담당 세션을 자동 선택하지 않는다', () => {
  useCardStore.getState().putDetail(cardDetail('card-owner', 'owner'));
  useUIStore.getState().openCardOverlay('card-owner');

  render(<FolderWorkspaceReadOverlay />);

  expect(useUIStore.getState()).toMatchObject({
    activeSessionId: null,
    initialCardSessionId: null,
  });
});

test('업무 오버레이 시트는 glassSoft 24pt 네 모서리와 둥근 shadow frame을 공유한다', () => {
  useUIStore.getState().openFolderOverlay('task-1');

  const screen = render(<FolderWorkspaceReadOverlay />);
  const surfaceStyle = StyleSheet.flatten(
    screen.getByTestId('task-workspace-sheet-surface').props.style,
  );
  const frameStyle = StyleSheet.flatten(
    screen.getByTestId('task-workspace-sheet').props.style,
  );

  expect(surfaceStyle).toEqual(expect.objectContaining({
    borderRadius: 24,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  }));
  expect(frameStyle).toEqual(expect.objectContaining({
    right: 0,
    top: 0,
    bottom: 0,
    borderRadius: 24,
  }));
});

test('업무 pane은 overlay 폭의 46%를 쓰되 좁고 넓은 iPad에서 clamp된다', () => {
  const metrics = TABLET_SHELL_LAYOUT.folderPane;

  expect(resolveFolderPaneWidth(700, metrics)).toBe(340);
  expect(resolveFolderPaneWidth(820, metrics)).toBe(377);
  expect(resolveFolderPaneWidth(920, metrics)).toBe(420);
});

test('카드 상세에서는 iPad 1210×834 overlay 안에서 카드와 채팅 pane을 각각 460pt로 나눈다', () => {
  mockWindowDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
  const detail = cardDetail('card-split-1210', 'owner');
  useCardStore.getState().putDetail(detail);
  useUIStore.getState().openCardOverlay(detail.card.id);
  const screen = render(<FolderWorkspaceReadOverlay />);
  expect(StyleSheet.flatten(screen.getByTestId('task-workspace-task-pane').props.style).width).toBe(460);
  expect(screen.getByTestId('task-workspace-chat-pane')).toBeTruthy();
});

test('카드 상세는 iPad 834×1210 overlay에서 한 열로 상세만 먼저 보여 준다', () => {
  mockWindowDimensions = { width: 834, height: 1210, scale: 1, fontScale: 1 };
  const detail = cardDetail('card-split-834', 'owner');
  useCardStore.getState().putDetail(detail);
  useUIStore.getState().openCardOverlay(detail.card.id);
  const screen = render(<FolderWorkspaceReadOverlay />);
  expect(screen.getByTestId('folder-workspace-single-panel')).toBeTruthy();
  expect(screen.getByTestId('task-workspace-task-pane')).toBeTruthy();
  expect(screen.queryByTestId('task-workspace-chat-pane')).toBeNull();
  mockWindowDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
});

test.each([[844, 390], [852, 393]])('아이폰 가로 %i×%i 카드 상세는 옛 문턱 640을 지켜 두 칸이다', (width, height) => {
  mockWindowDimensions = { width, height, scale: 1, fontScale: 1 };
  const detail = cardDetail(`card-phone-${width}`, 'owner');
  useCardStore.getState().putDetail(detail);
  useUIStore.getState().openCardOverlay(detail.card.id);
  const screen = render(<FolderWorkspaceReadOverlay />);
  expect(screen.getByTestId('task-workspace-task-pane')).toBeTruthy();
  expect(screen.getByTestId('task-workspace-chat-pane')).toBeTruthy();
});

test('듀오 두 열에서는 상세 닫기 외에 중복 채팅 닫기 액션을 두지 않는다', () => {
  mockWindowDimensions = { width: 951, height: 669, scale: 1, fontScale: 1 };
  const detail = cardDetail('card-duo-chat', 'session-only');
  useCardStore.getState().putDetail(detail);
  useUIStore.getState().openCardOverlay(detail.card.id);
  act(() => { useUIStore.getState().setActiveSessionId('session-only'); });
  const screen = render(<DuoSideBandContext.Provider value={true}><FolderWorkspaceReadOverlay /></DuoSideBandContext.Provider>);
  expect(screen.getByTestId('overlay-card-detail').props.extraRailActions).toBeUndefined();
});

test('듀오 단일 열 채팅은 상세가 있으면 뒤로, 단독 세션이면 닫기만 표시한다', () => {
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  useUIStore.getState().openCardOverlay('single-card', 'session-only');
  const screen = render(<DuoSideBandContext.Provider value={true}><FolderWorkspaceReadOverlay /></DuoSideBandContext.Provider>);
  expect(usePhoneRailActions.getState().overrides.at(-1)?.actions.map(action => action.id)).toEqual(['back']);
  screen.unmount();
  useUIStore.getState().openSessionOverlay('session-only');
  render(<DuoSideBandContext.Provider value={true}><FolderWorkspaceReadOverlay /></DuoSideBandContext.Provider>);
  expect(usePhoneRailActions.getState().overrides.at(-1)?.actions.map(action => action.id)).toEqual(['close']);
});

test('the native board sheet and inline root exclusively host the same overlay', () => {
  useUIStore.getState().openSessionOverlay('session-only');
  const screen = render(<><FolderWorkspaceReadOverlay /><FolderWorkspaceReadOverlay host="board" /></>);
  expect(screen.getAllByTestId('task-workspace-overlay')).toHaveLength(1);
  act(() => { useUIStore.getState().setCardBoardExpanded(true); });
  expect(screen.getAllByTestId('task-workspace-overlay')).toHaveLength(1);
  expect(screen.getByTestId('overlay-chat').props.active).toBe(true);
  act(() => { useUIStore.getState().setCardBoardExpanded(false); });
  expect(screen.getAllByTestId('task-workspace-overlay')).toHaveLength(1);
});

function cardDetail(id: string, assigneeSessionId: string | null) {
  return { card: cardFixture({ id, assigneeSessionId, assigneeKind: assigneeSessionId ? 'session' : 'agent' }), sessions: [{ agentSessionId: 'worker', displayName: '소속 작업', status: 'idle', createdAt: '', updatedAt: '' }], questions: [], reports: [], comments: [] };
}

test('카드 첫 열기는 소속 작업이 아닌 담당 대화를 기존 오른쪽 패널에 선택한다', () => {
  useUIStore.setState({ activeSessionId: 'previous' });
  useCardStore.getState().putDetail(cardDetail('card-owner', 'owner'));
  useUIStore.getState().openCardOverlay('card-owner');
  const screen = render(<FolderWorkspaceReadOverlay />);
  expect(screen.getByTestId('overlay-card-detail')).toBeTruthy();
  expect(screen.getByTestId('overlay-chat').props.active).toBe(true);
  expect(useUIStore.getState().activeSessionId).toBeNull();
});

test('카드 상세로 바꿔도 기존 오른쪽 ChatPane을 다시 마운트하지 않는다', async () => {
  useCardStore.getState().putDetail(cardDetail('card-chat-stability', 'owner'));
  useUIStore.getState().openSessionOverlay('session-only');
  const screen = render(<FolderWorkspaceReadOverlay />);
  expect(mockOverlayChatMounted).toHaveBeenCalledTimes(1);

  await act(async () => {
    useUIStore.getState().openCardOverlay('card-chat-stability');
    await Promise.resolve();
  });

  expect(screen.getByTestId('overlay-card-detail')).toBeTruthy();
  expect(screen.getByTestId('overlay-chat')).toBeTruthy();
  expect(mockOverlayChatMounted).toHaveBeenCalledTimes(1);
  expect(mockOverlayChatUnmounted).not.toHaveBeenCalled();
});

test('카드 담당 없으면 이전 대화를 비우고 이후 갱신은 자동 선택하지 않는다', async () => {
  useUIStore.setState({ activeSessionId: 'previous' });
  useUIStore.getState().openCardOverlay('card-empty');
  render(<FolderWorkspaceReadOverlay />);
  await act(async () => useCardStore.getState().putDetail(cardDetail('card-empty', null)));
  expect(useUIStore.getState().activeSessionId).toBeNull();
  await act(async () => useCardStore.getState().putDetail(cardDetail('card-empty', 'late-owner')));
  expect(useUIStore.getState().activeSessionId).toBeNull();
});

test('다른 카드는 자동으로 세션을 열지 않고 수동 선택은 상세 갱신으로 덮지 않는다', async () => {
  useCardStore.getState().putDetail(cardDetail('first', 'first-owner'));
  useCardStore.getState().putDetail(cardDetail('second', 'second-owner'));
  useUIStore.getState().openCardOverlay('first');
  render(<FolderWorkspaceReadOverlay />);
  expect(useUIStore.getState().activeSessionId).toBeNull();
  await act(async () => useUIStore.getState().openCardOverlay('second'));
  expect(useUIStore.getState().activeSessionId).toBeNull();
  await act(async () => useUIStore.getState().setActiveSessionId('manual'));
  await act(async () => useCardStore.getState().putDetail(cardDetail('second', 'second-owner')));
  expect(useUIStore.getState().activeSessionId).toBe('manual');
  await act(async () => useUIStore.getState().closeFolderOverlay());
  await act(async () => useUIStore.getState().openCardOverlay('second'));
  expect(useUIStore.getState().activeSessionId).toBeNull();
});

test('세션 담당이 아닌 카드의 소속 세션이나 불일치 ID를 자동 선택하지 않는다', () => {
  const detail = cardDetail('agent-only', 'worker');
  detail.card.assigneeKind = 'agent';
  useCardStore.getState().putDetail(detail);
  useUIStore.setState({ activeSessionId: 'previous' });
  useUIStore.getState().openCardOverlay(detail.card.id);
  render(<FolderWorkspaceReadOverlay />);
  expect(useUIStore.getState().activeSessionId).toBeNull();
});

test('단독 세션은 780 미만 단일 열에서도 대화를 바로 보여 준다', () => {
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  useUIStore.getState().openSessionOverlay('session-only');

  const screen = render(<FolderWorkspaceReadOverlay />);

  expect(screen.getByTestId('folder-workspace-single-panel')).toBeTruthy();
  expect(screen.getByTestId('task-workspace-chat-pane')).toBeTruthy();
  expect(screen.queryByTestId('task-workspace-task-pane')).toBeNull();
  mockWindowDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
});

test('카드 오버레이는 780 미만에서 상세만 먼저 보여 준다', () => {
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  useCardStore.getState().putDetail(cardDetail('card-single', null));
  useUIStore.getState().openCardOverlay('card-single');

  const screen = render(<FolderWorkspaceReadOverlay />);

  expect(screen.getByTestId('folder-workspace-single-panel')).toBeTruthy();
  expect(screen.getByTestId('task-workspace-task-pane')).toBeTruthy();
  expect(screen.queryByTestId('task-workspace-chat-pane')).toBeNull();
  mockWindowDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
});

test('가로 레일 모드(오른쪽 안전 여백 84)에서는 두 열을 유지한다', () => {
  mockWindowDimensions = { width: 951, height: 669, scale: 1, fontScale: 1 };
  mockInsets = { top: 0, bottom: 24, left: 0, right: 84 };
  useUIStore.getState().openSessionOverlay('session-only');

  const screen = render(<FolderWorkspaceReadOverlay />);

  expect(screen.queryByTestId('folder-workspace-single-panel')).toBeNull();
  expect(screen.getByTestId('task-workspace-chat-pane')).toBeTruthy();
  mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
  mockWindowDimensions = { width: 1210, height: 834, scale: 1, fontScale: 1 };
});


import { LayoutContinuityProvider, useLayoutContinuity } from '../../../navigation/LayoutContinuityContext';
test('single-panel back synchronously records detail and clears only the explicit selection flag', () => {
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  useUIStore.getState().openCardOverlay('back-step', 'session-only');
  let memory!: ReturnType<typeof useLayoutContinuity>;
  function Capture() { memory = useLayoutContinuity(); return null; }
  const screen = render(<LayoutContinuityProvider><Capture /><FolderWorkspaceReadOverlay /></LayoutContinuityProvider>);
  const key = JSON.stringify(['folder-overlay', 'back-step']);
  expect(memory.getViewState(key)).toBe('chat');
  fireEvent.press(screen.getByTestId('folder-workspace-step-back'));
  expect(memory.getViewState(key)).toBe('detail');
  expect(useUIStore.getState()).toMatchObject({ activeSessionId: 'session-only', overlaySessionExplicit: false });
  expect(screen.getByTestId('task-workspace-task-pane')).toBeTruthy();
});

test('a new explicit session request shows chat after returning to the same card detail', () => {
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  useUIStore.getState().openCardOverlay('reopen-step', 'session-only');
  let memory!: ReturnType<typeof useLayoutContinuity>;
  function Capture() { memory = useLayoutContinuity(); return null; }
  const screen = render(<LayoutContinuityProvider><Capture /><FolderWorkspaceReadOverlay /></LayoutContinuityProvider>);
  const key = JSON.stringify(['folder-overlay', 'reopen-step']);
  fireEvent.press(screen.getByTestId('folder-workspace-step-back'));
  expect(memory.getViewState(key)).toBe('detail');
  expect(useUIStore.getState()).toMatchObject({ initialCardSessionId: null, overlaySessionExplicit: false });
  act(() => { useUIStore.getState().openCardOverlay('reopen-step', 'session-only'); });
  expect(memory.getViewState(key)).toBe('chat');
  expect(screen.getByTestId('task-workspace-chat-pane')).toBeTruthy();
});

test('folder detail survives portrait-landscape-portrait after leaving its session', () => {
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  useUIStore.getState().openFolderOverlay('folder-rotation', 'session-only');
  let memory!: ReturnType<typeof useLayoutContinuity>;
  function Capture() { memory = useLayoutContinuity(); return null; }
  const shell = () => <LayoutContinuityProvider><Capture /><FolderWorkspaceReadOverlay /></LayoutContinuityProvider>;
  const screen = render(shell());
  const key = JSON.stringify(['folder-overlay', 'folder-rotation']);
  expect(screen.getByTestId('task-workspace-chat-pane')).toBeTruthy();
  fireEvent.press(screen.getByTestId('folder-workspace-step-back'));
  expect(memory.getViewState(key)).toBe('detail');
  expect(useUIStore.getState()).toMatchObject({ activeSessionId: 'session-only', overlaySessionExplicit: false });
  mockWindowDimensions = { width: 951, height: 669, scale: 1, fontScale: 1 };
  screen.rerender(shell());
  expect(screen.queryByTestId('folder-workspace-single-panel')).toBeNull();
  mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  screen.rerender(shell());
  expect(screen.getByTestId('folder-workspace-single-panel')).toBeTruthy();
  expect(screen.getByTestId('task-workspace-task-pane')).toBeTruthy();
  expect(screen.queryByTestId('task-workspace-chat-pane')).toBeNull();
  expect(memory.getViewState(key)).toBe('detail');
});
