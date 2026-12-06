import type { StateCreator } from "zustand";
import type { DashboardActions, DashboardState } from "../dashboard-store-types";

export type BoardLayoutSlice = Pick<DashboardState, "folderBoardLayouts">;

/** 폴더 보드 워크스페이스의 마지막 레이아웃(task page id 키)을 영속 대상 상태로 둔다. */
export const createBoardLayoutSlice: StateCreator<
  DashboardState & DashboardActions,
  [],
  [],
  BoardLayoutSlice
> = () => ({
  folderBoardLayouts: {},
});
