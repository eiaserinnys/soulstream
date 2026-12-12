/** 보관 기록 복원(202) 기다림과 120초 한도. */
import { act, renderHook } from '@testing-library/react-native';
import { useChatHistoryPagination } from '../useChatHistoryPagination';
import {
  cleanupChatHistoryTest,
  makeApi,
  makeDeps,
  makeHistoricalMessage,
  resetChatHistoryTestScope,
  SID_A,
  useFakeTimersForTest,
} from '../test-helpers/useChatHistoryPagination';

function thawing(retryAfterMs: number) {
  return {
    code: 'SESSION_ARCHIVE_THAWING',
    retryAfterMs,
    messages: [],
    next_cursor: null,
  };
}

describe('useChatHistoryPagination archive thawing', () => {
  beforeEach(resetChatHistoryTestScope);
  afterEach(cleanupChatHistoryTest);

  test('202면 retryAfterMs 뒤 다시 받아 이력을 채운다', async () => {
    useFakeTimersForTest();
    let calls = 0;
    const api = makeApi(async () => {
      calls += 1;
      return calls === 1
        ? thawing(2000)
        : { messages: [makeHistoricalMessage(1)], next_cursor: null };
    });
    const deps = makeDeps({ api, sessionId: SID_A });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getTimeline).toHaveBeenCalledTimes(1);
    expect(result.current.archiveThawing).toBe(true);
    expect(deps.mergeEvents).not.toHaveBeenCalled();

    await act(async () => {
      jest.advanceTimersByTime(2000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getTimeline).toHaveBeenCalledTimes(2);
    expect(deps.mergeEvents).toHaveBeenCalledTimes(1);
    expect(result.current.archiveThawing).toBe(false);
    expect(result.current.hasFetchError).toBe(false);
  });

  test('처음 202에서 120초를 넘기면 기존 실패 상태가 된다', async () => {
    useFakeTimersForTest();
    const api = makeApi(async () => thawing(2000));
    const deps = makeDeps({ api, sessionId: SID_A });

    const { result } = renderHook(() => useChatHistoryPagination(deps));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.archiveThawing).toBe(true);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(120_000);
    });

    expect(result.current.hasFetchError).toBe(true);
    expect(result.current.archiveThawing).toBe(false);
  });
});
