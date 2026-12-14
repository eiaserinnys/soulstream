import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionEvent } from '../../api/types';
import type { ChatRenderItem } from '../../components/chat/groupChatEvents';
import { useChatStore, type PendingOptimisticEvent } from '../../store/chatStore';
import { readLruCache, writeLruCache } from './async-storage-adapter';

const CHAT_TAIL_EVENTS = 50;
const NO_MESSAGES: PendingOptimisticEvent[] = [];

export function useCachedChatTail(
  sessionId: string | undefined,
  events: SessionEvent[],
  options?: { disabled?: boolean },
): SessionEvent[] {
  const disabled = options?.disabled === true;
  const [cached, setCached] = useState<{ sessionId: string; events: SessionEvent[] }>();
  useEffect(() => {
    if (disabled || !sessionId) return;
    let active = true;
    void readLruCache<SessionEvent[]>('chat_tail', sessionId).then((tail) => {
      if (active && tail?.length) setCached({ sessionId, events: tail });
    });
    return () => { active = false; };
  }, [sessionId, disabled]);
  useEffect(() => {
    if (disabled || !sessionId) return;
    if (events.length > 0) {
      writeLruCache('chat_tail', sessionId, events.slice(-CHAT_TAIL_EVENTS));
    }
  }, [sessionId, events, disabled]);
  const liveSession = useRef<string | undefined>(undefined);
  if (events.length > 0) liveSession.current = sessionId;
  if (disabled) return events;
  return liveSession.current !== sessionId && cached && cached.sessionId === sessionId ? cached.events : events;
}

export function useOutboxMessages(sessionId: string | undefined) {
  const placeholder = useChatStore((state) =>
    sessionId ? state.pendingOptimisticBySession[sessionId] : undefined);
  const outbox = useChatStore((state) =>
    (sessionId ? state.outboxBySession[sessionId] : undefined) ?? NO_MESSAGES);
  return useMemo(() => {
    const sending = outbox.filter((message) => message.pendingStatus === 'sending');
    const first = placeholder ?? sending[0];
    return {
      first,
      queued: placeholder ? sending : sending.slice(1),
      failed: outbox.filter((message) => message.pendingStatus === 'failed'),
    };
  }, [outbox, placeholder]);
}

export function withQueuedMessages(
  reversedItems: ChatRenderItem[],
  first: SessionEvent | undefined,
  queued: PendingOptimisticEvent[],
): ChatRenderItem[] {
  if (queued.length === 0) return reversedItems;
  const found = reversedItems.findIndex((item) => item.key === `evt-${first?.id}`);
  const index = found >= 0 ? found : reversedItems[0]?.kind === 'typing' ? 1 : 0;
  const added = queued
    .map((event): ChatRenderItem => ({ kind: 'event', event, key: `evt-${event.id}` }))
    .reverse();
  return [...reversedItems.slice(0, index), ...added, ...reversedItems.slice(index)];
}
