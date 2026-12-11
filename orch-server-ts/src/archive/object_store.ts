import { createHash } from "node:crypto";

export type ArchiveErrorCode = "storage_disabled" | "invalid_key" | "hash_mismatch" | "size_mismatch" | "invalid_root" | "marker_missing" | "symlink_rejected" | "low_disk_space" | "invalid_endpoint" | "ssrf_blocked" | "http_not_allowed" | "auth_failed" | "not_found" | "timeout" | "network" | "unsupported_row" | "invalid_archive" | "session_not_found" | "already_archived" | "row_count_mismatch";
export class ArchiveStorageError extends Error {
  constructor(readonly code: ArchiveErrorCode, message: string) { super(message); this.name = "ArchiveStorageError"; }
}
export type ArchiveObjectStore = {
  put(key: string, body: Uint8Array, options: { byteSize: number; sha256: string }): Promise<void>;
  head(key: string): Promise<{ byteSize: number } | null>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
};
export function validateKey(key: string): void {
  if (key.length > 1024 || !/^[a-zA-Z0-9._/-]+$/.test(key) || key.split("/").some(part => !part || part === "." || part === "..")) {
    throw new ArchiveStorageError("invalid_key", "Invalid archive object key");
  }
}
export function sha256(body: Uint8Array): string { return createHash("sha256").update(body).digest("hex"); }
export function validateBody(body: Uint8Array, options: { byteSize: number; sha256: string }): void {
  if (body.byteLength !== options.byteSize) throw new ArchiveStorageError("size_mismatch", "Archive object size mismatch");
  if (sha256(body) !== options.sha256) throw new ArchiveStorageError("hash_mismatch", "Archive object hash mismatch");
}
export function createDisabledArchiveStore(): ArchiveObjectStore {
  const disabled = async (): Promise<never> => { throw new ArchiveStorageError("storage_disabled", "Archive storage is disabled"); };
  return { put: disabled, head: disabled, get: disabled, delete: disabled };
}
