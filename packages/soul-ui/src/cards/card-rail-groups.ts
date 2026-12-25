import { sortByStatusChange, sortCardsInStatus, type OrderedCard } from "./card-order";

export const TASK_STATUSES = ["running", "blocked", "awaiting_verification", "supervisor_review", "review", "queued", "todo"] as const;
export type TaskStatus = typeof TASK_STATUSES[number];
export const CARD_RAIL_GROUP_KEYS = [...TASK_STATUSES, "on_hold", "archived"] as const;
export type CardRailGroupKey = typeof CARD_RAIL_GROUP_KEYS[number];
export interface CardRailGroupCard extends OrderedCard { blockedKind?: string | null; snoozedUntil?: string | null }

const RECENT_TERMINAL_MS = 24 * 60 * 60 * 1000;

function railGroupKey(card: CardRailGroupCard, now: number): CardRailGroupKey | null {
  if (TASK_STATUSES.some(status => status === card.status)) return card.status as TaskStatus;
  if (card.status === "on_hold") return "on_hold";
  if (card.status === "done" || card.status === "cancelled")
    return Date.parse(card.statusChangedAt ?? card.updatedAt) >= now - RECENT_TERMINAL_MS ? "archived" : null;
  return null;
}

export function groupCardRail<T extends CardRailGroupCard>(cards: readonly T[], now = Date.now()): { key: CardRailGroupKey; cards: T[] }[] {
  return CARD_RAIL_GROUP_KEYS.map(key => {
    const matching = cards.filter(card => railGroupKey(card, now) === key);
    return { key, cards: key === "archived" ? sortByStatusChange(matching) : sortCardsInStatus(matching) };
  }).filter(group => group.cards.length > 0);
}

export function attentionCardIds(cards: readonly CardRailGroupCard[], now = Date.now()): string[] {
  return groupCardRail(cards, now).flatMap(group => group.cards)
    .filter(card => (card.status === "review" || card.status === "blocked" && card.blockedKind !== "limit")
      && !(card.snoozedUntil && Date.parse(card.snoozedUntil) > now)).map(card => card.id);
}

export function nextAttentionCardId(startOrder: readonly string[], cards: readonly CardRailGroupCard[], processedId: string, now = Date.now()): string | null {
  const attention = attentionCardIds(cards, now).filter(id => id !== processedId);
  return startOrder.slice(startOrder.indexOf(processedId) + 1).find(id => attention.includes(id)) ?? attention[0] ?? null;
}

export function cardRailNotice<T extends CardRailGroupCard>(cards: readonly T[], unreadIds: ReadonlySet<string>, now = Date.now()): { count: number; latest: T | null; openId: string | null } {
  const listed = groupCardRail(cards, now).flatMap(group => group.cards);
  const unread = listed.filter(card => unreadIds.has(card.id));
  return { count: unread.length, latest: sortByStatusChange(unread)[0] ?? null, openId: (unread[0] ?? listed[0])?.id ?? null };
}
