jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
let mockDeviceType = 'tabletLandscape';
let mockWindowDimensions = { width: 1024, height: 1366, scale: 1, fontScale: 1 };
let mockOpenedSession = 'selected-session';
jest.mock('../../../theme/useDeviceType', () => ({ useDeviceType: () => mockDeviceType,
  deviceTypeToBaseKey: (device: string) => device === 'phone' ? 'phone' : 'tablet' }));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindowDimensions }));
jest.mock('../../cardDesk/CardDeskList', () => ({ CardDeskList: () => null }));
jest.mock('../../planner/CardDetailSheet', () => ({ CardDetailContent: (props: any) => {
  const { View, Pressable } = require('react-native');
  return <View testID="overlay-card-detail">{props.headerLeading}<Pressable testID="open-card-session" onPress={() => props.onOpenSession?.(mockOpenedSession)} /></View>;
} }));
jest.mock('../../planner/FolderWorkspaceReadOverlay', () => ({
  CardPanelOverlayFrame: ({ children, chatPaneMinimumBottomPadding, sheetTop, sheetRight, width, direction }: any) => {
    const { View } = require('react-native');
    return <View testID="overlay-frame" {...{ chatPaneMinimumBottomPadding, sheetTop, sheetRight, width, direction }}>{children}</View>;
  },
  DuoTopBandRailScope: ({ children }: any) => children,
  CardConversationPane: (props: any) => { const { View, Pressable } = require('react-native'); return <View testID="overlay-chat-pane" {...props}><Pressable testID="close-card-session" onPress={props.onClose} /></View>; },
}));
import { fireEvent, render } from '@testing-library/react-native';
import { PersistentSessionCardOverlay } from '../PersistentSessionCardOverlay';
import { useUIStore } from '../../../store/uiStore';

const api = {} as any;
const cardDesk = { cards: [], unreadIds: new Set<string>(), markSeen: jest.fn(), markAllSeen: jest.fn(), ready: true,
  loading: false, error: null, refresh: jest.fn() };
const props = { api, cardId: 'card-1', sessionId: 'pas-1', cardDesk, onSelectCard: jest.fn(), bottomSafeAreaInset: 20, onClose: jest.fn() };
beforeEach(() => { mockDeviceType = 'tabletLandscape'; mockWindowDimensions = { width: 1024, height: 1366, scale: 1, fontScale: 1 }; mockOpenedSession = 'selected-session'; useUIStore.setState({ activeSessionId: 'pas-1' }); });

test('iPad 상세는 세션 칸을 닫고 열기 동작과 하단 안전 영역을 제공한다', () => {
  const screen = render(<PersistentSessionCardOverlay {...props} />);
  expect(screen.getByTestId('overlay-card-detail')).toBeTruthy();
  expect(screen.queryByTestId('overlay-chat-pane')).toBeNull();
  fireEvent.press(screen.getByTestId('open-card-session'));
  expect(screen.getByTestId('overlay-chat-pane').props.sessionId).toBe('selected-session');
  expect(screen.getByTestId('overlay-chat-pane').props.ownsSessionConnection).toBe(true);
  expect(screen.getByTestId('overlay-chat-pane').props.active).toBe(true);
  expect(screen.getByTestId('overlay-frame').props.chatPaneMinimumBottomPadding).toBe(20);
  expect(useUIStore.getState().activeSessionId).toBe('pas-1');
});
test('상단 띠가 있는 화면의 시트 오프셋을 카드 프레임에 전달한다', () => {
  const screen = render(<PersistentSessionCardOverlay {...props} bottomSafeAreaInset={0} sheetTop={82} />);
  expect(screen.getByTestId('overlay-frame').props.sheetTop).toBe(82);
});
test('안쪽 세로 레일 밴드는 카드 상세를 한 칸으로 열고 세션에서 돌아온다', () => {
  mockDeviceType = 'tabletPortrait'; mockWindowDimensions = { width: 669, height: 951, scale: 1, fontScale: 1 };
  const screen = render(<PersistentSessionCardOverlay {...props} bottomSafeAreaInset={0} railBand />);
  expect(screen.queryByTestId('overlay-chat-pane')).toBeNull();
  expect(screen.getByTestId('overlay-card-detail')).toBeTruthy();
  expect(screen.getByTestId('overlay-frame').props).toMatchObject({ width: 585, sheetRight: 84, direction: 'row' });
  fireEvent.press(screen.getByTestId('open-card-session'));
  expect(screen.getByTestId('overlay-chat-pane').props.sessionId).toBe('selected-session');
  expect(screen.getByTestId('overlay-chat-pane').props.ownsSessionConnection).toBe(true);
  expect(screen.getByTestId('overlay-card-detail')).toBeTruthy();
  expect(screen.getByTestId('card-desk-drawer-button')).toBeTruthy();
  fireEvent.press(screen.getByTestId('close-card-session'));
  expect(screen.getByTestId('overlay-card-detail')).toBeTruthy();
});
test('PAS 자신의 대화를 열면 배경이 연결을 소유한다', () => {
  mockOpenedSession = 'pas-1';
  const screen = render(<PersistentSessionCardOverlay {...props} />);
  fireEvent.press(screen.getByTestId('open-card-session'));
  expect(screen.getByTestId('overlay-chat-pane').props.sessionId).toBe('pas-1');
  expect(screen.getByTestId('overlay-chat-pane').props.ownsSessionConnection).toBe(false);
});
test('iPhone에서는 태블릿 카드 패널 오버레이를 렌더하지 않는다', () => {
  mockDeviceType = 'phone';
  const screen = render(<PersistentSessionCardOverlay {...props} />);
  expect(screen.queryByTestId('overlay-frame')).toBeNull();
  expect(screen.queryByTestId('overlay-chat-pane')).toBeNull();
});
test('담당 세션이 없을 때도 카드 상세를 열고 세션 선택을 기다린다', () => {
  const screen = render(<PersistentSessionCardOverlay {...props} />);
  expect(screen.getByTestId('overlay-card-detail')).toBeTruthy();
  expect(screen.queryByTestId('overlay-chat-pane')).toBeNull();
});
