import { mkdtemp, mkdir, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { sweepIsolatedCache } from "../src/worktree/isolated_cache_sweep.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it("removes only old Hugo cache entries", async () => {
  const home = await mkdtemp(join(tmpdir(), "isolated-cache-sweep-")); roots.push(home);
  const root = join(home, ".local", "share", "soulstream", "isolated-cache");
  const hugo = join(root, "xdg", "hugo_cache"), pnpm = join(root, "xdg", "pnpm"), npm = join(root, "npm");
  for (const dir of [join(hugo, "old"), join(hugo, "new"), pnpm, npm]) await mkdir(dir, { recursive: true });
  const now = Date.parse("2026-11-30T00:00:00Z"), day = 24 * 60 * 60 * 1000;
  for (const dir of [join(hugo, "old"), pnpm, npm]) await utimes(dir, new Date(now - 8 * day), new Date(now - 8 * day));
  await utimes(join(hugo, "new"), new Date(now - day), new Date(now - day));

  await sweepIsolatedCache({ homeDirectory: home, logger: { info: vi.fn(), warn: vi.fn() }, now });

  expect(await readdir(hugo)).toEqual(["new"]);
  expect((await readdir(join(root, "xdg"))).sort()).toEqual(["hugo_cache", "pnpm"]);
  expect(await readdir(root)).toContain("npm");
});
