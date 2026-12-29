import { execFileSync } from "node:child_process";
import { setupSharedDependencies } from "../src/worktree/worktree_setup.js";
import type { WorktreeGit } from "../src/worktree/worktree_git.js";
import { readFileSync, copyFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { installWorkspaceDependencies, baseDependencyLinksIntoWorktree, collectBaseDependencyLinks, dependencyLinksIntoWorktree } from "../src/worktree/worktree_dependency_links.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it("collects once without following links and filters both readlink and realpath targets", async () => {
  const root = mkdtempSync(join(tmpdir(), "worktree-links-")); roots.push(root);
  const base = join(root, "base"), worktree = join(root, "base--work"), sibling = `${worktree}-other`;
  mkdirSync(join(base, "node_modules"), { recursive: true });
  mkdirSync(worktree); mkdirSync(sibling);
  const alias = join(root, "alias"); symlinkSync(worktree, alias, "dir");
  symlinkSync(alias, join(base, "node_modules", "alias"), "dir");
  symlinkSync(worktree, join(base, "node_modules", "direct"), "dir");
  symlinkSync(join(worktree, "missing"), join(base, "node_modules", "missing"), "dir");
  symlinkSync(sibling, join(base, "node_modules", "sibling"), "dir");
  const inventory = await collectBaseDependencyLinks(base);
  expect(inventory).toHaveLength(4);
  expect(inventory).toContainEqual({ path: "node_modules/alias", target: alias, resolvedTarget: worktree });
  const matching = [
    { path: "node_modules/alias", target: worktree },
    { path: "node_modules/direct", target: worktree },
    { path: "node_modules/missing", target: join(worktree, "missing") },
  ];
  expect(dependencyLinksIntoWorktree(inventory, worktree)).toEqual(matching);
  expect(await baseDependencyLinksIntoWorktree(base, worktree)).toEqual(matching);
  expect(dependencyLinksIntoWorktree(inventory, alias)).toEqual([{ path: "node_modules/alias", target: worktree }]);
});

it("replaces legacy base links and resolves edited wire-schema from orch-server-ts", async () => {
  const root = mkdtempSync(join(tmpdir(), "worktree-pnpm-"));
  roots.push(root);
  const base = join(root, "soulstream");
  const work = join(root, "soulstream--feature");
  for (const dir of [base, work]) {
    mkdirSync(join(dir, "packages/wire-schema"), { recursive: true });
    mkdirSync(join(dir, "orch-server-ts"), { recursive: true });
    writeFileSync(join(dir, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n  - orch-server-ts\n");
    writeFileSync(join(dir, "package.json"), '{"private":true}');
    writeFileSync(join(dir, "packages/wire-schema/package.json"),
      '{"name":"@soulstream/wire-schema","version":"1.0.0","exports":"./value.mjs"}');
    writeFileSync(join(dir, "packages/wire-schema/value.mjs"), 'export const value = "base";');
    writeFileSync(join(dir, "orch-server-ts/package.json"),
      '{"dependencies":{"@soulstream/wire-schema":"workspace:*"}}');
  }
  execFileSync("corepack", ["pnpm@10.32.1", "install", "--offline", "--no-frozen-lockfile"], { cwd: base });
  copyFileSync(join(base, "pnpm-lock.yaml"), join(work, "pnpm-lock.yaml"));
  symlinkSync(join(base, "orch-server-ts/node_modules"), join(work, "orch-server-ts/node_modules"), "dir");
  const result = await setupSharedDependencies({
    projectsRoot: root, repoId: "soulstream", worktreePath: work, operation: "reuse", mode: "shared_dependencies",
  }, {} as WorktreeGit);
  expect(result).toEqual({ status: "ready", warnings: [], managedPaths: [] });
  writeFileSync(join(work, "packages/wire-schema/value.mjs"), 'export const value = "edited";');
  const output = execFileSync(process.execPath, ["--input-type=module", "-e",
    'import {value} from "@soulstream/wire-schema"; console.log(value)'],
  { cwd: join(work, "orch-server-ts"), encoding: "utf8" });
  expect(output.trim()).toBe("edited");
}, 30000);

it("retries a missing offline package online with the same frozen lockfile", async () => {
  const root = mkdtempSync(join(tmpdir(), "worktree-offline-"));
  roots.push(root);
  writeFileSync(join(root, "corepack"), `#!/bin/sh
echo "$*" >> calls
case "$*" in
  *--offline*) echo ERR_PNPM_NO_OFFLINE_TARBALL; exit 1 ;;
esac
`, { mode: 0o755 });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("PATH", root + ":" + process.env.PATH);
  try {
    await installWorkspaceDependencies(root);
    const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n");
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("install --frozen-lockfile");
    expect(calls[0]).toBe(calls[1] + " --offline");
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("online"));
  } finally {
    vi.unstubAllEnvs();
    warning.mockRestore();
  }
});
