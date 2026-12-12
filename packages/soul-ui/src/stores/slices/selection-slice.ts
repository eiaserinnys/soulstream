/**
 * Selection Slice
 *
 * 세션 다중 선택 상태와 액션.
 */

import type { StateCreator } from "zustand";
import type { DashboardState, DashboardActions } from "../dashboard-store-types";

export type SelectionSlice = Pick<DashboardState, "selectedSessionIds"> &
  Pick<DashboardActions, "clearSelection">;

export const createSelectionSlice: StateCreator<
  DashboardState & DashboardActions,
  [],
  [],
  SelectionSlice
> = (set) => ({
  selectedSessionIds: new Set<string>(),

  clearSelection: () => set({ selectedSessionIds: new Set() }),
});
