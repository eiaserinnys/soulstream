import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import {
  attachmentCacheDownload,
  attachmentCacheName,
  attachmentDiskCacheKey,
  attachmentDownloadStatus,
} from './attachment-disk-cache';

export type AttachmentReadFailureKind =
  | 'unauthorized'
  | 'denied'
  | 'not-found'
  | 'conflict'
  | 'retryable'
  | 'preview-failed';

/** Carries the failure class the preview modal already knows how to phrase. */
export class AttachmentReadFailure extends Error {
  readonly kind: AttachmentReadFailureKind;

  constructor(kind: AttachmentReadFailureKind) {
    super(`attachment read failed: ${kind}`);
    this.name = 'AttachmentReadFailure';
    this.kind = kind;
  }
}

/**
 * Resolve a URI the platform document viewer can open without HTTP headers.
 *
 * iOS WebView loads file URLs without the app's Authorization header, and the
 * server sends PDF as `Content-Disposition: attachment`, so the document is
 * downloaded once into the cache directory. Web has no such WebView: the
 * response becomes a blob URL an iframe can draw.
 */
export async function attachmentPdfViewerUri({
  uri,
  headers,
  cacheKey,
  cache = 'persistent',
  signal,
}: {
  uri: string;
  headers?: Record<string, string>;
  cacheKey: string;
  cache?: 'persistent' | 'none';
  signal: AbortSignal;
}): Promise<string> {
  if (!uri) throw new AttachmentReadFailure('preview-failed');
  if (Platform.OS === 'web') {
    if (/^(?:blob|data):/i.test(uri)) return uri;
    let response: Response;
    try {
      response = await fetch(uri, { ...(headers ? { headers } : {}), signal });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new AttachmentReadFailure('retryable');
    }
    if (!response.ok) throw new AttachmentReadFailure(pdfFailureKindForStatus(response.status));
    const blob = await response.blob();
    if (blob.size === 0) throw new AttachmentReadFailure('preview-failed');
    return URL.createObjectURL(blob);
  }
  const normalized = attachmentDiskCacheKey(uri);
  const key = normalized !== uri ? normalized : cacheKey;
  return downloadAttachmentFile({ uri, headers, cacheKey: key, cache, signal, extension: 'pdf' });
}

export async function downloadAttachmentFile({ uri, headers, cacheKey, cache = 'persistent', signal, extension }: {
  uri: string;
  headers?: Record<string, string>;
  cacheKey: string;
  cache?: 'persistent' | 'none';
  signal?: AbortSignal;
  extension: string;
}): Promise<string> {
  if (/^file:/i.test(uri)) return uri;
  try {
    return await attachmentCacheDownload({
      uri,
      headers,
      cacheKey,
      extension,
      signal,
      force: cache === 'none',
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new AttachmentReadFailure(pdfFailureKindForStatus(attachmentDownloadStatus(error)));
  }
}

export function pdfFailureKindForStatus(status: number | undefined): AttachmentReadFailureKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'denied';
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if (status === undefined || status === 408 || status === 429 || status >= 500) return 'retryable';
  return 'preview-failed';
}

/** Cache names keep a readable tail of the key and stay filesystem safe. */
export const pdfCacheName = attachmentCacheName;

export function releaseTemporaryAttachmentFile(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch (error) {
    console.warn('Failed to remove temporary attachment', error);
  }
}
