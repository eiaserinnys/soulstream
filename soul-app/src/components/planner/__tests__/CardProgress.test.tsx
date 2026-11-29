import { act, fireEvent, render } from '@testing-library/react-native';
import { appI18n } from '../../../i18n/appI18n';
import { CardProgress } from '../CardProgress';
import { CardProgressError } from '../CardProgressError';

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

it('shows progress and retry controls in the selected app language', async () => {
  await act(async () => { await appI18n.changeLanguage('en'); });
  try {
    const screen = render(<>
      <CardProgress latest entries={[
        { sessionId: 's', eventId: 1, startedAt: '2026-01-01T00:00:00Z', at: '2026-01-01T00:00:00Z', text: 'Update', truncated: true },
      ]} />
      <CardProgressError onRetry={() => {}} />
    </>);
    expect(screen.getByLabelText('Progress (1)')).toBeTruthy();
    expect(screen.getByText('Some content was truncated.')).toBeTruthy();
    expect(screen.getByText('Could not load progress.')).toBeTruthy();
    expect(screen.getByLabelText('Retry progress')).toBeTruthy();
  } finally {
    await act(async () => { await appI18n.changeLanguage('ko'); });
  }
});
