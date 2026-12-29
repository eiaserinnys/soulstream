import type { Dirent } from "node:fs";
import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function installWorkspaceDependencies(cwd: string): Promise<void> {
  const args = ["pnpm@10.32.1", "install", "--frozen-lockfile", "--prod=false",
    "--ignore-scripts", "--package-import-method=hardlink"];
  const options = { cwd, timeout: 180_000, env: { ...process.env, CI: "true" } };
  try {
    await run("corepack", [...args, "--offline"], options);
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    const output = [failure.stdout, failure.stderr].join("\n");
    if (!/ERR_PNPM_(NO_OFFLINE|MISSING_PACKAGE_IN_STORE)/.test(output)) throw error;
    console.warn("Offline pnpm store miss. Retrying frozen worktree install online.");
    await run("corepack", args, options);
  }
}

export async function nodeModulesDirectories(base: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(directory, entry.name);
      if (entry.name === "node_modules") {
        if (entry.isDirectory() || entry.isSymbolicLink()) found.push(path);
        continue;
      }
      if (entry.isDirectory()) await visit(path);
    }
  };
  await visit(base);
  return found.sort();
}

export interface BaseDependencyLink {
  path: string;
  target: string;
}

export interface CollectedBaseDependencyLink extends BaseDependencyLink {
  resolvedTarget: string;
}

export async function baseDependencyLinksIntoWorktree(base: string, worktree: string): Promise<BaseDependencyLink[]> {
  return dependencyLinksIntoWorktree(await collectBaseDependencyLinks(base), worktree);
}

/** Inspect dependency directories without traversing symlinks into other workspaces. */
export async function collectBaseDependencyLinks(base: string): Promise<CollectedBaseDependencyLink[]> {
  const links: CollectedBaseDependencyLink[] = [];
  const visit = async (path: string, entry?: Dirent): Promise<void> => {
    const stat = entry ?? await lstat(path);
    if (stat.isSymbolicLink()) {
      const target = resolve(dirname(path), await readlink(path));
      let resolvedTarget = target;
      try {
        resolvedTarget = await realpath(path);
      } catch (error) {
        // A dangling link still records which workspace it depends on.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      links.push({ path: relative(base, path).replaceAll("\\", "/"), target, resolvedTarget });
      return;
    }
    if (stat.isDirectory()) {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isDirectory() || entry.isSymbolicLink()) await visit(join(path, entry.name), entry);
      }
    }
  };
  for (const directory of await nodeModulesDirectories(base)) await visit(directory);
  return links.sort((left, right) => left.path.localeCompare(right.path));
}

export function dependencyLinksIntoWorktree(
  links: readonly CollectedBaseDependencyLink[],
  worktree: string,
): BaseDependencyLink[] {
  return links
    .filter(link => containsPath(worktree, link.target) || containsPath(worktree, link.resolvedTarget))
    .map(link => ({ path: link.path, target: link.resolvedTarget }));
}

export function containsPath(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}
