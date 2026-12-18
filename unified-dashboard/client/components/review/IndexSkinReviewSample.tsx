import { useTranslation } from "react-i18next";
import { Button, WallpaperLayer } from "@seosoyoung/soul-ui";
import { DEFAULT_WALLPAPER_PHOTO_URL, type WallpaperSettings } from "@seosoyoung/soul-ui/lib/wallpaper-settings";
import { useIndexDesignAttributes } from "../../v3/v3-dashboard-styles";
import "./index-skin-review.css";

const WALLPAPERS: Array<{ key: string; labelKey: string; settings: WallpaperSettings }> = [
  { key: "dawn-ridge", labelKey: "settings.wallpaper.dawn-ridge", settings: { mode: "photo", customImage: DEFAULT_WALLPAPER_PHOTO_URL } },
  { key: "bokeh", labelKey: "settings.bokeh", settings: { mode: "bokeh" } },
  { key: "aurora", labelKey: "settings.wallpaper.aurora", settings: { mode: "photo", customImage: "/wallpapers/aurora.webp" } },
  { key: "plain", labelKey: "settings.plain", settings: { mode: "plain" } },
];

const SURFACES = [
  { className: "glass", label: "glass" },
  { className: "glass-strong glass-chrome", label: "glass-strong" },
  { className: "liquid-glass-card", label: "liquid-glass-card" },
  { className: "v3-surface", label: "v3-surface" },
];

export function IndexSkinReviewSample() {
  useIndexDesignAttributes();
  const { t } = useTranslation();

  return (
    <div className="card2742-index-sample" data-testid="index-skin-review-sample">
      <div className="card2742-index-panels">
        {SURFACES.map((surface) => (
          <div key={surface.className} className={`${surface.className} card2742-index-panel`}>
            <span className="card2742-index-kicker">{surface.label}</span>
            <strong className="card2742-index-title">Index skin</strong>
            <span className="card2742-index-mono">2026-12-18 12:34 / 1,024 / 99.9%</span>
            <Button type="button" size="sm">{surface.label}</Button>
          </div>
        ))}
      </div>
      <div className="card2742-wallpaper-grid">
        {WALLPAPERS.map((wallpaper) => (
          <div key={wallpaper.key} className="card2742-wallpaper-frame" data-wallpaper-sample={wallpaper.key}>
            <WallpaperLayer settings={wallpaper.settings} />
            <span className="card2742-wallpaper-label">{t(wallpaper.labelKey)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
