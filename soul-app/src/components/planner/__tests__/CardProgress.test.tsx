jest.mock('react-native-enriched-markdown', () => ({ EnrichedMarkdownText: (props: any) => require('react').createElement(require('react-native').Text, { ...props, testID: 'markdown' }, props.markdown) }));

import { act, fireEvent, render, within } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import { EnrichedMarkdownText } from 'react-native-enriched-markdown';
import { appI18n } from '../../../i18n/appI18n';
import { ContentLinkImageContext } from '../../../navigation/ContentLinkContexts';
import { useSettingsStore } from '../../../store/settingsStore';
import { cardFixture } from '../../../test-support/cards';
import { CardProgress } from '../CardProgress';
import { CardTimeline } from '../CardTimeline';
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

it('opens a file link in progress text of three lines or fewer without show more', () => {
  useSettingsStore.setState({ serverUrl: 'https://soulstream.test' });
  const openAttachment = jest.fn();
  const screen = render(<ContentLinkImageContext.Provider value={{ openImage: jest.fn(), openAttachment, closeAttachment: jest.fn() }}>
    <CardProgress entries={[
      { sessionId: 'writer-session', eventId: 1, startedAt: '2026-01-01T00:00:00Z', at: '2026-01-01T00:00:00Z', text: '[짧은 글](docs/short.md)', truncated: false },
    ]} />
  </ContentLinkImageContext.Provider>);
  fireEvent(screen.getByTestId('card-text-measure', { includeHiddenElements: true }), 'textLayout', { nativeEvent: { lines: [{}] } });
  expect(screen.queryByLabelText('더 보기')).toBeNull();
  act(() => { screen.getByTestId('markdown').props.onLinkPress({ url: 'docs/short.md' }); });
  expect(openAttachment.mock.calls.map(([view]) => [view.name, view.readContext.id])).toEqual([['short.md', 'writer-session']]);
});

it('opens a progress file link in the writing session, or the assignee session when the entry has none', () => {
  useSettingsStore.setState({ serverUrl: 'https://soulstream.test' });
  const openAttachment = jest.fn();
  const card = cardFixture({ id: 'link-card', request: '지시', assigneeSessionId: 'assignee-session' });
  const entry = { startedAt: '2026-01-01T00:00:00Z', at: '2026-01-01T00:00:00Z', truncated: false };
  const screen = render(<ContentLinkImageContext.Provider value={{ openImage: jest.fn(), openAttachment, closeAttachment: jest.fn() }}>
    <CardTimeline onChooseAnswer={() => {}} detail={{ card, sessions: [], reports: [], questions: [], comments: [],
      progress: { cardId: card.id, sessionIds: [], bundles: [{ milestone: null, entries: [
        { ...entry, sessionId: 'writer-session', eventId: 1, text: '[작성](docs/a.md)' },
        { ...entry, sessionId: '', eventId: 2, text: '[담당](docs/b.md)' },
      ] }] } }} />
  </ContentLinkImageContext.Provider>);
  fireEvent.press(screen.getByLabelText('중간 작업 2건'));
  for (const measure of screen.getAllByTestId('card-text-measure', { includeHiddenElements: true })) {
    fireEvent(measure, 'textLayout', { nativeEvent: { lines: [{}, {}, {}, {}] } });
  }
  for (const more of screen.getAllByLabelText('더 보기')) fireEvent.press(more);
  for (const [text, path] of [['[작성](docs/a.md)', 'docs/a.md'], ['[담당](docs/b.md)', 'docs/b.md']]) {
    const markdown = screen.getAllByTestId('markdown').find(node => node.props.markdown === text)!;
    act(() => { markdown.props.onLinkPress({ url: path }); });
  }
  expect(openAttachment.mock.calls.map(([view]) => [view.name, view.readContext.id])).toEqual([
    ['a.md', 'writer-session'], ['b.md', 'assignee-session'],
  ]);
});
