import { spawn } from "node:child_process";
import { executableCandidatesInPath, findSpawnableExecutable } from "@soulstream/executable-path";
import { sanitizeChildProcessEnv } from "../runtime/child_process_env.js";

export type AttachmentPosterResult = { readonly jpeg: Uint8Array; readonly durationSeconds: number | null };

export async function generateAttachmentPoster(input: string): Promise<AttachmentPosterResult> {
  const ffprobe = executable("ffprobe");
  const ffmpeg = executable("ffmpeg");
  if (!ffprobe || !ffmpeg) throw new Error("ffmpeg and ffprobe are required for attachment posters");
  let durationSeconds: number | null = null;
  try {
    const output = await run(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", input], 64 * 1024);
    const duration = Number(output.toString("utf8").trim());
    if (Number.isFinite(duration) && duration > 0) durationSeconds = duration;
  } catch {
    durationSeconds = null;
  }
  const jpeg = await run(ffmpeg, [
    "-v", "error", "-ss", String((durationSeconds ?? 0) / 2), "-i", input,
    "-frames:v", "1", "-vf", "scale=w='min(480,iw)':h='min(480,ih)':force_original_aspect_ratio=decrease",
    "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
  ], 8 * 1024 * 1024);
  if (jpeg.length === 0) throw new Error("ffmpeg produced an empty poster");
  return { jpeg, durationSeconds };
}

function executable(name: string): string | undefined {
  return findSpawnableExecutable(
    executableCandidatesInPath(name, process.env, process.platform, "PATH"), process.platform,
  )?.path;
}

function run(command: string, args: string[], maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: sanitizeChildProcessEnv(process.env), stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderrSize = 0;
    let failure: Error | undefined;
    const stop = (error: Error) => { failure ??= error; child.kill(); };
    const timer = setTimeout(() => stop(new Error(`${command} timed out`)), 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) stop(new Error(`${command} output exceeded limit`));
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrSize += chunk.length;
      if (stderrSize > 64 * 1024) stop(new Error(`${command} error output exceeded limit`));
    });
    child.on("error", (error) => { failure ??= error; });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`${command} exited with code ${code}`));
      else resolve(Buffer.concat(chunks));
    });
  });
}
