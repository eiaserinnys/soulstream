import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { CARD_COMPLETION_UNDO_MS } from '../../../../../packages/wire-schema/src/persistent_report';
import { CardDecideBar } from '../CardDecideBar';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('../../persistent/UndoCountdownRing', () => ({ UndoCountdownRing: () => null }));

const card = { id: 'card-1', status: 'review', blockedKind: null, version: 1 } as any;
const createApi = () => ({ getCard: jest.fn().mockResolvedValue({ card: { ...card, version: 9 } }),
  setCardStatus: jest.fn().mockResolvedValue({ card: { ...card, status: 'done' } }),
  updateCard: jest.fn().mockResolvedValue({ card }) });

test('완료를 되돌리면 요청하지 않고 시간이 지나면 한 번 요청한다', async () => {
  jest.useFakeTimers();
  const api = createApi();
  const screen = render(<CardDecideBar api={api as any} card={card} sessions={[]} onInstruct={() => {}} />);
  fireEvent.press(screen.getByText('완료'));
  fireEvent.press(screen.getByText('되돌리기'));
  await act(async () => { jest.advanceTimersByTime(CARD_COMPLETION_UNDO_MS); });
  expect(api.setCardStatus).not.toHaveBeenCalled();
  fireEvent.press(screen.getByText('완료'));
  await act(async () => { jest.advanceTimersByTime(CARD_COMPLETION_UNDO_MS); });
  expect(api.setCardStatus).toHaveBeenCalledTimes(1);
  screen.unmount();
  jest.useRealTimers();
});

test('미루기는 최신 카드 판 번호로 저장한다', async () => {
  const api = createApi();
  const screen = render(<CardDecideBar api={api as any} card={card} sessions={[]} onInstruct={() => {}} />);
  fireEvent.press(screen.getByText('미루기'));
  fireEvent.press(screen.getByText('1시간 뒤'));
  await waitFor(() => expect(api.updateCard).toHaveBeenCalledWith('card-1', expect.objectContaining({ snoozedUntil: expect.any(String) }), 9, expect.any(String)));
});
