import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SearchScreen } from '../SearchScreen';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { translate as appTranslate } from '../../i18n/appI18n';
import type { SessionSearchRow } from '../../../../packages/search-contract/src/session_search_rows';

const mockUseSessionSearch = jest.fn();
const originalFetch = global.fetch;

jest.mock('@expo/vector-icons/Ionicons', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return ({ name, ...props }: { name: string }) =>
    React.createElement(Text, props, name);
});

jest.mock('../../hooks/useSessionSearch', () => ({
  useSessionSearch: () => mockUseSessionSearch(),
}));

const SESSION_ID = 'session-alpha';

function sessionResult(overrides: Record<string, unknown> = {}) {
  return {
    session_id: SESSION_ID,
    card_id: null,
    card_number: 2527,
    card_title: '검색대 계약',
    card_status: 'running',
    folder_id: 'folder-1',
    node_id: 'node-1',
    status: 'completed',
    created_at: '2026-07-01T00:00:00.000Z',
    backend: 'claude',
    agent_name: 'utonium',
    review_required: true,
    title: 'Alpha session',
    excerpt: 'session excerpt',
    updated_at: '2026-07-02T00:00:00.000Z',
    folder_name: '소울스트림',
    parent_session_id: null,
    best_match: {
      event_id: 10,
      match_source: 'message',
      excerpt: 'first needle excerpt',
      event_type: 'assistant_message',
    },
    evidence: [{
      source: 'message',
      event_id: 20,
      excerpt: 'second needle excerpt',
      event_type: 'user_message',
    }],
    session_url: '/?session=session-alpha&event=10',
    ...overrides,
  };
}

function row(overrides: Partial<SessionSearchRow> = {}): SessionSearchRow {
  return {
    session_id: SESSION_ID,
    session: sessionResult(),
    matches: [{
      event_id: 10,
      event_type: 'assistant_message',
      excerpt: 'first needle excerpt',
      source: 'message',
    }, {
      event_id: 20,
      event_type: 'user_message',
      excerpt: 'second needle excerpt',
      source: 'message',
    }],
    ...overrides,
  };
}

function hookState(overrides: Record<string, unknown> = {}) {
  return {
    rows: [],
    sessionResults: [],
    searchStatus: null,
    titlePendingSessionIds: [],
    loading: false,
    expansionPending: false,
    expansionFailed: false,
    error: null,
    hasMore: false,
    loadMore: jest.fn(),
    retry: jest.fn(),
    searchFlowId: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 400 ? 'Internal Server Error' : 'OK',
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as Response;
}

function seedSession(overrides: Record<string, unknown> = {}) {
  useSessionStore.getState().setSessions([{
    agentSessionId: SESSION_ID,
    displayName: 'Alpha session',
    status: 'completed',
    reviewRequired: true,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
    ...overrides,
  }]);
}

beforeEach(() => {
  useSearchStore.getState().reset();
  useSearchStore.getState().setQuery('needle');
  useSettingsStore.setState({ serverUrl: 'https://search.test' });
  seedSession();
  mockUseSessionSearch.mockReturnValue(hookState());
});

afterEach(() => {
  global.fetch = originalFetch;
});

test('같은 세션의 일치 여럿은 한 행에 모이고 이름·카드·폴더·발췌를 보이며 세션 ID는 보이지 않는다', () => {
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [row()] }));
  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);

  expect(screen.getAllByTestId('search-session-row')).toHaveLength(1);
  expect(screen.getByText('Alpha session')).toBeTruthy();
  expect(screen.getByText('검색대 계약 / utonium / 소울스트림')).toBeTruthy();
  expect(screen.getByText('first needle excerpt')).toBeTruthy();
  expect(screen.queryByText(SESSION_ID)).toBeNull();
});

test('행은 대표 일치로, 펼친 일치는 그 일치의 event_id와 종류로 대화를 연다', () => {
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [row()] }));
  const onOpenSession = jest.fn();
  const screen = render(<SearchScreen onOpenSession={onOpenSession} autoFocus={false} />);

  fireEvent.press(screen.getByTestId('search-session-row'));
  expect(onOpenSession).toHaveBeenLastCalledWith(SESSION_ID, 10);

  onOpenSession.mockClear();
  fireEvent.press(screen.getByTestId('search-session-row-expand'));
  fireEvent.press(screen.getAllByTestId('search-session-match')[1]!);
  expect(onOpenSession).toHaveBeenLastCalledWith(SESSION_ID, 20);
  expect(useSearchStore.getState().arrival).toMatchObject({
    sessionId: SESSION_ID,
    eventId: 20,
    eventType: 'user_message',
  });
});

test('펼친 일치의 원문 보기는 이벤트 전체 글을 보여 준다', async () => {
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [row()] }));
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({
      id: 20,
      event: { data: { content: '전체 원문 텍스트입니다' } },
    }),
    text: async () => '{}',
    headers: new Headers({ 'Content-Type': 'application/json' }),
  });
  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);

  fireEvent.press(screen.getByTestId('search-session-row-expand'));
  fireEvent.press(screen.getAllByTestId('search-session-match-source')[1]!);

  await waitFor(() => expect(screen.getByText('전체 원문 텍스트입니다')).toBeTruthy());
  expect(useSearchStore.getState().arrival).toBeNull();
});

test('원문 보기의 늦은 응답은 지금 연 창만 채우고 닫은 창을 다시 열지 않는다', async () => {
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [row()] }));
  const pending: Array<(response: Response) => void> = [];
  global.fetch = jest.fn(() => new Promise<Response>((resolve) => {
    pending.push(resolve);
  })) as unknown as typeof fetch;
  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);

  fireEvent.press(screen.getByTestId('search-session-row-expand'));
  fireEvent.press(screen.getAllByTestId('search-session-match-source')[0]!);
  await waitFor(() => expect(pending).toHaveLength(1));
  fireEvent.press(screen.getByTestId('search-arrival-close-record'));

  fireEvent.press(screen.getAllByTestId('search-session-match-source')[1]!);
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => {
    pending[0]!(jsonResponse({ id: 10, event: { data: { content: '첫 번째 원문' } } }));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.queryByText('첫 번째 원문')).toBeNull();

  await act(async () => {
    pending[1]!(jsonResponse({ id: 20, event: { data: { content: '두 번째 원문' } } }));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.getByText('두 번째 원문')).toBeTruthy();

  fireEvent.press(screen.getByTestId('search-arrival-close-record'));
  fireEvent.press(screen.getAllByTestId('search-session-match-source')[0]!);
  await waitFor(() => expect(pending).toHaveLength(3));
  fireEvent.press(screen.getByTestId('search-arrival-close-record'));
  await act(async () => {
    pending[2]!(jsonResponse({ id: 10, event: { data: { content: '닫은 뒤 늦은 원문' } } }));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.queryByText('닫은 뒤 늦은 원문')).toBeNull();
});

test('긴 발췌는 찾은 낱말 앞을 줄이고 펼친 일치에 출처 이름을 보인다', () => {
  const longExcerpt = `${'가'.repeat(100)}needle 꼬리`;
  mockUseSessionSearch.mockReturnValue(hookState({
    rows: [row({
      matches: [{
        event_id: 10,
        event_type: 'turn_summary',
        excerpt: longExcerpt,
        source: 'turn_summary',
      }, {
        event_id: 20,
        event_type: 'session_highlight',
        excerpt: 'needle 하이라이트',
        source: 'highlight',
      }, {
        event_id: 30,
        event_type: 'session_story',
        excerpt: 'needle 줄거리',
        source: 'story',
      }, {
        event_id: 40,
        event_type: 'assistant_message',
        excerpt: 'needle 응답',
        source: 'message',
      }],
    })],
  }));
  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);

  expect(screen.getByText(/…가{6}needle 꼬리/)).toBeTruthy();
  fireEvent.press(screen.getByTestId('search-session-row-expand'));

  expect(screen.getByText(longExcerpt)).toBeTruthy();
  expect(screen.getByText('턴 요약')).toBeTruthy();
  expect(screen.getByText('하이라이트')).toBeTruthy();
  expect(screen.getByText('줄거리')).toBeTruthy();
  expect(screen.getByText('응답')).toBeTruthy();
});

test('추가 응답이 와도 펼친 행과 고른 행은 같은 세션으로 남는다', async () => {
  const secondRow = row({
    session_id: 'session-bravo',
    session: sessionResult({
      session_id: 'session-bravo',
      title: 'Bravo session',
      best_match: {
        event_id: 30,
        match_source: 'message',
        excerpt: 'bravo needle excerpt',
        event_type: 'assistant_message',
      },
      evidence: [{
        source: 'message',
        event_id: 31,
        excerpt: 'bravo second excerpt',
        event_type: 'user_message',
      }],
    }),
    matches: [{
      event_id: 30,
      event_type: 'assistant_message',
      excerpt: 'bravo needle excerpt',
      source: 'message',
    }, {
      event_id: 31,
      event_type: 'user_message',
      excerpt: 'bravo second excerpt',
      source: 'message',
    }],
  });
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [row(), secondRow] }));
  const screen = render(<SearchScreen tablet onOpenSession={jest.fn()} autoFocus={false} />);

  fireEvent.press(screen.getAllByTestId('search-session-row-expand')[1]!);
  fireEvent.press(screen.getByLabelText(/^Bravo session, 완료/));
  expect(screen.getByText('bravo second excerpt')).toBeTruthy();

  mockUseSessionSearch.mockReturnValue(hookState({
    rows: [secondRow, row({
      matches: [...row().matches, {
        event_id: 12,
        event_type: 'tool_result',
        excerpt: 'late needle excerpt',
        source: 'message',
      }],
    })],
  }));
  await act(async () => {
    screen.rerender(<SearchScreen tablet onOpenSession={jest.fn()} autoFocus={false} />);
  });

  expect(screen.getByText('bravo second excerpt')).toBeTruthy();
  expect(screen.getAllByTestId('search-session-match')).toHaveLength(2);
  expect(screen.getByLabelText(/^Bravo session, 완료/).props.accessibilityState)
    .toMatchObject({ selected: true });
});

test('더 보기는 목록을 비우지 않고, 실패는 다시 시도로 재검색하며, 추가 응답 대기 중 0행은 0건이 아니다', () => {
  const loadMore = jest.fn();
  const retry = jest.fn();
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [row()], hasMore: true, loadMore }));
  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);

  fireEvent.press(screen.getByLabelText(appTranslate('app-shell:searchScreen.loadMoreSearchResults')));
  expect(loadMore).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('search-session-row')).toBeTruthy();

  mockUseSessionSearch.mockReturnValue(hookState({
    rows: [], error: '검색 실패', retry,
  }));
  screen.rerender(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);
  fireEvent.press(screen.getByLabelText(appTranslate('app-sessions:search.retry')));
  expect(retry).toHaveBeenCalledTimes(1);

  mockUseSessionSearch.mockReturnValue(hookState({ rows: [], expansionPending: true }));
  screen.rerender(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);
  expect(screen.queryByText(appTranslate('admin:search.empty'))).toBeNull();
  expect(screen.getByText(appTranslate('app-shell:searchScreen.searchingByMeaning'))).toBeTruthy();
});

test('필터 단추 수와 이름과 폴더 범위의 발화 종류 숨김, 최근 검색어 지우기를 지킨다', async () => {
  useSearchStore.getState().setFilters({
    folderId: 'folder-1',
    statuses: ['running'],
    eventCategories: ['messages', 'responses', 'thinking'],
  });
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [row()] }));
  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);

  expect(screen.getByLabelText(appTranslate('app-sessions:search.filterCount', { count: 3 })))
    .toBeTruthy();
  fireEvent.press(screen.getByLabelText(appTranslate('app-sessions:search.filterCount', { count: 3 })));
  expect(screen.getByText(appTranslate('app-sessions:search.utteranceTypes'))).toBeTruthy();
  fireEvent.press(screen.getByLabelText(appTranslate('app-sessions:search.closeFilters')));

  await act(async () => {
    useSearchStore.getState().setScope('sessions');
  });
  screen.rerender(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);
  fireEvent.press(screen.getByLabelText(appTranslate('app-sessions:search.filterCount', { count: 2 })));
  await waitFor(() => expect(
    screen.queryByText(appTranslate('app-sessions:search.utteranceTypes')),
  ).toBeNull());
  fireEvent.press(screen.getByLabelText(appTranslate('app-sessions:search.closeFilters')));

  await act(async () => {
    useSearchStore.getState().setScope('all');
  });
  screen.rerender(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);
  expect(screen.getByText(`${appTranslate('app-sessions:search.thinkingRecords')} ×`)).toBeTruthy();
  fireEvent.press(screen.getByLabelText(appTranslate('app-sessions:search.filterCount', { count: 3 })));
  await waitFor(() => expect(
    screen.getByText(appTranslate('app-sessions:search.utteranceTypes')),
  ).toBeTruthy());
  fireEvent.press(screen.getByLabelText(appTranslate('app-sessions:search.closeFilters')));

  mockUseSessionSearch.mockReturnValue(hookState({ rows: [] }));
  act(() => {
    useSearchStore.setState({
      query: '',
      recentQueries: ['alpha', 'beta'],
    });
  });
  await waitFor(() => expect(
    screen.getByText(appTranslate('app-shell:searchScreenSupport.recentSearches')),
  ).toBeTruthy());
  fireEvent.press(screen.getByLabelText(appTranslate('app-sessions:search.recentQueryRemove', { query: 'alpha' })));
  expect(useSearchStore.getState().recentQueries).toEqual(['beta']);
});

test.each(['all', 'messages'] as const)('%s에서 기록 종류에 따라 보관 안내를 표시하고 이름과 폴더에서 숨긴다', async (scope) => {
  global.fetch = jest.fn().mockResolvedValue(jsonResponse({ value: { toolIndexRetentionDays: 7 } }));
  useSearchStore.getState().setScope(scope);
  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);
  for (const [categories, key] of [
    [['tools'], 'admin:search.toolRetentionNoticeTools'],
    [['thinking'], 'app-sessions:search.retentionNotice'],
    [['thinking', 'tools'], 'app-sessions:search.retentionNotice'],
  ] as const) {
    await act(async () => { useSearchStore.getState().setFilters({ eventCategories: [...categories] }); });
    expect(screen.getAllByText(appTranslate(key, { days: 7 }))).toHaveLength(2);
  }
  await act(async () => { useSearchStore.getState().setScope('sessions'); });
  expect(screen.queryByTestId('search-retention-chip-notice')).toBeNull();
  expect(screen.queryByTestId('search-retention-notice')).toBeNull();
});
