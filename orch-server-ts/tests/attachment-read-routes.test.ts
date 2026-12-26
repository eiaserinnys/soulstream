import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createApp,
  type AttachmentAccessProvider,
  type AttachmentRouteProvider,
  type AttachmentTransport,
} from "../src/index.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const config = createTestOrchConfig();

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

  it("returns committed metadata through the authenticated permanent-ID route with an ETag and private cache", async () => {
    const { app, calls, attachmentRoutes } = makeApp();
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ descriptor, upload_status: "committed" });
    expect(response.headers["cache-control"]).toBe("private, max-age=300");
    expect(response.headers.etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(response.headers.vary ?? "").not.toMatch(/Cookie|Authorization/);
    expect(calls).toEqual(["actor"]);
    expect(attachmentRoutes.assetRead.service.metadata).toHaveBeenCalledWith(
      { kind: "user", email: "reader@example.com" },
      "attachment-1",
      { type: "owner" },
    );
  });

  it("answers metadata If-None-Match with 304 and keeps pending metadata uncached", async () => {
    const metadata = vi.fn(async (): Promise<{ descriptor: typeof descriptor; upload_status: "committed" | "pending" }> => ({ descriptor, upload_status: "committed" }));
    const { app } = makeApp({ metadata });
    apps.push(app);

    const first = await app.inject({ method: "GET", url: "/api/attachments/attachment-1" });
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);

    const cached = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1",
      headers: { "if-none-match": etag },
    });
    expect(cached.statusCode).toBe(304);
    expect(cached.headers.etag).toBe(etag);
    expect(cached.headers["cache-control"]).toBe("private, max-age=300");
    expect(cached.rawPayload).toHaveLength(0);

    metadata.mockResolvedValueOnce({ descriptor, upload_status: "pending" as const });
    const pending = await app.inject({ method: "GET", url: "/api/attachments/attachment-1" });
    expect(pending.statusCode).toBe(200);
    expect(pending.headers["cache-control"]).toBe("private, no-store");
    expect(pending.headers.etag).toBeUndefined();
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

  it("caches committed content as immutable across full, range, download and conditional reads without Vary", async () => {
    const lastModified = "Wed, 01 Oct 2025 00:00:00 GMT";
    const content = vi.fn(async (_actor, _id, _context, input) => {
      if (input.range !== undefined) {
        return new Response("ab", {
          status: 206,
          headers: { "content-range": "bytes 0-1/4", etag: '"etag-a"', "last-modified": lastModified },
        });
      }
      if (input.ifNoneMatch === '"etag-a"') {
        return new Response(null, { status: 304, headers: { etag: '"etag-a"', "last-modified": lastModified } });
      }
      return new Response(openResponse().body, {
        status: 200,
        headers: { "content-type": "image/png", etag: '"etag-a"', "last-modified": lastModified },
      });
    });
    const { app } = makeApp({ content });
    apps.push(app);
    const immutable = "private, max-age=31536000, immutable";

    const full = await app.inject({ method: "GET", url: "/api/attachments/attachment-1/content" });
    expect(full.headers["cache-control"]).toBe(immutable);
    expect(full.headers.etag).toBe('"etag-a"');
    expect(full.headers["last-modified"]).toBe(lastModified);
    expect(full.headers.vary ?? "").not.toMatch(/Cookie|Authorization/);

    const conditional = await app.inject({
      method: "GET",
      url: "/api/attachments/attachment-1/content",
      headers: {
        "if-none-match": '"etag-a"',
        "if-modified-since": "Thu, 01 Oct 2025 00:00:00 GMT",
      },
    });
    expect(conditional.statusCode).toBe(304);
    expect(conditional.headers["cache-control"]).toBe(immutable);
    expect(conditional.headers.etag).toBe('"etag-a"');
    expect(conditional.headers["last-modified"]).toBe(lastModified);
    expect(conditional.rawPayload).toHaveLength(0);
    expect(content).toHaveBeenLastCalledWith(
      expect.anything(),
      "attachment-1",
      { type: "owner" },
      expect.objectContaining({
        ifNoneMatch: '"etag-a"',
        ifModifiedSince: "Thu, 01 Oct 2025 00:00:00 GMT",
      }),
    );

    const range = await app.inject({ method: "GET", url: "/api/attachments/attachment-1/content", headers: { range: "bytes=0-1" } });
    expect(range.statusCode).toBe(206);
    expect(range.headers["cache-control"]).toBe(immutable);
    expect(range.headers.etag).toBe('"etag-a"');
    expect(range.headers["last-modified"]).toBe(lastModified);
    const download = await app.inject({ method: "GET", url: "/api/attachments/attachment-1/content?download=true" });
    expect(download.statusCode).toBe(200);
    expect(download.headers["cache-control"]).toBe(immutable);
    expect(download.headers.etag).toBe('"etag-a"');
    expect(download.headers["last-modified"]).toBe(lastModified);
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

  it("forwards conditional headers through legacy alias reads with immutable asset caching", async () => {
    const lastModified = "Wed, 01 Oct 2025 00:00:00 GMT";
    const legacy = vi.fn(async (_actor, _node, _path, _context, input: { ifNoneMatch?: string }) =>
      input.ifNoneMatch === '"etag-legacy"'
        ? {
          kind: "response" as const,
          response: new Response(null, {
            status: 304,
            headers: { etag: '"etag-legacy"', "last-modified": lastModified },
          }),
        }
        : {
          kind: "response" as const,
          response: new Response("data", {
            status: 200,
            headers: { "content-type": "image/png", etag: '"etag-legacy"', "last-modified": lastModified },
          }),
        });
    const { app } = makeApp({ legacy });
    apps.push(app);
    const url = "/api/attachments/files?nodeId=node-1&path=%2Fincoming%2Fphoto.png";

    const first = await app.inject({ method: "GET", url });
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
    expect(first.headers.etag).toBe('"etag-legacy"');
    expect(first.headers["last-modified"]).toBe(lastModified);
    expect(first.headers.vary ?? "").not.toMatch(/Cookie|Authorization/);

    const conditional = await app.inject({
      method: "GET",
      url,
      headers: {
        "if-none-match": '"etag-legacy"',
        "if-modified-since": lastModified,
      },
    });
    expect(conditional.statusCode).toBe(304);
    expect(conditional.rawPayload).toHaveLength(0);
    expect(conditional.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
    expect(conditional.headers.etag).toBe('"etag-legacy"');
    expect(conditional.headers["last-modified"]).toBe(lastModified);
    expect(legacy).toHaveBeenLastCalledWith(
      expect.any(Function),
      "node-1",
      "/incoming/photo.png",
      undefined,
      expect.objectContaining({
        method: "GET",
        ifNoneMatch: '"etag-legacy"',
        ifModifiedSince: lastModified,
      }),
    );
  });

  it("keeps legacy alias errors private and uncached without Vary", async () => {
    const legacy = vi.fn(async () => {
      throw Object.assign(new Error("missing"), { statusCode: 404 });
    });
    const { app } = makeApp({ legacy });
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/attachments/files?nodeId=node-1&path=%2Fincoming%2Fmissing.png",
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers.vary ?? "").not.toMatch(/Cookie|Authorization/);
  });
});
