import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, statfs, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { ArchiveStorageError, type ArchiveObjectStore, validateBody, validateKey } from "./object_store.js";

export const ARCHIVE_MARKER = ".soulstream-archive-root";
const MIN_FREE_BYTES = 1024 ** 3;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export function filesystemError(error: unknown): ArchiveStorageError {
  if (error instanceof ArchiveStorageError) return error;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ELOOP") return new ArchiveStorageError("symlink_rejected", "Archive path contains a symbolic link");
  if (["EACCES", "EPERM", "EROFS"].includes(code ?? "")) return new ArchiveStorageError("auth_failed", "Archive filesystem access denied");
  if (["ENOSPC", "EDQUOT"].includes(code ?? "")) return new ArchiveStorageError("low_disk_space", "Insufficient archive disk space");
  return new ArchiveStorageError("network", "Archive filesystem operation failed");
}
export async function validateArchiveRoot(rootPath: string): Promise<void> {
  if (!isAbsolute(rootPath)) throw new ArchiveStorageError("invalid_root", "Archive root must be an absolute directory");
  try {
    const resolved = await realpath(rootPath);
    if (resolved !== rootPath) throw new ArchiveStorageError("symlink_rejected", "Archive root contains a symbolic link");
    if (!(await lstat(rootPath)).isDirectory()) throw new ArchiveStorageError("invalid_root", "Archive root must be a directory");
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new ArchiveStorageError("invalid_root", "Archive root must exist and be a directory");
    throw filesystemError(error);
  }
}
export async function createArchiveMarker(rootPath: string): Promise<void> {
  try {
    await validateArchiveRoot(rootPath);
    const handle = await open(join(rootPath, ARCHIVE_MARKER), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await handle.sync(); } finally { await handle.close(); }
  } catch (error) { throw filesystemError(error); }
}
export function createLocalArchiveStore(rootPath: string): ArchiveObjectStore {
  async function pathFor(key: string, create: boolean): Promise<string | null> {
    validateKey(key);
    await validateArchiveRoot(rootPath);
    try {
      const marker = await lstat(join(rootPath, ARCHIVE_MARKER));
      if (!marker.isFile() || marker.isSymbolicLink()) throw new ArchiveStorageError("marker_missing", "Archive root marker is missing");
    } catch (error) {
      if (missing(error)) throw new ArchiveStorageError("marker_missing", "Archive root marker is missing");
      throw error;
    }
    const parts = key.split("/"); let current = rootPath;
    for (let i = 0; i < parts.length; i++) {
      current = join(current, parts[i]!);
      try {
        const entry = await lstat(current);
        if (entry.isSymbolicLink()) throw new ArchiveStorageError("symlink_rejected", "Archive path contains a symbolic link");
      } catch (error) {
        if (!missing(error)) throw error;
        if (i < parts.length - 1 && create) {
          try { await mkdir(current); }
          catch (mkdirError) {
            if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError;
            if ((await lstat(current)).isSymbolicLink()) throw new ArchiveStorageError("symlink_rejected", "Archive path contains a symbolic link");
          }
          continue;
        }
        if (i < parts.length - 1) return null;
      }
    }
    return current;
  }
  async function read(key: string, content: boolean): Promise<Uint8Array | { byteSize: number } | null> {
    const path = await pathFor(key, false); if (!path) return null;
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { return content ? await file.readFile() : { byteSize: (await file.stat()).size }; } finally { await file.close(); }
    } catch (error) { if (missing(error)) return null; throw error; }
  }
  async function run<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); } catch (error) {
      throw filesystemError(error);
    }
  }
  return {
    async put(key, body, options) { return run(async () => {
      validateKey(key); validateBody(body, options);
      const path = (await pathFor(key, true))!;
      const space = await statfs(rootPath);
      if (space.bavail * space.bsize < MIN_FREE_BYTES) throw new ArchiveStorageError("low_disk_space", "Insufficient archive disk space");
      const temp = `${path}.${randomUUID()}.tmp`;
      let created = false;
      try {
        const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); created = true;
        try { await file.writeFile(body); await file.sync(); } finally { await file.close(); }
        await rename(temp, path); created = false;
        const directory = await open(join(path, ".."), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try { await directory.sync(); } finally { await directory.close(); }
      } finally { if (created) await unlink(temp); }
    }); },
    async head(key) { return run(async () => await read(key, false) as { byteSize: number } | null); },
    async get(key) { return run(async () => await read(key, true) as Uint8Array | null); },
    async delete(key) { return run(async () => { const path = await pathFor(key, false); if (path) { try { await unlink(path); } catch (error) { if (!missing(error)) throw error; } } }); },
  };
}
