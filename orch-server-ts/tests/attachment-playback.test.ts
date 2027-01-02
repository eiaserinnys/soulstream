import { createHash, createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createAttachmentReadService, type AttachmentAssetRow } from "../src/attachments/attachment_read_service.js";
import { createR2BoardAssetStorage } from "../src/runtime/live_board_asset_storage.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const asset: AttachmentAssetRow = {
  id: "asset-a", storageKey: "private/clip", storagePurpose: "attachment",
  storageEndpoint: "https://r2.test", storageBucket: "private", ownerKind: "user_email",
  ownerKey: "owner@example.com", registrationScope: null, sourceSessionId: null,
  originalName: "clip.mp4", mimeType: "video/mp4", byteSize: 8, width: null, height: null,
  checksumSha256: null, uploadStatus: "committed",
};
const url = "/api/attachments/asset-a/playback?context_type=card&context_id=card-a";
const signedUrl = "https://r2.test/private/clip?signed=1";

function makeApp(options: { mimeType?: string; signed?: boolean; denied?: boolean; unauthenticated?: boolean } = {}) {
  const sign = vi.fn(async () => signedUrl);
  const service = createAttachmentReadService({
    repository: {
      getAsset: async () => ({ ...asset, ...(options.mimeType ? { mimeType: options.mimeType, originalName: "photo.png" } : {}) }),
      getLegacyAlias: async () => null,
      getSqlScopeEvidence: async (scope) => ({ scope, folderId: "folder-a", hasStoredRef: true }),
      listLegacyCandidateScopes: async () => [],
    },
    access: { requireScope: async () => { if (options.denied) throw Object.assign(new Error("denied"), { statusCode: 403 }); } },
    resolveReadStorage: async () => ({
      storage: { openObject: async () => new Response("12345678"), ...(options.signed === false ? {} : { createPresignedGetUrl: sign }) },
      identity: "binding", location: { endpoint: "https://r2.test", bucket: "private" },
    }),
    readPageAttachmentEvidence: async () => null,
  });
  const app = createApp({
    config: createTestOrchConfig(),
    attachmentRoutes: {
      provider: { getNode: async () => null }, accessProvider: {}, transport: {},
      assetRead: { service, resolveActor: async () => {
        if (options.unauthenticated) throw Object.assign(new Error("unauthenticated"), { statusCode: 401 });
        return { kind: "user", email: "owner@example.com" };
      } },
    } as never,
  });
  return { app, sign };
}

describe("attachment playback", () => {
  it("S1 redirects card video to a signed inline URL with private headers", async () => {
    const { app, sign } = makeApp();
    try {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(signedUrl);
      expect(response.headers["cache-control"]).toBe("private, max-age=3600");
      expect(sign).toHaveBeenCalledWith({ storageKey: asset.storageKey, expiresSeconds: 3600, responseContentType: "video/mp4", responseContentDisposition: "inline" });
    } finally { await app.close(); }
  });
  it("S2 returns the signed URL and expiry for JSON", async () => {
    const { app } = makeApp();
    try {
      const response = await app.inject({ method: "GET", url, headers: { accept: "application/json" } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ url: signedUrl, expires_at: expect.any(String) });
      expect(Date.parse(response.json().expires_at)).toBeGreaterThan(Date.now());
      expect(response.headers["cache-control"]).toBe("private, max-age=3600");
    } finally { await app.close(); }
  });
  it("S3 enforces authentication and the same scope authorization as content", async () => {
    const unauth = makeApp({ unauthenticated: true });
    const denied = makeApp({ denied: true });
    try {
      const unauthResponse = await unauth.app.inject({ method: "GET", url });
      expect(unauthResponse.statusCode).toBe(401);
      expect(unauthResponse.headers["cache-control"]).toBe("private, no-store");
      const playback = await denied.app.inject({ method: "GET", url });
      const content = await denied.app.inject({ method: "GET", url: url.replace("/playback?", "/content?") });
      expect(playback.statusCode).toBe(content.statusCode);
      expect(playback.statusCode).toBe(403);
      expect(denied.sign).not.toHaveBeenCalled();
    } finally { await unauth.app.close(); await denied.app.close(); }
  });
  it("S4 refuses non-media without a location", async () => {
    const { app, sign } = makeApp({ mimeType: "image/png" });
    try {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(415);
      expect(response.headers.location).toBeUndefined();
      expect(sign).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it("S5 falls back to content only for redirects when signing is unavailable", async () => {
    const { app } = makeApp({ signed: false });
    try {
      const redirect = await app.inject({ method: "GET", url });
      expect(redirect.statusCode).toBe(302);
      expect(redirect.headers.location).toBe(url.replace("/playback?", "/content?"));
      const json = await app.inject({ method: "GET", url, headers: { accept: "application/json" } });
      expect(json.statusCode).toBe(501);
      expect(json.headers.location).toBeUndefined();
    } finally { await app.close(); }
  });
  it("S6 signs the response override query", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-02T00:00:00Z"));
    try {
      const storage = createR2BoardAssetStorage({ endpoint: "https://r2.test", bucket: "private", accessKeyId: "access", secretAccessKey: "secret" });
      const signed = new URL(await storage.createPresignedGetUrl({ storageKey: "clip", expiresSeconds: 3600, responseContentType: "video/mp4", responseContentDisposition: "inline" }));
      expect(signed.searchParams.get("response-content-type")).toBe("video/mp4");
      expect(signed.searchParams.get("response-content-disposition")).toBe("inline");
      const signature = signed.searchParams.get("X-Amz-Signature");
      signed.searchParams.delete("X-Amz-Signature");
      const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      const query = [...signed.searchParams].map(([k, v]) => [encode(k), encode(v)]).sort(([a], [b]) => a! < b! ? -1 : a! > b! ? 1 : 0).map(([k, v]) => `${k}=${v}`).join("&");
      const hash = (s: string) => createHash("sha256").update(s).digest("hex");
      const mac = (key: string | Buffer, s: string) => createHmac("sha256", key).update(s).digest();
      const canonical = ["GET", signed.pathname, query, `host:${signed.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
      const scope = "20261002/auto/s3/aws4_request";
      const toSign = ["AWS4-HMAC-SHA256", "20261002T000000Z", scope, hash(canonical)].join("\n");
      const key = mac(mac(mac(mac("AWS4secret", "20261002"), "auto"), "s3"), "aws4_request");
      expect(signature).toBe(createHmac("sha256", key).update(toSign).digest("hex"));
    } finally { vi.useRealTimers(); }
  });
  it("S7 reuses a presigned URL while at least 600 seconds remain and reissues below that", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-02T00:00:00Z"));
    const { app, sign } = makeApp();
    try {
      const json = { headers: { accept: "application/json" } };
      const first = await app.inject({ method: "GET", url, ...json });
      expect(first.statusCode).toBe(200);
      expect(first.headers["cache-control"]).toBe("private, max-age=3600");
      expect(sign).toHaveBeenCalledTimes(1);
      const firstExpiry = first.json().expires_at;
      expect(Date.parse(firstExpiry)).toBe(Date.parse("2026-10-02T01:00:00Z"));

      vi.setSystemTime(new Date("2026-10-02T00:50:00Z"));
      const reused = await app.inject({ method: "GET", url, ...json });
      expect(sign).toHaveBeenCalledTimes(1);
      expect(reused.json()).toEqual({ url: signedUrl, expires_at: firstExpiry });
      expect(reused.headers["cache-control"]).toBe("private, max-age=600");

      vi.setSystemTime(new Date("2026-10-02T00:50:01Z"));
      const reissued = await app.inject({ method: "GET", url, ...json });
      expect(sign).toHaveBeenCalledTimes(2);
      expect(reissued.headers["cache-control"]).toBe("private, max-age=3600");
      expect(Date.parse(reissued.json().expires_at)).toBe(Date.parse("2026-10-02T01:50:01Z"));

      const redirect = await app.inject({ method: "GET", url });
      expect(redirect.statusCode).toBe(302);
      expect(redirect.headers["cache-control"]).toBe("private, max-age=3600");
      expect(sign).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); await app.close(); }
  });
});

const download = url.replace("/playback", "/download");
const headers = { accept: "application/json" };
it.each(["video/mp4", "image/png"])("downloads %s directly", async mimeType => {
  const { app, sign } = makeApp(mimeType === "image/png" ? { mimeType } : {});
  try {
    const res = await app.inject({ method: "GET", url: download, headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ url: signedUrl, expires_at: expect.any(String) });
    expect(sign).toHaveBeenCalledWith(expect.objectContaining({ responseContentType: mimeType, responseContentDisposition: expect.stringMatching(/^attachment; filename=/) }));
    const redirect = await app.inject({ method: "GET", url: download });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe(signedUrl);
    expect(sign).toHaveBeenCalledTimes(1);
  } finally { await app.close(); }
});
it.each([401, 403])("checks download access %s", async status => {
  const { app, sign } = makeApp({ unauthenticated: status === 401, denied: true });
  try {
    expect((await app.inject({ method: "GET", url: download })).statusCode).toBe(status);
    expect(sign).not.toHaveBeenCalled();
  } finally { await app.close(); }
});
it("falls back to content for unsigned downloads", async () => {
  const { app } = makeApp({ signed: false });
  try {
    expect((await app.inject({ method: "GET", url: download, headers })).statusCode).toBe(501);
    const redirect = await app.inject({ method: "GET", url: download });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe(url.replace("/playback", "/content") + "&download=true");
  } finally { await app.close(); }
});
