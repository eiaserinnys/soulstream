// The React Native app typechecks this file through a relative import and its
// resolver does not read package subpath exports, so reach the canonical module
// by path as the app itself does for wire-schema sources.
import {
  isImagePreviewMimeType,
  mimeTypeForFileName,
  SAFE_TEXT_PREVIEW_MIME_TYPES,
} from "../../../wire-schema/src/attachments";

export type AttachmentLinkContext =
  | { type: "owner" }
  | { type: "session" | "card" | "page" | "board_item"; id: string };

export type InternalLinkTarget =
  | { kind: "session"; sessionId: string; eventId?: string }
  | { kind: "card"; cardId: string }
  | { kind: "document"; documentId: string }
  | { kind: "folder"; folderId: string }
  | { kind: "page"; pageId: string }
  | { kind: "attachment_asset"; attachmentId: string; context: AttachmentLinkContext | null }
  | { kind: "attachment"; nodeId: string; path: string; isImage: boolean }
  | { kind: "workspace_file"; sessionId: string; path: string };

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_.-]*$/;
const EVENT_ID_PATTERN = /^\d+$/;

function isIdentifier(value: string): boolean {
  return value.length >= 1 && value.length <= 200 && IDENTIFIER_PATTERN.test(value);
}

function normalizeOrigin(origin: string): string {
  return origin.trim().toLowerCase().replace(/\/+$/, "");
}

function findAuthorityEnd(href: string, start: number): number {
  let end = start;

  while (end < href.length && href[end] !== "/" && href[end] !== "?" && href[end] !== "#") {
    end += 1;
  }

  return end;
}

function getInternalRemainder(href: string, internalOrigins: readonly string[]): string | null {
  if (href.startsWith("/") && !href.startsWith("//")) {
    return href;
  }

  const scheme = /^(https?):\/\//i.exec(href);
  if (!scheme) {
    return null;
  }

  const authorityStart = scheme[0].length;
  const authorityEnd = findAuthorityEnd(href, authorityStart);
  const authority = href.slice(authorityStart, authorityEnd);
  if (!authority || authority.includes("@")) {
    return null;
  }

  const origin = href.slice(0, authorityEnd).toLowerCase();
  const matchesOrigin = internalOrigins.some((candidate) => normalizeOrigin(candidate) === origin);
  return matchesOrigin ? href.slice(authorityEnd) : null;
}

function parseQuery(query: string): Map<string, string> | null {
  const values = new Map<string, string>();

  for (const part of query.split("&")) {
    const equalsIndex = part.indexOf("=");
    const encodedKey = equalsIndex === -1 ? part : part.slice(0, equalsIndex);
    const encodedValue = equalsIndex === -1 ? "" : part.slice(equalsIndex + 1);

    try {
      const key = decodeURIComponent(encodedKey.replace(/\+/g, " "));
      const value = decodeURIComponent(encodedValue.replace(/\+/g, " "));
      if (!values.has(key)) {
        values.set(key, value);
      }
    } catch {
      return null;
    }
  }

  return values;
}

function isImagePath(path: string): boolean {
  const mimeType = mimeTypeForFileName(path);
  return mimeType !== null && isImagePreviewMimeType(mimeType);
}

export const WORKSPACE_FILE_ROUTE = /^\/api\/sessions\/([^/]+)\/workspace\/file$/;
const FILE_URL = /^file:\/\/(?:localhost(?=\/))?(\/.*)$/i;
const DRIVE_PATH = /^[a-z]:(?:[\\/]|%5c)/i;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function decodeFilePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** 브라우저가 열 수 없는 로컬 파일 주소(file:, 드라이브 경로)인가. */
export function isLocalFileHref(href: string): boolean {
  return /^file:/i.test(href) || DRIVE_PATH.test(href);
}

function isRootedFilePath(path: string): boolean {
  if (path.startsWith("//") || path.startsWith("/api/") || path.startsWith("/assets/")) return false;
  if (classifyInternalLink(path, []) !== null) return false;
  const segments = path.slice(1).split("/").filter(Boolean);
  return segments.length >= 2 && /\.[a-z0-9_-]+$/i.test(segments.at(-1)!);
}

/** 글에 적힌 링크가 작성 세션 작업 폴더의 파일을 가리키면 그 경로, 아니면 null. */
export function workspaceFileLinkPath(href: string): string | null {
  const bare = href.trim().split("#", 1)[0]!;
  if (!bare || bare.startsWith("?")) return null;
  if (/^file:/i.test(bare)) {
    const path = FILE_URL.exec(bare)?.[1];
    return path ? decodeFilePath(path).replace(/^\/(?=[a-z]:)/i, "") : null;
  }
  if (DRIVE_PATH.test(bare)) return decodeFilePath(bare);
  if (URL_SCHEME.test(bare)) return null;
  if (bare.startsWith("/")) return isRootedFilePath(bare) ? decodeFilePath(bare) : null;
  return decodeFilePath(bare);
}

export function workspaceFileUrl(sessionId: string, path: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/workspace/file?path=${encodeURIComponent(path)}`;
}

function workspaceFileTarget(
  encodedSessionId: string,
  queryValues: Map<string, string>,
): InternalLinkTarget | null {
  const path = queryValues.get("path");
  const sessionId = decodeFilePath(encodedSessionId);
  if (!path || !isIdentifier(sessionId) || queryValues.get("download") === "true") return null;
  return { kind: "workspace_file", sessionId, path };
}

/** 첨부 파일 경로 링크 중 뷰어가 글로 미리 보는 문서인가. 내려받기 링크는 아니다. */
export function isTextDocumentLink(href: string, path: string): boolean {
  const mimeType = mimeTypeForFileName(path);
  if (mimeType === null || /[?&]download=true(?=&|#|$)/.test(href)) return false;
  return mimeType === "text/html" || SAFE_TEXT_PREVIEW_MIME_TYPES.has(mimeType);
}

function attachmentLinkContext(queryValues: Map<string, string>): AttachmentLinkContext | null | undefined {
  const hasType = queryValues.has("context_type");
  const hasId = queryValues.has("context_id");
  if (!hasType && !hasId) return null;

  const type = queryValues.get("context_type");
  const id = queryValues.get("context_id");
  if (type === "owner" && !hasId) return { type: "owner" };
  if (!id?.trim()) return undefined;
  switch (type) {
    case "session":
    case "card":
    case "page":
    case "board_item":
      return { type, id };
    default:
      return undefined;
  }
}

function attachmentAssetTarget(
  attachmentId: string,
  queryValues: Map<string, string>,
): InternalLinkTarget | null {
  const context = attachmentLinkContext(queryValues);
  if (context === undefined) return null;
  return { kind: "attachment_asset", attachmentId, context };
}

/** href가 이 서버의 내부 주소면 대상을, 아니면 null을 돌려준다. */
export function classifyInternalLink(
  href: string,
  internalOrigins: readonly string[],
): InternalLinkTarget | null {
  const trimmedHref = href.trim();
  if (!trimmedHref) {
    return null;
  }

  const remainder = getInternalRemainder(trimmedHref, internalOrigins);
  if (remainder === null) {
    return null;
  }

  const fragmentIndex = remainder.indexOf("#");
  const withoutFragment = fragmentIndex === -1 ? remainder : remainder.slice(0, fragmentIndex);
  const queryIndex = withoutFragment.indexOf("?");
  const path = queryIndex === -1 ? withoutFragment : withoutFragment.slice(0, queryIndex);
  const query = queryIndex === -1 ? "" : withoutFragment.slice(queryIndex + 1);
  const queryValues = parseQuery(query);
  if (queryValues === null) {
    return null;
  }

  if (path === "" || path === "/") {
    const sessionId = queryValues.get("session");
    if (sessionId && isIdentifier(sessionId)) {
      const eventId = queryValues.get("event");
      return eventId && EVENT_ID_PATTERN.test(eventId)
        ? { kind: "session", sessionId, eventId }
        : { kind: "session", sessionId };
    }

    const cardId = queryValues.get("card");
    if (cardId && isIdentifier(cardId)) {
      return { kind: "card", cardId };
    }

    const documentId = queryValues.get("document");
    if (documentId && isIdentifier(documentId)) {
      return { kind: "document", documentId };
    }

    const folderId = queryValues.get("folder");
    if (folderId && isIdentifier(folderId)) {
      return { kind: "folder", folderId };
    }

    const pageId = queryValues.get("page");
    if (pageId && isIdentifier(pageId)) {
      return { kind: "page", pageId };
    }

    const attachmentId = queryValues.get("attachment");
    if (attachmentId && isIdentifier(attachmentId)) {
      return attachmentAssetTarget(attachmentId, queryValues);
    }

    return null;
  }

  const documentPrefix = "/api/markdown-documents/";
  if (path.startsWith(documentPrefix)) {
    const encodedDocumentId = path.slice(documentPrefix.length);
    if (!encodedDocumentId || encodedDocumentId.includes("/")) {
      return null;
    }

    try {
      const documentId = decodeURIComponent(encodedDocumentId);
      return isIdentifier(documentId) ? { kind: "document", documentId } : null;
    } catch {
      return null;
    }
  }

  if (path === "/api/attachments/files") {
    const nodeId = queryValues.get("nodeId");
    const attachmentPath = queryValues.get("path");
    if (!nodeId || !isIdentifier(nodeId) || !attachmentPath) {
      return null;
    }

    return {
      kind: "attachment",
      nodeId,
      path: attachmentPath,
      isImage: isImagePath(attachmentPath),
    };
  }

  const workspaceSessionId = WORKSPACE_FILE_ROUTE.exec(path)?.[1];
  if (workspaceSessionId) return workspaceFileTarget(workspaceSessionId, queryValues);

  const attachmentPrefix = "/api/attachments/";
  const contentSuffix = "/content";
  if (path.startsWith(attachmentPrefix) && path.endsWith(contentSuffix)) {
    const encodedAttachmentId = path.slice(attachmentPrefix.length, -contentSuffix.length);
    if (!encodedAttachmentId || encodedAttachmentId.includes("/") || queryValues.get("download") === "true") {
      return null;
    }
    try {
      const attachmentId = decodeURIComponent(encodedAttachmentId);
      if (!attachmentId || attachmentId.includes("/")) return null;
      return attachmentAssetTarget(attachmentId, queryValues);
    } catch {
      return null;
    }
  }

  return null;
}

/** 화면 주소가 있는 대상의 정본 상대 주소. 파일 대상(attachment, workspace_file)은 null. */
export function internalLinkPath(target: InternalLinkTarget): string | null {
  switch (target.kind) {
    case "session": {
      const event = target.eventId === undefined ? "" : `&event=${encodeURIComponent(target.eventId)}`;
      return `/?session=${encodeURIComponent(target.sessionId)}${event}`;
    }
    case "card":
      return `/?card=${encodeURIComponent(target.cardId)}`;
    case "document":
      return `/?document=${encodeURIComponent(target.documentId)}`;
    case "folder":
      return `/?folder=${encodeURIComponent(target.folderId)}`;
    case "page":
      return `/?page=${encodeURIComponent(target.pageId)}`;
    case "attachment_asset": {
      const params = [`attachment=${encodeURIComponent(target.attachmentId)}`];
      if (target.context) {
        params.push(`context_type=${encodeURIComponent(target.context.type)}`);
        if (target.context.type !== "owner") {
          params.push(`context_id=${encodeURIComponent(target.context.id)}`);
        }
      }
      return `/?${params.join("&")}`;
    }
    case "attachment":
    case "workspace_file":
      return null;
  }
}
