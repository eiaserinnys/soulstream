import { describe, expect, it, vi } from "vitest";

import {
  AttachmentReadError,
  createAttachmentReadService,
  type AttachmentAssetRow,
  type AttachmentReadRepository,
} from "../src/attachments/attachment_read_service.js";
import { previewInfo, responseHeaders } from "../src/attachments/attachment_read_http.js";

const committedAsset: AttachmentAssetRow = {
  id: "attachment-a",
  storageKey: "private/object-a",
  storagePurpose: "attachment",
  storageEndpoint: "https://r2.example.test",
  storageBucket: "private-attachments",
  ownerKind: "user_email",
  ownerKey: "owner@example.com",
  registrationScope: null,
  sourceSessionId: null,
  originalName: "../report.png",
  mimeType: "image/png",
  byteSize: 8,
  width: 2,
  height: 2,
  checksumSha256: "sha256",
  uploadStatus: "committed",
};

function makeService(input: {
  readonly asset?: AttachmentAssetRow;
  readonly read?: (request: {
    readonly storageKey: string;
    readonly method?: "GET" | "HEAD";
    readonly range?: string;
    readonly signal?: AbortSignal;
  }) => Promise<Response>;
  readonly pageEvidence?: () => Promise<null>;
} = {}) {
  const asset = input.asset ?? committedAsset;
  const repository: AttachmentReadRepository = {
    getAsset: vi.fn(async (id) => id === asset.id ? asset : null),
    getLegacyAlias: vi.fn(async () => null),
    getSqlScopeEvidence: vi.fn(async (scope) => ({
      scope,
      folderId: "folder-a",
      hasStoredRef: true,
    })),
    listLegacyCandidateScopes: vi.fn(async () => []),
  };
  const openObject = vi.fn(input.read ?? (async () => new Response("12345678")));
  const requireScope = vi.fn(async () => undefined);
  const resolveReadStorage = vi.fn(async () => ({
    storage: { openObject },
    identity: "binding-id",
    location: { endpoint: "https://r2.example.test", bucket: "private-attachments" },
  }));
  const service = createAttachmentReadService({
    repository,
    access: { requireScope },
    resolveReadStorage,
    readPageAttachmentEvidence: input.pageEvidence ?? (async (pageId, attachmentId) => ({
      scope: { type: "page", id: pageId },
      folderId: null,
      hasStoredRef: attachmentId === asset.id,
    })),
  });
  return { service, repository, openObject, requireScope, resolveReadStorage };
}

describe("attachment read service", () => {
  it("preserves markdown and HTML preview MIME types while keeping plain text unchanged", () => {
    expect(previewInfo("text/markdown")).toEqual({ kind: "text", mimeType: "text/markdown" });
    expect(previewInfo("text/html")).toEqual({ kind: "text", mimeType: "text/html" });
    expect(previewInfo("text/plain")).toEqual({ kind: "text", mimeType: "text/plain" });
  });

  it("preserves safe MIME parameters for inline and download responses", () => {
    const asset = {
      originalName: "notes.txt",
      mimeType: "text/plain; charset=iso-8859-1",
    };

    const inline = responseHeaders(asset, false, { contentLength: 12 });
    const download = responseHeaders(asset, true, { contentLength: 12 });

    expect(inline.get("content-type")).toBe("text/plain; charset=iso-8859-1");
    expect(inline.get("content-disposition")).toMatch(/^inline;/);
    expect(download.get("content-type")).toBe("text/plain; charset=iso-8859-1");
    expect(download.get("content-disposition")).toMatch(/^attachment;/);
  });

  it.each([
    ["clip.mp4", "video/mp4"],
    ["clip.webm", "video/webm"],
    ["clip.mov", "video/quicktime"],
    ["clip.mp3", "audio/mpeg"],
    ["clip.wav", "audio/wav"],
    ["clip.flac", "audio/flac"],
    ["clip.m4a", "audio/mp4"],
    ["clip.ogg", "audio/ogg"],
  ])("serves %s inline and preserves byte range streaming", async (originalName, mimeType) => {
    const asset = { ...committedAsset, originalName, mimeType };
    const openObject = vi.fn(async (request) => request.range
      ? new Response("cde", {
        status: 206,
        headers: { "content-range": "bytes 2-4/8", "content-length": "3" },
      })
      : new Response("12345678", { headers: { "content-length": "8" } }));
    const { service } = makeService({ asset, read: openObject });

    const full = await service.content(
      { kind: "user", email: "owner@example.com" },
      asset.id,
      { type: "owner" },
      { method: "GET" },
    );
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe(mimeType);
    expect(full.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(full.headers.get("accept-ranges")).toBe("bytes");

    const ranged = await service.content(
      { kind: "user", email: "owner@example.com" },
      asset.id,
      { type: "owner" },
      { method: "GET", range: "bytes=2-4" },
    );
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe("bytes 2-4/8");
    expect(ranged.headers.get("accept-ranges")).toBe("bytes");
  });

  it.each([
    ["clip.flac", "audio/flac"],
    ["clip.mp4", "video/mp4"],
  ])("infers safe inline MIME for octet-stream %s", async (originalName, expectedMimeType) => {
    const asset = { ...committedAsset, originalName, mimeType: "application/octet-stream" };
    const { service } = makeService({ asset });

    const response = await service.content(
      { kind: "user", email: "owner@example.com" },
      asset.id,
      { type: "owner" },
      { method: "GET" },
    );

    expect(response.headers.get("content-type")).toBe(expectedMimeType);
    expect(response.headers.get("content-disposition")).toMatch(/^inline;/);
  });

  it.each(["archive.bin", "script.py"])("keeps non-media octet-stream MIME for %s", originalName => {
    const headers = responseHeaders({ originalName, mimeType: "application/octet-stream" }, false, { contentLength: 4 });
    expect(headers.get("content-type")).toBe("application/octet-stream");
    expect(headers.get("content-disposition")).toMatch(/^attachment;/);
  });

  it.each([
    ["clip.mp4", "video/mp4"],
    ["clip.mp3", "audio/mpeg"],
  ])("forces attachment disposition for download=true on %s", async (originalName, mimeType) => {
    const asset = { ...committedAsset, originalName, mimeType };
    const { service } = makeService({ asset });

    const response = await service.content(
      { kind: "user", email: "owner@example.com" },
      asset.id,
      { type: "owner" },
      { method: "GET", download: true },
    );

    expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
  });

  it("classifies only explicit plain text and code MIME types as text previews", async () => {
    const textMimeTypes = [
      "text/plain",
      "application/json",
      "text/javascript",
      "application/javascript",
      "text/typescript",
      "application/typescript",
      "text/x-python",
      "text/x-script.python",
      "text/x-shellscript",
      "text/x-csrc",
      "text/x-c++src",
      "text/x-java-source",
      "text/css",
      "text/csv",
    ];
    const imageMimeTypes = [
      "image/svg+xml",
      "image/heic",
      "image/heif",
    ];
    const infoMimeTypes = [
      "text/x-unknown",
      "application/xhtml+xml",
      "audio/mpeg",
      "application/pdf",
      "application/octet-stream",
    ];

    for (const mimeType of textMimeTypes) {
      const asset = { ...committedAsset, originalName: "source.bin", mimeType };
      const { service } = makeService({ asset });
      await expect(service.metadata(
        { kind: "user", email: "owner@example.com" },
        asset.id,
        { type: "owner" },
      )).resolves.toMatchObject({
        descriptor: {
          preview_kind: "text",
          preview_mime_type: mimeType === "text/markdown" ? "text/markdown" : "text/plain",
        },
      });
    }

    const htmlAsset = { ...committedAsset, originalName: "report.html", mimeType: "text/html" };
    const { service: htmlService } = makeService({ asset: htmlAsset });
    await expect(htmlService.metadata(
      { kind: "user", email: "owner@example.com" },
      htmlAsset.id,
      { type: "owner" },
    )).resolves.toMatchObject({
      descriptor: { preview_kind: "text", preview_mime_type: "text/html" },
    });

    for (const mimeType of imageMimeTypes) {
      const asset = { ...committedAsset, originalName: "picture.bin", mimeType };
      const { service } = makeService({ asset });
      await expect(service.metadata(
        { kind: "user", email: "owner@example.com" },
        asset.id,
        { type: "owner" },
      )).resolves.toMatchObject({
        descriptor: { preview_kind: "image", preview_mime_type: mimeType },
      });
    }

    for (const mimeType of infoMimeTypes) {
      const asset = { ...committedAsset, originalName: "script.py", mimeType };
      const { service } = makeService({ asset });
      await expect(service.metadata(
        { kind: "user", email: "owner@example.com" },
        asset.id,
        { type: "owner" },
      )).resolves.toMatchObject({
        descriptor: { preview_kind: "info", preview_mime_type: null },
      });
    }
  });

  it("keeps original MIME and complete download bytes for text preview files", async () => {
    const content = "print('attachment')\n";
    const asset = {
      ...committedAsset,
      originalName: "script.py",
      mimeType: "text/x-python",
      byteSize: new TextEncoder().encode(content).byteLength,
    };
    const { service } = makeService({ asset, read: async () => new Response(content) });

    const response = await service.content(
      { kind: "user", email: "owner@example.com" },
      asset.id,
      { type: "owner" },
      { method: "GET", download: true },
    );

    expect(response.headers.get("content-type")).toBe("text/x-python");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(await response.text()).toBe(content);
  });

  it("rejects MIME parameter header injection and keeps risky MIME as an attachment", () => {
    const headers = responseHeaders({
      originalName: "page.html",
      mimeType: "text/html; charset=utf-8\r\nX-Injected: yes",
    }, false, { contentLength: 12 });

    expect(headers.get("content-type")).toBe("application/octet-stream");
    expect(headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(headers.get("x-injected")).toBeNull();
  });

  it("returns pending metadata only to the matching owner without resolving storage", async () => {
    const pending = { ...committedAsset, uploadStatus: "pending" as const };
    const { service, resolveReadStorage } = makeService({ asset: pending });

    await expect(service.metadata(
      { kind: "user", email: "OWNER@example.com" },
      pending.id,
      { type: "owner" },
    )).resolves.toMatchObject({
      upload_status: "pending",
      descriptor: {
        attachment_id: pending.id,
        name: "../report.png",
        preview_kind: "image",
        preview_mime_type: "image/png",
      },
    });
    await expect(service.metadata(
      { kind: "user", email: "other@example.com" },
      pending.id,
      { type: "owner" },
    )).rejects.toMatchObject({ statusCode: 403 });
    expect(resolveReadStorage).not.toHaveBeenCalled();
  });

  it("denies browser reads of card registrations without a stored reference", async () => {
    const scope = { type: "card", id: "card-a" } as const;
    const { service, repository } = makeService({
      asset: { ...committedAsset, ownerKind: "agent_session", ownerKey: "peer", registrationScope: scope },
    });
    vi.mocked(repository.getSqlScopeEvidence).mockResolvedValueOnce({
      scope, folderId: "folder-a", hasStoredRef: false,
    });
    await expect(service.metadata({ kind: "user", email: "reader@example.test" }, committedAsset.id, scope))
      .rejects.toMatchObject({ code: "ATTACHMENT_ACCESS_DENIED" });
  });

  it("requires stored scope evidence and existing ACL before returning metadata", async () => {
    const { service, requireScope } = makeService();
    requireScope.mockRejectedValueOnce(new AttachmentReadError(
      "DENIED",
      "Attachment access denied",
      403,
    ));

    await expect(service.metadata(
      { kind: "user", email: "reader@example.com" },
      committedAsset.id,
      { type: "card", id: "card-a" },
    )).rejects.toMatchObject({ statusCode: 403 });
    expect(requireScope).toHaveBeenCalledWith(
      { kind: "user", email: "reader@example.com" },
      { type: "card", id: "card-a" },
      { scope: { type: "card", id: "card-a" }, folderId: "folder-a", hasStoredRef: true },
    );
  });

  it("forwards a validated single range and streams the original bytes", async () => {
    const openObject = vi.fn(async (request) => new Response("cde", {
      status: 206,
      headers: {
        "content-range": "bytes 2-4/8",
        "content-length": "3",
      },
    }));
    const { service } = makeService({ read: openObject });

    const response = await service.content(
      { kind: "user", email: "owner@example.com" },
      committedAsset.id,
      { type: "owner" },
      { method: "GET", range: "bytes=2-4" },
    );

    expect(openObject).toHaveBeenCalledWith(expect.objectContaining({
      storageKey: committedAsset.storageKey,
      method: "GET",
      range: "bytes=2-4",
    }));
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 2-4/8");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("content-disposition")).toContain('filename="report.png"');
    expect(response.headers.get("etag")).toBe(`"${committedAsset.checksumSha256}"`);
    expect(await response.text()).toBe("cde");
  });

  it("answers a matching If-None-Match with 304 and Last-Modified before opening the object after it was observed", async () => {
    const lastModified = "Wed, 01 Oct 2025 00:00:00 GMT";
    const openObject = vi.fn(async () => new Response("12345678", {
      headers: { "last-modified": lastModified },
    }));
    const { service } = makeService({ read: openObject });
    const actor = { kind: "user", email: "owner@example.com" } as const;

    const first = await service.content(actor, committedAsset.id, { type: "owner" }, { method: "GET" });
    expect(first.headers.get("last-modified")).toBe(lastModified);
    await first.text();
    openObject.mockClear();

    const hit = await service.content(actor, committedAsset.id, { type: "owner" }, {
      method: "GET",
      ifNoneMatch: `"${committedAsset.checksumSha256}"`,
    });
    expect(hit.status).toBe(304);
    expect(hit.headers.get("etag")).toBe(`"${committedAsset.checksumSha256}"`);
    expect(hit.headers.get("last-modified")).toBe(lastModified);
    expect(openObject).not.toHaveBeenCalled();

    const miss = await service.content(actor, committedAsset.id, { type: "owner" }, {
      method: "GET",
      ifNoneMatch: '"other"',
    });
    expect(miss.status).toBe(200);
    expect(miss.headers.get("etag")).toBe(`"${committedAsset.checksumSha256}"`);
    await miss.text();
  });

  it("reads Last-Modified with a HEAD when a cold checksum 304 needs it", async () => {
    const lastModified = "Wed, 01 Oct 2025 00:00:00 GMT";
    const openObject = vi.fn(async (request: { method?: string }) => request.method === "HEAD"
      ? new Response(null, { status: 200, headers: { "last-modified": lastModified } })
      : new Response("12345678", { headers: { "last-modified": lastModified } }));
    const { service } = makeService({ read: openObject });
    const actor = { kind: "user", email: "owner@example.com" } as const;

    const hit = await service.content(actor, committedAsset.id, { type: "owner" }, {
      method: "GET",
      ifNoneMatch: `"${committedAsset.checksumSha256}"`,
    });

    expect(hit.status).toBe(304);
    expect(hit.headers.get("etag")).toBe(`"${committedAsset.checksumSha256}"`);
    expect(hit.headers.get("last-modified")).toBe(lastModified);
    expect(openObject).toHaveBeenCalledWith(expect.objectContaining({
      storageKey: committedAsset.storageKey,
      method: "HEAD",
    }));
  });

  it("answers If-Modified-Since with 304 for a cached or upstream Last-Modified", async () => {
    const lastModified = "Wed, 01 Oct 2025 00:00:00 GMT";
    const openObject = vi.fn(async () => new Response("12345678", {
      headers: { "last-modified": lastModified },
    }));
    const { service } = makeService({ read: openObject });
    const actor = { kind: "user", email: "owner@example.com" } as const;

    const older = await service.content(actor, committedAsset.id, { type: "owner" }, {
      method: "GET",
      ifModifiedSince: "Tue, 30 Sep 2025 00:00:00 GMT",
    });
    expect(older.status).toBe(200);
    expect(older.headers.get("last-modified")).toBe(lastModified);
    await older.text();

    const same = await service.content(actor, committedAsset.id, { type: "owner" }, {
      method: "GET",
      ifModifiedSince: lastModified,
    });
    expect(same.status).toBe(304);
    expect(same.headers.get("etag")).toBe(`"${committedAsset.checksumSha256}"`);
    expect(same.headers.get("last-modified")).toBe(lastModified);
  });

  it("falls back to the storage etag when no checksum exists, and ignores If-None-Match for ranges and downloads", async () => {
    const openObject = vi.fn(async () => new Response("12345678", { headers: { etag: '"stored"' } }));
    const { service } = makeService({ asset: { ...committedAsset, checksumSha256: null }, read: openObject });
    const actor = { kind: "user", email: "owner@example.com" } as const;

    const hit = await service.content(actor, committedAsset.id, { type: "owner" }, { method: "GET", ifNoneMatch: '"stored"' });
    expect(hit.status).toBe(304);
    expect(hit.headers.get("etag")).toBe('"stored"');

    const full = await service.content(actor, committedAsset.id, { type: "owner" }, { method: "GET" });
    expect(full.headers.get("etag")).toBe('"stored"');
    await full.text();

    const download = await service.content(actor, committedAsset.id, { type: "owner" }, {
      method: "GET", download: true, ifNoneMatch: '"stored"',
    });
    expect(download.status).toBe(200);
    await download.text();
  });

  it("uses a bodyless upstream HEAD and cancels any returned body", async () => {
    const cancel = vi.fn();
    const openObject = vi.fn(async () => new Response(new ReadableStream({ cancel }), {
      status: 200,
      headers: { etag: '"stored-etag"' },
    }));
    const { service } = makeService({ read: openObject });

    const response = await service.content(
      { kind: "user", email: "owner@example.com" },
      committedAsset.id,
      { type: "owner" },
      { method: "HEAD", range: "bytes=2-4" },
    );

    expect(openObject).toHaveBeenCalledWith({
      storageKey: committedAsset.storageKey,
      method: "HEAD",
    });
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.get("content-length")).toBe("8");
    expect(response.headers.get("etag")).toBe('"sha256"');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels an upstream full response when a requested range is ignored", async () => {
    const cancel = vi.fn();
    const openObject = vi.fn(async () => new Response(new ReadableStream({ cancel }), {
      status: 200,
      headers: { "content-length": "8" },
    }));
    const { service } = makeService({ read: openObject });

    await expect(service.content(
      { kind: "user", email: "owner@example.com" },
      committedAsset.id,
      { type: "owner" },
      { method: "GET", range: "bytes=2-4" },
    )).rejects.toMatchObject({ statusCode: 502 });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("rejects multiple ranges before opening the R2 object", async () => {
    const { service, openObject } = makeService();

    await expect(service.content(
      { kind: "user", email: "owner@example.com" },
      committedAsset.id,
      { type: "owner" },
      { method: "GET", range: "bytes=0-1,4-5" },
    )).rejects.toMatchObject({
      statusCode: 416,
      headers: { "Content-Range": "bytes */8" },
    });
    expect(openObject).not.toHaveBeenCalled();
  });

  it("rejects pending scope reads and mismatched R2 locations before opening bytes", async () => {
    const pending = { ...committedAsset, uploadStatus: "pending" as const };
    const pendingRead = makeService({ asset: pending });
    await expect(pendingRead.service.content(
      { kind: "user", email: "reader@example.com" },
      pending.id,
      { type: "card", id: "card-a" },
      { method: "GET" },
    )).rejects.toMatchObject({ statusCode: 409 });
    expect(pendingRead.openObject).not.toHaveBeenCalled();

    const locationMismatch = makeService();
    locationMismatch.resolveReadStorage.mockResolvedValue({
      storage: { openObject: locationMismatch.openObject },
      identity: "another-binding",
      location: { endpoint: "https://other.example.test", bucket: "private-attachments" },
    });
    await expect(locationMismatch.service.content(
      { kind: "user", email: "owner@example.com" },
      committedAsset.id,
      { type: "owner" },
      { method: "GET" },
    )).rejects.toMatchObject({ statusCode: 503 });
    expect(locationMismatch.openObject).not.toHaveBeenCalled();
  });

  it("leaves an unknown legacy path on the existing auth and node fallback", async () => {
    const { service, repository } = makeService();
    const resolveActor = vi.fn(async () => ({ kind: "user" as const, email: "owner@example.com" }));

    await expect(service.legacy(
      resolveActor,
      "node-a",
      "/incoming/legacy.png",
      undefined,
      { method: "GET" },
    )).resolves.toEqual({ kind: "unresolved" });
    expect(repository.getLegacyAlias).toHaveBeenCalledWith("node-a", "/incoming/legacy.png");
    expect(resolveActor).not.toHaveBeenCalled();
  });
});
