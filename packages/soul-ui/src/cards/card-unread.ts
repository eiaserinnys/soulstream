export interface CardUnreadState { baseline: string; seen: Record<string, string> }
export function createCardUnread(now: string): CardUnreadState { return { baseline: now, seen: {} }; }
export function isCardUnread(card: { id: string; statusChangedAt?: string | null }, state: CardUnreadState): boolean {
  return Boolean(card.statusChangedAt && Date.parse(card.statusChangedAt) > Math.max(Date.parse(state.baseline), Date.parse(state.seen[card.id] ?? state.baseline)));
}
export function markCardSeen(state: CardUnreadState, cardId: string, now: string): CardUnreadState {
  return { baseline: state.baseline, seen: { ...Object.fromEntries(Object.entries(state.seen).filter(([, at]) => Date.parse(at) > Date.parse(state.baseline))), [cardId]: now } };
}
export function markAllCardsSeen(_state: CardUnreadState, now: string): CardUnreadState { return createCardUnread(now); }
export function parseCardUnread(raw: string | null | undefined, now: string): CardUnreadState {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (value && typeof value === 'object' && 'baseline' in value && typeof value.baseline === 'string'
      && Number.isFinite(Date.parse(value.baseline)) && 'seen' in value && value.seen
      && typeof value.seen === 'object' && !Array.isArray(value.seen)) {
      const baseline = value.baseline;
      return { baseline, seen: Object.fromEntries(Object.entries(value.seen).filter(([, at]) => typeof at === 'string' && Date.parse(at) > Date.parse(baseline))) };
    }
  } catch { return createCardUnread(now); }
  return createCardUnread(now);
}
export function serializeCardUnread(state: CardUnreadState): string { return JSON.stringify(state); }
