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

test.each([1, 2])('폰 작업대에서 열린 질문 %i개 중 하나에 답한다', async count => {
  mockRealDetail = true;
  mockDesk.markSeen.mockClear();
  const first = cardFixture({ id: 'one', title: '첫 질문', status: 'blocked', blockedKind: 'question' });
  const second = cardFixture({ id: 'two', title: '다음 질문', status: 'blocked', blockedKind: 'question' });
  mockDesk.cards = [first, second];
  const question = { id: 'q1', cardId: 'one', sessionId: 's1', text: '선택해 주세요', options: ['파랑', '빨강'], answer: null, askedAt: '' };
  const questions = [question, { ...question, id: 'q2', text: '둘째 질문', options: ['초록'] }].slice(0, count);
  let saved = false;
  const answeredCard = count === 1 ? { ...first, status: 'running', blockedKind: null } : first;
  mockApi = {
    getCard: jest.fn(async (id: string) => ({
      card: id === 'one' ? (saved ? answeredCard : first) : second,
      questions: id === 'one' ? questions.slice(saved ? 1 : 0) : [],
      reports: [], sessions: [],
    })),
    answerCardQuestion: jest.fn(async () => {
      saved = true;
      return { card: answeredCard };
    }),
  };
  useSettingsStore.setState({ serverUrl: 'https://card.example' });
  const navigation = { goBack: jest.fn(), navigate: jest.fn(), setParams: jest.fn(), getParent: () => null };
  const screen = render(<PhonePersistentCardDetail navigation={navigation} route={{ params: { cardId: 'one' } }} />);
  await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑')).toBeTruthy());
  fireEvent.press(within(screen.getByTestId('card-decide-bar')).getByLabelText('파랑'));
  await waitFor(() => expect(mockApi.answerCardQuestion).toHaveBeenCalled());
  await waitFor(() => expect(mockApi.getCard.mock.calls.length).toBeGreaterThan(1));
  if (count === 1) {
    await waitFor(() => expect(screen.getByText(/다음 질문/)).toBeTruthy());
    expect(mockDesk.markSeen).toHaveBeenCalledWith('two');
  } else {
    await waitFor(() => expect(within(screen.getByTestId('card-decide-bar')).getByLabelText('초록')).toBeTruthy());
    expect(screen.getByText(/첫 질문/)).toBeTruthy();
    expect(mockDesk.markSeen).not.toHaveBeenCalledWith('two');
  }
  expect(mockDesk.markSeen).toHaveBeenCalledWith('one');
  expect(navigation.navigate).not.toHaveBeenCalled();
  mockRealDetail = false;
});
