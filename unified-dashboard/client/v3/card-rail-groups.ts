import { sortByStatusChange, type OrderedCard } from "@seosoyoung/soul-ui/cards/card-order";

export type CardRailGroupKey = "attention" | "running" | "waiting" | "archived";
export interface CardRailGroupCard extends OrderedCard { blockedKind?: string | null; snoozedUntil?: string | null }

const RECENT_TERMINAL_MS = 24 * 60 * 60 * 1000;

function railGroupKey(card: CardRailGroupCard, now: number): CardRailGroupKey | null {
  if (card.snoozedUntil && Date.parse(card.snoozedUntil) > now) return "archived";
  switch (card.status) {
    case "review": return "attention";
    case "blocked": return card.blockedKind === "limit" ? "running" : "attention";
    case "running":
    case "awaiting_verification": return "running";
    case "queued":
    case "todo": return "waiting";
    case "on_hold": return "archived";
    case "done":
    case "cancelled": return Date.parse(card.statusChangedAt ?? card.updatedAt) >= now - RECENT_TERMINAL_MS ? "archived" : null;
    default: return null;
  }
}

export function groupCardRail<T extends CardRailGroupCard>(cards: readonly T[], now = Date.now()): { key: CardRailGroupKey; cards: T[] }[] {
  const keys: readonly CardRailGroupKey[] = ["attention", "running", "waiting", "archived"];
  const sorted = sortByStatusChange(cards);
  return keys.map(key => ({ key, cards: sorted.filter(card => railGroupKey(card, now) === key) })).filter(group => group.cards.length > 0);
}

export function attentionCardIds(cards: readonly CardRailGroupCard[], now = Date.now()): string[] {
  return groupCardRail(cards, now).find(group => group.key === "attention")?.cards.map(card => card.id) ?? [];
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
