import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createApp,
  parseOrchServerConfig,
  type AttachmentAccessProvider,
  type AttachmentRouteProvider,
  type AttachmentTransport,
} from "../src/index.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

const descriptor = {
  attachment_id: "attachment-1",
  name: "photo.png",
  mime_type: "image/png",
  byte_size: 4,
  checksum_sha256: null,
  width: 1,
  height: 1,
  preview_kind: "image",
  preview_mime_type: "image/png",
};

const openResponse = () => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array([1, 2, 3, 4]));
    controller.close();
  },
}), {
  status: 200,
  headers: {
    "content-length": "4",
    "content-type": "image/png",
    "content-disposition": 'inline; filename="photo.png"',
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
  },
});

function makeApp(options: {
  resolveActor?: () => Promise<unknown>;
  metadata?: ReturnType<typeof vi.fn>;
  content?: ReturnType<typeof vi.fn>;
  legacy?: ReturnType<typeof vi.fn>;
  getNode?: ReturnType<typeof vi.fn>;
  downloadAttachment?: ReturnType<typeof vi.fn>;
} = {}) {
  const calls: string[] = [];
  const attachmentRoutes = {
    provider: {
      async getNode(nodeId: string) {
        calls.push(`node:${nodeId}`);
        return options.getNode?.(nodeId) ?? null;
      },
    } satisfies AttachmentRouteProvider,
    accessProvider: {
      async resolveAccess() {
        return { restricted: false };
      },
      async requireSessionAccess() {},
    } satisfies AttachmentAccessProvider,
    transport: {
      async uploadAttachment() { throw new Error("unused"); },
      async legacyUploadAttachment() { throw new Error("unused"); },
      async deleteSessionAttachments() { throw new Error("unused"); },
      async downloadAttachment(node, path) {
        calls.push(`download:${node.id}:${path}`);
        return options.downloadAttachment?.(node, path) ?? {
          content_b64: "AQIDBA==",
          filename: "photo.png",
          content_type: "image/png",
        };
      },
    } satisfies AttachmentTransport,
    assetRead: {
      async resolveActor() {
        calls.push("actor");
        if (options.resolveActor) return await options.resolveActor();
        return { kind: "user", email: "reader@example.com" };
      },
      service: {
        metadata: options.metadata ?? vi.fn(async () => ({
          descriptor,
          upload_status: "committed",
        })),
        content: options.content ?? vi.fn(async () => openResponse()),
        legacy: options.legacy ?? vi.fn(async () => ({
          kind: "response",
          response: openResponse(),
        })),
      },
    },
  };
  const app = createApp({ config, attachmentRoutes: attachmentRoutes as never });
  return { app, calls, attachmentRoutes };
}

describe("authenticated attachment reads", () => {
  const apps: Array<ReturnType<typeof makeApp>["app"]> = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it("returns metadata through the authenticated permanent-ID route", async () => {
    const { app, calls, attachmentRoutes } = makeApp();
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ descriptor, upload_status: "committed" });
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers.vary).toContain("Cookie");
    expect(calls).toEqual(["actor"]);
    expect(attachmentRoutes.assetRead.service.metadata).toHaveBeenCalledWith(
      { kind: "user", email: "reader@example.com" },
      "attachment-1",
      { type: "owner" },
    );
  });

  it("rejects unauthenticated permanent-ID reads before invoking the service", async () => {
    const metadata = vi.fn();
    const { app } = makeApp({
      resolveActor: async () => {
        throw Object.assign(new Error("Authentication required"), {
          statusCode: 401,
          code: "ATTACHMENT_UNAUTHENTICATED",
        });
      },
      metadata,
    });
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1?access_email=owner%40example.com",
    });

    expect(response.statusCode).toBe(401);
    expect(metadata).not.toHaveBeenCalled();
  });

  it("passes the poster variant through GET and HEAD and ignores download", async () => {
    const content = vi.fn(async (_actor, _id, _context, input) => input.method === "HEAD"
      ? new Response(null, { headers: { "content-type": "image/jpeg" } })
      : new Response("jpeg", { headers: { "content-type": "image/jpeg" } }));
    const { app } = makeApp({ content });
    for (const method of ["GET", "HEAD"] as const) {
      const response = await app.inject({ method, url: "/api/attachments/attachment-1/content?context_type=card&context_id=card-a&variant=poster&download=true" });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe("image/jpeg");
      expect(response.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
      expect(content).toHaveBeenLastCalledWith(expect.anything(), "attachment-1", { type: "card", id: "card-a" }, expect.objectContaining({ method, variant: "poster" }));
    }
    await app.close();
  });

  it("passes GET and HEAD content through as streams and strips unsafe response headers", async () => {
    const content = vi.fn(async (_actor, _id, _context, input) =>
      input.method === "HEAD"
        ? new Response(null, { status: 200, headers: { "content-length": "4" } })
        : openResponse(),
    );
    const { app, attachmentRoutes } = makeApp({ content });
    apps.push(app);

    const get = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1/content",
    });
    const head = await app.inject({
      method: "HEAD",
      url: "/api/attachments/attachment-1/content",
    });

    expect(get.statusCode).toBe(200);
    expect(get.rawPayload).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(get.headers["content-disposition"]).toContain("photo.png");
    expect(get.headers["x-content-type-options"]).toBe("nosniff");
    expect(head.statusCode).toBe(200);
    expect(head.rawPayload).toHaveLength(0);
    expect(content).toHaveBeenNthCalledWith(
      1,
      { kind: "user", email: "reader@example.com" },
      "attachment-1",
      { type: "owner" },
      { method: "GET", range: undefined, signal: expect.any(AbortSignal) },
    );
    expect(content).toHaveBeenNthCalledWith(
      2,
      { kind: "user", email: "reader@example.com" },
      "attachment-1",
      { type: "owner" },
      { method: "HEAD", range: undefined, signal: expect.any(AbortSignal) },
    );
    expect(attachmentRoutes.assetRead.service.content).toBe(content);
  });

  it("redirects document GETs to the dashboard attachment intent before resolving the actor", async () => {
    const content = vi.fn(async () => openResponse());
    const { app, calls } = makeApp({ content });
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1/content?context_type=card&context_id=card%20one",
      headers: { "sec-fetch-dest": "document" },
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/?attachment=attachment-1&context_type=card&context_id=card%20one");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(calls).toEqual([]);
    expect(content).not.toHaveBeenCalled();
  });

  it("keeps document downloads and non-document requests on the content response path", async () => {
    const content = vi.fn(async (_actor, _id, _context, input) =>
      input.method === "HEAD"
        ? new Response(null, { status: 200, headers: { "content-length": "4" } })
        : openResponse(),
    );
    const { app } = makeApp({ content });
    apps.push(app);

    const download = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1/content?download=true",
      headers: { "sec-fetch-dest": "document" },
    });
    const noFetchMetadata = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1/content",
    });
    const head = await app.inject({
      method: "HEAD",
      url: "/api/attachments/attachment-1/content",
      headers: { "sec-fetch-dest": "document" },
    });

    expect(download.statusCode).toBe(200);
    expect(download.rawPayload).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(noFetchMetadata.statusCode).toBe(200);
    expect(noFetchMetadata.rawPayload).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(head.statusCode).toBe(200);
    expect(head.rawPayload).toHaveLength(0);
    expect(content).toHaveBeenNthCalledWith(1, expect.anything(), "attachment-1", { type: "owner" }, {
      method: "GET", range: undefined, signal: expect.any(AbortSignal), download: true,
    });
  });

  it("caches authorized full reads as immutable and keeps ranges, downloads and errors uncached", async () => {
    const content = vi.fn(async (_actor, _id, _context, input) => {
      if (input.range !== undefined) return new Response("ab", { status: 206, headers: { "content-range": "bytes 0-1/4" } });
      if (input.ifNoneMatch === '"etag-a"') return new Response(null, { status: 304, headers: { etag: '"etag-a"' } });
      return new Response(openResponse().body, { status: 200, headers: { "content-type": "image/png", etag: '"etag-a"' } });
    });
    const { app } = makeApp({ content });
    apps.push(app);
    const immutable = "private, max-age=31536000, immutable";

    const full = await app.inject({ method: "GET", url: "/api/attachments/attachment-1/content" });
    expect(full.headers["cache-control"]).toBe(immutable);
    expect(full.headers.etag).toBe('"etag-a"');
    expect(full.headers.vary).toBe("Cookie, Authorization");

    const conditional = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1/content",
      headers: { "if-none-match": '"etag-a"' },
    });
    expect(conditional.statusCode).toBe(304);
    expect(conditional.headers["cache-control"]).toBe(immutable);
    expect(conditional.rawPayload).toHaveLength(0);
    expect(content).toHaveBeenLastCalledWith(expect.anything(), "attachment-1", { type: "owner" }, expect.objectContaining({ ifNoneMatch: '"etag-a"' }));

    const range = await app.inject({ method: "GET", url: "/api/attachments/attachment-1/content", headers: { range: "bytes=0-1" } });
    expect(range.statusCode).toBe(206);
    expect(range.headers["cache-control"]).toBe("private, no-store");
    const download = await app.inject({ method: "GET", url: "/api/attachments/attachment-1/content?download=true" });
    expect(download.headers["cache-control"]).toBe("private, no-store");
  });

  it("does not cache when the actor is rejected", async () => {
    const { app } = makeApp({ resolveActor: async () => { throw Object.assign(new Error("denied"), { statusCode: 401 }); } });
    apps.push(app);

    const response = await app.inject({ method: "GET", url: "/api/attachments/attachment-1/content" });

    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.headers["cache-control"]).toBe("private, no-store");
  });

  it("dispatches a resolved legacy alias before looking up its source node", async () => {
    const legacy = vi.fn(async () => ({ kind: "response", response: openResponse() }));
    const { app, calls } = makeApp({
      legacy,
      getNode: vi.fn(() => null),
    });
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/attachments/files?nodeId=offline-node&path=%2Fincoming%2Fsession-a%2Fphoto.png",
    });

    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(legacy).toHaveBeenCalledWith(
      expect.any(Function),
      "offline-node",
      "/incoming/session-a/photo.png",
      undefined,
      expect.objectContaining({ method: "GET", signal: expect.any(AbortSignal) }),
    );
    expect(calls).toEqual([]);
  });
});
