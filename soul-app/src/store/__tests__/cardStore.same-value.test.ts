import type { CardDetail, CardCheckItem } from '../../api/cardTypes';
import { cardFixture } from '../../test-support/cards';
import { beginCardListRequest, refreshCard, useCardStore } from '../cardStore';

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const item = (id: number): CardCheckItem => ({ id, title: `항목 ${id}`, state: 'todo', evidence: [], result: null, caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null, display: 'todo' });
const detail = (id: string): CardDetail => ({
  card: cardFixture({ id, items: [item(1), item(2)] }),
  reports: [], comments: [], questions: [], sessions: [],
} as CardDetail);

beforeEach(() => useCardStore.setState({ rows: {}, seq: 0, rowSeq: {}, listTicket: {}, details: {}, pendingItemConfirmations: {} }));

test('경과를 다시 읽지 못하면 이전 경과를 유지하고 재시도 성공 때 오류를 지운다', async () => {
  const progress = { cardId: 'a', sessionIds: [], bundles: [] };
  const api = { getCard: jest.fn(async () => detail('a')), getCardProgress: jest.fn(async () => progress) };
  await refreshCard(api, 'a');
  api.getCardProgress.mockRejectedValueOnce(new Error('offline'));
  await refreshCard(api, 'a');
  expect(useCardStore.getState().details.a).toMatchObject({ progress, progressError: true });
  await refreshCard(api, 'a');
  expect(useCardStore.getState().details.a).toMatchObject({ progress, progressError: false });
});

test('같은 상세와 목록은 행과 상세를 유지하면서 순서를 기록한다', () => {
  const a = detail('a');
  useCardStore.getState().putDetail(a);
  const before = useCardStore.getState();
  useCardStore.getState().putDetail(copy(a));
  const afterDetail = useCardStore.getState();
  expect(afterDetail.rows).toBe(before.rows);
  expect(afterDetail.details).toBe(before.details);
  expect(afterDetail.rows.a).toBe(before.rows.a);
  expect(afterDetail.details.a).toBe(before.details.a);
  expect(afterDetail.seq).toBe(before.seq + 1);
  expect(afterDetail.rowSeq.a).toBe(afterDetail.seq);
  expect(afterDetail.listTicket.a).toBeUndefined();
  const request = beginCardListRequest();
  useCardStore.getState().putCards([copy(a.card)], request.seq, request.ticket);
  const afterList = useCardStore.getState();
  expect(afterList.rows).toBe(before.rows);
  expect(afterList.details).toBe(before.details);
  expect(afterList.rows.a).toBe(before.rows.a);
  expect(afterList.details.a).toBe(before.details.a);
  expect(afterList.seq).toBe(afterDetail.seq + 1);
  expect(afterList.rowSeq.a).toBe(afterList.seq);
  expect(afterList.listTicket.a).toBe(request.ticket);
});

test('같은 최신 목록 뒤에 도착한 오래된 목록은 덮어쓰지 않는다', () => {
  const a = detail('a');
  useCardStore.getState().putDetail(a);
  const before = useCardStore.getState();
  const older = beginCardListRequest();
  const newer = beginCardListRequest();
  useCardStore.getState().putCards([copy(a.card)], newer.seq, newer.ticket);
  useCardStore.getState().putCards([{ ...a.card, title: '오래된 값' }], older.seq, older.ticket);
  expect(useCardStore.getState().rows.a).toBe(before.rows.a);
  expect(useCardStore.getState().details.a).toBe(before.details.a);
  expect(useCardStore.getState().rows.a.title).toBe(a.card.title);
});

test('같은 상세 뒤에 도착한 오래된 목록은 덮어쓰지 않는다', () => {
  const a = detail('a');
  useCardStore.getState().putDetail(a);
  const before = useCardStore.getState();
  const older = beginCardListRequest();
  useCardStore.getState().putDetail(copy(a));
  useCardStore.getState().putCards([{ ...a.card, title: '오래된 값' }], older.seq, older.ticket);
  expect(useCardStore.getState().rows.a).toBe(before.rows.a);
  expect(useCardStore.getState().details.a).toBe(before.details.a);
  expect(useCardStore.getState().rows.a.title).toBe(a.card.title);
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
