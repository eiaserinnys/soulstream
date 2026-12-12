import { createHash } from "node:crypto";
import { generateAttachmentPoster, type AttachmentPosterResult } from "./attachment_poster_ffmpeg.js";
import type { AttachmentAssetRow, AttachmentReadObjectStorage } from "./attachment_read_service.js";

export type AttachmentPosterService = ReturnType<typeof createAttachmentPosterService>;

export function attachmentPosterKey(id: string): string {
  return `session-attachments/posters/${id}.jpg`;
}

export function createAttachmentPosterService(options: {
  readonly recordDuration: (id: string, duration: number) => Promise<void>;
  readonly run?: (input: string) => Promise<AttachmentPosterResult>;
  readonly warn?: (error: unknown, id: string) => void;
}) {
  const running = new Map<string, Promise<boolean>>();
  const failedUntil = new Map<string, number>();
  const run = options.run ?? generateAttachmentPoster;
  return {
    ensure(asset: AttachmentAssetRow, storage: AttachmentReadObjectStorage): Promise<boolean> {
      const existing = running.get(asset.id);
      if (existing) return existing;
      const task = (async () => {
        try {
          const key = attachmentPosterKey(asset.id);
          const head = await storage.openObject({ storageKey: key, method: "HEAD" });
          if (head.status === 200) return true;
          if (head.status !== 404) throw new Error(`Poster storage returned ${head.status}`);
          if ((failedUntil.get(asset.id) ?? 0) > Date.now()) return false;
          if (!storage.createPresignedGetUrl || !storage.putObject) throw new Error("Poster storage does not support writes");
          const url = await storage.createPresignedGetUrl({ storageKey: asset.storageKey, expiresSeconds: 120 });
          const result = await run(url);
          if (result.durationSeconds !== null) await options.recordDuration(asset.id, result.durationSeconds);
          await storage.putObject({
            storageKey: key, mimeType: "image/jpeg", byteSize: result.jpeg.byteLength,
            checksumSha256: createHash("sha256").update(result.jpeg).digest("hex"), body: result.jpeg,
          });
          failedUntil.delete(asset.id);
          return true;
        } catch (error) {
          failedUntil.set(asset.id, Date.now() + 10 * 60_000);
          options.warn?.(error, asset.id);
          return false;
        }
      })();
      running.set(asset.id, task);
      void task.finally(() => running.delete(asset.id));
      return task;
    },
  };
}
