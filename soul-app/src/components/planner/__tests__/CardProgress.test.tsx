import { fireEvent, render } from '@testing-library/react-native';
import { CardProgress } from '../CardProgress';

jest.mock('../PlannerMarkdownText', () => ({ PlannerMarkdownText: ({ markdown }: { markdown: string }) => require('react').createElement(require('react-native').Text, null, markdown) }));

it('경과 줄을 누르면 전문만 펼치고 다시 누르면 한 줄로 돌아간다', () => {
  const screen = render(<CardProgress entries={[
    { sessionId: 's', eventId: 7, startedAt: '2026-01-01T00:00:00Z', at: '2026-01-01T00:00:00Z', text: '진행 내용 전문', truncated: false },
  ]} />);
  const row = screen.getByTestId('card-progress-row-7');
  expect(screen.getByTestId('card-progress-preview-7')).toBeTruthy();
  fireEvent.press(row);
  expect(screen.queryByTestId('card-progress-preview-7')).toBeNull();
  expect(screen.getByText('진행 내용 전문')).toBeTruthy();
  fireEvent.press(row);
  expect(screen.getByTestId('card-progress-preview-7')).toBeTruthy();
});

it('경과 오류의 재시도 단추를 표시한다', () => {
  const { CardProgressError } = require('../CardProgressError');
  const retry = jest.fn();
  const screen = render(<CardProgressError onRetry={retry} />);
  fireEvent.press(screen.getByLabelText('경과 다시 시도'));
  expect(retry).toHaveBeenCalled();
});

it('영어 설정에서 잘린 경과와 재시도 문구를 표시한다', async () => {
  const { act } = require('@testing-library/react-native');
  const { appI18n } = require('../../../i18n/appI18n');
  const { CardProgressError } = require('../CardProgressError');
  await act(async () => { await appI18n.changeLanguage('en'); });
  try {
    const screen = render(<><CardProgress entries={[{ sessionId: 's', eventId: 1, startedAt: '', at: '', text: 'Update', truncated: true }]} /><CardProgressError onRetry={() => {}} /></>);
    fireEvent.press(screen.getByTestId('card-progress-row-1'));
    expect(screen.getByText('Some content was truncated.')).toBeTruthy();
    expect(screen.getByText('Could not load progress.')).toBeTruthy();
    expect(screen.getByLabelText('Retry progress')).toBeTruthy();
  } finally {
    await act(async () => { await appI18n.changeLanguage('ko'); });
  }
});
