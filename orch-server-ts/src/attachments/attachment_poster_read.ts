import { responseHeaders } from "./attachment_read_http.js";
import { attachmentPosterKey, type AttachmentPosterService } from "./attachment_poster_service.js";
import type { AttachmentAssetRow, AttachmentReadObjectStorage } from "./attachment_read_service.js";

export async function readAttachmentPoster(
  asset: AttachmentAssetRow,
  storage: AttachmentReadObjectStorage,
  service: AttachmentPosterService | undefined,
  input: { readonly method: "GET" | "HEAD"; readonly ifNoneMatch?: string },
): Promise<Response | null> {
  if (!asset.mimeType.toLowerCase().startsWith("video/") || !service) return null;
  if (!await service.ensure(asset, storage)) return null;
  const etag = `"poster-${asset.checksumSha256 ?? asset.id}"`;
  if (etag && input.ifNoneMatch?.split(",").some(value => value.trim().replace(/^W\//, "") === etag || value.trim() === "*")) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  const upstream = await storage.openObject({ storageKey: attachmentPosterKey(asset.id), method: input.method });
  if (upstream.status !== 200) return null;
  const length = Number(upstream.headers.get("content-length"));
  const headers = responseHeaders({ originalName: `${asset.id}.jpg`, mimeType: "image/jpeg" }, false, {
    contentLength: Number.isFinite(length) && length >= 0 ? length : 0,
    etag,
  });
  if (!upstream.headers.has("content-length")) headers.delete("content-length");
  return new Response(input.method === "HEAD" ? null : upstream.body, { status: 200, headers });
}
