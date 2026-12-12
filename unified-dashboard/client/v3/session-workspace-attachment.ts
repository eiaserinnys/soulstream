import { attachmentMediaFormat, type ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { workspaceFileUrl } from "@seosoyoung/soul-ui/lib/internal-link";

export function isWorkspaceImage(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|avif)$/i.test(path);
}

const BINARY_WORKSPACE_EXTENSION = /\.(pdf|zip|7z|rar|tar|gz|bz2|xz|bin|exe)$/i;

export function workspaceFileAttachment(sessionId: string, path: string, size: number | null): ChatAttachmentItem {
  const url = workspaceFileUrl(sessionId, path);
  const name = path.split(/[\\/]/).at(-1) ?? path;
  const image = isWorkspaceImage(name);
  const info = attachmentMediaFormat({ name, mimeType: null }) !== null || BINARY_WORKSPACE_EXTENSION.test(name);
  return {
    key: path,
    name,
    mimeType: null,
    byteSize: image ? size : null,
    previewKind: image ? "image" : info ? "info" : "text",
    availability: "ready",
    previewUrl: url,
    originalUrl: `${url}&download=true`,
    legacySources: [],
    source: { kind: "unavailable", path, context: { type: "session", id: sessionId } },
  };
}
