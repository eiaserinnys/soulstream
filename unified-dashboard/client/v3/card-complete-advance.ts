import { groupCardRail, type CardRailGroupCard, type CardRailGroupKey } from "@seosoyoung/soul-ui/cards/card-rail-groups";

export function nextCardAfterCompletion(cards: readonly CardRailGroupCard[], collapsed: readonly CardRailGroupKey[], completedId: string, now = Date.now()): string | null | undefined {
  const order = groupCardRail(cards, now).filter(group => group.key !== "on_hold" && group.key !== "archived")
    .flatMap(group => group.cards.map(card => ({ id: card.id, hidden: collapsed.includes(group.key) })));
  const position = order.findIndex(entry => entry.id === completedId);
  if (position < 0) return undefined;
  const after = order.slice(position + 1).find(entry => !entry.hidden);
  const before = order.slice(0, position).reverse().find(entry => !entry.hidden);
  return (after ?? before)?.id ?? null;
}
