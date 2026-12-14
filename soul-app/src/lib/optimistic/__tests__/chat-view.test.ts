/** 카드 #2527: 앵커 창(표적 앞뒤)은 저장 꼬리(chat_tail)로 남기지 않는다. */
import { act, renderHook } from '@testing-library/react-native';
import type { SessionEvent } from '../../../api/types';

jest.mock('../async-storage-adapter', () => ({
  readLruCache: jest.fn(),
  writeLruCache: jest.fn(),
}));

import { readLruCache, writeLruCache } from '../async-storage-adapter';
import { useCachedChatTail } from '../chat-view';

const SID = 'sess-chat-tail';

const liveEvents: SessionEvent[] = [
  { id: '9', type: 'assistant_message', data: { content: 'live' } },
];

describe('useCachedChatTail', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (readLruCache as jest.Mock).mockResolvedValue(undefined);
  });

  test('disabled 동안에는 저장 꼬리를 읽거나 쓰지 않고 store 이벤트만 돌려준다', async () => {
    const cached: SessionEvent[] = [
      { id: '1', type: 'user_message', data: { text: 'cached tail' } },
    ];
    (readLruCache as jest.Mock).mockResolvedValue(cached);

    const { result, rerender } = renderHook(
      ({ disabled }: { disabled: boolean }) =>
        useCachedChatTail(SID, liveEvents, { disabled }),
      { initialProps: { disabled: true } },
    );
    await act(async () => { await Promise.resolve(); });

    expect(result.current).toBe(liveEvents);
    expect(readLruCache).not.toHaveBeenCalled();
    expect(writeLruCache).not.toHaveBeenCalled();

    rerender({ disabled: false });
    await act(async () => { await Promise.resolve(); });

    expect(writeLruCache).toHaveBeenCalledWith('chat_tail', SID, liveEvents);
    expect(result.current).toBe(liveEvents);
  });
});
