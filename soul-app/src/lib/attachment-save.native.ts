import { Directory, File, Paths } from 'expo-file-system';
import { Platform, Share } from 'react-native';
import { clearAuthForScope, isAuthScopeCurrent, type AuthScopeSnapshot } from './auth-scope';
import { translate } from '../i18n/appI18n';
import {
  attachmentSaveFilename,
  attachmentSaveHeaders,
  AttachmentSaveError,
  resolveAttachmentDownloadEndpointUrl,
  resolveAttachmentOriginalUrl,
  type AttachmentSaveInput,
  type AttachmentSaveResult,
} from './attachment-save-core';
import {
  attachmentCacheDownload,
  attachmentDiskCacheKey,
  attachmentDownloadStatus,
} from './attachment-disk-cache';

export async function saveAttachmentOriginal({ view, scope, signal, anchor }: AttachmentSaveInput): Promise<AttachmentSaveResult> {
  if (Platform.OS !== 'ios') {
    throw new AttachmentSaveError('UNSUPPORTED_PLATFORM', translate('app-chat:save.unsupportedDevice'));
  }
  if (signal?.aborted || !isAuthScopeCurrent(scope)) return 'cancelled';

  const endpoint = resolveAttachmentDownloadEndpointUrl(view, scope);
  const temporaryDirectory = new Directory(Paths.cache, 'attachment-save', createOperationId());
  const temporaryFile = new File(temporaryDirectory, attachmentSaveFilename(view.name));
  const cancelled = () => signal?.aborted || !isAuthScopeCurrent(scope);

  try {
    try {
      const signedUrl = endpoint ? await requestDownloadUrl(endpoint, scope, signal) : null;
      if (cancelled()) return 'cancelled';
      if (signedUrl) {
        temporaryDirectory.create({ idempotent: true, intermediates: true });
        await File.downloadFileAsync(signedUrl, temporaryFile, {
          idempotent: true,
          ...(signal ? { signal } : {}),
        });
      } else {
        const uri = resolveAttachmentOriginalUrl(view, scope);
        const cachedUri = await attachmentCacheDownload({
          uri,
          headers: attachmentSaveHeaders(scope),
          cacheKey: attachmentDiskCacheKey(uri),
          extension: view.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? 'bin',
          signal,
        });
        if (cancelled()) return 'cancelled';
        temporaryDirectory.create({ idempotent: true, intermediates: true });
        new File(cachedUri).copy(temporaryFile, { overwrite: true });
      }
    } catch (error) {
      if (cancelled() || (error instanceof Error && error.name === 'AbortError')) return 'cancelled';
      throw downloadFailure(error, scope);
    }
    if (cancelled()) return 'cancelled';
    if (!temporaryFile.exists || (view.byteSize !== null && temporaryFile.size !== view.byteSize)) {
      throw new AttachmentSaveError('DOWNLOAD_FAILED', translate('app-chat:save.verifyFailed'));
    }

    try {
      const shareOptions = anchor === undefined ? undefined : { anchor };
      const result = await Share.share({ url: temporaryFile.uri }, shareOptions);
      return result.action === Share.sharedAction ? 'shared' : 'cancelled';
    } catch {
      throw new AttachmentSaveError('SHARE_FAILED', translate('app-chat:save.shareFailed'));
    }
  } finally {
    try {
      if (temporaryFile.exists) temporaryFile.delete();
    } catch {
      // Ignore a missing temporary file.
    }
    try {
      if (temporaryDirectory.exists) temporaryDirectory.delete();
    } catch {
      // Ignore a missing temporary directory.
    }
  }
}

function downloadFailure(error: unknown, scope: AuthScopeSnapshot): AttachmentSaveError {
  const status = attachmentDownloadStatus(error);
  if (status === 401) clearAuthForScope(scope);
  if (status !== undefined) {
    return new AttachmentSaveError('DOWNLOAD_FAILED', translate('app-chat:save.downloadFailedStatus', { status }));
  }
  return new AttachmentSaveError('DOWNLOAD_FAILED', translate('app-chat:save.downloadFailed'));
}

function createOperationId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

async function requestDownloadUrl(endpoint: string, scope: AuthScopeSnapshot, signal?: AbortSignal): Promise<string | null> {
  const response = await fetch(endpoint, {
    headers: { Accept: 'application/json', ...attachmentSaveHeaders(scope) },
    ...(signal ? { signal } : {}),
  });
  if (response.status === 404 || response.status === 501) return null;
  if (response.status !== 200) throw response;
  const body = await response.json();
  if (typeof body?.url !== 'string' || new URL(body.url).protocol !== 'https:') {
    throw new Error('Invalid download URL');
  }
  return body.url;
}
