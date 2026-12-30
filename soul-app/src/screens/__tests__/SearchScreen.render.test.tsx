import { NavigationContext } from "@react-navigation/native";
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { FlatList } from 'react-native';
import { SearchScreen } from '../SearchScreen';
import { applySearchKeyboardCommand } from '../../store/searchKeyboardCommands';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import type { SessionSearchRow } from '../../../../packages/search-contract/src/session_search_rows';
// Updates left by the last step (VirtualizedList cell batches, debounce timers, mocked native
// promises) must settle inside act before RNTL's cleanup yields to the event loop.
const settleTimers = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });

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

function contractSession(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 'session-1',
    card_id: null,
    card_number: 2527,
    card_title: 'Alpha card',
    card_status: null,
    folder_id: 'linked-folder',
    node_id: null,
    status: 'completed',
    created_at: null,
    backend: 'claude',
    agent_name: 'utonium',
    review_required: false,
    title: 'Alpha session',
    excerpt: 'session excerpt',
    updated_at: '2026-07-02T00:00:00.000Z',
    folder_name: 'Alpha linked task',
    parent_session_id: null,
    best_match: {
      event_id: 42,
      match_source: 'message',
      excerpt: 'Alpha summary',
      event_type: 'turn_summary',
    },
    evidence: [{
      source: 'highlight',
      event_id: 43,
      excerpt: 'Alpha highlight',
      event_type: 'session_highlight',
    }],
    session_url: '/?session=session-1&event=42',
    ...overrides,
  };
}

function defaultRows(): SessionSearchRow[] {
  return [{
    session_id: 'session-1',
    session: contractSession() as never,
    matches: [{
      event_id: 42,
      event_type: 'turn_summary',
      excerpt: 'Alpha summary',
      source: 'message',
    }, {
      event_id: 43,
      event_type: 'session_highlight',
      excerpt: 'Alpha highlight',
      source: 'highlight',
    }],
  }, {
    session_id: 'session-2',
    session: null,
    matches: [{
      event_id: 44,
      event_type: 'assistant_message',
      excerpt: 'Relevant session excerpt',
      source: 'message',
    }],
  }];
}

function hookState(overrides: Record<string, unknown> = {}) {
  return {
    rows: defaultRows(),
    sessionResults: [],
    searchStatus: {
      queryExpansion: {
        status: 'partial',
        reason: 'configuration',
        latencyMs: 0,
      },
      searchLatencyMs: 150,
      dbCancelFailed: false,
    },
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

beforeEach(() => {
  mockUseSessionSearch.mockReturnValue(hookState());
  useSearchStore.getState().reset();
  useSearchStore.getState().setQuery('Alpha');
  useSettingsStore.setState({ serverUrl: 'https://search.test' });
  useSessionStore.getState().setSessions([{
    agentSessionId: 'session-1',
    displayName: 'Alpha session',
    status: 'completed',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
  }]);
});

afterEach(() => {
  global.fetch = originalFetch;
});

test('전체 스코프는 세션과 대화 결과를 한 목록으로 보여 주고 행·펼친 일치·키보드로 연다', async () => {
  const onOpenSession = jest.fn();
  const screen = render(
    <SearchScreen
      onOpenSession={onOpenSession}
      autoFocus={false}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });

  expect(screen.getByLabelText('전체 검색')).toBeTruthy();
  expect(screen.getByLabelText(/^Alpha session, 완료/)).toBeTruthy();
  expect(screen.getByText('Alpha card / utonium / Alpha linked task')).toBeTruthy();
  expect(screen.getByText('Alpha summary')).toBeTruthy();
  expect(screen.getByText(/^제목 없음/)).toBeTruthy();
  expect(screen.getByText('Relevant session excerpt')).toBeTruthy();
  expect(screen.getByText('의미 검색을 사용할 수 없어 현재 가능한 검색 결과만 표시합니다.'))
    .toBeTruthy();
  expect(screen.queryByText('Alpha project')).toBeNull();

  fireEvent.press(screen.getAllByTestId('search-session-row')[0]!);
  expect(onOpenSession).toHaveBeenCalledWith('session-1', 42);

  fireEvent.press(screen.getAllByTestId('search-session-row-expand')[0]!);
  fireEvent.press(screen.getAllByTestId('search-session-match')[1]!);
  expect(onOpenSession).toHaveBeenLastCalledWith(
    'session-1',
    undefined,
    expect.any(Number),
  );

  fireEvent.press(screen.getByLabelText('검색 필터'));
  fireEvent.press(screen.getByLabelText('턴 요약 포함'));
  fireEvent.press(screen.getByLabelText('하이라이트 포함'));
  fireEvent.press(screen.getByLabelText('줄거리 포함'));
  expect(useSearchStore.getState().filters).toMatchObject({
    includeTurnSummaries: true,
    includeHighlight: true,
    includeStory: true,
  });

  // VirtualizedList batches its next cell update on a timer after the event
  // handlers above; keep that React update inside the test's act boundary.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
});

test('화살표 명령은 행 목록에서 다음 세션을 고르고 Enter로 그 세션을 연다', async () => {
  useSearchStore.getState().openTabletSearch();
  const onOpenSession = jest.fn();
  const screen = render(
    <SearchScreen tablet onOpenSession={onOpenSession} autoFocus={false} />,
  );
  await act(async () => {
    await Promise.resolve();
  });

  const initial = screen.getAllByTestId('search-session-row');
  expect(initial[0]!.props.accessibilityState).toMatchObject({ selected: true });
  expect(initial[1]!.props.accessibilityState).toMatchObject({ selected: false });

  act(() => {
    applySearchKeyboardCommand({ input: 'ArrowDown', command: false });
  });
  const moved = screen.getAllByTestId('search-session-row');
  expect(moved[0]!.props.accessibilityState).toMatchObject({ selected: false });
  expect(moved[1]!.props.accessibilityState).toMatchObject({ selected: true });

  act(() => {
    applySearchKeyboardCommand({ input: 'Enter', command: false });
  });
  expect(onOpenSession).toHaveBeenCalledWith('session-2', 44);
  await settleTimers();
});

test('아이패드 목록은 화살표로 옮길 때만 스크롤하고 폰은 첫 행을 고르지 않는다', async () => {
  const scrollToIndex = jest.spyOn(
    FlatList.prototype as unknown as {
      scrollToIndex: (params: unknown) => void;
    },
    'scrollToIndex',
  ).mockImplementation(() => undefined);
  useSearchStore.getState().openTabletSearch();
  mockUseSessionSearch.mockReturnValue(hookState());
  const screen = render(
    <SearchScreen tablet onOpenSession={jest.fn()} autoFocus={false} />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  scrollToIndex.mockClear();

  const [first, second] = defaultRows();
  const third: SessionSearchRow = {
    session_id: 'session-3',
    session: null,
    matches: [{
      event_id: 45,
      event_type: 'assistant_message',
      excerpt: 'Third session excerpt',
      source: 'message',
    }],
  };
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [first!, second!, third] }));
  await act(async () => {
    screen.rerender(
      <SearchScreen tablet onOpenSession={jest.fn()} autoFocus={false} />,
    );
  });
  expect(scrollToIndex).not.toHaveBeenCalled();

  act(() => {
    applySearchKeyboardCommand({ input: 'ArrowDown', command: false });
  });
  expect(scrollToIndex).toHaveBeenCalledTimes(1);
  screen.unmount();
  scrollToIndex.mockRestore();

  mockUseSessionSearch.mockReturnValue(hookState());
  const phone = render(
    <SearchScreen onOpenSession={jest.fn()} autoFocus={false} />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  for (const row of phone.getAllByTestId('search-session-row')) {
    expect(row.props.accessibilityState?.selected).not.toBe(true);
  }
  phone.unmount();
  await settleTimers();
});

test('최근 세션은 캐시된 카드 이름도 한 번에 받아 오고 피드 후보를 늘리지 않는다', async () => {
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [], searchStatus: null }));
  const missingRows = ['recent-missing-1', 'recent-missing-2'].map((agentSessionId) => ({
    agentSessionId,
    displayName: `Hydrated ${agentSessionId}`,
    status: 'completed',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
  }));
  const cached = { ...missingRows[0], agentSessionId: 'cached-recent', displayName: 'Cached recent' };
  const sessions = [...missingRows, { ...cached, cardTitle: '최근 카드' }];
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({ sessions }),
    text: async () => JSON.stringify({ sessions }),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  });
  global.fetch = fetchMock;
  useSearchStore.getState().reset();
  useSearchStore.setState({ query: '', recentSessionIds: ['cached-recent', ...missingRows.map((row) => row.agentSessionId)] });
  useSessionStore.setState({
    sessions: {
      'cached-recent': {
        agentSessionId: 'cached-recent', displayName: 'Cached recent', status: 'completed',
        createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-02T00:00:00.000Z',
      },
    },
    catalog: { folders: [], sessions: {} },
    feedMembership: {},
    feedSessionIds: [],
  });

  const screen = render(
    <SearchScreen onOpenSession={jest.fn()} autoFocus={false} />,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  await screen.findByText('Hydrated recent-missing-1');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const url = new URL(fetchMock.mock.calls[0][0]);
  expect(url.searchParams.getAll('session_id')).toEqual(['cached-recent', 'recent-missing-1', 'recent-missing-2']);
  expect(screen.getByText(/최근 카드/)).toBeTruthy();
  act(() => useSessionStore.getState().mergeSessions([cached]));
  expect(screen.getByText(/최근 카드/)).toBeTruthy();
  expect(useSessionStore.getState().feedMembership).toEqual({});
  expect(useSessionStore.getState().feedSessionIds).toEqual([]);
  await settleTimers();
});

test('인증 범위가 바뀌면 최근 세션의 늦은 응답은 버리고 같은 id를 다시 조회한다', async () => {
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [], searchStatus: null }));
  const sessionId = 'recent-scope-switch';
  const oldRow = {
    agentSessionId: sessionId,
    displayName: 'Old account session',
    status: 'completed',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
  };
  const currentRow = { ...oldRow, displayName: 'Current account session' };
  let resolveOld!: (response: Response) => void;
  let resolveCurrent!: (response: Response) => void;
  const oldResponse = new Promise<Response>((resolve) => { resolveOld = resolve; });
  const currentResponse = new Promise<Response>((resolve) => { resolveCurrent = resolve; });
  const fetchMock = jest.fn()
    .mockImplementationOnce(() => oldResponse)
    .mockImplementationOnce(() => currentResponse);
  global.fetch = fetchMock;
  useSearchStore.getState().reset();
  useSearchStore.setState({ query: '', recentSessionIds: [sessionId] });
  useSessionStore.setState({
    sessions: {},
    catalog: { folders: [], sessions: {} },
    feedMembership: {},
    feedSessionIds: [],
  });

  const screen = render(<SearchScreen onOpenSession={jest.fn()} autoFocus={false} />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

  act(() => {
    useSettingsStore.setState({ serverUrl: 'https://search-b.test' });
    useSessionStore.setState({ sessions: {}, feedMembership: {}, feedSessionIds: [] });
  });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(new URL(fetchMock.mock.calls[0][0]).origin).toBe('https://search.test');
  expect(new URL(fetchMock.mock.calls[1][0]).origin).toBe('https://search-b.test');

  const responseFor = (row: typeof oldRow): Response => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({ sessions: [row] }),
    text: async () => JSON.stringify({ sessions: [row] }),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as Response);
  await act(async () => {
    resolveOld(responseFor(oldRow));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(useSessionStore.getState().sessions[sessionId]).toBeUndefined();

  resolveCurrent(responseFor(currentRow));
  await waitFor(() => expect(useSessionStore.getState().sessions[sessionId]?.displayName)
    .toBe('Current account session'));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(useSessionStore.getState().feedMembership).toEqual({});
  expect(useSessionStore.getState().feedSessionIds).toEqual([]);
  screen.unmount();
});

test('의미 확장이 부분 실패하고 결과가 없으면 완료된 0건으로 표시하지 않는다', () => {
  useSearchStore.getState().setScope("messages");
  mockUseSessionSearch.mockReturnValue(hookState({
    rows: [],
    searchStatus: {
      queryExpansion: { status: 'partial', reason: 'timeout', latencyMs: 3000 },
      searchLatencyMs: 3000,
      dbCancelFailed: false,
    },
  }));
  useSearchStore.getState().setQuery('Alpha');

  const screen = render(
    <SearchScreen onOpenSession={jest.fn()} autoFocus={false} />,
  );

  expect(screen.getByText('검색을 완료하지 못했습니다')).toBeTruthy();
  expect(screen.queryByText('검색 결과가 없습니다')).toBeNull();
});

test('일부 검색 경로가 실패하면 다른 경로 결과가 있어도 오류를 표시한다', async () => {
  mockUseSessionSearch.mockReturnValue(hookState({
    rows: [defaultRows()[0]!],
    searchStatus: null,
    error: '대화 검색 실패',
  }));
  useSearchStore.getState().setQuery('Alpha');

  const screen = render(
    <SearchScreen onOpenSession={jest.fn()} autoFocus={false} />,
  );
  await act(async () => {
    await Promise.resolve();
  });

  expect(screen.getByText('일부 검색을 끝내지 못했습니다. 다시 검색해 주세요.'))
    .toBeTruthy();
  expect(screen.queryByText(/대화 검색 실패/)).toBeNull();
});

test('세션 수화 전에도 lexical 결과를 열고 확장 순위 변경 뒤 선택 세션을 보존한다', async () => {
  const rows: SessionSearchRow[] = [{
    session_id: 'session-a',
    session: null,
    matches: [{
      event_id: 81,
      event_type: 'assistant_message',
      excerpt: 'first hit',
      source: 'message',
    }],
  }, {
    session_id: 'session-b',
    session: null,
    matches: [{
      event_id: 82,
      event_type: 'assistant_message',
      excerpt: 'second hit',
      source: 'message',
    }],
  }];
  useSessionStore.getState().setSessions([]);
  mockUseSessionSearch.mockReturnValue(hookState({
    rows,
    searchStatus: null,
    expansionPending: true,
    titlePendingSessionIds: ['session-a', 'session-b'],
  }));
  const onOpenSession = jest.fn();
  const screen = render(
    <SearchScreen tablet onOpenSession={onOpenSession} autoFocus={false} />,
  );

  expect(screen.getAllByTestId('search-session-title-loading')).toHaveLength(2);
  expect(screen.getByText('의미 검색 중…')).toBeTruthy();
  fireEvent.press(screen.getAllByTestId('search-session-row')[1]!);
  expect(onOpenSession).toHaveBeenCalledWith('session-b', 82);
  expect(useSearchStore.getState().selectedTarget?.id).toBe('session-b');

  mockUseSessionSearch.mockReturnValue(hookState({
    rows: [...rows].reverse(),
    searchStatus: null,
    titlePendingSessionIds: ['session-a', 'session-b'],
  }));
  await act(async () => {
    screen.rerender(<SearchScreen tablet onOpenSession={onOpenSession} autoFocus={false} />);
  });

  expect(useSearchStore.getState().selectedTarget?.id).toBe('session-b');

  mockUseSessionSearch.mockReturnValue(hookState({
    rows: [rows[1]!],
    searchStatus: null,
    titlePendingSessionIds: ['session-b'],
  }));
  await act(async () => {
    screen.rerender(<SearchScreen tablet onOpenSession={onOpenSession} autoFocus={false} />);
  });
  expect(useSearchStore.getState().selectedTarget?.id).toBe('session-b');

  onOpenSession.mockClear();
  await act(async () => {
    useSearchStore.getState().requestActivateSelection();
  });
  expect(onOpenSession).toHaveBeenCalledWith('session-b', 82);
  await settleTimers();
});

test('All shows four card hits alongside sessions and Cards opens CardDetail', async () => {
  const hits = Array.from({ length: 5 }, (_, index) => ({
    id: `card-${index}`, number: 42 + index, title: `Matching task ${index}`,
    folderName: 'Project', status: 'running', updatedAt: '2026-12-29T00:00:00Z',
    matchSource: 'notes', snippet: 'Matching note',
  }));
  global.fetch = jest.fn().mockImplementation(async () => new Response(JSON.stringify({
    results: hits, truncated: false,
  }), { headers: { 'Content-Type': 'application/json' } }));
  const navigate = jest.fn();
  const view = render(
    <NavigationContext.Provider value={{ navigate } as never}>
      <SearchScreen onOpenSession={jest.fn()} />
    </NavigationContext.Provider>,
  );
  await waitFor(() => expect(view.getByTestId('card-search-row-card-3')).toBeTruthy());
  expect(view.queryByTestId('card-search-row-card-4')).toBeNull();
  expect(view.UNSAFE_getByType(FlatList).props.data.filter((item: { kind: string }) => item.kind === 'session')).toHaveLength(2);
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [] }));
  fireEvent.press(view.getByText('카드 결과 모두 보기'));
  await waitFor(() => expect(view.getByTestId('card-search-row-card-4')).toBeTruthy());
  fireEvent.press(view.getByTestId('card-search-row-card-4'));
  expect(navigate).toHaveBeenCalledWith('CardDetail', { cardId: 'card-4' });
});

test.each(['cards', 'sessions', 'semantic expansion'])('All keeps successful results when %s fails', async (failure) => {
  const card = {
    id: 'card-ok', number: 42, title: 'Matching card', folderName: 'Project',
    status: 'running', updatedAt: '2026-12-29T00:00:00Z', matchSource: 'title',
  };
  global.fetch = failure === 'cards'
    ? jest.fn().mockRejectedValue(new Error('Card search failed'))
    : jest.fn().mockResolvedValue(new Response(JSON.stringify({ results: [card], truncated: false }), {
      headers: { 'Content-Type': 'application/json' },
    }));
  if (failure === 'sessions') mockUseSessionSearch.mockReturnValue(hookState({ rows: [], error: 'Session search failed' }));
  const retry = jest.fn();
  if (failure === 'semantic expansion') mockUseSessionSearch.mockReturnValue(hookState({ rows: [], retry }));
  const view = render(<SearchScreen onOpenSession={jest.fn()} />);
  if (failure === 'cards') {
    await waitFor(() => expect(view.getByText(/카드 검색에 실패/)).toBeTruthy());
    expect(view.getAllByTestId('search-session-row')).toHaveLength(2);
  } else {
    await waitFor(() => expect(view.getByTestId('card-search-row-card-ok')).toBeTruthy());
    const retryButton = view.getByText('일부 검색을 끝내지 못했습니다. 다시 검색해 주세요.');
    if (failure === 'semantic expansion') {
      fireEvent.press(retryButton);
      expect(retry).toHaveBeenCalledTimes(1);
    }
  }
});

const numberSearchHit = {
  id: 'card-42', number: 42, exactNumberPin: true, title: 'Exact card',
  folderName: 'Project', status: 'running', updatedAt: '2026-12-29T00:00:00Z',
  matchSource: 'number', snippet: 'Exact number',
};

const cardSearchResponse = (results: object[], status = 200) => new Response(
  JSON.stringify({ results, truncated: false }),
  { status, headers: { 'Content-Type': 'application/json' } },
);

test.each(['claude', 'llm'])('Cards scope skips the request for the %s system folder', (folderId) => {
  jest.useFakeTimers();
  try {
    global.fetch = jest.fn();
    useSearchStore.getState().setScope('cards');
    useSearchStore.getState().setFilters({ folderId });
    mockUseSessionSearch.mockReturnValue(hookState({ rows: [], searchStatus: null }));
    const view = render(<SearchScreen onOpenSession={jest.fn()} />);
    act(() => jest.advanceTimersByTime(300));
    expect(global.fetch).not.toHaveBeenCalled();
    expect(view.getByText('검색 결과가 없습니다')).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

test('a forbidden card search shows the empty state', async () => {
  global.fetch = jest.fn().mockImplementation(async () => cardSearchResponse([], 403));
  useSearchStore.getState().setScope('cards');
  mockUseSessionSearch.mockReturnValue(hookState({ rows: [], searchStatus: null }));
  const view = render(<SearchScreen onOpenSession={jest.fn()} />);
  await waitFor(() => expect(view.getByText('검색 결과가 없습니다')).toBeTruthy());
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(view.queryByText(/카드 검색에 실패/)).toBeNull();
});

test.each([true, false])('phone Enter after loading respects exactNumberPin=%s', async (exactNumberPin) => {
  global.fetch = jest.fn().mockImplementation(async () => cardSearchResponse([{ ...numberSearchHit, exactNumberPin }]));
  useSearchStore.getState().setQuery('#42');
  const navigate = jest.fn();
  const view = render(
    <NavigationContext.Provider value={{ navigate } as never}>
      <SearchScreen onOpenSession={jest.fn()} />
    </NavigationContext.Provider>,
  );
  await waitFor(() => expect(view.getByTestId('card-search-row-card-42')).toBeTruthy());
  fireEvent(view.getByTestId('session-search-input'), 'submitEditing');
  if (exactNumberPin) expect(navigate).toHaveBeenCalledWith('CardDetail', { cardId: 'card-42' });
  else expect(navigate).not.toHaveBeenCalled();
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

test('opening a phone session cancels a pending number jump and retains the card result', async () => {
  let resolveCards!: (response: Response) => void;
  global.fetch = jest.fn().mockImplementation(() => new Promise<Response>((resolve) => { resolveCards = resolve; }));
  useSearchStore.getState().setQuery('#42');
  const navigate = jest.fn();
  const onOpenSession = jest.fn();
  const view = render(
    <NavigationContext.Provider value={{ navigate } as never}>
      <SearchScreen onOpenSession={onOpenSession} />
    </NavigationContext.Provider>,
  );
  fireEvent(view.getByTestId('session-search-input'), 'submitEditing');
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
  fireEvent.press(view.getAllByTestId('search-session-row')[0]);
  expect(onOpenSession).toHaveBeenCalled();
  await act(async () => resolveCards(cardSearchResponse([numberSearchHit])));
  expect(navigate).not.toHaveBeenCalled();
  expect(view.getByTestId('card-search-row-card-42')).toBeTruthy();
});

test('Duo leaves #42 unselected while loading and honors a keyboard-selected session', async () => {
  let resolveCards!: (response: Response) => void;
  global.fetch = jest.fn().mockImplementation(() => new Promise<Response>((resolve) => {
    resolveCards = resolve;
  }));
  useSearchStore.getState().openTabletSearch();
  useSearchStore.getState().setQuery('#42');
  const onOpenSession = jest.fn();
  render(<SearchScreen tablet onOpenSession={onOpenSession} />);
  expect(useSearchStore.getState().selectedTarget).toBeNull();
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
  act(() => applySearchKeyboardCommand({ input: 'ArrowDown', command: false }));
  act(() => applySearchKeyboardCommand({ input: 'Enter', command: false }));
  expect(onOpenSession).toHaveBeenCalledWith('session-1', 42);
  await act(async () => resolveCards(cardSearchResponse([])));
});
