import { describe, expect, it, vi } from "vitest";

describe.each([
  [["ko-KR"], "ko", "설정"],
  [["en-US"], "en", "Settings"],
  [["ja"], "ja", "設定"],
  [["zh-CN"], "zh-Hans", "设置"],
  [["zh-TW"], "en", "Settings"],
  [["fr"], "en", "Settings"],
])("navigator.languages %j", (languages, expected, settingsTitle) => {
  it(`uses ${expected} and marks the document with it`, async () => {
    vi.resetModules();
    Object.defineProperty(navigator, "languages", { configurable: true, get: () => languages });
    const { desktopI18n } = await import("../i18n");
    expect(desktopI18n.language).toBe(expected);
    expect(document.documentElement.lang).toBe(expected);
    expect(desktopI18n.t("settings.title")).toBe(settingsTitle);
  });
});
