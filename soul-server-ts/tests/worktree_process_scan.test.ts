import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  hasActiveProcessInWorktree,
  scanLinuxProcessWorkingDirs,
} from "../src/worktree/worktree_process_scan.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("worktree process scan", () => {
  it("collects process working directories, strips deleted suffixes, skips self and unreadable entries", async () => {
    const root = mkdtempSync(join(tmpdir(), "worktree-proc-"));
    roots.push(root);
    const procRoot = join(root, "proc");
    const worktree = join(root, "worktree");
    mkdirSync(join(worktree, "nested"), { recursive: true });
    for (const pid of ["100", "200", "300", "400", "not-a-pid"]) {
      mkdirSync(join(procRoot, pid), { recursive: true });
    }
    symlinkSync(join(worktree, "nested"), join(procRoot, "200", "cwd"), "dir");
    symlinkSync(`${worktree} (deleted)`, join(procRoot, "300", "cwd"), "dir");
    symlinkSync("/somewhere/else", join(procRoot, "100", "cwd"), "dir");
    symlinkSync(worktree, join(procRoot, "not-a-pid", "cwd"), "dir");

    const dirs = await scanLinuxProcessWorkingDirs({ procRoot, selfPid: 100 });

    expect(dirs.sort()).toEqual([join(worktree, "nested"), worktree].sort());
    expect(await scanLinuxProcessWorkingDirs({ procRoot: join(root, "missing"), selfPid: 100 })).toEqual([]);
  });

  it("matches only the worktree itself or paths inside it", () => {
    const worktree = "/projects/demo--card3509-abc";
    expect(hasActiveProcessInWorktree(worktree, [worktree])).toBe(true);
    expect(hasActiveProcessInWorktree(worktree, [join(worktree, "packages", "ui")])).toBe(true);
    expect(hasActiveProcessInWorktree(worktree, [
      "/projects",
      "/",
      `${worktree}-other`,
      join(worktree, "..", "demo"),
    ])).toBe(false);
  });
});
