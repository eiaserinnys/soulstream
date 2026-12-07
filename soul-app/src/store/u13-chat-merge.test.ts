import type { SessionEvent } from '../api/types';
import { useChatStore } from './chatStore';

const SESSION = 'u13-merge';
const event = (id: number | string, type: SessionEvent['type'] = 'assistant_message'): SessionEvent => (
  { id: String(id), type, data: { text: `message ${id}` } }
);
const range = (from: number, count: number) => Array.from({ length: count }, (_, index) => event(from + index));
const stored = () => useChatStore.getState().eventsBySession[SESSION] ?? [];
const merge = (events: SessionEvent[], lastEventId?: string) => (
  useChatStore.getState().mergeEvents(SESSION, events, lastEventId)
);
const sortedUnion = (...batches: SessionEvent[][]) => {
  const byId = new Map<string, SessionEvent>();
  for (const batch of batches) for (const item of batch) if (!byId.has(item.id)) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
};

beforeEach(() => useChatStore.getState().clearSession(SESSION));

test('단조 증가 꼬리 묶음은 기존 항목의 마지막 id만 읽고 붙이며 전체 정렬 결과와 같다', () => {
  let olderIdReads = 0;
  const base = range(1, 2500).map((item, index, all) => {
    if (index === all.length - 1) return item;
    const { id, ...rest } = item;
    return Object.defineProperty(rest, 'id', { enumerable: true, get: () => { olderIdReads += 1; return id; } }) as SessionEvent;
  });
  merge(base);
  const before = stored();
  const tail = [event(2501), event(2502, 'complete'), event(2503, 'user_message')];
  olderIdReads = 0;

  merge(tail);

  expect(olderIdReads).toBe(0);
  expect(stored()).not.toBe(before);
  expect(stored().map((item) => item.id)).toEqual(range(1, 2503).map((item) => item.id));
  expect(stored().slice(-3)).toEqual(tail);
});

test('역순, 중복, 선두와 중간 삽입은 정렬 병합과 같게 수렴한다', () => {
  const base = range(100, 2500).filter((item) => item.id !== '1500');
  merge(base);
  const batches = [
    [event(2603), event(2601), event(2602)],
    [event(2603), event(2604), event(2604)],
    [event(1500)],
    range(1, 99),
    [event(2605), event(2599)],
  ];

  for (const batch of batches) merge(batch);

  expect(stored()).toEqual(sortedUnion(base, ...batches));
});

test('이미 있는 꼬리를 다시 받으면 배열 참조를 유지한다', () => {
  merge(range(1, 10));
  const before = stored();

  merge([event(10)], '10');

  expect(stored()).toBe(before);
  expect(useChatStore.getState().lastEventIdBySession[SESSION]).toBeUndefined();
});

test('2,500건을 한 건씩 이어 붙여도 순서가 유지되고 비정상으로 느려지지 않는다', () => {
  merge(range(1, 2500));
  const startedAt = Date.now();

  for (let id = 2501; id <= 5000; id += 1) merge([event(id)], String(id));

  expect(Date.now() - startedAt).toBeLessThan(5000);
  expect(stored()).toHaveLength(5000);
  expect(stored()[4999].id).toBe('5000');
  expect(useChatStore.getState().lastEventIdBySession[SESSION]).toBe('5000');
});
