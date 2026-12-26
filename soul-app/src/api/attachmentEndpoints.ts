import type { ApiRequestContext } from './clientCore';
import { File } from 'expo-file-system';
import { appendNativeUploadFile, type NativeUploadFile } from './nativeUpload';
import { NATIVE_MULTIPART_THRESHOLD_BYTES, uploadNativeMultipart } from './nativeMultipartUpload';
import type { AttachmentDescriptor, AttachmentReadContext } from '../../../packages/wire-schema/src/attachments';
import {
  attachmentContentUrl,
  attachmentMediaMimeType,
  MAX_ATTACHMENT_TEXT_BYTES,
  type AttachmentMediaContent,
} from '../lib/attachment-view';
import { parseExactAttachmentLink } from '../lib/attachment-link-view';
import {
  attachmentCacheDownload,
  attachmentDiskCacheKey,
  attachmentDownloadStatus,
  readAttachmentCacheText,
  writeAttachmentCacheText,
} from '../lib/attachment-disk-cache';
import { translate } from '../i18n/appI18n';

export interface AttachmentMetadataResponse {
  descriptor: AttachmentDescriptor;
  upload_status: string;
}

export type AttachmentReadErrorKind = 'unauthorized' | 'denied' | 'not-found' | 'conflict' | 'retryable' | 'preview-failed';

export class AttachmentReadError extends Error {
  readonly name = 'AttachmentReadError';

  constructor(readonly kind: AttachmentReadErrorKind, readonly status?: number) {
    super(`Attachment preview failed${status === undefined ? '' : ` (HTTP ${status})`}`);
  }
}

export function createAttachmentEndpoints({
  base,
  authFetch,
  authHeaders,
  readJson,
}: ApiRequestContext & { authHeaders: () => Record<string, string> }) {
  const readBoundedAttachmentText = async (
    url: string,
    signal?: AbortSignal,
    emptyRangeIsEmpty = false,
  ): Promise<{ text: string; truncated: boolean }> => {
    let response: Response;
    try {
      response = await authFetch(url, {
        headers: { Range: `bytes=0-${MAX_ATTACHMENT_TEXT_BYTES - 1}` },
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      throw new AttachmentReadError('retryable');
    }
    if (emptyRangeIsEmpty && response.status === 416 && response.headers.get('content-range') === 'bytes */0') return { text: '', truncated: false };
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw attachmentReadError(response.status);
    }
    try {
      return await readBoundedText(response, MAX_ATTACHMENT_TEXT_BYTES);
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      if (error instanceof AttachmentReadError) throw error;
      throw new AttachmentReadError('preview-failed');
    }
  };

  const readCachedAttachmentText = async (
    url: string,
    signal?: AbortSignal,
    emptyRangeIsEmpty = false,
  ): Promise<{ text: string; truncated: boolean }> => {
    const cacheKey = attachmentDiskCacheKey(url);
    const cached = await readAttachmentCacheText(cacheKey, 'text');
    if (cached !== null) {
      try {
        const parsed = JSON.parse(cached) as { text?: unknown; truncated?: unknown };
        if (typeof parsed.text === 'string' && typeof parsed.truncated === 'boolean') {
          return { text: parsed.text, truncated: parsed.truncated };
        }
      } catch {
        // Ignore an unreadable cache entry and refetch.
      }
    }
    const result = await readBoundedAttachmentText(url, signal, emptyRangeIsEmpty);
    writeAttachmentCacheText(cacheKey, 'text', JSON.stringify(result));
    return result;
  };

  const readCachedAttachmentMedia = async (url: string, signal?: AbortSignal, options?: { mimeType?: string | null; name?: string }): Promise<AttachmentMediaContent> => {
    const mimeType = attachmentMediaMimeType({ mimeType: options?.mimeType ?? null, name: options?.name ?? '' });
    const extension = options?.name?.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? 'bin';
    let uri: string;
    try {
      uri = await attachmentCacheDownload({
        uri: url,
        headers: authHeaders(),
        cacheKey: attachmentDiskCacheKey(url),
        extension,
        signal,
      });
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      const status = attachmentDownloadStatus(error);
      throw status === undefined ? new AttachmentReadError('retryable') : attachmentReadError(status);
    }
    return { uri, mimeType };
  };

  return {
    readSessionWorkspaceText: (sessionId: string, path: string, signal?: AbortSignal) =>
      readBoundedAttachmentText(`${base}/api/sessions/${encodeURIComponent(sessionId)}/workspace/file?path=${encodeURIComponent(path)}`, signal, true),
    readSessionWorkspaceMedia: (sessionId: string, path: string, signal?: AbortSignal, options?: { mimeType?: string | null; name?: string }) =>
      readCachedAttachmentMedia(`${base}/api/sessions/${encodeURIComponent(sessionId)}/workspace/file?path=${encodeURIComponent(path)}`, signal, options),
    getAttachmentMetadata: async (
      id: string,
      context: AttachmentReadContext,
      signal?: AbortSignal,
    ): Promise<AttachmentMetadataResponse> => {
      const query = contextQuery(context);
      const url = `${base}/api/attachments/${encodeURIComponent(id)}${query ? `?${query}` : ''}`;
      const response = await authFetch(url, signal === undefined ? {} : { signal });
      return readJson<AttachmentMetadataResponse>(response, 'getAttachmentMetadata');
    },
    readAttachmentText: (
      id: string,
      context: AttachmentReadContext,
      signal?: AbortSignal,
    ): Promise<{ text: string; truncated: boolean }> =>
      readCachedAttachmentText(`${base}${attachmentContentUrl(id, context)}`, signal),
    readAttachmentMedia: async (
      id: string,
      context: AttachmentReadContext,
      signal?: AbortSignal,
      options?: { mimeType?: string | null; name?: string },
    ): Promise<AttachmentMediaContent> => {
      let response: Response;
      try {
        const path = attachmentContentUrl(id, context).replace(/\/content(?=\?|$)/, '/playback');
        response = await authFetch(`${base}${path}`, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
        throw new AttachmentReadError('retryable');
      }
      if (!response.ok) throw attachmentReadError(response.status);
      try {
        const body = await response.json() as { url: string };
        if (new URL(body.url).protocol !== 'https:') throw new AttachmentReadError('preview-failed');
        return { uri: body.url, mimeType: attachmentMediaMimeType({ mimeType: options?.mimeType ?? null, name: options?.name ?? '' }) };
      } catch {
        throw new AttachmentReadError('preview-failed');
      }
    },
    // Legacy files are not addressable by ID; read the original /api/attachments/files URL instead.
    readLegacyAttachmentText: async (
      href: string,
      signal?: AbortSignal,
    ): Promise<{ text: string; truncated: boolean }> => {
      if (parseExactAttachmentLink(href, base)?.kind !== 'legacy') {
        throw new AttachmentReadError('preview-failed');
      }
      return readCachedAttachmentText(new URL(href, base).href, signal);
    },
    readLegacyAttachmentMedia: async (
      href: string,
      signal?: AbortSignal,
      options?: { mimeType?: string | null; name?: string },
    ): Promise<AttachmentMediaContent> => {
      if (parseExactAttachmentLink(href, base)?.kind !== 'legacy') {
        throw new AttachmentReadError('preview-failed');
      }
      return readCachedAttachmentMedia(new URL(href, base).href, signal, options);
    },
    // 첨부 파일 업로드 (multipart). multipart Content-Type은 boundary 때문에 fetch가 자동 부착한다.
    uploadAttachment: async (
      sessionId: string,
      nodeId: string,
      file: NativeUploadFile,
      options: { folderId?: string; signal?: AbortSignal } = {},
    ): Promise<{
      path?: string;
      filename?: string;
      [k: string]: any;
    }> => {
      const localFile = new File(file.uri);
      if (!localFile.exists) throw new Error(`[uploadAttachment] ${translate('app-chat:upload.fileMissing')}`);
      const size = localFile.size;
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new Error(`[uploadAttachment] ${translate('app-chat:upload.sizeUnknown')}`);
      }
      if (size >= NATIVE_MULTIPART_THRESHOLD_BYTES) {
        return uploadNativeMultipart({
          base,
          authFetch,
          readJson,
          sessionId,
          nodeId,
          file,
          folderId: options.folderId,
          signal: options.signal,
        });
      }

      const form = new FormData();
      form.append('session_id', sessionId);
      if (options.folderId !== undefined) form.append('folder_id', options.folderId);
      appendNativeUploadFile(form, 'file', file);
      return authFetch(
        `${base}/api/attachments/sessions?nodeId=${encodeURIComponent(nodeId)}`,
        {
          method: 'POST',
          body: form,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
      ).then((r) => readJson(r, 'uploadAttachment'));
    },
  };
}

function contextQuery(context: AttachmentReadContext): string {
  if (context.type === 'owner') return '';
  return new URLSearchParams({ context_type: context.type, context_id: context.id }).toString();
}

function attachmentReadError(status: number): AttachmentReadError {
  if (status === 401) return new AttachmentReadError('unauthorized', status);
  if (status === 403) return new AttachmentReadError('denied', status);
  if (status === 404) return new AttachmentReadError('not-found', status);
  if (status === 409) return new AttachmentReadError('conflict', status);
  if (status >= 500) return new AttachmentReadError('retryable', status);
  return new AttachmentReadError('preview-failed', status);
}

async function readBoundedText(response: Response, maximumBytes: number): Promise<{ text: string; truncated: boolean }> {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const contentLength = numericHeader(response.headers.get('content-length'));
    if (contentLength !== null && contentLength > maximumBytes) {
      throw new AttachmentReadError('preview-failed', response.status);
    }
    // RN's whatwg-fetch Response exposes no body stream, but text() still returns
    // the real payload; an empty GET yields ''. Always read the text.
    const text = await response.text();
    const bytes = new TextEncoder().encode(text);
    const truncated = bytes.byteLength > maximumBytes || rangeExceedsLimit(response, maximumBytes);
    const limited = bytes.subarray(0, maximumBytes);
    const decoder = new TextDecoder('utf-8');
    return {
      text: decoder.decode(limited, truncated ? { stream: true } : undefined),
      truncated,
    };
  }

  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let text = '';
  let bytesRead = 0;
  let truncated = rangeExceedsLimit(response, maximumBytes);
  try {
    while (bytesRead < maximumBytes) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const remaining = maximumBytes - bytesRead;
      if (chunk.value.byteLength > remaining) {
        text += decoder.decode(chunk.value.subarray(0, remaining), { stream: true });
        bytesRead += remaining;
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      text += decoder.decode(chunk.value, { stream: true });
      bytesRead += chunk.value.byteLength;
    }

    if (!truncated && bytesRead === maximumBytes) {
      const next = await reader.read();
      if (!next.done && next.value.byteLength > 0) {
        truncated = true;
        await reader.cancel().catch(() => undefined);
      }
    }
    const contentLength = numericHeader(response.headers.get('content-length'));
    if (contentLength !== null && contentLength > bytesRead) truncated = true;
    if (!truncated) text += decoder.decode();
    return { text, truncated };
  } finally {
    reader.releaseLock();
  }
}

function rangeExceedsLimit(response: Response, maximumBytes: number): boolean {
  if (response.status !== 206) return false;
  const value = response.headers.get('content-range');
  const match = value?.match(/^bytes\s+\d+-(\d+)\/(\d+|\*)$/i);
  if (!match) return true;
  const end = Number(match[1]);
  const total = match[2] === '*' ? null : Number(match[2]);
  return (Number.isFinite(total) && total !== null && total > end + 1)
    || end + 1 > maximumBytes;
}

function numericHeader(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
