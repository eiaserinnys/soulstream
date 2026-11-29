import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";

import { ISOLATED_CACHE_RELATIVE_ROOT } from "../runner/session_filesystem_policy.js";

const CACHE_RETENTION_MS = 7 * 24 * 60 * 60_000;

export async function sweepIsolatedCache(input: {
  homeDirectory: string;
  logger: Pick<Logger, "info" | "warn">;
  now?: number;
}): Promise<void> {
  const root = join(input.homeDirectory, ISOLATED_CACHE_RELATIVE_ROOT, "xdg", "hugo_cache");
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  const removed: string[] = [];
  const cutoff = (input.now ?? Date.now()) - CACHE_RETENTION_MS;
  for (const entry of entries) {
    const path = join(root, entry);
    try {
      if (await hasRecentActivity(path, cutoff)) continue;
      await rm(path, { recursive: true, force: true });
      removed.push(path);
    } catch (err) {
      input.logger.warn({ err, path }, "Isolated cache sweep removal failed");
    }
  }
  input.logger.info({ count: removed.length, paths: removed }, "Isolated cache sweep removed entries");
}

async function hasRecentActivity(path: string, cutoff: number): Promise<boolean> {
  const stat = await lstat(path);
  if (stat.mtimeMs >= cutoff) return true;
  if (!stat.isDirectory()) return false;
  for (const entry of await readdir(path)) {
    if (await hasRecentActivity(join(path, entry), cutoff)) return true;
  }
  return false;
}
