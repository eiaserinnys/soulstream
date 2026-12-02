export interface CardUnreadState { baseline: string; seen: Record<string, string> }
export function createCardUnread(now: string): CardUnreadState { return { baseline: now, seen: {} }; }
export function isCardUnread(card: { id: string; statusChangedAt?: string | null }, state: CardUnreadState): boolean {
  return Boolean(card.statusChangedAt && Date.parse(card.statusChangedAt) > Math.max(Date.parse(state.baseline), Date.parse(state.seen[card.id] ?? state.baseline)));
}
export function markCardSeen(state: CardUnreadState, cardId: string, now: string): CardUnreadState {
  return { baseline: state.baseline, seen: { ...Object.fromEntries(Object.entries(state.seen).filter(([, at]) => Date.parse(at) > Date.parse(state.baseline))), [cardId]: now } };
}
export function markAllCardsSeen(_state: CardUnreadState, now: string): CardUnreadState { return createCardUnread(now); }
