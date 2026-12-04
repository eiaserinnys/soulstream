import type { CardDto } from '../../api/cardTypes';
import { groupCardDesk } from './cardDeskGroups';

export function cardDeskNotice(cards: readonly CardDto[], unreadIds: ReadonlySet<string>) {
  const listed = groupCardDesk(cards).flatMap(group => group.cards);
  const unread = cards.filter(card => unreadIds.has(card.id));
  const latest = unread.reduce<CardDto | null>((current, card) =>
    !current || Date.parse(card.statusChangedAt ?? '') > Date.parse(current.statusChangedAt ?? '') ? card : current, null);
  return { count: unread.length, latest, openId: (listed.find(card => unreadIds.has(card.id)) ?? listed[0])?.id ?? null };
}
