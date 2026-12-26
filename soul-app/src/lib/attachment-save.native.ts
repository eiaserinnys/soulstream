import { Directory, File, Paths } from 'expo-file-system';
import { Platform, Share } from 'react-native';
import { clearAuthForScope, isAuthScopeCurrent, type AuthScopeSnapshot } from './auth-scope';
import { translate } from '../i18n/appI18n';
import {
  attachmentSaveFilename,
  attachmentSaveHeaders,
  AttachmentSaveError,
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

  const url = resolveAttachmentOriginalUrl(view, scope);
  const extension = view.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? 'bin';
  let temporaryDirectory: Directory | null = null;
  let temporaryFile: File | null = null;

  try {
    let cachedUri: string;
    try {
      cachedUri = await attachmentCacheDownload({
        uri: url,
        headers: attachmentSaveHeaders(scope),
        cacheKey: attachmentDiskCacheKey(url),
        extension,
        signal,
      });
    } catch (error) {
      if (signal?.aborted || !isAuthScopeCurrent(scope)
        || (error instanceof Error && error.name === 'AbortError')) {
        return 'cancelled';
      }
      throw downloadFailure(error, scope);
    }
    if (signal?.aborted || !isAuthScopeCurrent(scope)) return 'cancelled';

    const cachedFile = new File(cachedUri);
    if (!cachedFile.exists || (view.byteSize !== null && cachedFile.size !== view.byteSize)) {
      throw new AttachmentSaveError('DOWNLOAD_FAILED', translate('app-chat:save.verifyFailed'));
    }

    temporaryDirectory = new Directory(Paths.cache, 'attachment-save', createOperationId());
    if (!temporaryDirectory.exists) temporaryDirectory.create({ idempotent: true, intermediates: true });
    temporaryFile = new File(temporaryDirectory, attachmentSaveFilename(view.name));
    cachedFile.copy(temporaryFile, { overwrite: true });
    if (signal?.aborted || !isAuthScopeCurrent(scope)) return 'cancelled';

    try {
      const shareOptions = anchor === undefined ? undefined : { anchor };
      const result = await Share.share({ url: temporaryFile.uri }, shareOptions);
      return result.action === Share.sharedAction ? 'shared' : 'cancelled';
    } catch {
      throw new AttachmentSaveError('SHARE_FAILED', translate('app-chat:save.shareFailed'));
    }
  } finally {
    try {
      if (temporaryFile?.exists) temporaryFile.delete();
    } catch {
      // Ignore a missing temporary file.
    }
    try {
      if (temporaryDirectory?.exists) temporaryDirectory.delete();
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
