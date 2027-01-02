import { Directory, File, Paths } from 'expo-file-system';
import { remoteImageCacheKey } from './remote-image';

export const ATTACHMENT_CACHE_DIRECTORY = 'attachment-cache';
export const ATTACHMENT_CACHE_MAX_BYTES = 128 * 1024 * 1024;

const WORKSPACE_FILE_PATH = /^\/api\/sessions\/([^/]+)\/workspace\/file$/;
const accessOrder = new Map<string, number>();
let accessClock = 0;
let temporarySequence = 0;

export function attachmentDiskCacheKey(uri: string): string {
  const normalized = remoteImageCacheKey(uri);
  if (normalized) return normalized;
  try {
    const url = new URL(uri, 'https://attachment.invalid');
    const match = WORKSPACE_FILE_PATH.exec(url.pathname);
    if (match) {
      let sessionId = match[1];
      try {
        sessionId = decodeURIComponent(sessionId);
      } catch {
        // Keep the encoded path segment when it is not valid percent encoding.
      }
      const path = url.searchParams.get('path') ?? '';
      return `workspace:${url.origin}:${sessionId}:${path}`;
    }
  } catch {
    // Fall back to the raw URI when it cannot be parsed.
  }
  return uri;
}

export function attachmentCacheName(cacheKey: string): string {
  let hash = 2166136261;
  for (let index = 0; index < cacheKey.length; index += 1) {
    hash ^= cacheKey.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const readable = cacheKey.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(-60);
  return `${readable || 'attachment'}-${(hash >>> 0).toString(16)}`;
}

function cacheTarget(cacheKey: string, extension: string, ensureDirectory: boolean): File {
  const directory = new Directory(Paths.cache, ATTACHMENT_CACHE_DIRECTORY);
  if (ensureDirectory && !directory.exists) directory.create({ idempotent: true, intermediates: true });
  const safeExtension = extension.replace(/[^a-zA-Z0-9]+/g, '') || 'bin';
  return new File(directory, `${attachmentCacheName(cacheKey)}.${safeExtension}`);
}

export function attachmentCacheFile(cacheKey: string, extension: string, unique = false): File {
  const directory = new Directory(Paths.cache, ATTACHMENT_CACHE_DIRECTORY);
  if (!directory.exists) directory.create({ idempotent: true, intermediates: true });
  const safeExtension = extension.replace(/[^a-zA-Z0-9]+/g, '') || 'bin';
  const suffix = unique ? `-${Date.now()}-${temporarySequence++}` : '';
  return new File(directory, `${attachmentCacheName(cacheKey)}${suffix}.${safeExtension}`);
}

function touch(file: File): void {
  const key = (file as { uri?: string }).uri;
  if (!key) return;
  accessOrder.set(key, ++accessClock);
}

function cachedAttachmentFile(cacheKey: string, extension: string): File | null {
  try {
    const file = cacheTarget(cacheKey, extension, false);
    if (!file.exists) return null;
    touch(file);
    return file;
  } catch {
    return null;
  }
}

export function pruneAttachmentCache(maxBytes = ATTACHMENT_CACHE_MAX_BYTES, preserveUri?: string): void {
  try {
    const directory = new Directory(Paths.cache, ATTACHMENT_CACHE_DIRECTORY);
    if (!directory.exists || typeof (directory as { list?: unknown }).list !== 'function') return;
    const entries = directory.list();
    const files = entries.filter((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return false;
      const candidate = entry as { delete?: unknown; uri?: unknown; list?: unknown; exists?: unknown };
      return typeof candidate.delete === 'function'
        && typeof candidate.uri === 'string'
        && typeof candidate.list !== 'function'
        && candidate.exists !== false;
    }) as File[];
    const sizes = new Map<File, number>();
    let total = 0;
    for (const file of files) {
      const rawSize = Number((file as { size?: unknown }).size ?? 0);
      const size = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
      sizes.set(file, size);
      total += size;
    }
    if (total <= maxBytes) return;
    const ordered = [...files].sort((left, right) => {
      const leftUri = (left as { uri?: string }).uri ?? '';
      const rightUri = (right as { uri?: string }).uri ?? '';
      const leftAccess = accessOrder.get(leftUri) ?? -1;
      const rightAccess = accessOrder.get(rightUri) ?? -1;
      if (leftAccess !== rightAccess) return leftAccess - rightAccess;
      const leftModified = Number((left as { modificationTime?: unknown }).modificationTime ?? 0);
      const rightModified = Number((right as { modificationTime?: unknown }).modificationTime ?? 0);
      return leftModified - rightModified;
    });
    for (const file of ordered) {
      if (total <= maxBytes) break;
      const uri = (file as { uri?: string }).uri;
      if (uri === preserveUri) continue;
      try {
        file.delete();
        total -= sizes.get(file) ?? 0;
        if (uri) accessOrder.delete(uri);
      } catch {
        // Keep the remaining files when an entry disappears concurrently.
      }
    }
  } catch {
    // Cache maintenance is best effort.
  }
}

export async function attachmentCacheDownload({
  uri,
  headers,
  cacheKey,
  extension,
  signal,
  force = false,
}: {
  uri: string;
  headers?: Record<string, string>;
  cacheKey?: string;
  extension: string;
  signal?: AbortSignal;
  force?: boolean;
}): Promise<string> {
  if (/^file:/i.test(uri)) return uri;
  const key = cacheKey ?? attachmentDiskCacheKey(uri);
  if (!force) {
    const cached = cachedAttachmentFile(key, extension);
    if (cached) return cached.uri;
  }
  const file = attachmentCacheFile(key, extension, force);
  try {
    const downloaded = await File.downloadFileAsync(uri, file, {
      ...(headers ? { headers } : {}),
      idempotent: true,
      ...(signal ? { signal } : {}),
    });
    const downloadedUri = typeof downloaded === 'string'
      ? downloaded
      : (downloaded as { uri?: string } | null)?.uri ?? file.uri;
    touch(file);
    pruneAttachmentCache(ATTACHMENT_CACHE_MAX_BYTES, downloadedUri);
    return downloadedUri;
  } catch (error) {
    try {
      if (file.exists) file.delete();
    } catch {
      // The failed download may not have created a file.
    }
    throw error;
  }
}

export function attachmentDownloadStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = Number((error as { status: unknown }).status);
    if (Number.isInteger(status)) return status;
  }
  const message = error instanceof Error ? error.message : String(error);
  const match = /\b(?:status|code)[ :]*(\d{3})\b/i.exec(message);
  return match ? Number(match[1]) : undefined;
}

export async function readAttachmentCacheText(cacheKey: string, extension: string): Promise<string | null> {
  try {
    const file = cachedAttachmentFile(cacheKey, extension);
    if (!file) return null;
    const value = await file.text();
    touch(file);
    return value;
  } catch {
    return null;
  }
}

export function writeAttachmentCacheText(cacheKey: string, extension: string, value: string): void {
  try {
    const file = attachmentCacheFile(cacheKey, extension);
    file.write(value);
    touch(file);
    pruneAttachmentCache();
  } catch {
    // Text caching is optional when the filesystem is unavailable.
  }
}

export function clearAttachmentDiskCache(): void {
  accessOrder.clear();
  accessClock = 0;
  try {
    const directory = new Directory(Paths.cache, ATTACHMENT_CACHE_DIRECTORY);
    if (directory.exists && typeof (directory as { list?: unknown }).list === 'function') {
      for (const entry of directory.list()) {
        try {
          (entry as { delete?: () => void }).delete?.();
        } catch {
          // Ignore files already removed.
        }
      }
    }
  } catch {
    // Ignore an unavailable cache directory.
  }
}
