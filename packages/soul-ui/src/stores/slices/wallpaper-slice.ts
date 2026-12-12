import type { StateCreator } from "zustand";
import { retainEqualValue } from "../../lib/structural-sharing";
import {
  fileToWallpaperDataUrl,
  normalizeWallpaperSettings,
  readWallpaperSettings,
  writeWallpaperSettings,
  type WallpaperMode,
  type WallpaperSettings,
} from "../../lib/wallpaper-settings";
import type { DashboardActions, DashboardState } from "../dashboard-store-types";

export type WallpaperSlice = Pick<DashboardState, "wallpaper" | "uploadedBackgroundUrl"> &
  Pick<DashboardActions, "setWallpaper" | "setWallpaperMode" | "setWallpaperCustomImage" | "setUploadedBackgroundUrl">;

export const createWallpaperSlice: StateCreator<
  DashboardState & DashboardActions,
  [],
  [],
  WallpaperSlice
> = (set, get) => ({
  wallpaper: readWallpaperSettings(),
  uploadedBackgroundUrl: null,

  setUploadedBackgroundUrl: (uploadedBackgroundUrl: string | null) => set({ uploadedBackgroundUrl }),

  setWallpaper: (wallpaper: WallpaperSettings) => {
    const next = normalizeWallpaperSettings(wallpaper);
    writeWallpaperSettings(next);
    set((state) => { const wallpaper = retainEqualValue(state.wallpaper, next); return wallpaper === state.wallpaper ? state : { wallpaper }; });
  },

  setWallpaperMode: (mode: WallpaperMode) => {
    const current = get().wallpaper;
    const next = normalizeWallpaperSettings(
      mode === "photo" ? { ...current, mode } : { mode },
    );
    writeWallpaperSettings(next);
    set((state) => { const wallpaper = retainEqualValue(state.wallpaper, next); return wallpaper === state.wallpaper ? state : { wallpaper }; });
  },

  setWallpaperCustomImage: async (file: File) => {
    const customImage = await fileToWallpaperDataUrl(file);
    const next = normalizeWallpaperSettings({ mode: "photo", customImage });
    writeWallpaperSettings(next);
    set((state) => { const wallpaper = retainEqualValue(state.wallpaper, next); return wallpaper === state.wallpaper ? state : { wallpaper }; });
  },
});
