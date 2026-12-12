import { cardFixture } from '../../../test-support/cards';
import { attentionCardIds, nextAttentionCardId } from '../cardDeskAttention';

const now = Date.parse('2026-12-03T12:00:00Z');
const card = (id: string, status: 'review' | 'supervisor_review' | 'blocked' | 'running', extra: Record<string, unknown> = {}) =>
  cardFixture({ id, status, statusChangedAt: `2026-12-03T${id === 'first' ? '11:00' : id === 'second' ? '10:30' : '10:00'}:00Z`, ...extra });

test('처리 시작 순서의 뒤에서 아직 결재가 필요한 첫 카드를 고르고 없으면 처음으로 돌아간다', () => {
  const cards = [card('running', 'running'), card('limit', 'blocked', { blockedKind: 'limit' }),
    card('sleep', 'blocked', { snoozedUntil: '2026-12-04T00:00:00Z' }), card('first', 'blocked'),
    card('second', 'review'), card('third', 'review'), card('supervisor', 'supervisor_review')];
  const order = attentionCardIds(cards, now);
  expect(order).toEqual(['first', 'second', 'third']);
  expect(nextAttentionCardId(order, cards, 'first', now)).toBe('second');
  const changed = cards.map(c => c.id === 'second' ? { ...c, status: 'running' as const } : c);
  expect(nextAttentionCardId(order, changed, 'first', now)).toBe('third');
  expect(nextAttentionCardId(order, changed, 'third', now)).toBe('first');
  expect(nextAttentionCardId(order, [cards[3]], 'first', now)).toBeNull();
});
