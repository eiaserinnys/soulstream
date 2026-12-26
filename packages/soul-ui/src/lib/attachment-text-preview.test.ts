import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TEXT_PREVIEW_CACHE_MAX_BYTES,
  TEXT_PREVIEW_CACHE_MAX_ENTRIES,
  TEXT_PREVIEW_MAX_BYTES,
  clearAttachmentTextPreviewCache,
  readAttachmentText,
  readLocalAttachmentText,
} from "./attachment-text-preview";

function rangedResponse(
  body: BodyInit,
  byteSize: number,
  start = 0,
  end = (body as Uint8Array).byteLength - 1,
  status = 206,
): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Range": `bytes ${start}-${end}/${byteSize}`,
      "Content-Length": String(end - start + 1),
    },
  });
}

describe("attachment text preview", () => {
  afterEach(() => {
    clearAttachmentTextPreviewCache();
    vi.unstubAllGlobals();
  });

  it("discovers an unknown size with a range request before reading the file", async () => {
    const bytes = new TextEncoder().encode("hello");
    const request = vi.fn().mockResolvedValueOnce(rangedResponse(bytes.slice(0, 1), bytes.length))
      .mockResolvedValueOnce(rangedResponse(bytes, bytes.length));
    vi.stubGlobal("fetch", request);
    await expect(readAttachmentText({ url: "/workspace/file", byteSize: null })).resolves.toMatchObject({ text: "hello", bytesRead: 5, totalBytes: 5 });
    expect(request.mock.calls[0][1].headers.Range).toBe("bytes=0-0");
    expect(request.mock.calls[1][1].headers.Range).toBe("bytes=0-4");
  });

  it("does not fetch an empty attachment", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(readAttachmentText({ url: "/empty.txt", byteSize: 0 })).resolves.toEqual({
      text: "",
      truncated: false,
      bytesRead: 0,
      totalBytes: 0,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("recognizes an empty file when its size must be discovered", async () => {
    const request = vi.fn().mockResolvedValue(new Response(null, { status: 416, headers: { "Content-Range": "bytes */0" } }));
    vi.stubGlobal("fetch", request);
    await expect(readAttachmentText({ url: "/workspace/file", byteSize: null })).resolves.toEqual({ text: "", truncated: false, bytesRead: 0, totalBytes: 0 });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("reads exactly 1 MiB and marks larger originals as truncated", async () => {
    const bytes = new Uint8Array(TEXT_PREVIEW_MAX_BYTES).fill(0x61);
    const fetchMock = vi.fn(async () => rangedResponse(bytes, TEXT_PREVIEW_MAX_BYTES));
    vi.stubGlobal("fetch", fetchMock);

    await expect(readAttachmentText({ url: "/exact.txt", byteSize: bytes.byteLength })).resolves.toMatchObject({
      truncated: false,
      bytesRead: TEXT_PREVIEW_MAX_BYTES,
    });
    expect(fetchMock).toHaveBeenCalledWith("/exact.txt", expect.objectContaining({
      headers: { Range: "bytes=0-1048575" },
      credentials: "same-origin",
    }));

    fetchMock.mockResolvedValueOnce(rangedResponse(bytes, bytes.byteLength + 1));
    await expect(readAttachmentText({ url: "/large.txt", byteSize: bytes.byteLength + 1 })).resolves.toMatchObject({
      truncated: true,
      bytesRead: TEXT_PREVIEW_MAX_BYTES,
    });
  });

  it("decodes UTF-8 across chunks and strips a leading BOM", async () => {
    const bytes = new TextEncoder().encode("한글");
    const splitBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1));
        controller.enqueue(bytes.slice(1, 4));
        controller.enqueue(bytes.slice(4));
        controller.close();
      },
    });
    const splitFetch = vi.fn(async () => rangedResponse(splitBody, bytes.byteLength, 0, bytes.byteLength - 1));
    vi.stubGlobal("fetch", splitFetch);
    await expect(readAttachmentText({ url: "/korean.txt", byteSize: bytes.byteLength })).resolves.toMatchObject({ text: "한글" });

    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61]);
    vi.stubGlobal("fetch", vi.fn(async () => rangedResponse(bomBytes, bomBytes.byteLength)));
    await expect(readAttachmentText({ url: "/bom.txt", byteSize: bomBytes.byteLength })).resolves.toMatchObject({ text: "a" });
  });

  it("omits a final partial code point only when the preview is truncated", async () => {
    const bytes = new Uint8Array(TEXT_PREVIEW_MAX_BYTES).fill(0x61);
    bytes[bytes.length - 1] = 0xe2;
    vi.stubGlobal("fetch", vi.fn(async () => rangedResponse(bytes, bytes.byteLength + 10)));

    const result = await readAttachmentText({ url: "/truncated-korean.txt", byteSize: bytes.byteLength + 10 });
    expect(result.truncated).toBe(true);
    expect(result.bytesRead).toBe(TEXT_PREVIEW_MAX_BYTES);
    expect(result.text).toHaveLength(TEXT_PREVIEW_MAX_BYTES - 1);
    expect(result.text.endsWith("\ufffd")).toBe(false);
  });

  it("rejects invalid UTF-8 and ignored or malformed range responses", async () => {
    const invalid = new Uint8Array([0xff]);
    vi.stubGlobal("fetch", vi.fn(async () => rangedResponse(invalid, invalid.byteLength)));
    await expect(readAttachmentText({ url: "/invalid.txt", byteSize: 1 })).rejects.toMatchObject({
      code: "TEXT_PREVIEW_UNSUPPORTED_ENCODING",
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("not ranged", { status: 200 })));
    await expect(readAttachmentText({ url: "/range.txt", byteSize: 10 })).rejects.toMatchObject({
      code: "TEXT_PREVIEW_INVALID_RESPONSE",
    });
  });

  it("rejects a partial response without Content-Range", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("x", {
      status: 206,
      headers: { "Content-Length": "1" },
    })));

    await expect(readAttachmentText({ url: "/missing-range.txt", byteSize: 1 })).rejects.toMatchObject({
      code: "TEXT_PREVIEW_INVALID_RESPONSE",
    });
  });

  it("cancels a 10 MiB 200 response when the server ignores Range", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream<Uint8Array>({ cancel }), {
      status: 200,
      headers: { "Content-Length": String(10 * TEXT_PREVIEW_MAX_BYTES) },
    });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(readAttachmentText({ url: "/ignored-range.txt", byteSize: 10 * TEXT_PREVIEW_MAX_BYTES }))
      .rejects.toMatchObject({ code: "TEXT_PREVIEW_INVALID_RESPONSE", status: 200 });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each<{ reason: string; headers: Record<string, string>; code: string }>([
    { reason: "missing Content-Range", headers: { "Content-Length": "1" }, code: "TEXT_PREVIEW_INVALID_RESPONSE" },
    { reason: "mismatched Content-Length", headers: { "Content-Range": "bytes 0-0/1", "Content-Length": "2" }, code: "TEXT_PREVIEW_INVALID_RESPONSE" },
    { reason: "unsupported Content-Encoding", headers: { "Content-Range": "bytes 0-0/1", "Content-Length": "1", "Content-Encoding": "gzip" }, code: "TEXT_PREVIEW_UNSUPPORTED_ENCODING" },
  ])("cancels the response exactly once for $reason", async ({ headers, code }) => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream<Uint8Array>({ cancel }), { status: 206, headers });
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(readAttachmentText({ url: "/invalid-response.txt", byteSize: 1 }))
      .rejects.toMatchObject({ code, status: 206 });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("reads local files through the same byte cap", async () => {
    const file = new File([new Uint8Array(TEXT_PREVIEW_MAX_BYTES + 10).fill(0x62)], "large.txt");
    await expect(readLocalAttachmentText(file)).resolves.toMatchObject({
      text: "b".repeat(TEXT_PREVIEW_MAX_BYTES),
      truncated: true,
      bytesRead: TEXT_PREVIEW_MAX_BYTES,
    });
  });

  it("cancels a pending response stream when the request is aborted", async () => {
    const bytes = new Uint8Array([0x61]);
    let pullCount = 0;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes); },
      pull() { pullCount += 1; },
    });
    vi.stubGlobal("fetch", vi.fn(async () => rangedResponse(body, 2, 0, 1)));
    const controller = new AbortController();
    const pending = readAttachmentText({ url: "/pending.txt", byteSize: 2, signal: controller.signal });
    await vi.waitFor(() => expect(pullCount).toBeGreaterThan(0));
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reuses a cached preview for the same url without another request", async () => {
    const bytes = new TextEncoder().encode("cached");
    const request = vi.fn(async () => rangedResponse(bytes, bytes.byteLength));
    vi.stubGlobal("fetch", request);

    const first = await readAttachmentText({ url: "/cached.txt", byteSize: bytes.byteLength });
    const second = await readAttachmentText({ url: "/cached.txt", byteSize: bytes.byteLength });

    expect(second).toEqual(first);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("evicts least recently used previews by entry count", async () => {
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      const bytes = new TextEncoder().encode(url);
      const range = (init?.headers as Record<string, string> | undefined)?.Range;
      if (range === "bytes=0-0") return rangedResponse(bytes.slice(0, 1), bytes.byteLength, 0, 0);
      return rangedResponse(bytes, bytes.byteLength);
    });
    vi.stubGlobal("fetch", request);
    const url = (index: number) => `/entry-${index}.txt`;

    for (let index = 0; index < TEXT_PREVIEW_CACHE_MAX_ENTRIES; index += 1) {
      await readAttachmentText({ url: url(index), byteSize: null });
    }
    await readAttachmentText({ url: url(TEXT_PREVIEW_CACHE_MAX_ENTRIES), byteSize: null });
    expect(request).toHaveBeenCalledTimes((TEXT_PREVIEW_CACHE_MAX_ENTRIES + 1) * 2);

    await readAttachmentText({ url: url(0), byteSize: null });
    expect(request).toHaveBeenCalledTimes((TEXT_PREVIEW_CACHE_MAX_ENTRIES + 2) * 2);
  });

  it("evicts least recently used previews by total cached bytes", async () => {
    const bytes = new Uint8Array(TEXT_PREVIEW_MAX_BYTES).fill(0x61);
    const request = vi.fn(async () => rangedResponse(bytes, TEXT_PREVIEW_MAX_BYTES));
    vi.stubGlobal("fetch", request);
    const slots = Math.floor(TEXT_PREVIEW_CACHE_MAX_BYTES / TEXT_PREVIEW_MAX_BYTES);

    for (let index = 0; index < slots + 1; index += 1) {
      await readAttachmentText({ url: `/large-${index}.txt`, byteSize: TEXT_PREVIEW_MAX_BYTES });
    }
    expect(request).toHaveBeenCalledTimes(slots + 1);

    await readAttachmentText({ url: "/large-0.txt", byteSize: TEXT_PREVIEW_MAX_BYTES });
    expect(request).toHaveBeenCalledTimes(slots + 2);
  });
});
