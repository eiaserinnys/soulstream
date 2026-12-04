import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createCardUnread, isCardUnread, markAllCardsSeen, markCardSeen, parseCardUnread, serializeCardUnread, type CardUnreadState } from '../../../packages/soul-ui/src/cards/card-unread';

type Card = { id: string; statusChangedAt?: string | null };
export function cardUnreadKey(serverUrl: string, email: string): string {
  return `soulstream:card-status-seen:v1:${JSON.stringify([serverUrl.replace(/\/$/, ''), email.trim().toLowerCase()])}`;
}
export function useCardUnread(serverUrl: string, email: string | null | undefined, cards: readonly Card[], selectedCardId: string | null) {
  const key = serverUrl && email ? cardUnreadKey(serverUrl, email) : '';
  const [stored, setStored] = useState<{ key: string; state: CardUnreadState } | null>(null);
  const stateRef = useRef(stored);
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    let live = true;
    stateRef.current = null;
    setStored(null);
    if (!key) return () => { live = false; };
    void (async () => {
      let state: CardUnreadState;
      try { state = parseCardUnread(await AsyncStorage.getItem(key), new Date().toISOString()); }
      catch { state = createCardUnread(new Date().toISOString()); }
      if (!live) return;
      const value = { key, state };
      stateRef.current = value;
      setStored(value);
      writes.current = writes.current.then(() => AsyncStorage.setItem(key, serializeCardUnread(state))).catch(error => { console.error('Failed to save card read state', error); });
    })();
    return () => { live = false; };
  }, [key]);
  const markSeen = useCallback((cardId: string) => {
    const current = stateRef.current;
    if (!current || current.key !== key) return;
    const state = markCardSeen(current.state, cardId, new Date().toISOString());
    const value = { key, state };
    stateRef.current = value;
    setStored(value);
    writes.current = writes.current.then(() => AsyncStorage.setItem(key, serializeCardUnread(state))).catch(error => { console.error('Failed to save card read state', error); });
  }, [key]);
  const markAllSeen = useCallback(() => {
    const current = stateRef.current;
    if (!current || current.key !== key) return;
    const state = markAllCardsSeen(current.state, new Date().toISOString());
    const value = { key, state };
    stateRef.current = value;
    setStored(value);
    writes.current = writes.current.then(() => AsyncStorage.setItem(key, serializeCardUnread(state))).catch(error => { console.error('Failed to save card read state', error); });
  }, [key]);
  const ready = !!stored && stored.key === key;
  const selectedStatusChangedAt = cards.find(card => card.id === selectedCardId)?.statusChangedAt;
  useEffect(() => {
    if (ready && selectedCardId && selectedStatusChangedAt) markSeen(selectedCardId);
  }, [ready, selectedCardId, selectedStatusChangedAt, markSeen]);
  const unreadIds = useMemo(() => new Set(ready ? cards.filter(card => isCardUnread(card, stored.state)).map(card => card.id) : []), [cards, ready, stored]);
  return { ready, unreadIds, markSeen, markAllSeen };
}
