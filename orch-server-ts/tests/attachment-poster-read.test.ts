import { describe, expect, it, vi } from "vitest";
import { createAttachmentReadService } from "../src/attachments/attachment_read_service.js";
import { createAttachmentPosterService } from "../src/attachments/attachment_poster_service.js";

const asset = {
  id: "video-a", storageKey: "session-attachments/originals/video-a", storagePurpose: "attachment",
  storageEndpoint: "https://r2.test", storageBucket: "bucket", ownerKind: "user_email", ownerKey: "owner@test",
  registrationScope: null, sourceSessionId: null, originalName: "clip.mp4", mimeType: "video/mp4", byteSize: 3,
  width: null, height: null, durationSeconds: null, checksumSha256: "checksum", uploadStatus: "committed" as const,
};
const actor = { kind: "user" as const, email: "reader@test" };
const context = { type: "card" as const, id: "card-a" };
const jpeg = new Uint8Array([255, 216, 1]);

function harness(mimeType = "video/mp4") {
  let stored: Uint8Array | undefined;
  const run = vi.fn(async () => ({ jpeg, durationSeconds: 59.4 }));
  const recordDuration = vi.fn(async () => {});
  const storage = {
    openObject: vi.fn(async ({ method }: { storageKey: string; method?: "GET" | "HEAD" }) => stored
      ? new Response(method === "HEAD" ? null : stored, { headers: { "content-length": String(stored.length) } })
      : new Response(null, { status: 404 })),
    putObject: vi.fn(async (input: { body: Uint8Array }) => { stored = input.body; }),
    createPresignedGetUrl: vi.fn(async () => "https://r2.test/signed"),
  };
  const binding = { storage, identity: "binding", location: { endpoint: "https://r2.test", bucket: "bucket" } };
  const posterService = createAttachmentPosterService({ run, recordDuration });
  const requireScope = vi.fn(async () => {});
  const service = createAttachmentReadService({
    repository: {
      getAsset: async () => ({ ...asset, mimeType }),
      getLegacyAlias: async () => null,
      getSqlScopeEvidence: async (scope) => ({ scope, folderId: "folder", hasStoredRef: true }),
      listLegacyCandidateScopes: async () => [],
    },
    access: { requireScope }, resolveReadStorage: async () => binding,
    readPageAttachmentEvidence: async () => null, posterService,
  });
  const read = () => service.content(actor, asset.id, context, { method: "GET", variant: "poster" });
  return { read, service, run, recordDuration, storage, requireScope };
}

describe("attachment poster read", () => {
  it("creates and persists a poster once, then serves the stored JPEG", async () => {
    const h = harness();
    const response = await h.read();
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(response.headers.get("etag")).toBe('"poster-checksum"');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(jpeg);
    expect(h.storage.putObject).toHaveBeenCalledWith(expect.objectContaining({ storageKey: "session-attachments/posters/video-a.jpg" }));
    expect(h.recordDuration).toHaveBeenCalledWith("video-a", 59.4);
    await h.read();
    expect(h.run).toHaveBeenCalledOnce();
  });
  it("checks card access before generating", async () => {
    const h = harness();
    h.requireScope.mockRejectedValue(Object.assign(new Error("denied"), { statusCode: 403 }));
    await expect(h.read()).rejects.toMatchObject({ statusCode: 403 });
    expect(h.run).not.toHaveBeenCalled();
  });
  it("returns 404 when generation fails", async () => {
    const h = harness();
    h.run.mockRejectedValue(new Error("failed"));
    await expect(h.read()).rejects.toMatchObject({ statusCode: 404 });
    expect(h.storage.putObject).not.toHaveBeenCalled();
    await expect(h.read()).rejects.toMatchObject({ statusCode: 404 });
    expect(h.run).toHaveBeenCalledOnce();
  });
  it("coalesces simultaneous requests", async () => {
    const h = harness();
    await Promise.all([h.read(), h.read()]);
    expect(h.run).toHaveBeenCalledOnce();
  });
  it("does not generate posters for non-video attachments", async () => {
    const h = harness("image/png");
    await expect(h.read()).rejects.toMatchObject({ statusCode: 404 });
    expect(h.run).not.toHaveBeenCalled();
  });
});
