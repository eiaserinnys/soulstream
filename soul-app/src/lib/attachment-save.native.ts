import * as FileSystem from 'expo-file-system/legacy';
import { Platform, Share } from 'react-native';
import { clearAuthForScope, isAuthScopeCurrent } from './auth-scope';
import { translate } from '../i18n/appI18n';
import {
  attachmentSaveFilename,
  attachmentSaveHeaders,
  AttachmentSaveError,
  resolveAttachmentOriginalUrl,
  type AttachmentSaveInput,
  type AttachmentSaveResult,
} from './attachment-save-core';

export async function saveAttachmentOriginal({ view, scope, signal, anchor }: AttachmentSaveInput): Promise<AttachmentSaveResult> {
  if (Platform.OS !== 'ios') {
    throw new AttachmentSaveError('UNSUPPORTED_PLATFORM', translate('app-chat:save.unsupportedDevice'));
  }
  if (signal?.aborted || !isAuthScopeCurrent(scope)) return 'cancelled';

  const url = resolveAttachmentOriginalUrl(view, scope);
  if (!FileSystem.cacheDirectory) {
    throw new AttachmentSaveError('DOWNLOAD_FAILED', translate('app-chat:save.tempFailed'));
  }

  const directory = `${FileSystem.cacheDirectory}attachment-save/${createOperationId()}/`;
  const destination = `${directory}${attachmentSaveFilename(view.name)}`;
  let temporaryUri: string | null = null;

  try {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    temporaryUri = destination;
    const result = await FileSystem.downloadAsync(url, destination, {
      headers: attachmentSaveHeaders(scope),
    });
    if (signal?.aborted || !isAuthScopeCurrent(scope)) return 'cancelled';

    if (result.status < 200 || result.status >= 300) {
      if (result.status === 401) clearAuthForScope(scope);
      throw new AttachmentSaveError('DOWNLOAD_FAILED', translate('app-chat:save.downloadFailedStatus', { status: result.status }));
    }

    const info = await FileSystem.getInfoAsync(temporaryUri);
    if (!info.exists || info.isDirectory || (view.byteSize !== null && info.size !== view.byteSize)) {
      throw new AttachmentSaveError('DOWNLOAD_FAILED', translate('app-chat:save.verifyFailed'));
    }
    if (signal?.aborted || !isAuthScopeCurrent(scope)) return 'cancelled';

    try {
      const shareOptions = anchor === undefined ? undefined : { anchor };
      const result = await Share.share({ url: temporaryUri }, shareOptions);
      return result.action === Share.sharedAction ? 'shared' : 'cancelled';
    } catch (error) {
      throw new AttachmentSaveError('SHARE_FAILED', translate('app-chat:save.shareFailed'));
    }
  } finally {
    if (temporaryUri) await FileSystem.deleteAsync(temporaryUri, { idempotent: true });
  }
}

function createOperationId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
