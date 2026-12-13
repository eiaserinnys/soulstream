import { act, renderHook } from '@testing-library/react-native';
import { createApiClient, type ApiClient } from '../../api/client';
import { useSessionSearch } from '../useSessionSearch';
import { useAuthStore } from '../../store/authStore';
import { useSearchStore } from '../../store/searchStore';
import { useSessionStore } from '../../store/sessionStore';
import {
  createUiUsageFlowId,
  recordUiUsageEvent,
} from '../../lib/ui-usage-events';
import { advanceTimersInAct, flushInAct } from '../../test-support/act';

jest.mock('../../lib/ui-usage-events', () => ({
  createUiUsageFlowId: jest.fn(() => 'search-flow'),
  recordUiUsageEvent: jest.fn(),
}));

function session(id: string, folderId?: string) {
  return {
    agentSessionId: id,
    displayName: id,
    status: 'completed',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-02T00:00:00.000Z',
    ...(folderId ? { folderId } : {}),
  };
}

function apiMock() {
  return {
    searchSessions: jest.fn().mockResolvedValue({
      sessions: [session('meta-1')],
      total: 1,
      hasMore: false,
      nextCursor: null,
    }),
    searchSessionMessages: jest.fn().mockResolvedValue({
      session_results: [],
      results: [{
        session_id: 'body-1',
        event_id: 7,
        event_type: 'assistant_message',
        preview: 'alpha preview',
        score: 1,
        match_source: 'message',
      }],
      search_status: null,
    }),
    getSessionsByIds: jest.fn().mockResolvedValue([session('body-1')]),
  } as unknown as ApiClient;
}

const skippedExpansion = {
  queryExpansion: { status: 'skipped', latencyMs: 0 }, searchLatencyMs: 110, dbCancelFailed: false,
};
const filteredHit = {
  folder_id: 'folder-a', node_id: 'node-a', status: 'completed', backend: 'codex', updated_at: '2026-09-22T12:00:00.000Z',
};

function sessionHit(
  sessionId: string,
  title: string,
  eventId: number | null,
  matchSource: string,
  excerpt: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    session_id: sessionId,
    card_id: null,
    card_number: null,
    card_title: null,
    card_status: null,
    folder_id: null,
    node_id: null,
    status: null,
    created_at: null,
    backend: null,
    agent_name: null,
    review_required: false,
    title,
    excerpt,
    updated_at: null,
    folder_name: null,
    parent_session_id: null,
    best_match: { event_id: eventId, match_source: matchSource, excerpt, event_type: null },
    evidence: [],
    session_url: `/?session=${sessionId}${eventId === null ? '' : `&event=${eventId}`}`,
    ...overrides,
  };
}

function resultItem(
  sessionId: string,
  eventId: number,
  eventType: string,
  preview: string,
  score = 1,
) {
  return {
    session_id: sessionId,
    event_id: eventId,
    event_type: eventType,
    preview,
    score,
    match_source: 'message' as const,
  };
}

function searchResponse(sessionResults: object[] = [], searchStatus: object | null = null) {
  return { results: [], session_results: sessionResults, search_status: searchStatus } as unknown as
    Awaited<ReturnType<ApiClient['searchSessionMessages']>>;
}

async function finishDebounce(settleTicks = 0) {
  await act(async () => {
    jest.advanceTimersByTime(300);
    for (let tick = 0; tick < settleTicks; tick += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  useSearchStore.getState().reset();
  useSessionStore.setState({
    sessions: {},
    catalog: { folders: [], sessions: {} },
    catalogReady: true,
  });
});

const originalFetch = global.fetch;

afterEach(() => {
  jest.useRealTimers();
  global.fetch = originalFetch;
});

test('300ms 뒤 lexical session projection을 먼저 요청하고 세션 수화는 화면을 막지 않는다', async () => {
  const api = apiMock();
  useSearchStore.getState().setFilters({
    includeTurnSummaries: true,
    includeHighlight: true,
    includeStory: true,
  });
  useSearchStore.getState().setQuery('alpha');
  const { result } = renderHook(() => useSessionSearch(api));

  await advanceTimersInAct(299);
  expect(api.searchSessionMessages).not.toHaveBeenCalled();

  await advanceTimersInAct(1, 2);

  expect(api.searchSessions).not.toHaveBeenCalled();
  expect(api.searchSessionMessages).toHaveBeenNthCalledWith(1,
    expect.objectContaining({
      query: 'alpha',
      topK: 20,
      includeTurnSummaries: true,
      includeHighlight: true,
      includeStory: true,
      includeSessionResults: true,
      sessionSearchMode: 'lexical',
    }),
    expect.any(AbortSignal),
  );
  expect(api.searchSessionMessages).toHaveBeenNthCalledWith(2,
    expect.objectContaining({ query: 'alpha', sessionSearchMode: 'expanded' }),
    expect.any(AbortSignal),
  );
  expect(api.getSessionsByIds).toHaveBeenCalledWith(['body-1'], expect.any(AbortSignal));
  expect(result.current.sessionResults).toEqual([]);
  expect(result.current.rows).toMatchObject([{
    session_id: 'body-1',
    session: null,
    matches: [{ event_id: 7, event_type: 'assistant_message', excerpt: 'alpha preview' }],
  }]);
  expect(Object.keys(useSessionStore.getState().sessions)).toContain('body-1');
});

test('tools 범주를 켜면 /cogito/search 요청 event_categories에 tools가 나간다', async () => {
  useAuthStore.setState({ jwt: 'search-jwt' });
  const body = { results: [], session_results: [], search_status: null };
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as Response);
  global.fetch = fetchMock as unknown as typeof fetch;
  useSearchStore.getState().setFilters({ eventCategories: ['tools'] });
  useSearchStore.getState().setQuery('도구 기록');
  const api = createApiClient('https://search.test');
  renderHook(() => useSessionSearch(api));

  await finishDebounce(2);

  expect(fetchMock).toHaveBeenCalled();
  const url = new URL(fetchMock.mock.calls[0][0] as string);
  expect(url.pathname).toBe('/cogito/search');
  expect(url.searchParams.get('event_categories')).toBe('tools');
});

test('session projection is immediate, hydrates in the background, and removes its duplicate event row', async () => {
  const api = apiMock();
  (api.searchSessionMessages as jest.Mock).mockResolvedValue({
    results: [
      resultItem('body-1', 7, 'assistant_message', 'duplicate excerpt'),
      resultItem('body-2', 8, 'assistant_message', 'other event', 0.8),
    ],
    session_results: [sessionHit('body-1', 'body-1', 7, 'message', 'duplicate excerpt')],
    search_status: {
      queryExpansion: { status: 'partial', reason: 'timeout', latencyMs: 3000 },
      searchLatencyMs: 4900,
      dbCancelFailed: false,
    },
  });
  (api.getSessionsByIds as jest.Mock).mockResolvedValue([
    session('body-1'),
    session('body-2'),
  ]);
  useSearchStore.getState().setQuery('alpha');
  const { result } = renderHook(() => useSessionSearch(api));

  await finishDebounce(3);

  expect(api.getSessionsByIds).toHaveBeenCalledWith(
    ['body-1', 'body-2'],
    expect.any(AbortSignal),
  );
  expect(result.current.rows.map((row) => row.session_id)).toEqual(['body-1', 'body-2']);
  expect(result.current.rows[0]?.matches.map((match) => match.event_id)).toEqual([7]);
  expect(result.current.rows[1]).toMatchObject({
    session: null,
    matches: [{ event_id: 8, excerpt: 'other event' }],
  });
  expect(result.current.searchStatus).toMatchObject({
    queryExpansion: { status: 'partial', reason: 'timeout' },
  });
});

test('실제 검색 요청 하나를 flowId로 짝짓고 입력 원문을 보존한다', async () => {
  const api = apiMock();
  useSearchStore.getState().setQuery('  alpha  ');
  const { result } = renderHook(() => useSessionSearch(api));

  await finishDebounce(3);

  expect(createUiUsageFlowId).toHaveBeenCalledTimes(1);
  expect(recordUiUsageEvent).toHaveBeenCalledWith({
    type: 'search_submit',
    flowId: 'search-flow',
    attrs: { queryText: '  alpha  ', trigger: 'typing', scope: 'all' },
  });
  expect(recordUiUsageEvent).toHaveBeenCalledWith(expect.objectContaining({
    type: 'search_result',
    flowId: 'search-flow',
    attrs: expect.objectContaining({ status: 'ok', resultCount: 1 }),
  }));
  expect(result.current.searchFlowId).toBe('search-flow');
});

test('쿼리가 바뀌면 lexical과 expanded 요청을 abort하고 늦은 결과를 버린다', async () => {
  const api = apiMock();
  let resolveMessages!: (value: Awaited<ReturnType<ApiClient['searchSessionMessages']>>) => void;
  (api.searchSessionMessages as jest.Mock).mockReturnValueOnce(
    new Promise((resolve) => {
      resolveMessages = resolve;
    }),
  );
  useSearchStore.getState().setQuery('first');
  const { rerender } = renderHook(() => useSessionSearch(api));

  await finishDebounce();
  const firstSignal = (api.searchSessionMessages as jest.Mock).mock.calls[0][1] as AbortSignal;
  expect(firstSignal.aborted).toBe(false);

  act(() => {
    useSearchStore.getState().setQuery('second');
    rerender({});
  });
  expect(firstSignal.aborted).toBe(true);

  await act(async () => {
    resolveMessages(searchResponse());
    await Promise.resolve();
  });
});

test('본문 결과가 없으면 빈 세션 수화 요청을 만들지 않는다', async () => {
  const api = apiMock();
  (api.searchSessionMessages as jest.Mock).mockResolvedValue(searchResponse());
  useSearchStore.getState().setQuery('missing');
  renderHook(() => useSessionSearch(api));

  await finishDebounce(2);

  expect(api.getSessionsByIds).not.toHaveBeenCalled();
});

test('의역 확장 중에도 lexical projection이 보이고 실패해도 유지한다', async () => {
  const api = apiMock();
  let rejectExpanded!: (error: Error) => void;
  (api.searchSessionMessages as jest.Mock)
    .mockResolvedValueOnce(searchResponse([
      sessionHit('lexical-session', 'Different title', 19, 'session_title', 'Lexical excerpt'),
    ], skippedExpansion))
    .mockReturnValueOnce(new Promise((_, reject) => { rejectExpanded = reject; }));
  useSearchStore.getState().setQuery('a paraphrase');
  const { result } = renderHook(() => useSessionSearch(api));

  await finishDebounce(3);

  expect(result.current.rows.map((row) => row.session_id)).toEqual(['lexical-session']);
  expect(result.current.loading).toBe(false);
  expect(result.current.expansionPending).toBe(true);
  expect(api.searchSessionMessages).toHaveBeenCalledTimes(2);
  expect((api.searchSessionMessages as jest.Mock).mock.calls[1][0])
    .toMatchObject({ sessionSearchMode: 'expanded' });

  await act(async () => {
    rejectExpanded(new Error('semantic timeout'));
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(result.current.rows.map((row) => row.session_id)).toEqual(['lexical-session']);
  expect(result.current.expansionPending).toBe(false);
  expect(result.current.expansionFailed).toBe(true);
  expect(result.current.error).toBeNull();
});

test('expanded HTTP 성공이 partial이면 lexical 결과를 유지한다', async () => {
  const api = apiMock();
  (api.searchSessionMessages as jest.Mock)
    .mockResolvedValueOnce(searchResponse([
      sessionHit('lexical-session', 'Different title', 19, 'initial_request', 'Lexical excerpt'),
    ], skippedExpansion))
    .mockResolvedValueOnce(searchResponse([
      sessionHit('partial-replacement', '부분 응답', 20, 'assistant_message', ''),
    ], {
      queryExpansion: { status: 'partial', reason: 'timeout', latencyMs: 4500 },
      searchLatencyMs: 4500,
      dbCancelFailed: false,
    }));
  useSearchStore.getState().setQuery('a paraphrase');
  const { result } = renderHook(() => useSessionSearch(api));

  await finishDebounce(3);

  expect(result.current.rows.map((row) => row.session_id)).toEqual(['lexical-session']);
  expect(result.current.expansionFailed).toBe(true);
  expect(result.current.expansionPending).toBe(false);
  expect(result.current.loading).toBe(false);
});

test('expanded projection은 갱신하되 기존 세션 event anchor를 유지한다', async () => {
  const api = apiMock();
  (api.searchSessionMessages as jest.Mock)
    .mockResolvedValueOnce(searchResponse([
      sessionHit('same-session', '다른 제목', 11, 'message', 'lexical excerpt'),
    ]))
    .mockResolvedValueOnce(searchResponse([
      sessionHit('same-session', '의미 결과 제목', 22, 'assistant_message', 'expanded excerpt'),
    ]));
  useSearchStore.getState().setQuery('의역 질의');
  const { result } = renderHook(() => useSessionSearch(api));

  await finishDebounce(3);

  expect(result.current.rows[0]?.session).toMatchObject({
    session_id: 'same-session',
    title: '의미 결과 제목',
    best_match: { event_id: 11, match_source: 'message' },
    session_url: '/?session=same-session&event=11',
  });
});

test('정규화한 제목이 정확히 일치할 때만 expanded 후속을 생략한다', async () => {
  const api = apiMock();
  (api.searchSessionMessages as jest.Mock).mockResolvedValue(searchResponse([
    sessionHit('exact-title', '피드 검색', null, 'session_title', ''),
  ]));
  useSearchStore.getState().setQuery('피드·검색');
  const { result } = renderHook(() => useSessionSearch(api));

  await finishDebounce(3);

  expect(api.searchSessionMessages).toHaveBeenCalledTimes(1);
  expect(result.current.rows[0]?.session_id).toBe('exact-title');
  expect(result.current.expansionPending).toBe(false);
});

test('server filters reach both modes and unresolved session hydration cannot block lexical or expanded rows', async () => {
  const api = apiMock();
  let resolveHydration!: (sessions: ReturnType<typeof session>[]) => void;
  let resolveExpanded!: (payload: Awaited<ReturnType<ApiClient['searchSessionMessages']>>) => void;
  (api.getSessionsByIds as jest.Mock).mockReturnValue(new Promise((resolve) => {
    resolveHydration = resolve;
  }));
  (api.searchSessionMessages as jest.Mock)
    .mockResolvedValueOnce(searchResponse([
      sessionHit('lexical-filtered', '실제 요청 결과', null, 'initial_request', '', filteredHit),
    ]))
    .mockReturnValueOnce(new Promise((resolve) => { resolveExpanded = resolve; }));
  useSearchStore.getState().setFilters({
    folderId: 'folder-a',
    nodeId: 'node-a',
    statuses: ['completed'],
    backends: ['codex'],
    period: '7d',
  });
  useSearchStore.getState().setQuery('예전 대화를 찾아 이어서 작업');
  const { result } = renderHook(() => useSessionSearch(api));

  await finishDebounce(2);

  expect(api.searchSessionMessages).toHaveBeenCalledTimes(2);
  const lexicalFilters = (api.searchSessionMessages as jest.Mock).mock.calls[0][0].sessionFilters;
  expect(lexicalFilters).toMatchObject({
    folderId: 'folder-a',
    nodeId: 'node-a',
    statuses: ['completed'],
    backends: ['codex'],
  });
  expect(lexicalFilters.updatedAfter).toEqual(expect.any(String));
  expect((api.searchSessionMessages as jest.Mock).mock.calls[1][0].sessionFilters)
    .toEqual(lexicalFilters);
  expect(result.current.expansionPending).toBe(true);
  expect(result.current.loading).toBe(false);
  expect(result.current.rows.map((row) => row.session_id)).toEqual(['lexical-filtered']);

  await flushInAct(2);

  expect(result.current.rows.map((row) => row.session_id)).toEqual(['lexical-filtered']);
  expect(result.current.expansionPending).toBe(true);

  await act(async () => {
    resolveExpanded(searchResponse([
      sessionHit('expanded-filtered', '확장 결과', null, 'session_title', '', filteredHit),
    ]));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(result.current.rows.map((row) => row.session_id)).toEqual(['expanded-filtered']);
  expect(result.current.expansionPending).toBe(false);

  await act(async () => {
    resolveHydration([session('lexical-filtered', 'folder-a')]);
    await Promise.resolve();
    await Promise.resolve();
  });
});

test('첫 글자부터 응답 전까지 모든 렌더에서 빈 결과 안내를 막는다', async () => {
  const api = apiMock();
  const empty: boolean[] = [];
  renderHook(() => {
    const state = useSessionSearch(api);
    if (useSearchStore.getState().query) empty.push(!state.loading && !state.rows.length);
  });
  await act(async () => { useSearchStore.getState().setQuery('a'); });
  await advanceTimersInAct(299);
  expect(empty).toContain(false);
  expect(empty).not.toContain(true);
});

test('추가 검색 중 목록 끝 요청은 무시하고 완료 뒤 허용한다', async () => {
  const api = apiMock();
  const page = searchResponse(Array.from({ length: 20 }, (_, i) =>
    sessionHit(String(i), 'title', null, 'message', 'excerpt')));
  let finish!: () => void;
  const search = jest.mocked(api.searchSessionMessages);
  search.mockResolvedValueOnce(page).mockImplementationOnce(() =>
    new Promise(resolve => { finish = () => resolve(page); }));
  useSearchStore.getState().setQuery('alpha');
  const { result } = renderHook(() => useSessionSearch(api));
  await finishDebounce();
  expect(result.current.expansionPending).toBe(true);
  act(() => result.current.loadMore());
  await finishDebounce();
  expect(search).toHaveBeenCalledTimes(2);
  await act(async () => finish());
  act(() => result.current.loadMore());
  await finishDebounce();
  expect(search.mock.calls[2][0].topK).toBe(40);
});
