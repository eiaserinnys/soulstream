jest.mock('react-native-enriched-markdown', () => ({ EnrichedMarkdownText: (props: any) => require('react').createElement(require('react-native').Text, { ...props, testID: 'markdown' }, props.markdown) }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));

import { act, fireEvent, render } from '@testing-library/react-native';
import { appI18n } from '../../../i18n/appI18n';
import { ContentLinkImageContext } from '../../../navigation/ContentLinkContexts';
import { useSettingsStore } from '../../../store/settingsStore';
import { cardFixture } from '../../../test-support/cards';
import { CardProgress } from '../CardProgress';
import { CardTimeline } from '../CardTimeline';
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

it('opens a file link in progress text of three lines or fewer without show more', () => {
  useSettingsStore.setState({ serverUrl: 'https://soulstream.test' });
  const openAttachment = jest.fn();
  const screen = render(<ContentLinkImageContext.Provider value={{ openImage: jest.fn(), openAttachment, closeAttachment: jest.fn() }}>
    <CardProgress latest entries={[
      { sessionId: 'writer-session', eventId: 1, startedAt: '2026-01-01T00:00:00Z', at: '2026-01-01T00:00:00Z', text: '[짧은 글](docs/short.md)', truncated: false },
    ]} />
  </ContentLinkImageContext.Provider>);
  fireEvent(screen.getByTestId('card-text-measure', { includeHiddenElements: true }), 'textLayout', { nativeEvent: { lines: [{}] } });
  expect(screen.queryByLabelText('경과 더 보기')).toBeNull();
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
  for (const measure of screen.getAllByTestId('card-text-measure', { includeHiddenElements: true })) {
    fireEvent(measure, 'textLayout', { nativeEvent: { lines: [{}, {}, {}, {}] } });
  }
  for (const more of screen.getAllByLabelText('경과 더 보기')) fireEvent.press(more);
  for (const [text, path] of [['[작성](docs/a.md)', 'docs/a.md'], ['[담당](docs/b.md)', 'docs/b.md']]) {
    const markdown = screen.getAllByTestId('markdown').find(node => node.props.markdown === text)!;
    act(() => { markdown.props.onLinkPress({ url: path }); });
  }
  expect(openAttachment.mock.calls.map(([view]) => [view.name, view.readContext.id])).toEqual([
    ['a.md', 'writer-session'], ['b.md', 'assignee-session'],
  ]);
});
