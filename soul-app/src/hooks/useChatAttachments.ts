import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert as RNAlert } from 'react-native';
import { File } from 'expo-file-system';
import { ActionSheetIOS, DocumentPicker, ImagePicker } from './attachmentPickers';
import type { ApiClient } from '../api/client';
import type { NativeUploadFile } from '../api/nativeUpload';
import { NATIVE_MULTIPART_THRESHOLD_BYTES } from '../api/nativeMultipartUpload';
import { ApiHttpError } from '../api/clientCore';
import { translate } from '../i18n/appI18n';

export interface ChatAttachment {
  path: string;
  name: string;
  nodeId?: string;
  mimeType?: string;
  originalFile?: NativeUploadFile;
}

export type AttachmentUploadInput = NativeUploadFile;

interface UseChatAttachmentsArgs {
  /** API client. null이면 업로드 시도 시 no-op. */
  api: ApiClient | null;
  /** 현재 세션 ID. undefined면 업로드 시도 시 no-op. */
  sessionId: string | undefined;
  /** 세션이 속한 노드 ID (session?.nodeId). undefined면 사용자 알림 후 종료. */
  nodeId: string | undefined;
  /** Draft card folder that owns native multipart uploads. */
  folderId?: string;
  /** current-open session이 offline인 동안 picker와 direct upload를 모두 막는다. */
  disabled?: boolean;
  /** Optional display URL for consumers outside chat; upload transport stays the same. */
  mapUploadedPath?: (path: string, nodeId: string) => string;
  /** Draft cards keep their files when the execution node changes. */
  reuploadOnNodeChange?: boolean;
}

export interface UseChatAttachmentsResult {
  attachments: ChatAttachment[];
  uploading: boolean;
  attachmentsReady: boolean;
  /** Original error detail for callers to display. */
  error: string | null;
  pickAttachment: () => void;
  uploadAttachment: (file: AttachmentUploadInput) => Promise<void>;
  removeAttachment: (idx: number) => void;
  restoreAttachments: (attachments: ChatAttachment[]) => void;
  /**
   * 첨부 목록을 비운다. 안정 참조이므로 호출자가 effect deps에 안전하게 포함할 수 있다.
   */
  clearAttachments: () => void;
}

const UPLOAD_HTTP_CODES = ['part_upload_failed', 'invalid_upload', 'invalid_upload_contract', 'upload_contract_conflict',
  'upload_conflict', 'already_committed', 'checksum_mismatch', 'object_mismatch', 'storage_failed', 'cache_failed', 'cache_timeout',
  'alias_conflict', 'ATTACHMENT_ROUTE_ERROR', 'INVALID_ATTACHMENT_REQUEST', 'MALFORMED_UPLOAD_RESPONSE'];
const UPLOAD_ERROR_KEYS = new Map<string, string>([
  ['unauthenticated', 'ui:chat.uploadError.signIn'],
  ['invalid_upload_ticket', 'ui:chat.uploadError.restart'],
  ['upload_restart_required', 'ui:chat.uploadError.restart'],
  ['storage_unavailable', 'ui:chat.uploadError.storage'],
  ['cache_unavailable', 'ui:chat.uploadError.nodeOffline'],
  ['NODE_NOT_FOUND', 'ui:chat.uploadError.nodeOffline'],
  ['cache_unsupported', 'ui:chat.uploadError.cacheUnsupported'],
  ['folder_not_found', 'ui:chat.uploadError.folderMissing'],
  ['LEGACY_UPLOAD_TOO_LARGE', 'ui:chat.uploadError.legacySize'],
  ...UPLOAD_HTTP_CODES.map((code): [string, string] => [code, 'ui:chat.uploadError.http']),
]);

function readServerFailure(body: string) {
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
  try {
    const payload = JSON.parse(body);
    const detail = payload?.detail;
    const envelope = detail?.error ?? payload?.error ?? payload;
    return {
      code: text(envelope?.code),
      reason: text(envelope?.reason),
      message: text(envelope?.message) ?? text(detail) ?? text(detail?.message) ?? text(payload?.error) ?? text(payload?.message),
      limit: typeof envelope?.params?.limit === 'number' ? envelope.params.limit as number : undefined,
      unit: envelope?.params?.unit === 'GiB' ? 'GiB' : 'MB',
    };
  } catch {
    return { code: undefined, reason: undefined, message: undefined, limit: undefined, unit: 'MB' };
  }
}

export function uploadErrorText(cause: unknown): string {
  if (cause instanceof ApiHttpError) {
    const { code, reason, message, limit, unit } = readServerFailure(cause.body);
    if (code === 'file_too_large' && limit !== undefined) return translate('ui:chat.uploadError.size', { limit, unit });
    if (code === 'invalid_upload' && reason === 'size_out_of_range' && limit !== undefined) {
      return translate('ui:chat.uploadError.sizeRange', { limit });
    }
    if (code === 'cache_unsupported' && reason === 'large_upload_unsupported') return translate('ui:chat.uploadError.workerUpdate');
    const key = code === undefined ? undefined : UPLOAD_ERROR_KEYS.get(code);
    if (key) return translate(key, { status: cause.status });
    return message ?? translate('ui:chat.uploadError.http', { status: cause.status });
  }
  const raw = (cause as { message?: string } | null)?.message ?? String(cause);
  return raw.trim() ? raw : translate('ui:chat.unknownError');
}

/**
 * 채팅 첨부 파일 picker + 업로드 + 목록 상태 훅.
 *
 * 책임: ActionSheet → ImagePicker/DocumentPicker → api.uploadAttachment → 목록 갱신.
 * 본 훅은 첨부 관련 사이드이펙트의 정본이며, 상위 컴포넌트는 결과 목록과 트리거 함수만 사용한다.
 */
export function useChatAttachments(
  args: UseChatAttachmentsArgs,
): UseChatAttachmentsResult {
  const { api, sessionId, nodeId, folderId, disabled = false, mapUploadedPath, reuploadOnNodeChange = false } = args;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const pickerPending = useRef(false);
  const activeUploads = useRef(new Set<AbortController>());
  const cancelActiveUploads = useCallback(() => {
    for (const controller of activeUploads.current) controller.abort();
    activeUploads.current.clear();
  }, []);
  useEffect(() => () => { generation.current++; cancelActiveUploads(); }, [cancelActiveUploads]);
  const currentNode = useRef(nodeId);
  if (currentNode.current !== nodeId) {
    currentNode.current = nodeId;
    generation.current++;
    pickerPending.current = false;
    cancelActiveUploads();
  }
  const previousNode = useRef(nodeId);
  useEffect(() => {
    if (previousNode.current === nodeId) return;
    previousNode.current = nodeId;
    setUploading(false);
  }, [nodeId]);

  useEffect(() => {
    if (!reuploadOnNodeChange || !api || !sessionId || !nodeId) return;
    const files = attachments.filter((item) => item.nodeId !== nodeId && item.originalFile);
    if (!files.length) return;
    const revision = generation.current;
    let active = true;
    const controllers = new Set<AbortController>();
    setUploading(true); setError(null);
    void (async () => {
      try {
        // All responses belong to one node revision. Removal is checked again at commit.
        const uploaded: Array<{ item: ChatAttachment; path: string }> = [];
        for (const item of files) {
          const controller = new AbortController();
          controllers.add(controller);
          activeUploads.current.add(controller);
          let response: Awaited<ReturnType<ApiClient['uploadAttachment']>>;
          try {
            response = await api.uploadAttachment(sessionId, nodeId, item.originalFile!, {
              folderId,
              signal: controller.signal,
            });
          } finally {
            controllers.delete(controller);
            activeUploads.current.delete(controller);
          }
          if (!active || revision !== generation.current) return;
          if (!response.path) throw new Error(translate('app-chat:upload.missingPath'));
          uploaded.push({ item, path: response.path });
        }
        setAttachments((current) => current.map((item) => {
          const upload = uploaded.find((entry) => entry.item === item);
          return upload ? { ...item, path: upload.path, nodeId } : item;
        }));
      } catch (cause) {
        if (!active || revision !== generation.current) return;
        const detail = uploadErrorText(cause);
        setError(detail);
        RNAlert.alert(translate('app-chat:upload.failedTitle'), detail);
      } finally { if (active && revision === generation.current) setUploading(false); }
    })();
    return () => {
      active = false;
      for (const controller of controllers) {
        controller.abort();
        activeUploads.current.delete(controller);
      }
      controllers.clear();
    };
    // Only a node transition starts reupload. Failure/removal does not auto retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, sessionId, nodeId, folderId, reuploadOnNodeChange]);

  const uploadAttachment = useCallback(
    async (file: AttachmentUploadInput) => {
      if (!api || !sessionId || disabledRef.current) return;
      const targetNodeId = nodeId;
      if (!targetNodeId) {
        RNAlert.alert(
          translate('app-chat:upload.failedTitle'),
          translate('app-chat:upload.nodeUnknown'),
        );
        return;
      }
      if (reuploadOnNodeChange && !folderId && new File(file.uri).size >= NATIVE_MULTIPART_THRESHOLD_BYTES) {
        const message = translate('app-chat:upload.folderRequired');
        setError(message);
        RNAlert.alert(translate('app-chat:upload.failedTitle'), message);
        return;
      }
      setUploading(true);
      setError(null);
      const revision = generation.current;
      const controller = new AbortController();
      activeUploads.current.add(controller);
      const draftFile: ChatAttachment = { path: '', name: file.name, nodeId: '',
        mimeType: file.type || 'application/octet-stream', originalFile: file };
      if (reuploadOnNodeChange) setAttachments((prev) => [...prev, draftFile]);
      try {
        const res = await api.uploadAttachment(sessionId, targetNodeId, file, {
          folderId,
          signal: controller.signal,
        });
        const path = (res as any)?.path;
        if (typeof path !== 'string' || !path) {
          throw new Error(translate('app-chat:upload.missingPath'));
        }
        if (revision !== generation.current) return;
        const uploaded = { ...draftFile, path: mapUploadedPath ? mapUploadedPath(path, targetNodeId) : path, nodeId: targetNodeId };
        setAttachments((prev) => reuploadOnNodeChange
          ? prev.map((item) => item === draftFile ? uploaded : item)
          : [...prev, uploaded]);
      } catch (e: any) {
        if (revision !== generation.current) return;
        const detail = uploadErrorText(e);
        setError(detail);
        RNAlert.alert(translate('app-chat:upload.failedTitle'), detail);
      } finally {
        activeUploads.current.delete(controller);
        if (revision === generation.current) setUploading(false);
      }
    },
    [api, sessionId, nodeId, folderId, mapUploadedPath, reuploadOnNodeChange],
  );

  const pickAttachment = useCallback(() => {
    if (disabledRef.current || pickerPending.current) return;
    pickerPending.current = true;
    const pickerRevision = generation.current;
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [translate('app-chat:picker.media'), translate('app-chat:picker.file'), translate('cards:cancel')],
        cancelButtonIndex: 2,
        title: translate('cards:attachment'),
      },
      async (idx) => {
        if (pickerRevision !== generation.current) return;
        if (disabledRef.current || (idx !== 0 && idx !== 1)) { pickerPending.current = false; return; }
        setUploading(true);
        try {
          if (idx === 0) {
            const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
            if (disabledRef.current || pickerRevision !== generation.current) return;
            if (!perm.granted) {
              RNAlert.alert(
                translate('app-settings:settingsContent.permissionRequired'),
                translate('app-settings:settingsContent.allowAccessToYourPhotoLibrary'),
              );
              return;
            }
            const res = await ImagePicker.launchImageLibraryAsync({
              mediaTypes: ['images', 'videos'],
              quality: 0.9,
              shouldDownloadFromNetwork: true,
            });
            if (disabledRef.current || pickerRevision !== generation.current) return;
            if (res.canceled || res.assets.length === 0) return;
            const a = res.assets[0];
            await uploadAttachment({
              uri: a.uri,
              name: a.fileName ?? `image-${Date.now()}.jpg`,
              type: a.mimeType ?? 'image/jpeg',
            });
          } else {
            const res = await DocumentPicker.getDocumentAsync({
              copyToCacheDirectory: true,
            });
            if (disabledRef.current || pickerRevision !== generation.current) return;
            if (res.canceled || res.assets.length === 0) return;
            const a = res.assets[0];
            await uploadAttachment({
              uri: a.uri,
              name: a.name,
              type: a.mimeType ?? 'application/octet-stream',
            });
          }
        } catch (e: any) {
          RNAlert.alert(translate('app-chat:upload.failedTitle'), uploadErrorText(e));
        } finally {
          if (pickerRevision === generation.current) { pickerPending.current = false; setUploading(false); }
        }
      },
    );
  }, [uploadAttachment]);

  const removeAttachment = useCallback((idx: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
    setError(null);
  }, []);

  const clearAttachments = useCallback(() => {
    generation.current++; pickerPending.current = false; cancelActiveUploads(); setAttachments([]); setUploading(false); setError(null);
  }, [cancelActiveUploads]);
  const restoreAttachments = useCallback((restored: ChatAttachment[]) => {
    setAttachments((current) => [...restored, ...current]);
  }, []);

  return {
    attachments,
    uploading,
    attachmentsReady: !uploading && (!reuploadOnNodeChange || attachments.every((file) => !!file.path && file.nodeId === nodeId)),
    error,
    pickAttachment,
    uploadAttachment,
    removeAttachment,
    clearAttachments,
    restoreAttachments,
  };
}
