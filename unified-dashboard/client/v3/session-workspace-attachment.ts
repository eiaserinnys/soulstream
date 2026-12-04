import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { workspaceFileUrl } from "@seosoyoung/soul-ui/lib/internal-link";

export function isWorkspaceImage(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|avif)$/i.test(path);
}

/** 세션 작업 폴더의 파일 하나를 첨부 뷰어 항목으로 만든다. */
export function workspaceFileAttachment(sessionId: string, path: string, size: number | null): ChatAttachmentItem {
  const url = workspaceFileUrl(sessionId, path);
  const name = path.split(/[\\/]/).at(-1) ?? path;
  const image = isWorkspaceImage(name);
  return { key: path, name, mimeType: null, byteSize: image ? size : null, previewKind: image ? "image" : "text", availability: "ready", previewUrl: url, originalUrl: `${url}&download=true`, legacySources: [], source: { kind: "unavailable", path, context: { type: "session", id: sessionId } } };
}
