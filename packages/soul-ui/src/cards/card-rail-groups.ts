export type CardRailGroupKey = "attention" | "running" | "waiting" | "archived";
export interface CardRailGroupCard {
  id: string; status: string; updatedAt: string; statusChangedAt?: string | null;
  completedAt?: string | null; snoozedUntil?: string | null; blockedKind?: string | null;
}

export function groupCardRail<T extends CardRailGroupCard>(cards: readonly T[], now = Date.now()): { key: CardRailGroupKey; cards: T[] }[] {
  const groups: { key: CardRailGroupKey; cards: T[] }[] = [
    { key: "attention", cards: [] }, { key: "running", cards: [] },
    { key: "waiting", cards: [] }, { key: "archived", cards: [] },
  ];
  for (const card of cards) {
    const needsAttention = card.status === "review" || (card.status === "blocked" && card.blockedKind !== "limit");
    const snoozed = needsAttention && Boolean(card.snoozedUntil && Date.parse(card.snoozedUntil) > now);
    const recentTerminal = (card.status === "done" || card.status === "cancelled") && Date.parse(card.statusChangedAt ?? card.completedAt ?? card.updatedAt) >= now - 24 * 60 * 60 * 1000;
    const index = snoozed || card.status === "on_hold" || recentTerminal ? 3
      : needsAttention ? 0
      : card.status === "running" || card.status === "awaiting_verification" || (card.status === "blocked" && card.blockedKind === "limit") ? 1
      : card.status === "queued" || card.status === "todo" ? 2 : -1;
    if (index >= 0) groups[index]!.cards.push(card);
  }
  return groups.filter(group => group.cards.length > 0);
}
