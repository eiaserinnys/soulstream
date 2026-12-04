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
  expect(body().getByText('첫 줄\n둘째 줄\n셋째 줄\n검수 자료를 확인했습니다.').props.numberOfLines).toBe(3);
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
  expect(body().getByText('첫 줄\n둘째 줄\n셋째 줄\n검수 자료를 확인했습니다.').props.numberOfLines).toBe(3);
  expect(scroll).toHaveBeenCalledTimes(2);
});

it('접힌 경과는 마크다운 기호와 빈 줄 없이 표시하고 같은 평문으로 잰다', () => {
  const text = `# **통과야.**\n\n- __대상:__ PR \`2612\`\n* [검수 자료](${url})와 nl_내러티브, snake_case, a*b*c\n1. 목록 항목\n> 인용\n그림 ![캡처](${url}image.png) 확인`;
  const screen = render(<CardProgress entries={[entry(text)]} />);
  measure(screen, 6);
  const preview = within(screen.getByTestId('card-progress-toggle-7')).getByText(/통과야/);
  expect(preview.props.children).toBe('통과야.\n대상: PR 2612\n검수 자료와 nl_내러티브, snake_case, a*b*c\n목록 항목\n인용\n그림 캡처 확인');
  expect(screen.getByTestId('card-text-measure', { includeHiddenElements: true }).props.children).toBe(preview.props.children);
  expect(preview.props.numberOfLines).toBe(3);
  measure(screen, 3);
  expect(screen.queryByTestId('card-progress-toggle-7')).toBeNull();
  expect(screen.UNSAFE_getAllByType(EnrichedMarkdownText)[0].props.markdown).toContain('# **통과야.**');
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
