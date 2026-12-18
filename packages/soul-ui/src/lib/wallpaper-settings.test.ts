import { describe, expect, it } from "vitest";
import {
  DEFAULT_WALLPAPER_PHOTO_URL,
  DEFAULT_WALLPAPER_SETTINGS,
  normalizeWallpaperSettings,
} from "./wallpaper-settings";

describe("wallpaper settings", () => {
  it("defaults to the bundled dawn ridge photo", () => {
    expect(DEFAULT_WALLPAPER_PHOTO_URL).toBe("/wallpapers/dawn-ridge.webp");
    expect(DEFAULT_WALLPAPER_SETTINGS).toEqual({
      mode: "photo",
      customImage: DEFAULT_WALLPAPER_PHOTO_URL,
    });
    expect(normalizeWallpaperSettings(undefined)).toEqual(DEFAULT_WALLPAPER_SETTINGS);
  });

  it("preserves bokeh, aurora, plain, and photo selections", () => {
    expect(normalizeWallpaperSettings({ mode: "bokeh" })).toEqual({ mode: "bokeh" });
    expect(normalizeWallpaperSettings({ mode: "photo", customImage: "/wallpapers/aurora.webp" })).toEqual({
      mode: "photo",
      customImage: "/wallpapers/aurora.webp",
    });
    expect(normalizeWallpaperSettings({ mode: "plain" })).toEqual({ mode: "plain" });
    expect(normalizeWallpaperSettings({ mode: "photo", customImage: "/api/user/background?v=3" })).toEqual({
      mode: "photo",
      customImage: "/api/user/background?v=3",
    });
    expect(normalizeWallpaperSettings({ mode: "photo" })).toEqual({ mode: "photo" });
  });

  it("keeps legacy personal settings instead of dropping them", () => {
    expect(normalizeWallpaperSettings({ mode: "metal" })).toEqual({ mode: "metal" });
    expect(normalizeWallpaperSettings({ mode: "photo", customImage: "/wallpapers/silk-curves.webp" })).toEqual({
      mode: "photo",
      customImage: "/wallpapers/silk-curves.webp",
    });
  });
});
