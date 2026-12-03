import { describe, expect, it } from "vitest";
import { executableCandidatesInPath, findSpawnableExecutable } from "@soulstream/executable-path";
import { generateAttachmentPoster } from "../src/attachments/attachment_poster_ffmpeg.js";

const available = ["ffmpeg", "ffprobe"].every((name) =>
  findSpawnableExecutable(executableCandidatesInPath(name, process.env, process.platform, "PATH"), process.platform));

describe("poster ffmpeg", () => {
  it.skipIf(!available)("extracts a JPEG and duration from a real video", async () => {
    const result = await generateAttachmentPoster(new URL("./fixtures/attachments/sample-clip.mp4", import.meta.url).pathname);
    expect([...result.jpeg.slice(0, 2)]).toEqual([255, 216]);
    expect(result.durationSeconds).toBeGreaterThan(0);
  });
});
