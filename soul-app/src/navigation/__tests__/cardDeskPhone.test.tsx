jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true, useFocusEffect: jest.fn(), usePreventRemove: jest.fn() }));
jest.mock('../PersistentSessionContext', () => ({ useCardDeskVisibility: jest.fn(), useOptionalPersistentSessionHost: () => ({ cardDesk: mockDesk }) }));
jest.mock('../../components/planner/CardDetailSheet', () => ({ CardDetailContent: ({ cardId, headerLeading }: any) => {
  const { View, Text } = require('react-native');
  return <View>{headerLeading}<Text testID="phone-card-detail">{cardId}</Text></View>;
} }));
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { cardFixture } from '../../test-support/cards';
import { PhonePersistentCardDetail } from '../PhoneContentScreens';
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
