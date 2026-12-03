jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true, useFocusEffect: jest.fn(), usePreventRemove: jest.fn() }));
jest.mock('../PersistentSessionContext', () => ({ useCardDeskVisibility: jest.fn(), useOptionalPersistentSessionHost: () => ({ cardDesk: mockDesk }) }));
let mockRealDetail = false;
let mockApi: any;
jest.mock('../../api/client', () => ({ createApiClient: () => mockApi }));
jest.mock('../../components/events/CopyableAssistantMarkdown', () => ({ CopyableAssistantMarkdown: () => null }));
jest.mock('../../components/planner/PlannerMarkdownText', () => ({ PlannerMarkdownText: ({ markdown }: any) => require('react').createElement(require('react-native').Text, null, markdown) }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));
jest.mock('../../components/planner/CardDetailSheet', () => ({ CardDetailContent: (props: any) => {
  if (mockRealDetail) return require('react').createElement(jest.requireActual('../../components/planner/CardDetailSheet').CardDetailContent, props);
  const { cardId, headerLeading } = props;
  const { View, Text } = require('react-native');
  return <View>{headerLeading}<Text testID="phone-card-detail">{cardId}</Text></View>;
} }));
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { cardFixture } from '../../test-support/cards';
import { PhonePersistentCardDetail } from '../PhoneContentScreens';
import { useSettingsStore } from '../../store/settingsStore';
const mockDesk = { cards: [cardFixture({ id: 'one', status: 'running', title: '첫 카드' }), cardFixture({ id: 'two', status: 'running', title: '둘째 카드' })], unreadIds: new Set(['two']), markSeen: jest.fn(), markAllSeen: jest.fn() };

test('PAS에서 연 폰 작업대는 같은 화면에서 카드를 바꾼다', async () => {
  const navigation = { goBack: jest.fn(), navigate: jest.fn(), setParams: jest.fn(), getParent: () => null };
  const screen = render(<PhonePersistentCardDetail navigation={navigation} route={{ params: { cardId: 'one' } }} />);
  expect(screen.getByTestId('phone-card-detail').props.children).toBe('one');
  fireEvent.press(screen.getByTestId('card-desk-drawer-button'));
  await waitFor(() => expect(screen.getByText('둘째 카드')).toBeTruthy());
  fireEvent.press(screen.getByTestId('card-desk-row-two'));
  expect(screen.getByTestId('phone-card-detail').props.children).toBe('two');
  expect(mockDesk.markSeen).toHaveBeenCalledWith('two');
  expect(navigation.navigate).not.toHaveBeenCalled();
  expect(screen.queryByTestId('card-desk-drawer')).toBeNull();
});

test('질문 선택지를 성공적으로 답하면 폰 작업대의 같은 화면에서 다음 결재 카드로 이동한다', async () => {
  mockRealDetail = true;
  mockDesk.markSeen.mockClear();
  const first = cardFixture({ id: 'one', title: '첫 질문', status: 'blocked', blockedKind: 'question' });
  const second = cardFixture({ id: 'two', title: '다음 검수', status: 'review' });
  mockDesk.cards = [first, second];
  const question = { id: 'q1', cardId: 'one', sessionId: 's1', text: '선택해 주세요', options: ['파랑', '빨강'], answer: null, askedAt: '' };
  mockApi = { getCard: jest.fn(async (id: string) => ({ card: id === 'one' ? first : second, questions: id === 'one' ? [question] : [], reports: [], sessions: [] })),
    answerCardQuestion: jest.fn().mockResolvedValue({ card: first }) };
  useSettingsStore.setState({ serverUrl: 'https://card.example' });
  const navigation = { goBack: jest.fn(), navigate: jest.fn(), setParams: jest.fn(), getParent: () => null };
  const screen = render(<PhonePersistentCardDetail navigation={navigation} route={{ params: { cardId: 'one' } }} />);
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy());
  fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑'));
  await waitFor(() => expect(mockApi.answerCardQuestion).toHaveBeenCalled());
  await waitFor(() => expect(mockDesk.markSeen).toHaveBeenCalledWith('two'));
  await waitFor(() => expect(screen.getByText(/다음 검수/)).toBeTruthy());
  expect(mockApi.answerCardQuestion).toHaveBeenCalled();
  expect(mockDesk.markSeen).toHaveBeenCalledWith('one');
  expect(mockDesk.markSeen).toHaveBeenCalledWith('two');
  expect(navigation.navigate).not.toHaveBeenCalled();
  mockRealDetail = false;
});
