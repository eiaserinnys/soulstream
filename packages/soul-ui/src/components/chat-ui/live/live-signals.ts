import { create } from "zustand";

export type LiveCardEvent = { seq: number; folderId: string | null; cardId: string | null };
export type LiveSessionEvent = { seq: number; sessionId: string };

/** What the session catalog stream tells live-bound chat parts: whether it is attached, and which cards and sessions changed. */
type LiveSignalState = {
  online: boolean;
  resets: number;
  card: LiveCardEvent;
  session: LiveSessionEvent;
  connected(): void;
  disconnected(): void;
  replayed(): void;
  cardUpdated(folderId: string | null, cardId?: string): void;
  sessionChanged(sessionId: string): void;
  reset(): void;
};

const initial = { online: true, resets: 0, card: { seq: 0, folderId: null, cardId: null }, session: { seq: 0, sessionId: "" } };

export const liveSignals = create<LiveSignalState>((set) => ({
  ...initial,
  connected: () => set(state => state.online ? state : { online: true, resets: state.resets + 1 }),
  disconnected: () => set(state => state.online ? { online: false } : state),
  replayed: () => set(state => ({ resets: state.resets + 1 })),
  cardUpdated: (folderId, cardId) => set(state => ({ card: { seq: state.card.seq + 1, folderId, cardId: cardId ?? null } })),
  sessionChanged: (sessionId) => set(state => ({ session: { seq: state.session.seq + 1, sessionId } })),
  reset: () => set(initial),
}));
