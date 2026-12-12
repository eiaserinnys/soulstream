import { workspaceFileUrl } from '../../../packages/soul-ui/src/lib/internal-link';
import type { ApiClient } from '../api/client';
import { isLegacyAttachmentImage, type AttachmentView } from './attachment-view';

export type SessionWorkspaceReadApi = Pick<ApiClient, 'readSessionWorkspaceText' | 'readSessionWorkspaceMedia'>;

export function sessionWorkspaceAttachment(
  api: SessionWorkspaceReadApi,
  sessionId: string,
  path: string,
  { byteSize = null, revision }: { byteSize?: number | null; revision?: string } = {},
): AttachmentView {
  const url = workspaceFileUrl(sessionId, path);
  const name = path.split(/[\\/]/).pop() || path;
  const image = isLegacyAttachmentImage(name);
  return {
    key: path,
    name,
    byteSize,
    mimeType: image ? null : 'text/plain',
    previewKind: image ? 'image' : 'text',
    revision,
    pdfCache: 'none',
    readContext: { type: 'session', id: sessionId },
    source: { kind: 'ready', attachmentId: path, previewUrl: image ? url : null, originalUrl: `${url}&download=true` },
    loadText: signal => api.readSessionWorkspaceText(sessionId, path, signal),
    loadMedia: signal => api.readSessionWorkspaceMedia(sessionId, path, signal, { name }),
  };
}
