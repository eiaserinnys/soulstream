import type { StateCreator } from "zustand";
import { forgetChatDelivery } from "../chat-outbox";
import type { DashboardActions, DashboardState } from "../dashboard-store-types";

export function getPendingChatSendInitialState(): Pick<DashboardState, "pendingChatSends"> {
  return { pendingChatSends: {} };
}

export type PendingChatSendSlice = Pick<DashboardState, "pendingChatSends"> &
  Pick<DashboardActions, "setPendingChatSend" | "removePendingChatSend">;

export function withoutPendingChatSends(
  pendingChatSends: DashboardState["pendingChatSends"],
  sessionId: string,
  ids: readonly string[],
): DashboardState["pendingChatSends"] {
  const current = pendingChatSends[sessionId];
  if (!current?.some((pending) => ids.includes(pending.id))) return pendingChatSends;
  const remaining = current.filter((pending) => !ids.includes(pending.id));
  const next = { ...pendingChatSends, [sessionId]: remaining };
  if (remaining.length === 0) delete next[sessionId];
  return next;
}

export const createPendingChatSendSlice: StateCreator<
  DashboardState & DashboardActions,
  [],
  [],
  PendingChatSendSlice
> = (set) => ({
  ...getPendingChatSendInitialState(),

  setPendingChatSend: (sessionId, pending) =>
    set((state) => {
      const current = state.pendingChatSends[sessionId] ?? [];
      const index = current.findIndex((candidate) => candidate.id === pending.id);
      if (current[index] === pending) return state;
      const next = index === -1
        ? [...current, pending]
        : current.map((candidate, position) => position === index ? pending : candidate);
      return { pendingChatSends: { ...state.pendingChatSends, [sessionId]: next } };
    }),

  removePendingChatSend: (sessionId, id) => {
    forgetChatDelivery(sessionId, id);
    set((state) => {
      const next = withoutPendingChatSends(state.pendingChatSends, sessionId, [id]);
      return next === state.pendingChatSends ? state : { pendingChatSends: next };
    });
  },
});
