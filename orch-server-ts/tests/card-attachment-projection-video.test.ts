import { describe, expect, it } from "vitest";
import { projectEvidence } from "../src/cards/card_attachment_projection.js";
import type { AttachmentAssetRow } from "../src/attachments/attachment_read_service.js";

const asset: AttachmentAssetRow = {
  id: "video-a", storageKey: "key", storagePurpose: "attachment", storageEndpoint: null, storageBucket: null,
  ownerKind: null, ownerKey: null, registrationScope: null, sourceSessionId: null, originalName: "clip.mp4",
  mimeType: "video/mp4", byteSize: 3, width: null, height: null, durationSeconds: 59.4,
  checksumSha256: null, uploadStatus: "committed",
};
const project = (value: AttachmentAssetRow | undefined) => projectEvidence("link", "clip", "video-a", "card-a", value);

describe("video evidence projection", () => {
  it("projects a poster URL and milliseconds for a video", () => {
    expect(project(asset)).toMatchObject({ posterUrl: expect.stringContaining("&variant=poster"), durationMs: 59400 });
  });
  it("leaves poster and duration empty for other files and unavailable assets", () => {
    for (const value of [{ ...asset, mimeType: "image/png" }, { ...asset, mimeType: "application/pdf" }, { ...asset, uploadStatus: "pending" as const }, undefined]) {
      expect(project(value)).toMatchObject({ posterUrl: null, durationMs: null });
    }
    expect(project({ ...asset, durationSeconds: null })).toMatchObject({ posterUrl: expect.stringContaining("variant=poster"), durationMs: null });
  });
});
