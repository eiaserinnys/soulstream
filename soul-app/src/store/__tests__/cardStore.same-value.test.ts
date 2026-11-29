import type { CardDetail, CardCheckItem } from '../../api/cardTypes';
import { cardFixture } from '../../test-support/cards';
import { beginCardListRequest, useCardStore } from '../cardStore';

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const item = (id: number): CardCheckItem => ({ id, title: `항목 ${id}`, state: 'todo', evidence: [], result: null, caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null, display: 'todo' });
const detail = (id: string): CardDetail => ({
  card: cardFixture({ id, items: [item(1), item(2)] }),
  reports: [], comments: [], questions: [], sessions: [],
} as CardDetail);

beforeEach(() => useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} }));

test('같은 상세와 목록은 상태와 순서를 유지한다', () => {
  const a = detail('a');
  useCardStore.getState().putDetail(a);
  const before = useCardStore.getState();
  useCardStore.getState().putDetail(copy(a));
  expect(useCardStore.getState()).toBe(before);
  const request = beginCardListRequest();
  useCardStore.getState().putCards([copy(a.card)], request.seq, request.ticket);
  expect(useCardStore.getState()).toBe(before);
  expect(useCardStore.getState().seq).toBe(before.seq);
});

test('항목 하나가 바뀌면 해당 카드와 항목만 새 참조다', () => {
  const a = detail('a');
  const b = detail('b');
  useCardStore.getState().putDetail(a);
  useCardStore.getState().putDetail(b);
  const before = useCardStore.getState();
  const changed = copy(a);
  changed.card.items![0]!.title = '바뀐 항목';
  useCardStore.getState().putDetail(changed);
  const after = useCardStore.getState();
  expect(after.rows.a).not.toBe(before.rows.a);
  expect(after.rows.a.items![0]).not.toBe(before.rows.a.items![0]);
  expect(after.rows.a.items![1]).toBe(before.rows.a.items![1]);
  expect(after.details.a.card).toBe(after.rows.a);
  expect(after.rows.b).toBe(before.rows.b);
  expect(after.details.b).toBe(before.details.b);
});
