/**
 * @vitest-environment happy-dom
 */

import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WEBGL_GLASS_STORAGE_KEY } from "../lib/webgl-glass";
import * as webglGlass from "../lib/webgl-glass";
import * as lens from "../lib/liquid-lens";
import * as renderer from "../lib/webgl-glass-renderer";
import { LiquidGlassCard } from "./LiquidGlassCard";
import { LiquidGlassProvider } from "./LiquidGlassProvider";

describe("LiquidGlassProvider", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  let getContextSpy: { mockRestore: () => void } | undefined;

  beforeEach(() => {
    vi.stubGlobal("CSS", { supports: vi.fn(() => false) });
    window.localStorage.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      flushSync(() => root?.unmount());
    }
    getContextSpy?.mockRestore();
    container?.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    root = undefined;
    container = undefined;
    getContextSpy = undefined;
  });

  it("stays no-op when the localStorage flag is enabled but WebGL2 is unavailable", () => {
    window.localStorage.setItem(WEBGL_GLASS_STORAGE_KEY, "1");
    getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(() => null);

    flushSync(() => {
      root!.render(
        createElement(
          LiquidGlassProvider,
          null,
          createElement(
            LiquidGlassCard,
            { webglSurface: true, "data-testid": "surface" },
            "Surface",
          ),
        ),
      );
    });

    const card = container!.querySelector<HTMLElement>('[data-testid="surface"]');
    expect(card).not.toBeNull();
    expect(card!.dataset.liquidGlassWebgl).toBeUndefined();
    expect(container!.querySelector("[data-liquid-glass-webgl-provider='true']")).toBeNull();
    expect(document.documentElement.getAttribute("data-webgl-glass")).toBe("off");
  });

  it("reflects the canvas preference and removes the marker on unmount", () => {
    vi.spyOn(lens, "isChromiumLensRuntime").mockReturnValue(true);
    vi.spyOn(renderer, "createWebglGlassRenderer").mockReturnValue(null);
    getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(() => ({}) as WebGL2RenderingContext);
    window.localStorage.setItem(WEBGL_GLASS_STORAGE_KEY, "0");
    flushSync(() => root!.render(createElement(LiquidGlassProvider, null, "Surface")));
    expect(document.documentElement.getAttribute("data-webgl-glass")).toBe("off");
    expect(container!.querySelector("[data-liquid-glass-webgl-provider='true']")).toBeNull();

    window.localStorage.setItem(WEBGL_GLASS_STORAGE_KEY, "1");
    flushSync(() => window.dispatchEvent(new Event("storage")));
    expect(document.documentElement.getAttribute("data-webgl-glass")).toBe("on");
    expect(container!.querySelector("[data-liquid-glass-webgl-provider='true']")).not.toBeNull();

    flushSync(() => root!.unmount());
    root = undefined;
    expect(document.documentElement.hasAttribute("data-webgl-glass")).toBe(false);
  });

  it("pauses the 700ms preference poll and the rAF render loop while hidden, and runs them once immediately when visible again", () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    try {
      vi.spyOn(lens, "isChromiumLensRuntime").mockReturnValue(true);
      getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockImplementation(() => ({}) as WebGL2RenderingContext);
      window.localStorage.setItem(WEBGL_GLASS_STORAGE_KEY, "0");
      const readOverride = vi.spyOn(webglGlass, "readWebglGlassOverride").mockImplementation(
        () => window.localStorage.getItem(WEBGL_GLASS_STORAGE_KEY) === "1",
      );
      const glassRenderer = {
        resize: vi.fn(),
        render: vi.fn(),
        updateSettings: vi.fn(),
        updateWallpaper: vi.fn(),
        destroy: vi.fn(),
      };
      vi.spyOn(renderer, "createWebglGlassRenderer").mockReturnValue(glassRenderer as unknown as renderer.WebglGlassRenderer);

      let nextFrameId = 1;
      const frames = new Map<number, FrameRequestCallback>();
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        const id = nextFrameId++;
        frames.set(id, callback);
        return id;
      });
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
        frames.delete(id);
      });
      const runFrame = (time: number) => {
        const callbacks = [...frames.values()];
        frames.clear();
        for (const callback of callbacks) callback(time);
      };

      flushSync(() => root!.render(createElement(LiquidGlassProvider, null, "Surface")));
      window.localStorage.setItem(WEBGL_GLASS_STORAGE_KEY, "1");
      flushSync(() => window.dispatchEvent(new Event("storage")));
      expect(container!.querySelector("[data-liquid-glass-webgl-provider='true']")).not.toBeNull();
      expect(frames.size).toBe(1);
      expect(glassRenderer.render).not.toHaveBeenCalled();
      runFrame(1000);
      expect(glassRenderer.render).toHaveBeenCalledTimes(1);
      expect(frames.size).toBe(1);

      readOverride.mockClear();
      vi.advanceTimersByTime(700);
      expect(readOverride).toHaveBeenCalledTimes(1);
      expect(glassRenderer.render).toHaveBeenCalledTimes(1);

      visibility = "hidden";
      flushSync(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(frames.size).toBe(0);
      readOverride.mockClear();
      vi.advanceTimersByTime(2100);
      expect(readOverride).not.toHaveBeenCalled();
      expect(glassRenderer.render).toHaveBeenCalledTimes(1);

      visibility = "visible";
      flushSync(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(readOverride).toHaveBeenCalledTimes(1);
      expect(glassRenderer.render).toHaveBeenCalledTimes(2);
      expect(frames.size).toBe(1);

      readOverride.mockClear();
      vi.advanceTimersByTime(700);
      expect(readOverride).toHaveBeenCalledTimes(1);
      runFrame(2000);
      expect(glassRenderer.render).toHaveBeenCalledTimes(3);
      expect(frames.size).toBe(1);
    } finally {
      delete (document as unknown as { visibilityState?: DocumentVisibilityState }).visibilityState;
      vi.useRealTimers();
    }
  });
});
