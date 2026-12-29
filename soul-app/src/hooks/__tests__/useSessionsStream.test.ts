import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useSessionStore } from '../../store/sessionStore';
import type { ApiClient } from '../../api/client';
import { usePlannerStarred } from '../usePlannerStarred';
import { usePlannerStore } from '../../store/plannerStore';
import { selectPlannerInvalidationKeys } from '../../lib/planner-invalidation';
import { useSessionsStream } from '../useSessionsStream';
import { emptyFeedState, jsonResponse } from '../../test-support/sessions-stream';

jest.mock('../../lib/optimistic/bootstrap', () => ({
  hydrateFromCache: async () => {}, loadBootstrap: async () => null, persistFeedSessions: () => () => {},
}));

const mockUseSSEStream = jest.fn();
const originalFetch = global.fetch;

jest.mock('../useSSEStream', () => ({
  CATALOG_STREAM_EVENTS: [
    'stream_meta', 'session_list', 'session_created', 'session_updated',
    'session_deleted', 'catalog_updated', 'folder_updated', 'card_updated',
  ],
  useSSEStream: (options: unknown) => mockUseSSEStream(options),
}));

jest.mock('../../store/settingsStore', () => require('../../test-support/sessions-stream').feedSettingsStoreMock());

jest.mock('../../store/authStore', () => require('../../test-support/sessions-stream').signedOutAuthStoreMock());

function session(id: string, overrides: Record<string, unknown> = {}) {
  return {
    agentSessionId: id,
    displayName: `Session ${id}`,
    status: 'completed',
    reviewState: 'acknowledged',
    reviewRequired: false,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-02T00:00:00Z',
    ...overrides,
  };
}

function options() {
  return mockUseSSEStream.mock.calls.at(-1)?.[0] as {
    onEvent: (type: string, data: unknown, id?: string) => void;
    urlBuilder: () => string;
  };
}

function emit(type: string, data: unknown, id?: string) {
  act(() => options().onEvent(type, data, id));
}

function seedSnapshot(rows: ReturnType<typeof session>[]) {
  useSessionStore.getState().applyFeedSnapshot({
    folders: [],
    sessions: rows as any,
    total: rows.length,
    hasMore: false,
    nextCursor: null,
  });
}

function mountWithEmptySnapshot() {
  const hook = renderHook(() => useSessionsStream());
  emit('stream_meta', { instance_id: 'node-a', latest_id: 100 });
  emit('session_list', {
    folders: [], sessions: [], total: 0, hasMore: false, nextCursor: null,
  });
  return hook;
}

beforeEach(() => {
  mockUseSSEStream.mockReset();
  global.fetch = jest.fn();
  useSessionStore.setState(emptyFeedState());
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

test('candidate session_updated patches the cache without a targeted lookup', () => {
  seedSnapshot([session('candidate', { status: 'running', reviewState: 'not_required' })]);
  const fetchMock = global.fetch as jest.Mock;
  renderHook(() => useSessionsStream());

  emit('session_updated', {
    agent_session_id: 'candidate',
    status: 'completed',
    review_state: 'needs_review',
    updated_at: '2026-10-03T00:00:00Z',
  }, '101');

  expect(useSessionStore.getState().sessions.candidate).toMatchObject({
    status: 'completed',
    reviewState: 'needs_review',
  });
  expect(useSessionStore.getState().feedMembership.candidate).toBe('candidate');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('excluded cached sessions apply patches but never become candidates or trigger lookup', () => {
  useSessionStore.getState().mergeSessions([session('excluded') as any]);
  useSessionStore.getState().applyCatalogDelta([], { excluded: null });
  const fetchMock = global.fetch as jest.Mock;
  renderHook(() => useSessionsStream());

  emit('session_updated', { agent_session_id: 'excluded', status: 'running' });

  expect(useSessionStore.getState().sessions.excluded.status).toBe('running');
  expect(useSessionStore.getState().feedMembership.excluded).toBe('excluded');
  expect(useSessionStore.getState().feedSessionIds).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('a non-display patch does not revive a stale running cache row or look it up', () => {
  useSessionStore.getState().mergeSessions([session('stale', { status: 'running' }) as any]);
  const fetchMock = global.fetch as jest.Mock;
  renderHook(() => useSessionsStream());

  emit('session_updated', {
    agent_session_id: 'stale',
    updated_at: '2026-10-03T00:00:00Z',
    last_read_event_id: 25,
  });

  expect(useSessionStore.getState().sessions.stale.status).toBe('running');
  expect(useSessionStore.getState().feedMembership.stale).toBeUndefined();
  expect(useSessionStore.getState().feedSessionIds).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('an unknown running patch gets one full row before it returns to the feed', async () => {
  const fullRow = session('returned', { status: 'running', reviewState: 'not_required' });
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockResolvedValue(jsonResponse({ sessions: [fullRow] }));
  mountWithEmptySnapshot();

  emit('session_updated', { agent_session_id: 'returned', status: 'running' }, '101');
  expect(useSessionStore.getState().sessions.returned).toBeUndefined();
  expect(useSessionStore.getState().feedSessionIds).toEqual([]);

  await waitFor(() => expect(useSessionStore.getState().feedSessionIds).toContain('returned'));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const requested = new URL(fetchMock.mock.calls[0][0]);
  expect(requested.pathname).toBe('/api/sessions');
  expect(requested.searchParams.getAll('session_id')).toEqual(['returned']);
  expect(requested.searchParams.get('limit')).toBe('1');
  expect(useSessionStore.getState().sessions.returned).toMatchObject({
    displayName: 'Session returned',
    status: 'running',
  });
});

test('in-flight updates are coalesced into one lookup and the latest display state wins', async () => {
  let resolveResponse!: (response: Response) => void;
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { resolveResponse = resolve; }));
  mountWithEmptySnapshot();

  emit('session_updated', { agent_session_id: 'pending', status: 'running' }, '101');
  emit('session_updated', {
    agent_session_id: 'pending',
    review_state: 'needs_review',
    review_required: true,
  }, '102');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(useSessionStore.getState().sessions.pending).toBeUndefined();

  await act(async () => {
    resolveResponse(jsonResponse({ sessions: [session('pending')] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(useSessionStore.getState().sessions.pending).toMatchObject({
    status: 'running',
    reviewState: 'needs_review',
    reviewRequired: true,
  });
  expect(useSessionStore.getState().feedMembership.pending).toBe('candidate');
  expect(useSessionStore.getState().feedSessionIds).toContain('pending');
});

test('an omitted cached running row is reconciled from REST without becoming a feed candidate', async () => {
  const sessionId = 'running-311';
  const includedId = 'snapshot-running';
  const completedId = 'cached-completed';
  let resolveResponse!: (response: Response) => void;
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { resolveResponse = resolve; }));
  useSessionStore.getState().mergeSessions([
    session(sessionId, { status: 'running', lastEventId: 311 }) as any,
    session(includedId, { status: 'running' }) as any,
    session(completedId, { status: 'completed' }) as any,
  ]);
  renderHook(() => useSessionsStream());

  emit('stream_meta', { instance_id: 'node-a', latest_id: 272 });
  emit('session_list', {
    folders: [],
    sessions: [session(includedId, { status: 'running', reviewState: 'not_required' })],
    total: 1,
    hasMore: false,
    nextCursor: null,
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const requested = new URL(fetchMock.mock.calls[0][0]);
  expect(requested.searchParams.getAll('session_id')).toEqual([sessionId]);
  expect(useSessionStore.getState().sessions[sessionId].status).toBe('running');

  await act(async () => {
    resolveResponse(jsonResponse({ sessions: [session(sessionId, {
      status: 'completed',
      lastEventId: 314,
    })] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(useSessionStore.getState().sessions[sessionId]).toMatchObject({
    status: 'completed',
    lastEventId: 314,
  });
  expect(useSessionStore.getState().feedMembership[sessionId]).toBeUndefined();
  expect(useSessionStore.getState().feedSessionIds).not.toContain(sessionId);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('a newer live running update survives an older snapshot hydration response', async () => {
  const sessionId = 'running-311';
  let resolveResponse!: (response: Response) => void;
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { resolveResponse = resolve; }));
  useSessionStore.getState().mergeSessions([
    session(sessionId, { status: 'running', lastEventId: 311 }) as any,
  ]);
  renderHook(() => useSessionsStream());

  emit('stream_meta', { instance_id: 'node-a', latest_id: 272 });
  emit('session_list', {
    folders: [], sessions: [], total: 0, hasMore: false, nextCursor: null,
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  emit('session_updated', {
    agent_session_id: sessionId,
    status: 'running',
    last_event_id: 315,
  }, '315');

  await act(async () => {
    resolveResponse(jsonResponse({ sessions: [session(sessionId, {
      status: 'completed',
      lastEventId: 314,
    })] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(useSessionStore.getState().sessions[sessionId]).toMatchObject({
    status: 'running',
    lastEventId: 315,
  });
  expect(useSessionStore.getState().feedMembership[sessionId]).toBe('candidate');
  expect(useSessionStore.getState().feedSessionIds).toContain(sessionId);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test.each([false, true])(
  'an in-flight completion patch wins over the hydrated running row (cached=%s)',
  async (cached) => {
    const sessionId = 'pending-completion';
    if (cached) {
      useSessionStore.getState().mergeSessions([
        session(sessionId, { status: 'completed', reviewState: 'acknowledged' }) as any,
      ]);
    }

    let resolveResponse!: (response: Response) => void;
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { resolveResponse = resolve; }));
    mountWithEmptySnapshot();

    emit('session_updated', { agent_session_id: sessionId, status: 'running' }, '101');
    emit('session_updated', {
      agent_session_id: sessionId,
      status: 'completed',
      review_state: 'acknowledged',
    }, '102');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveResponse(jsonResponse({ sessions: [session(sessionId, { status: 'running' })] }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(useSessionStore.getState().sessions[sessionId]).toMatchObject({
      status: 'completed',
      reviewState: 'acknowledged',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  },
);

test('attention set and clear deltas received during hydration apply in order', async () => {
  const sessionId = 'pending-attention-clear';
  const attentionId = 'input_request:req-8';
  let resolveResponse!: (response: Response) => void;
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { resolveResponse = resolve; }));
  mountWithEmptySnapshot();
  const attention = {
    id: attentionId,
    sourceEventId: 1002,
    sessionId,
    kind: 'input_request',
    requestedAt: '2026-10-02T00:00:01Z',
    title: '입력 요청',
    body: '확인할까요?',
    requiresDetail: false,
  };

  emit('session_updated', {
    agent_session_id: sessionId,
    attention_revision: 1002,
    pending_attentions_delta: {
      [attentionId]: { revision: 1002, value: attention },
    },
  }, '101');
  emit('session_updated', {
    agent_session_id: sessionId,
    attention_revision: 1003,
    pending_attentions_delta: {
      [attentionId]: { revision: 1003, value: null },
    },
  }, '102');

  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolveResponse(jsonResponse({ sessions: [session(sessionId, {
      attentionRevision: 1001,
      pendingAttentions: [],
    })] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(useSessionStore.getState().sessions[sessionId].pendingAttentions).toEqual([]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('a valid response-needed patch hydrates one row and applies its attention delta', async () => {
  const fullRow = session('attention', {
    attentionRevision: 1001,
    pendingAttentions: [],
  });
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockResolvedValue(jsonResponse({ sessions: [fullRow] }));
  mountWithEmptySnapshot();
  const attention = {
    id: 'input_request:req-7',
    sourceEventId: 1002,
    sessionId: 'attention',
    kind: 'input_request',
    requestedAt: '2026-10-02T00:00:01Z',
    title: '입력 요청',
    body: '확인할까요?',
    requiresDetail: false,
  };

  emit('session_updated', {
    agent_session_id: 'attention',
    attention_revision: 1002,
    pending_attentions_delta: {
      'input_request:req-7': { revision: 1002, value: attention },
    },
  });

  await waitFor(() => expect(useSessionStore.getState().sessions.attention?.pendingAttentions).toHaveLength(1));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(useSessionStore.getState().feedSessionIds).toContain('attention');
});

test('session_created promotes its complete row into the feed', () => {
  mountWithEmptySnapshot();

  emit('session_created', { session: session('created', { status: 'running' }) });

  expect(useSessionStore.getState().feedMembership.created).toBe('candidate');
  expect(useSessionStore.getState().feedSessionIds).toContain('created');
});


test('report updates arrive without a cached session and explicit empty clears while omission preserves', async () => {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockResolvedValue(jsonResponse({ sessions: [session('pas', { status: 'running' })] }));
  mountWithEmptySnapshot();
  const entries = [{ key: 'ask-one', kind: 'ask', title: '예산', card_numbers: [270], context: '맥락', action: '답해 주세요', options: ['응'], state: 'open', answer: '', updated_at: '2026-10-13T00:00:00Z' }];
  emit('session_updated', { agent_session_id: 'pas', persistent_report: entries }, '101');
  expect((useSessionStore.getState() as any).persistentReportsBySession?.pas?.entries).toEqual(entries);
  emit('session_updated', { agent_session_id: 'pas', status: 'running' }, '102');
  expect((useSessionStore.getState() as any).persistentReportsBySession?.pas?.entries).toEqual(entries);
  emit('session_updated', { agent_session_id: 'pas', persistent_report: [] }, '103');
  expect((useSessionStore.getState() as any).persistentReportsBySession?.pas?.entries).toEqual([]);
  await waitFor(() => expect(useSessionStore.getState().sessions.pas?.status).toBe('running'));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const requested = new URL(fetchMock.mock.calls[0][0]);
  expect(requested.pathname).toBe('/api/sessions');
  expect(requested.searchParams.getAll('session_id')).toEqual(['pas']);
  expect((useSessionStore.getState() as any).persistentReportsBySession?.pas?.entries).toEqual([]);
});

test('카드 후손 활동을 반영하고 새 하위 세션 연속 생성은 한 번 재조회한다', async () => {
  jest.useFakeTimers();
  const { useCardStore } = require('../../store/cardStore');
  const { cardFixture } = require('../../test-support/cards');
  const main = session('main', { status: 'running' });
  const child = session('child', { callerSessionId: 'main', status: 'running' });
  const detail = { card: cardFixture({ id: 'card', assigneeSessionId: 'main' }), reports: [], questions: [], sessions: [main], descendantSessions: [child] };
  useCardStore.setState({ details: { card: detail }, rows: { card: detail.card } });
  (global.fetch as jest.Mock).mockResolvedValue(jsonResponse(detail));
  const unwatch = require('../../store/cardStore').watchCard('card');
  const hook = renderHook(() => useSessionsStream());
  emit('session_updated', { agent_session_id: 'child', last_activity: { kind: 'thinking', text: '생각', at: '2026-12-04T00:00:00Z' } });
  expect(useCardStore.getState().details.card.descendantSessions[0].lastActivity.text).toBe('생각');
  emit('session_created', { session: { agent_session_id: 'new-1', callerSessionId: 'main' } });
  emit('session_created', { session: { agent_session_id: 'new-2', callerSessionId: 'main' } });
  await act(async () => { jest.advanceTimersByTime(200); await Promise.resolve(); });
  expect((global.fetch as jest.Mock).mock.calls.filter(([url]: [string]) => String(url).endsWith('/api/cards/card'))).toHaveLength(1);
  hook.unmount();
  unwatch();
  jest.useRealTimers();
});

test('live catalog changes preserve single-user metadata and refresh the stars list', async () => {
  mountWithEmptySnapshot();
  const folder = { id: 'kept', name: 'Kept', sortOrder: 0 };
  useSessionStore.getState().setCatalog({
    folders: [
      { ...folder, kind: 'home', starred: true, projectPageVersion: 7 },
      { id: 'removed', name: 'Removed', sortOrder: 1, starred: true },
    ],
    sessions: {},
  });
  const removedStar = { folderId: 'removed', page: { id: 'removed-page' } };
  const getStarredFolders = jest.fn()
    .mockResolvedValueOnce({ items: [removedStar], nextCursor: null })
    .mockResolvedValueOnce({ items: [], nextCursor: null });
  const api = { getStarredFolders } as unknown as ApiClient;
  const starred = renderHook(() => usePlannerStarred(api));
  await waitFor(() => expect(starred.result.current.data.items).toEqual([removedStar]));
  const before = selectPlannerInvalidationKeys(usePlannerStore.getState().invalidation).starred;

  emit('catalog_updated', { folders: [folder], sessions_delta: {} });

  const { catalog } = useSessionStore.getState();
  expect(catalog.folderLevels).toBeUndefined();
  expect(catalog.folders).toEqual([{ ...folder, kind: 'home', starred: true, projectPageVersion: 7 }]);
  expect(selectPlannerInvalidationKeys(usePlannerStore.getState().invalidation).starred).toBe(before + 1);
  await waitFor(() => expect(starred.result.current.data.items).toEqual([]));
  expect(getStarredFolders).toHaveBeenCalledTimes(2);
});
