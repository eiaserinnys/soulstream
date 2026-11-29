import { fireEvent, render } from '@testing-library/react-native';
import { CardProgress } from '../CardProgress';

it('shows more only when measured progress text exceeds three lines', () => {
  const screen = render(<CardProgress latest entries={[
    { sessionId: 's', eventId: 1, startedAt: '2026-01-01T00:00:00Z', at: '2026-01-01T00:00:00Z', text: '짧은 경과', truncated: false },
    { sessionId: 's', eventId: 2, startedAt: '2026-01-01T00:00:00Z', at: '2026-01-01T00:00:00Z', text: '긴 경과', truncated: false },
  ]} />);
  const measures = screen.getAllByTestId('card-text-measure', { includeHiddenElements: true });
  fireEvent(measures[0], 'textLayout', { nativeEvent: { lines: [{}, {}] } });
  fireEvent(measures[1], 'textLayout', { nativeEvent: { lines: [{}, {}, {}, {}] } });
  expect(screen.getAllByLabelText('경과 더 보기')).toHaveLength(1);
  fireEvent.press(screen.getByLabelText('경과 더 보기'));
  expect(screen.getByLabelText('경과 접기')).toBeTruthy();
});
