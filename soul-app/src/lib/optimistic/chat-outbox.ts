import {
  ChatOutboxQueue,
  type ChatOutboxItem,
  type ChatOutboxStatus,
  type ChatTransportResult,
} from '../../../../packages/soul-ui/src/shared/optimistic';
import type { InterveneResponse } from '../../api/types';
import type { PendingOptimisticEvent } from '../../store/chatStore';
import { subscribeAuthScope } from '../auth-scope';
import { readCache, writeCache } from './async-storage-adapter';

export type ChatSender = (item: ChatOutboxItem) => Promise<ChatTransportResult>;

export interface ChatDraft {
  event: PendingOptimisticEvent;
  send: ChatSender;
  failureText?: string;
}

const DELIVERED: ReadonlySet<ChatOutboxStatus> = new Set(['sent', 'queued_next_turn']);
const drafts = new Map<string, ChatDraft>();
const sessionIds = new Set<string>();
const listeners = new Set<(sessionId: string) => void>();
let sendRestored: ChatSender = async () => ({ kind: 'permanent' });

export let chatOutbox = createQueue();

function createQueue(): ChatOutboxQueue {
  const queue = new ChatOutboxQueue({
    transport: (item) => (drafts.get(item.deliveryId)?.send ?? sendRestored)(item),
  });
  queue.subscribe((sessionId) => {
    sessionIds.add(sessionId);
    persistUnsent();
    for (const listener of listeners) listener(sessionId);
  });
  return queue;
}

function persistUnsent(): void {
  const stored = JSON.parse(chatOutbox.serialize()) as { items: ChatOutboxItem[] };
  writeCache('pending_outbox', JSON.stringify({
    ...stored,
    items: stored.items.filter((item) => !DELIVERED.has(item.status)),
  }));
}

export function subscribeChatOutbox(listener: (sessionId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function enqueueChatMessage(sessionId: string, deliveryId: string, draft: ChatDraft): void {
  drafts.set(deliveryId, draft);
  chatOutbox.enqueue(sessionId, {
    deliveryId,
    text: String(draft.event.data?.text ?? ''),
    attachments: draft.event.attachmentItems?.map(({ path }) => path),
  });
}

export function getChatDraft(deliveryId: string): ChatDraft | undefined {
  return drafts.get(deliveryId);
}

export function retryChatMessage(sessionId: string, deliveryId: string, send: ChatSender): void {
  const draft = drafts.get(deliveryId);
  if (draft) drafts.set(deliveryId, { event: draft.event, send });
  chatOutbox.retryFailed(sessionId, deliveryId);
}

export function awaitChatDelivery(sessionId: string, deliveryId: string): Promise<void> {
  const queue = chatOutbox;
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined;
    const check = () => {
      const status = queue.getItems(sessionId).find((item) => item.deliveryId === deliveryId)?.status;
      if (status && status !== 'failed' && !DELIVERED.has(status)) return;
      unsubscribe?.();
      resolve();
    };
    unsubscribe = queue.subscribe(check);
    check();
  });
}

export function chatVerdictResult(verdict: InterveneResponse): ChatTransportResult {
  return verdict.delivered === null || verdict.outcome === 'unknown'
    ? { kind: 'permanent' }
    : { kind: 'success', outcome: verdict.outcome, consumeWhen: verdict.consumeWhen };
}

export function chatFailureResult(error: unknown): ChatTransportResult {
  return { kind: error instanceof TypeError ? 'transient' : 'permanent' };
}

export async function restoreChatOutbox(send?: ChatSender): Promise<void> {
  if (send) sendRestored = send;
  const queue = chatOutbox;
  const raw = await readCache<string>('pending_outbox');
  if (queue === chatOutbox) queue.hydrate(raw ?? null, Date.now());
}

function clearOutbox(): void {
  chatOutbox.dispose();
  drafts.clear();
  chatOutbox = createQueue();
  for (const sessionId of sessionIds) {
    for (const listener of listeners) listener(sessionId);
  }
  sessionIds.clear();
}

export const resetChatOutboxForTest = clearOutbox;

subscribeAuthScope(clearOutbox);
