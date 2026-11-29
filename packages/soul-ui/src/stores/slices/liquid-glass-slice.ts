import type { StateCreator } from "zustand";
import { retainEqualValue } from "../../lib/structural-sharing";
import {
  normalizeLiquidGlassSettings,
  type LiquidGlassSettings,
} from "../../lib/glass-settings";
import type { DashboardActions, DashboardState } from "../dashboard-store-types";

export type LiquidGlassSlice = Pick<DashboardState, "liquidGlass"> &
  Pick<DashboardActions, "setLiquidGlass" | "setLiquidGlassEnabled">;

export const createLiquidGlassSlice: StateCreator<
  DashboardState & DashboardActions,
  [],
  [],
  LiquidGlassSlice
> = (set, get) => ({
  liquidGlass: normalizeLiquidGlassSettings(null),

  setLiquidGlass: (settings: Partial<LiquidGlassSettings>) => {
    const next = normalizeLiquidGlassSettings({
      ...get().liquidGlass,
      ...settings,
    });
    set((state) => { const liquidGlass = retainEqualValue(state.liquidGlass, next); return liquidGlass === state.liquidGlass ? state : { liquidGlass }; });
  },

  setLiquidGlassEnabled: (enabled: boolean) => {
    const next = normalizeLiquidGlassSettings({
      ...get().liquidGlass,
      enabled,
    });
    set((state) => { const liquidGlass = retainEqualValue(state.liquidGlass, next); return liquidGlass === state.liquidGlass ? state : { liquidGlass }; });
  },
});
