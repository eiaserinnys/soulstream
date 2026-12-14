/** 카드 #2527 앵커 모드: around 첫 창, after 이어 받기, 합류, 최신 복귀, 떠날 때 버리기. */
import { act, renderHook } from '@testing-library/react-native';
import type { HistoricalMessage } from '../../../api/client';
import { useChatHistoryPagination } from '../useChatHistoryPagination';
import {
  cleanupChatHistoryTest,
  makeApi,
  makeDeps,
  makeHistoricalMessage,
  resetChatHistoryTestScope,
  SID_A,
  SID_B,
} from '../test-helpers/useChatHistoryPagination';
import { flushInAct } from '../../../test-support/act';

function desc(ids: number[]): HistoricalMessage[] {
  return ids.map((id) => makeHistoricalMessage(id));
}

describe('useChatHistoryPagination anchor mode', () => {
  beforeEach(resetChatHistoryTestScope);
  afterEach(async () => {
    await cleanupChatHistoryTest();
    jest.restoreAllMocks();
  });

  test('표적이 불러온 범위에 없으면 크롤 없이 around 한 번으로 받고 lastEventId를 창의 id로 바꾸지 않는다', async () => {
    const api = makeApi(async (_sid, params) => {
      if (params.around === 42) {
        return {
          messages: desc([44, 43, 42, 41]),
          next_cursor: '2026-01-01T00:00:41Z,41',
          newer_cursor: '2026-01-01T00:00:44Z,44',
        };
      }
      return { messages: [], next_cursor: null };
    });
    const mergeEvents = jest.fn();
    const setLastEventId = jest.fn();
    const clearSession = jest.fn();
    const deps = makeDeps({
      api,
      sessionId: SID_A,
      mergeEvents,
      setLastEventId,
      clearSession,
      anchorRequest: { sessionId: SID_A, eventId: 42, key: 'anchor-42' },
    });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await flushInAct(3);

    expect(api.getTimeline).toHaveBeenCalledTimes(1);
    expect(api.getTimeline).toHaveBeenCalledWith(
      SID_A,
      expect.objectContaining({ limit: 100, around: 42 }),
    );
    const params = api.getTimeline.mock.calls[0][1] as Record<string, unknown>;
    expect(params).not.toHaveProperty('before');
    expect(params).not.toHaveProperty('after');
    expect(clearSession).toHaveBeenCalledWith(SID_A);
    expect(mergeEvents).toHaveBeenCalledTimes(1);
    expect(setLastEventId).not.toHaveBeenCalled();
    expect(result.current.anchorMode).toBe(true);
    expect(result.current.anchorEventId).toBe(42);
    expect(result.current.newerCursor).toBe('2026-01-01T00:00:44Z,44');
    expect(result.current.historyCursor).toBe('2026-01-01T00:00:41Z,41');
    // 자동 보충은 앵커 모드에서 돌지 않는다.
    expect(api.getTimeline).toHaveBeenCalledTimes(1);
  });

  test('아래 끝에서 after로 받아 붙이고, newer_cursor가 남아 있으면 앵커 모드를 유지한다', async () => {
    const api = makeApi(async (_sid, params) => {
      if (params.around === 42) {
        return {
          messages: desc([44, 43, 42, 41]),
          next_cursor: 'c,41',
          newer_cursor: 'c,44',
        };
      }
      if (params.after === 'c,44') {
        return {
          messages: desc([49, 48, 47]),
          next_cursor: null,
          newer_cursor: 'c,49',
        };
      }
      return { messages: [], next_cursor: null };
    });
    const mergeEvents = jest.fn();
    const setLastEventId = jest.fn();
    const deps = makeDeps({
      api,
      sessionId: SID_A,
      mergeEvents,
      setLastEventId,
      clearSession: jest.fn(),
      anchorRequest: { sessionId: SID_A, eventId: 42, key: 'anchor-42' },
    });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await flushInAct(3);
    expect(result.current.anchorMode).toBe(true);

    act(() => result.current.requestNewer());
    await flushInAct(3);

    expect(api.getTimeline).toHaveBeenCalledTimes(2);
    expect(api.getTimeline).toHaveBeenLastCalledWith(
      SID_A,
      expect.objectContaining({ limit: 100, after: 'c,44' }),
    );
    const params = api.getTimeline.mock.calls[1][1] as Record<string, unknown>;
    expect(params).not.toHaveProperty('before');
    expect(params).not.toHaveProperty('around');
    expect(mergeEvents).toHaveBeenCalledTimes(2);
    expect(setLastEventId).not.toHaveBeenCalled();
    expect(result.current.anchorMode).toBe(true);
    expect(result.current.newerCursor).toBe('c,49');
    expect(result.current.newerLoading).toBe(false);
    expect(result.current.newerError).toBe(false);
  });

  test('newer_cursor가 null이 되면 받은 가장 큰 id를 lastEventId로 두고 평소 모드로 합류한다', async () => {
    const api = makeApi(async (_sid, params) => {
      if (params.around === 42) {
        return {
          messages: desc([44, 43, 42, 41]),
          next_cursor: 'c,41',
          newer_cursor: 'c,44',
        };
      }
      if (params.after === 'c,44') {
        return { messages: desc([49, 48]), next_cursor: null, newer_cursor: null };
      }
      return { messages: [], next_cursor: null };
    });
    const mergeEvents = jest.fn();
    const setLastEventId = jest.fn();
    const deps = makeDeps({
      api,
      sessionId: SID_A,
      mergeEvents,
      setLastEventId,
      clearSession: jest.fn(),
      anchorRequest: { sessionId: SID_A, eventId: 42, key: 'anchor-42' },
    });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await flushInAct(3);
    act(() => result.current.requestNewer());
    await flushInAct(3);

    expect(setLastEventId).toHaveBeenCalledWith(SID_A, '49');
    expect(result.current.anchorMode).toBe(false);
    expect(result.current.anchorEventId).toBeNull();
    expect(result.current.newerCursor).toBeNull();

    // 합류 뒤에는 after를 더 받지 않는다.
    const calls = api.getTimeline.mock.calls.length;
    act(() => result.current.requestNewer());
    await flushInAct(2);
    expect(api.getTimeline).toHaveBeenCalledTimes(calls);
  });

  test('server가 around를 모르면(newer_cursor 칸 없음) 곧바로 합류하고 평소 모드가 된다', async () => {
    const api = makeApi(async (_sid, params) => {
      if (params.around === 42) {
        return { messages: desc([44, 43, 42]), next_cursor: null };
      }
      return { messages: [], next_cursor: null };
    });
    const setLastEventId = jest.fn();
    const deps = makeDeps({
      api,
      sessionId: SID_A,
      setLastEventId,
      clearSession: jest.fn(),
      anchorRequest: { sessionId: SID_A, eventId: 42, key: 'anchor-42' },
    });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await flushInAct(3);

    expect(setLastEventId).toHaveBeenCalledWith(SID_A, '44');
    expect(result.current.anchorMode).toBe(false);
  });

  test('after가 실패하면 그 자리에 다시 받기 상태를 두고 앵커 창은 그대로 둔다', async () => {
    const api = makeApi(async (_sid, params) => {
      if (params.around === 42) {
        return {
          messages: desc([44, 43, 42, 41]),
          next_cursor: 'c,41',
          newer_cursor: 'c,44',
        };
      }
      if (params.after === 'c,44') throw new Error('after failed');
      return { messages: [], next_cursor: null };
    });
    const deps = makeDeps({
      api,
      sessionId: SID_A,
      clearSession: jest.fn(),
      anchorRequest: { sessionId: SID_A, eventId: 42, key: 'anchor-42' },
    });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await flushInAct(3);
    act(() => result.current.requestNewer());
    await flushInAct(3);

    expect(result.current.newerError).toBe(true);
    expect(result.current.newerLoading).toBe(false);
    expect(result.current.anchorMode).toBe(true);
    expect(result.current.anchorEventId).toBe(42);
  });

  test('around가 404면 원문 카드 대체 상태를 남기고 최신 첫 쪽을 다시 받는다', async () => {
    const api = makeApi(async (_sid, params) => {
      if (params.around === 42) throw new Error('404 SESSION_EVENT_NOT_FOUND');
      return { messages: desc([100, 99]), next_cursor: null };
    });
    const setLastEventId = jest.fn();
    const clearSession = jest.fn();
    const deps = makeDeps({
      api,
      sessionId: SID_A,
      setLastEventId,
      clearSession,
      anchorRequest: { sessionId: SID_A, eventId: 42, key: 'anchor-42' },
    });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await flushInAct(4);

    expect(result.current.anchorFailedEventId).toBe(42);
    expect(result.current.anchorMode).toBe(false);
    expect(result.current.anchorEventId).toBeNull();
    expect(api.getTimeline).toHaveBeenCalledTimes(2);
    expect(api.getTimeline).toHaveBeenLastCalledWith(
      SID_A,
      expect.objectContaining({ limit: 100, before: undefined }),
    );
    expect(setLastEventId).toHaveBeenCalledWith(SID_A, '100');
  });

  test('「최신으로」를 누르면 그 창을 버리고 최신 첫 쪽부터 다시 받는다', async () => {
    const api = makeApi(async (_sid, params) => {
      if (params.around === 42) {
        return {
          messages: desc([44, 43, 42, 41]),
          next_cursor: 'c,41',
          newer_cursor: 'c,44',
        };
      }
      return { messages: desc([100, 99]), next_cursor: null };
    });
    const setLastEventId = jest.fn();
    const clearSession = jest.fn();
    const deps = makeDeps({
      api,
      sessionId: SID_A,
      setLastEventId,
      clearSession,
      anchorRequest: { sessionId: SID_A, eventId: 42, key: 'anchor-42' },
    });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await flushInAct(3);
    expect(result.current.anchorMode).toBe(true);

    act(() => result.current.returnToLatest());
    await flushInAct(3);

    expect(clearSession).toHaveBeenCalledTimes(2);
    expect(result.current.anchorMode).toBe(false);
    expect(result.current.anchorEventId).toBeNull();
    expect(api.getTimeline).toHaveBeenLastCalledWith(
      SID_A,
      expect.objectContaining({ limit: 100, before: undefined }),
    );
    expect(setLastEventId).toHaveBeenCalledWith(SID_A, '100');
  });

  test('앵커 모드에서 다른 세션으로 떠나거나 unmount하면 받은 창을 버린다', async () => {
    const api = makeApi(async (_sid, params) => {
      if (params.around === 42) {
        return {
          messages: desc([44, 43, 42, 41]),
          next_cursor: 'c,41',
          newer_cursor: 'c,44',
        };
      }
      return { messages: [], next_cursor: null };
    });
    const clearSession = jest.fn();
    const deps = makeDeps({
      api,
      sessionId: SID_A,
      clearSession,
      anchorRequest: { sessionId: SID_A, eventId: 42, key: 'anchor-42' },
    });

    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) => useChatHistoryPagination({ ...deps, sessionId }),
      { initialProps: { sessionId: SID_A } },
    );
    await flushInAct(3);
    expect(result.current.anchorMode).toBe(true);

    rerender({ sessionId: SID_B });
    await flushInAct(3);

    expect(clearSession).toHaveBeenCalledWith(SID_A);
    expect(result.current.anchorMode).toBe(false);
    expect(result.current.anchorEventId).toBeNull();
  });
});
