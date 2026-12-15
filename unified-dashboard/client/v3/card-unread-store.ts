import { useMemo, useEffect, useSyncExternalStore } from "react";
import { createCardUnread, isCardUnread, markAllCardsSeen, markCardSeen, type CardUnreadState } from "@seosoyoung/soul-ui/cards/card-unread";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { readCardUnread, writeCardUnread } from "../lib/card-unread-storage";

let email = "";
let state: CardUnreadState = createCardUnread(new Date().toISOString());
const listeners = new Set<() => void>();
function emit() { listeners.forEach(listener => listener()); }
function initialize(nextEmail: string) {
  const normalized = nextEmail.trim().toLowerCase();
  if (email === normalized) return;
  email = normalized;
  state = email ? readCardUnread(email, new Date().toISOString()) : createCardUnread(new Date().toISOString());
  if (email) writeCardUnread(email, state);
}
function update(next: CardUnreadState) { state = next; if (email) writeCardUnread(email, state); emit(); }
function markSeen(cardId: string) { update(markCardSeen(state, cardId, new Date().toISOString())); }
function markAllSeen() { update(markAllCardsSeen(state, new Date().toISOString())); }
export function useCardUnread(userEmail: string | null | undefined, cards: readonly CardRow[], selectedCardId: string | null) {
  initialize(userEmail ?? "");
  const snapshot = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => state, () => state);
  const selectedStatusChangedAt = cards.find(card => card.id === selectedCardId)?.statusChangedAt;
  useEffect(() => {
    if (selectedCardId && selectedStatusChangedAt) update(markCardSeen(state, selectedCardId, new Date().toISOString()));
  }, [selectedCardId, selectedStatusChangedAt]);
  return {
    unreadIds: useMemo(() => new Set(cards.filter(card => isCardUnread(card, snapshot)).map(card => card.id)), [cards, snapshot]),
    markSeen, markAllSeen,
  };
}
