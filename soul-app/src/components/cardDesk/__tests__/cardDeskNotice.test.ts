import { cardFixture } from '../../../test-support/cards';
import { cardDeskNotice } from '../cardDeskNotice';

test('미확인 수와 최신 변경, 목록 순서의 첫 미확인 카드를 고른다', () => {
  const cards = [
    cardFixture({ id: 'review', status: 'review', statusChangedAt: '2026-12-03T10:00:00Z' }),
    cardFixture({ id: 'running', status: 'running', statusChangedAt: '2026-12-03T11:00:00Z' }),
    cardFixture({ id: 'archived', status: 'on_hold', statusChangedAt: '2026-12-03T12:00:00Z' }),
  ];
  expect(cardDeskNotice(cards, new Set(['review', 'archived']))).toEqual({ count: 2, latest: cards[2], openId: 'review' });
  expect(cardDeskNotice(cards, new Set(['archived'])).openId).toBe('archived');
  expect(cardDeskNotice(cards, new Set()).openId).toBe('running');
  expect(cardDeskNotice([], new Set())).toEqual({ count: 0, latest: null, openId: null });
});
