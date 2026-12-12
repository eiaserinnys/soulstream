import type { CardDto } from '../../api/cardTypes';
import { groupCardDesk } from './cardDeskGroups';

export function attentionCardIds(cards: readonly CardDto[], now = Date.now()): string[] {
  return groupCardDesk(cards, now).flatMap(group => group.cards)
    .filter(card => (card.status === 'review' || (card.status === 'blocked' && card.blockedKind !== 'limit'))
      && (!card.snoozedUntil || Date.parse(card.snoozedUntil) <= now))
    .map(card => card.id);
}

export function nextAttentionCardId(startOrder: readonly string[], cards: readonly CardDto[], processedId: string, now = Date.now()): string | null {
  const attention = attentionCardIds(cards, now).filter(id => id !== processedId);
  return startOrder.slice(startOrder.indexOf(processedId) + 1).find(id => attention.includes(id)) ?? attention[0] ?? null;
}
