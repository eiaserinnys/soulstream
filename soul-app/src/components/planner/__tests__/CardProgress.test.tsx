import { act, fireEvent, render, within } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import { EnrichedMarkdownText } from 'react-native-enriched-markdown';
import { appI18n } from '../../../i18n/appI18n';
import { CardProgress } from '../CardProgress';
import { CardProgressError } from '../CardProgressError';

jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));

const url = 'https://example.com/';
const entry = (text: string, truncated = false) => ({
  sessionId: 's', eventId: 7, startedAt: '2026-01-01T00:00:00Z', at: '2026-01-01T00:00:00Z', text, truncated,
});

function measure(screen: ReturnType<typeof render>, lines: number) {
  fireEvent(screen.getByTestId('card-text-measure', { includeHiddenElements: true }), 'textLayout', {
    nativeEvent: { lines: Array.from({ length: lines }, () => ({})) },
  });
}

it('짧은 경과는 누름과 표시 없이 마크다운 전문과 링크를 보인다', async () => {
  const text = `[검수 자료](${url})를 확인했습니다.`;
  const screen = render(<CardProgress entries={[entry(text)]} />);
  measure(screen, 3);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText('더 보기')).toBeNull();
  const markdown = screen.UNSAFE_getByType(EnrichedMarkdownText);
  expect(markdown.props.markdown).toBe(text);
  await act(async () => fireEvent(markdown, 'linkPress', { url }));
  expect(WebBrowser.openBrowserAsync).toHaveBeenLastCalledWith(url);
});

it('긴 경과는 3줄과 전문을 오가고 전문 링크를 눌러도 접히지 않는다', async () => {
  const text = `첫 줄\n둘째 줄\n셋째 줄\n[검수 자료](${url})를 확인했습니다.`;
  const scroll = jest.fn();
  const screen = render(<CardProgress entries={[entry(text, true)]} onToggleExpanded={scroll} />);
  measure(screen, 4);
  const toggle = () => screen.getByTestId('card-progress-toggle-7');
  const body = () => within(screen.getByTestId('card-progress-body-7'));
  expect(toggle().props.accessibilityState.expanded).toBe(false);
  expect(body().getByText(text).props.numberOfLines).toBe(3);
  expect(screen.getByText('더 보기')).toBeTruthy();
  fireEvent.press(toggle());
  expect(toggle().props.accessibilityState.expanded).toBe(true);
  expect(screen.getByText('접기')).toBeTruthy();
  const markdown = body().UNSAFE_getByType(EnrichedMarkdownText);
  expect(markdown.props.markdown).toBe(text);
  await act(async () => fireEvent(markdown, 'linkPress', { url }));
  expect(WebBrowser.openBrowserAsync).toHaveBeenLastCalledWith(url);
  expect(toggle().props.accessibilityState.expanded).toBe(true);
  fireEvent.press(toggle());
  expect(toggle().props.accessibilityState.expanded).toBe(false);
  expect(body().getByText(text).props.numberOfLines).toBe(3);
  expect(scroll).toHaveBeenCalledTimes(2);
});

it('경과 오류의 재시도 단추를 표시한다', () => {
  const retry = jest.fn();
  const screen = render(<CardProgressError onRetry={retry} />);
  fireEvent.press(screen.getByLabelText('경과 다시 시도'));
  expect(retry).toHaveBeenCalled();
});

it('영어 설정에서 잘린 경과와 재시도 문구를 표시한다', async () => {
  await act(async () => { await appI18n.changeLanguage('en'); });
  try {
    const screen = render(<><CardProgress entries={[entry('Update', true)]} /><CardProgressError onRetry={() => {}} /></>);
    measure(screen, 4);
    expect(screen.queryByText('Some content was truncated.')).toBeNull();
    fireEvent.press(screen.getByTestId('card-progress-toggle-7'));
    expect(screen.getByText('Some content was truncated.')).toBeTruthy();
    expect(screen.getByText('Could not load progress.')).toBeTruthy();
    expect(screen.getByLabelText('Retry progress')).toBeTruthy();
  } finally {
    await act(async () => { await appI18n.changeLanguage('ko'); });
  }
});
