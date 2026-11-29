import { afterEach, expect, it, vi } from "vitest";
import { useDashboardStore } from "./dashboard-store";
import { useAgentPortraitStore } from "./agent-portrait-store";

afterEach(() => vi.unstubAllGlobals());

it("keeps wallpaper and glass references for identical settings and applies changes", () => {
  const store = useDashboardStore.getState();
  store.setWallpaper({ mode: "photo", customImage: "/wallpapers/aurora.webp" });
  const wallpaper = useDashboardStore.getState().wallpaper;
  store.setWallpaper({ ...wallpaper });
  expect(useDashboardStore.getState().wallpaper).toBe(wallpaper);
  store.setWallpaper({ mode: "plain" });
  expect(useDashboardStore.getState().wallpaper.mode).toBe("plain");
});

it("keeps equal glass settings and applies changes", () => {
  const store = useDashboardStore.getState();
  const glass = useDashboardStore.getState().liquidGlass;
  store.setLiquidGlass({ ...glass });
  expect(useDashboardStore.getState().liquidGlass).toBe(glass);
  store.setLiquidGlassEnabled(!glass.enabled);
  expect(useDashboardStore.getState().liquidGlass.enabled).toBe(!glass.enabled);
});

it("keeps the portrait dictionary for equal 200 responses and applies a changed portrait", async () => {
  const item = { agent_id: "a", sha256: "one", mime: "image/png", byte_size: 1, updated_at: "x", url: "/api/agent-portraits/a?v=one" };
  let body = { portraits: [item] };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(body)));
  useAgentPortraitStore.setState({ dictionary: new Map(), loaded: false, etag: null, lastFetchedAt: 0 });
  await useAgentPortraitStore.getState().refresh();
  const first = useAgentPortraitStore.getState().dictionary;
  await useAgentPortraitStore.getState().refresh();
  expect(useAgentPortraitStore.getState().dictionary).toBe(first);
  body = { portraits: [{ ...item, sha256: "two", url: "/api/agent-portraits/a?v=two" }] };
  await useAgentPortraitStore.getState().refresh();
  expect(useAgentPortraitStore.getState().dictionary.get("a")?.url).toContain("two");
});
