import { readdir, readlink } from "node:fs/promises";
import { join } from "node:path";

import { isPathInside } from "./worktree_repository_scan.js";

export async function scanLinuxProcessWorkingDirs(
  options: { procRoot?: string; selfPid?: number } = {},
): Promise<string[]> {
  if (options.procRoot === undefined && process.platform !== "linux") return [];
  const procRoot = options.procRoot ?? "/proc";
  const selfPid = String(options.selfPid ?? process.pid);
  let entries;
  try {
    entries = await readdir(procRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name) || entry.name === selfPid) continue;
    try {
      const target = await readlink(join(procRoot, entry.name, "cwd"));
      dirs.push(target.endsWith(" (deleted)") ? target.slice(0, -" (deleted)".length) : target);
    } catch {
      // The process exited or its working directory is unreadable.
    }
  }
  return dirs;
}

export function hasActiveProcessInWorktree(worktreePath: string, processDirs: readonly string[]): boolean {
  return processDirs.some(dir => isPathInside(worktreePath, dir));
}
