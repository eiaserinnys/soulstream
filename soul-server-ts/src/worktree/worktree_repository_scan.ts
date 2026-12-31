import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { access, lstat, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

export function isPathInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** projectsRoot 바로 아래에서 `.git` 디렉터리를 가진 저장소 이름을 정렬해 돌려준다. */
export function listRepositoryIds(projectsRoot: string): string[] {
  return readdirSync(projectsRoot, { withFileTypes: true })
    .filter((entry) => {
      const entryPath = join(projectsRoot, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          const target = realpathSync(entryPath);
          if (!statSync(target).isDirectory() || isPathInside(target, projectsRoot)) return false;
          const gitPath = join(target, ".git");
          return lstatSync(gitPath).isDirectory() && !existsSync(join(gitPath, "commondir"));
        } catch {
          return false;
        }
      }
      if (!entry.isDirectory()) return false;
      const gitPath = join(entryPath, ".git");
      return existsSync(gitPath) && lstatSync(gitPath).isDirectory();
    })
    .map((entry) => entry.name)
    .sort();
}

export async function listRepositoryIdsAsync(projectsRoot: string): Promise<string[]> {
  const entries = await readdir(projectsRoot, { withFileTypes: true });
  const ids: string[] = [];
  for (const entry of entries) {
    const entryPath = join(projectsRoot, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        const target = await realpath(entryPath);
        if (!(await stat(target)).isDirectory() || isPathInside(target, projectsRoot)) continue;
        const gitPath = join(target, ".git");
        if ((await lstat(gitPath)).isDirectory() && !await pathPresent(join(gitPath, "commondir"))) {
          ids.push(entry.name);
        }
      } catch {
        // Ignore unreadable or broken repository symlinks.
      }
      continue;
    }
    if (!entry.isDirectory()) continue;
    const gitPath = join(entryPath, ".git");
    try {
      if (await pathPresent(gitPath) && (await lstat(gitPath)).isDirectory()) ids.push(entry.name);
    } catch {
      // Ignore entries that disappear while scanning.
    }
  }
  return ids.sort();
}

async function pathPresent(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
