/** @vitest-environment happy-dom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const heic2any = vi.fn();
vi.mock("heic2any", () => ({ default: (...args: unknown[]) => heic2any(...args) }));

import {
  HEIC_OBJECT_URL_CACHE_MAX_ENTRIES,
  clearHeicObjectUrlCache,
  decodeHeicToObjectUrl,
  useHeicImageSource,
} from "./image-source";

describe("HEIC image source cache", () => {
  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let nextObjectUrl = 0;
  let originalCreateObjectURL: PropertyDescriptor | undefined;
  let originalRevokeObjectURL: PropertyDescriptor | undefined;

  beforeEach(() => {
    nextObjectUrl = 0;
    createObjectURL = vi.fn(() => `blob:heic-${++nextObjectUrl}`);
    revokeObjectURL = vi.fn();
    originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      blob: async () => new Blob(["heic-bytes"], { type: "image/heic" }),
    })));
    heic2any.mockResolvedValue(new Blob(["jpeg"], { type: "image/jpeg" }));
  });

  afterEach(() => {
    clearHeicObjectUrlCache();
    heic2any.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (originalCreateObjectURL === undefined) delete (URL as unknown as Partial<Record<string, unknown>>).createObjectURL;
    else Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
    if (originalRevokeObjectURL === undefined) delete (URL as unknown as Partial<Record<string, unknown>>).revokeObjectURL;
    else Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
  });

  it("reuses a decoded object URL and revokes only evicted entries", async () => {
    const first = await decodeHeicToObjectUrl("/photo-a.heic");
    const second = await decodeHeicToObjectUrl("/photo-a.heic");

    expect(second).toBe(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(heic2any).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    for (let index = 0; index < HEIC_OBJECT_URL_CACHE_MAX_ENTRIES; index += 1) {
      await decodeHeicToObjectUrl(`/photo-fill-${index}.heic`);
    }
    expect(revokeObjectURL).toHaveBeenCalledWith(first);

    const decodedAgain = await decodeHeicToObjectUrl("/photo-a.heic");
    expect(decodedAgain).not.toBe(first);
    expect(fetch).toHaveBeenCalledTimes(HEIC_OBJECT_URL_CACHE_MAX_ENTRIES + 2);
  });

  it("does not cache a failed decode", async () => {
    heic2any.mockRejectedValueOnce(new Error("no decoder"));
    await expect(decodeHeicToObjectUrl("/broken.heic")).rejects.toThrow("no decoder");

    const recovered = await decodeHeicToObjectUrl("/broken.heic");
    expect(recovered).toBe("blob:heic-1");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps the decoded URL after unmount so a remount reuses it", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.append(container);
    let root: Root = createRoot(container);
    const Probe = ({ src }: { src: string }) => {
      const heic = useHeicImageSource(src, "image/heic");
      return createElement("img", {
        src: heic.displaySrc,
        alt: "probe",
        onError: () => {
          heic.tryDecode();
        },
      });
    };
    const flush = async () => {
      await act(async () => {
        for (let index = 0; index < 12; index += 1) await Promise.resolve();
      });
    };

    try {
      await act(async () => root.render(createElement(Probe, { src: "/mounted.heic" })));
      const firstImage = container.querySelector("img")!;
      await act(async () => {
        firstImage.dispatchEvent(new Event("error"));
      });
      await flush();
      expect(firstImage.getAttribute("src")).toBe("blob:heic-1");
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(heic2any).toHaveBeenCalledTimes(1);

      await act(async () => root.unmount());
      expect(revokeObjectURL).not.toHaveBeenCalled();

      root = createRoot(container);
      await act(async () => root.render(createElement(Probe, { src: "/mounted.heic" })));
      const secondImage = container.querySelector("img")!;
      await act(async () => {
        secondImage.dispatchEvent(new Event("error"));
      });
      await flush();
      expect(secondImage.getAttribute("src")).toBe("blob:heic-1");
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(heic2any).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
