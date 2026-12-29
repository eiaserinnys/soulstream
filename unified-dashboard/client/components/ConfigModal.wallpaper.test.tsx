/** @vitest-environment happy-dom */

import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

enableReactAct();

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@seosoyoung/soul-ui")>();
  return {
    ...actual,
    useAuth: () => ({
      isLoading: false,
      authEnabled: true,
      devModeEnabled: false,
      isAuthenticated: true,
      user: { email: "user@example.com", name: "User", isAdmin: false },
      refreshAuthStatus: vi.fn(),
      logout: vi.fn(),
      devLogin: vi.fn(),
    }),
  };
});
vi.mock("../hooks/useConfigSettings", () => ({
  useConfigSettings: () => ({ categories: [], formData: {}, loading: false, saving: false, error: null, result: null, changedKeys: [], hasChanges: false, updateField: vi.fn(), save: vi.fn() }),
}));

import { DEFAULT_WALLPAPER_SETTINGS, useDashboardStore } from "@seosoyoung/soul-ui";
import { ConfigModal } from "./ConfigModal";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

const CHOICES = [
  ["dawn-ridge", "새벽 능선", { mode: "photo", customImage: "/wallpapers/dawn-ridge.webp" }],
  ["bokeh", "보케", { mode: "bokeh" }],
  ["aurora", "오로라", { mode: "photo", customImage: "/wallpapers/aurora.webp" }],
  ["plain", "단색", { mode: "plain" }],
] as const;

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  localStorage.clear();
  useDashboardStore.setState({ wallpaper: DEFAULT_WALLPAPER_SETTINGS, uploadedBackgroundUrl: null });
  ({ container: host, root } = createDomView());
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
  await act(async () => root.render(<ConfigModal open onOpenChange={vi.fn()} initialTab="appearance" />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const tiles = () => [...document.body.querySelectorAll<HTMLButtonElement>(".config-wallpaper-options button")];
const tile = (label: string) => tiles().find((button) => button.textContent === label);
const selectedLabels = () => tiles()
  .filter((button) => button.getAttribute("aria-pressed") === "true")
  .map((button) => button.textContent);

describe("ConfigModal wallpaper grid", () => {
  it("lists 새벽 능선, 보케, 오로라, 단색 and marks the default dawn ridge photo", () => {
    expect(tiles().map((button) => button.textContent)).toEqual(["새벽 능선", "보케", "오로라", "단색"]);
    expect(tiles().map((button) => button.dataset.wallpaper)).toEqual(["dawn-ridge", "bokeh", "aurora", "plain"]);
    expect(selectedLabels()).toEqual(["새벽 능선"]);
    expect(document.body.textContent).not.toContain("기본값 복원");
    expect(document.body.textContent).toContain("사진 업로드");
  });

  it("applies each wallpaper immediately to the store and local storage", async () => {
    for (const [key, label, expected] of CHOICES) {
      await act(async () => tile(label)!.click());
      expect(useDashboardStore.getState().wallpaper).toEqual(expected);
      expect(selectedLabels()).toEqual([label]);
      expect(JSON.parse(localStorage.getItem("soul-wallpaper")!)).toEqual(expected);
      expect(tile(label)!.dataset.wallpaper).toBe(key);
    }
  });

  it("shows a my-photo tile for an uploaded picture and switches to its address", async () => {
    await act(async () => useDashboardStore.setState({ uploadedBackgroundUrl: "/api/user/background?v=3" }));
    expect(tiles().map((button) => button.textContent).at(-1)).toBe("내 사진");

    await act(async () => tile("내 사진")!.click());

    expect(useDashboardStore.getState().wallpaper).toEqual({ mode: "photo", customImage: "/api/user/background?v=3" });
    expect(tile("내 사진")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("marks the first wallpaper for a legacy photo setting without an image", async () => {
    await act(async () => useDashboardStore.setState({ wallpaper: { mode: "photo" } }));

    expect(selectedLabels()).toEqual(["새벽 능선"]);
  });

  it("keeps an existing custom preset visible and selected until the user switches", async () => {
    await act(async () => useDashboardStore.setState({ wallpaper: { mode: "photo", customImage: "/wallpapers/silk-curves.webp" } }));

    expect(tiles().map((button) => button.textContent)).toContain("비단 곡선");
    expect(selectedLabels()).toEqual(["비단 곡선"]);

    await act(async () => tile("오로라")!.click());
    expect(useDashboardStore.getState().wallpaper).toEqual({ mode: "photo", customImage: "/wallpapers/aurora.webp" });
    expect(selectedLabels()).toEqual(["오로라"]);
  });
});

describe("ConfigModal Index skin", () => {
  afterEach(() => document.documentElement.removeAttribute("data-design"));
  const advanced = () => document.body.querySelector(".config-advanced");

  it("shows the glass detail controls outside the index design", () => {
    expect(advanced()).not.toBeNull();
  });

  it("drops the glass detail controls while the index design is active", async () => {
    await act(async () => { document.documentElement.setAttribute("data-design", "index"); await Promise.resolve(); });
    expect(advanced()).toBeNull();
    expect(document.body.querySelector('[data-testid="chat-font-size-slider"]')).not.toBeNull();
    await act(async () => { document.documentElement.removeAttribute("data-design"); await Promise.resolve(); });
    expect(advanced()).not.toBeNull();
  });
});

describe("ConfigModal narrow appearance entry", () => {
  const slider = () => document.body.querySelector('[data-testid="chat-font-size-slider"]');

  it("mounts the chat font slider only once the appearance detail is visible on a narrow screen", async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    ({ container: host, root } = createDomView());
    await act(async () => root.render(<ConfigModal open onOpenChange={vi.fn()} />));
    expect(document.body.querySelector(".config-layout")?.getAttribute("data-mobile-index")).toBe("true");
    expect(slider()).toBeNull();
    const appearance = [...document.body.querySelectorAll<HTMLButtonElement>(".config-category-item")].find((item) => item.textContent?.includes("화면과 읽기"));
    await act(async () => appearance!.click());
    expect(document.body.querySelector(".config-layout")?.getAttribute("data-mobile-index")).toBe("false");
    expect(slider()).not.toBeNull();
  });
});
