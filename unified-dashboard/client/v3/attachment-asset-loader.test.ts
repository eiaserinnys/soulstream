/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAttachmentContentReadableCache,
  downloadAttachmentOriginal,
} from "@seosoyoung/soul-ui/lib/attachment-download";
import {
  ATTACHMENT_ASSET_CACHE_MAX_ENTRIES,
  clearAttachmentAssetCache,
  loadAttachmentAsset,
  type AttachmentAssetLoadInput,
} from "./attachment-asset-loader";

function metadataResponse(attachmentId: string, status: "pending" | "committed" = "committed"): Response {
  return new Response(JSON.stringify({
    descriptor: {
      attachment_id: attachmentId,
      name: `${attachmentId}.png`,
      mime_type: "image/png",
      byte_size: 512,
      checksum_sha256: null,
      width: 10,
      height: 10,
      preview_kind: "image",
      preview_mime_type: "image/png",
    },
    upload_status: status,
  }), { status: 200, headers: { "content-type": "application/json" } });
}

function reference(attachmentId = "asset-1", contextId = "card-1"): AttachmentAssetLoadInput {
  return {
    attachmentId,
    context: { type: "card", id: contextId },
    key: `asset:${attachmentId}`,
    label: "그림",
  };
}

function fetchByAttachment() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const id = /\/api\/attachments\/([^?]+)/.exec(String(input))?.[1] ?? "";
    return metadataResponse(decodeURIComponent(id));
  });
}

describe("attachment asset loader cache", () => {
  afterEach(() => {
    clearAttachmentAssetCache();
    clearAttachmentContentReadableCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("caches committed metadata per attachment and context", async () => {
    const fetchMock = fetchByAttachment();
    vi.stubGlobal("fetch", fetchMock);
    const signal = new AbortController().signal;

    const first = await loadAttachmentAsset(reference(), signal);
    const second = await loadAttachmentAsset({ ...reference(), label: "다시 연 그림" }, signal);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.item).toEqual(first.item);
    expect(second.item).toMatchObject({
      key: "asset:asset-1",
      name: "asset-1.png",
      availability: "ready",
      previewUrl: "/api/attachments/asset-1/content?context_type=card&context_id=card-1",
      originalUrl: "/api/attachments/asset-1/content?context_type=card&context_id=card-1&download=true",
      source: { kind: "asset", attachmentId: "asset-1", context: { type: "card", id: "card-1" } },
    });

    const otherContext = await loadAttachmentAsset(reference("asset-1", "card-2"), signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(otherContext.item.previewUrl).toBe("/api/attachments/asset-1/content?context_type=card&context_id=card-2");
  });

  it("does not cache pending metadata or failed loads", async () => {
    const pendingFetch = vi.fn(async () => metadataResponse("asset-pending", "pending"));
    vi.stubGlobal("fetch", pendingFetch);
    const signal = new AbortController().signal;

    const pendingFirst = await loadAttachmentAsset(reference("asset-pending"), signal);
    const pendingSecond = await loadAttachmentAsset(reference("asset-pending"), signal);
    expect(pendingFetch).toHaveBeenCalledTimes(2);
    expect(pendingFirst.item.availability).toBe("unavailable");
    expect(pendingSecond.item.availability).toBe("unavailable");

    const failingFetch = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", failingFetch);
    await loadAttachmentAsset(reference("asset-failing"), signal);
    await loadAttachmentAsset(reference("asset-failing"), signal);
    expect(failingFetch).toHaveBeenCalledTimes(2);
  });

  it("skips the download HEAD check after committed metadata is cached", async () => {
    const fetchMock = fetchByAttachment();
    vi.stubGlobal("fetch", fetchMock);
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });

    const loaded = await loadAttachmentAsset(reference(), new AbortController().signal);
    await downloadAttachmentOriginal({ url: loaded.item.originalUrl!, filename: "asset-1.png" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(clicked).toHaveLength(1);
  });

  it("evicts least recently used metadata entries", async () => {
    const fetchMock = fetchByAttachment();
    vi.stubGlobal("fetch", fetchMock);
    const signal = new AbortController().signal;

    for (let index = 0; index <= ATTACHMENT_ASSET_CACHE_MAX_ENTRIES; index += 1) {
      await loadAttachmentAsset(reference(`asset-${index}`), signal);
    }
    expect(fetchMock).toHaveBeenCalledTimes(ATTACHMENT_ASSET_CACHE_MAX_ENTRIES + 1);

    await loadAttachmentAsset(reference("asset-0"), signal);
    expect(fetchMock).toHaveBeenCalledTimes(ATTACHMENT_ASSET_CACHE_MAX_ENTRIES + 2);
  });

  it("respects an aborted signal even when metadata is cached", async () => {
    const fetchMock = fetchByAttachment();
    vi.stubGlobal("fetch", fetchMock);
    await loadAttachmentAsset(reference(), new AbortController().signal);

    const controller = new AbortController();
    controller.abort();
    await expect(loadAttachmentAsset(reference(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
