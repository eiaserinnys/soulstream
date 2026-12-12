import type { SessionEvent } from '../api/types';
import { handleSessionSseEvent } from '../components/chat/sseGate';
import { useChatStore } from '../store/chatStore';

type QueuedEvent = { event: SessionEvent; eid: string };
type GateRefs = Parameters<typeof handleSessionSseEvent>[3];
type GateActions = Parameters<typeof handleSessionSseEvent>[4];

export function makeSseGateRefs(catchingUp: boolean, loading: boolean) {
  return {
    framePhaseRef: {
      current: catchingUp ? 'replay' as const : 'live' as const,
    },
    isCatchingUpRef: { current: catchingUp },
    historyLoadingRef: { current: loading },
    pendingLiveQueueRef: { current: [] as QueuedEvent[] },
    pendingCatchupQueueRef: { current: [] as QueuedEvent[] },
  };
}

export function makeSseGateActions() {
  return {
    triggerAnimation: jest.fn(),
    ingestEvent: jest.fn(),
    ingestEventsBatch: jest.fn(),
    setLastEventId: jest.fn(),
  };
}

export function chatStoreCommits(sessionId: string) {
  return {
    ingestEvent: (event: SessionEvent, cursor?: string) =>
      useChatStore.getState().mergeEvents(sessionId, [event], cursor),
    ingestEventsBatch: (events: SessionEvent[]) =>
      useChatStore.getState().mergeEvents(sessionId, events),
    setLastEventId: (cursor: string) => useChatStore.getState().setLastEventId(sessionId, cursor),
  };
}

export function seedCommittedToolStart(sessionId: string, id: string) {
  const store = useChatStore.getState();
  store.clearSession(sessionId);
  store.mergeEvents(sessionId, [{ id, type: 'tool_start', data: {} }]);
  store.setLastEventId(sessionId, id);
}

export function emitHistorySync(refs: GateRefs, actions: GateActions, lastEventId: number) {
  handleSessionSseEvent('history_sync', { is_live: true, last_event_id: lastEventId }, '', refs, actions);
}

export function emitTextChunks(refs: GateRefs, actions: GateActions, count: number) {
  for (let i = 1; i <= count; i += 1) {
    handleSessionSseEvent('text_delta', { text: `chunk-${i}` }, String(i), refs, actions);
  }
}

export function ingestedBatchSize(actions: { ingestEventsBatch: jest.Mock }) {
  return actions.ingestEventsBatch.mock.calls.reduce(
    (sum, call) => sum + (call[0] as SessionEvent[]).length,
    0,
  );
}
