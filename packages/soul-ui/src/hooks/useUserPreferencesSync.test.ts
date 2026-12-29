/**
 * @vitest-environment happy-dom
 */

import { createI18n, type Language } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDashboardStore } from "../stores/dashboard-store";
import { setAppearancePreference } from "./useTheme";
import { useUserPreferencesSync } from "./useUserPreferencesSync";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UPLOADED = "/api/user/background?v=1";

function Harness() {
  useUserPreferencesSync("user@example.com");
  return null;
}

function serverResponse(preferences: Record<string, unknown>) {
  return Response.json({
    email: "user@example.com",
    preferences,
    hasBackground: true,
    backgroundUrl: UPLOADED,
    updatedAt: "2026-07-09T03:05:06+00:00",
  });
}

describe("useUserPreferencesSync", () => {
  let root: Root;
  let container: HTMLDivElement;
  let storedLanguage: Language | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    }));
    localStorage.clear();
    storedLanguage = undefined;
    setAppearancePreference("system");
    useDashboardStore.getState().reset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    fetchMock = vi.fn(async (_url: string, init?: RequestInit) => (
      init?.method === "PUT"
        ? serverResponse(JSON.parse(String(init.body)))
        : serverResponse({ appearance: "system", language: storedLanguage, wallpaper: { mode: "photo", customImage: UPLOADED } })
    ));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function mount(initialLanguage: Language) {
    const i18n = createI18n(initialLanguage);
    await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(Harness))));
    return i18n;
  }

  function savedBodies() {
    return fetchMock.mock.calls
      .filter(([url, init]) => url === "/api/user/preferences" && (init as RequestInit | undefined)?.method === "PUT")
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
  }

  async function waitForSave(count: number) {
    await act(async () => {
      await vi.waitFor(() => expect(savedBodies()).toHaveLength(count));
    });
  }

  it("omits language when changing the theme with only a browser locale", async () => {
    const i18n = await mount("en");
    expect(i18n.resolvedLanguage).toBe("en");

    await act(async () => setAppearancePreference("light"));
    await waitForSave(1);

    expect(savedBodies()[0]).toMatchObject({ appearance: "light" });
    expect(savedBodies()[0]).not.toHaveProperty("language");
  });

  it("preserves saved Korean when changing the theme", async () => {
    storedLanguage = "ko";
    const i18n = await mount("en");
    expect(i18n.resolvedLanguage).toBe("ko");

    await act(async () => setAppearancePreference("light"));
    await waitForSave(1);

    expect(savedBodies()[0]).toMatchObject({ appearance: "light", language: "ko" });
  });

  it.each(["ko", "en"] as const)("keeps explicit English on later saves with initial locale %s", async (initialLanguage) => {
    const i18n = await mount(initialLanguage);

    // Language Settings calls changeLanguage when the user picks a language.
    await act(async () => { await i18n.changeLanguage("en"); });
    await waitForSave(1);
    expect(savedBodies()[0]).toMatchObject({ language: "en" });

    await act(async () => setAppearancePreference("light"));
    await waitForSave(2);
    expect(savedBodies()[1]).toMatchObject({ appearance: "light", language: "en" });
    expect(fetchMock.mock.calls.filter(([, init]) => !(init as RequestInit | undefined)?.method)).toHaveLength(1);
  });

  it("keeps the uploaded photo when the user switches to bokeh", async () => {
    await mount("en");
    expect(useDashboardStore.getState().uploadedBackgroundUrl).toBe(UPLOADED);
    expect(useDashboardStore.getState().wallpaper).toEqual({ mode: "photo", customImage: UPLOADED });

    await act(async () => useDashboardStore.getState().setWallpaper({ mode: "bokeh" }));
    await waitForSave(1);

    const body = savedBodies()[0];
    expect(body.wallpaper).toEqual({ mode: "bokeh" });
    expect(body.clearBackground).toBe(false);
    expect(useDashboardStore.getState().uploadedBackgroundUrl).toBe(UPLOADED);
  });
});
