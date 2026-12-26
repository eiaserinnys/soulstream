import { Buffer } from "node:buffer";
import { isRecord } from "@soulstream/wire-schema/json-record";
import {
  bindAttachmentReadAbortSignal,
  readOptionalAttachmentContext,
  registerAttachmentReadRoutes,
  sendAttachmentReadError,
  sendAttachmentReadResponse,
  attachmentReadRouteAuthRequirements,
  type AttachmentReadRouteOptions,
} from "./attachment_read_routes.js";
import { etagMatches, parseSingleRange, quotedSha256Etag } from "./attachment_read_http.js";
import {
  normalizeAttachmentLegacyPath,
} from "./attachment_read_service.js";
import {
  AttachmentTransportConnectionError,
  AttachmentTransportTimeoutError,
} from "./attachment_transport_errors.js";
import { registerMultipartAttachmentRoutes, multipartAttachmentRouteAuthRequirements, type MultipartAttachmentOptions } from "./multipart_attachment_routes.js";
import {
  AttachmentUploadHttpError,
  readUploadMode,
  sendUploadFailure,
  type AttachmentUploadOptions,
  type UploadMode,
} from "./attachment_upload_http.js";
import { tryOwnedSmallUpload } from "./owned_attachment_small_route.js";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  parseMultipartForm,
  registerMultipartFormParser,
  type MultipartFile,
} from "../http/multipart_form.js";
import { validationError, type Validation } from "../http/route_validation.js";

export const MAX_ATTACHMENT_SIZE_BYTES = 100 * 1024 * 1024;
export const LEGACY_ATTACHMENT_MAX_SIZE_BYTES = 8 * 1024 * 1024;
export const ATTACHMENT_UPLOAD_CHUNK_SIZE_BYTES = 1024 * 1024;
const MULTIPART_OVERHEAD_LIMIT_BYTES = 1024 * 1024;

export type AttachmentNode = {
  id?: string;
  nodeId?: string;
  [key: string]: unknown;
};

export type AttachmentAccess = {
  restricted: boolean;
};

export type AttachmentAccessContext = {
  accessEmail: string | null;
};

export type AttachmentRouteProvider = {
  getNode: (nodeId: string) => Promise<AttachmentNode | null> | AttachmentNode | null;
};

export type AttachmentAccessProvider = {
  resolveAccess: (
    request: FastifyRequest,
    context: AttachmentAccessContext,
  ) => Promise<AttachmentAccess> | AttachmentAccess;
  requireSessionAccess: (input: {
    request: FastifyRequest;
    sessionId: string;
    accessEmail: string | null;
  }) => Promise<void> | void;
};

export type AttachmentUploadInput = {
  sessionId: string;
  filename: string;
  contentType: string;
  expectedSize: number;
  chunks: AsyncIterable<Buffer>;
};

export type AttachmentLegacyUploadInput = {
  sessionId: string;
  filename: string;
  contentType: string;
  contentBase64: string;
};

export type AttachmentDownloadResult = {
  content_b64: unknown;
  filename: unknown;
  content_type?: unknown;
  [key: string]: unknown;
};

export type AttachmentTransport = {
  uploadAttachment: (
    node: AttachmentNode,
    input: AttachmentUploadInput,
  ) => Promise<unknown> | unknown;
  legacyUploadAttachment: (
    node: AttachmentNode,
    input: AttachmentLegacyUploadInput,
  ) => Promise<unknown> | unknown;
  deleteSessionAttachments: (
    node: AttachmentNode,
    sessionId: string,
  ) => Promise<unknown> | unknown;
  downloadAttachment: (
    node: AttachmentNode,
    path: string,
  ) => Promise<unknown> | unknown;
};

export type AttachmentRouteOptions = {
  assetRead?: AttachmentReadRouteOptions;
  multipart?: MultipartAttachmentOptions;
  assetUpload?: AttachmentUploadOptions;
  provider: AttachmentRouteProvider;
  accessProvider: AttachmentAccessProvider;
  transport: AttachmentTransport;
};

export class AttachmentRouteError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "AttachmentRouteError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

type UploadParams = Record<string, never>;
type DeleteParams = { session_id: string };

export const attachmentRouteAuthRequirements = {
  ...multipartAttachmentRouteAuthRequirements,
  ...attachmentReadRouteAuthRequirements,
  "POST /api/attachments/sessions": true,
  "DELETE /api/attachments/sessions/:session_id": true,
  "GET /api/attachments/files": true,
} as const;

export function registerAttachmentRoutes(
  app: FastifyInstance,
  options: AttachmentRouteOptions,
): void {
  registerMultipartFormParser(app);
  if (options.multipart) registerMultipartAttachmentRoutes(app, options.multipart);
  if (options.assetRead) registerAttachmentReadRoutes(app, options.assetRead);

  app.post<{ Params: UploadParams }>("/api/attachments/sessions", async (request, reply) => {
    const form = parseMultipartForm(request);
    if (!form.ok) return reply.code(form.statusCode ?? 400).send({ detail: form.message, code: "invalid_upload" });

    const file = form.value.file;
    if (file.content.length > MAX_ATTACHMENT_SIZE_BYTES) {
      return reply.code(400).send({
        detail: `파일이 너무 큽니다 (${Math.floor(file.content.length / 1024 / 1024)}MB > 100MB)`,
        code: "file_too_large",
        params: { limit: MAX_ATTACHMENT_SIZE_BYTES / 1024 ** 2 },
      });
    }
    if (Buffer.isBuffer(request.body) && request.body.length - file.content.length > MULTIPART_OVERHEAD_LIMIT_BYTES) {
      return sendUploadFailure(
        reply,
        new AttachmentUploadHttpError(413, "invalid_upload", "multipart 본문이 너무 큽니다"),
      );
    }

    if (options.assetUpload) {
      let mode: UploadMode;
      try {
        mode = readUploadMode(request);
      } catch (error) {
        return sendUploadFailure(reply, error);
      }
      const handled = await tryOwnedSmallUpload(request, reply, {
        uploads: options.assetUpload,
        form: form.value,
        mode,
        cache: (nodeId, sessionId, cacheFile) => legacyOwnedUploadCache(options, nodeId, sessionId, cacheFile),
      });
      if (handled) return reply;
    }

    const nodeId = requiredQueryString(request, "nodeId");
    if (!nodeId.ok) return reply.code(nodeId.statusCode ?? 400).send({ detail: nodeId.message, code: "invalid_upload" });
    const node = await resolveNode(options.provider, nodeId.value);
    if (!node.ok) return legacyUploadRouteError(reply, node.error);

    const sessionId = form.value.fields.get("session_id");
    if (sessionId === undefined || sessionId === "") {
      return reply.code(400).send({ detail: "session_id is required", code: "invalid_upload" });
    }
    const accessEmail = accessEmailFromCallerInfo(form.value.fields.get("caller_info") ?? null);
    const access = await ensureSessionAccess(options, request, sessionId, accessEmail);
    if (!access.ok) return legacyUploadRouteError(reply, access.error);

    try {
      const result = await uploadWithFallback(options, node.value, sessionId, file);
      const projected = projectUploadResult(result);
      if (!projected.ok) return legacyUploadRouteError(reply, projected.error);
      return reply.code(201).send(projected.value);
    } catch (error) {
      return uploadError(reply, error);
    }
  });

  app.delete<{ Params: DeleteParams }>(
    "/api/attachments/sessions/:session_id",
    async (request, reply) => {
      const nodeId = requiredQueryString(request, "nodeId");
      if (!nodeId.ok) return validationError(reply, nodeId);
      const node = await resolveNode(options.provider, nodeId.value);
      if (!node.ok) return attachmentError(reply, node.error);

      const sessionId = request.params.session_id;
      const access = await ensureSessionAccess(options, request, sessionId, null);
      if (!access.ok) return attachmentError(reply, access.error);

      try {
        const result = await options.transport.deleteSessionAttachments(node.value, sessionId);
        if (!isRecord(result)) {
          return reply.code(502).send({ detail: "Node returned malformed delete response" });
        }
        return reply.send({
          cleaned: Boolean(result.cleaned ?? true),
          files_removed: integerOrDefault(result.files_removed, 0),
        });
      } catch (error) {
        return deleteError(reply, error);
      }
    },
  );

  app.get("/api/attachments/files", async (request, reply) => {
    const nodeId = requiredQueryString(request, "nodeId");
    if (!nodeId.ok) return validationError(reply, nodeId);
    const path = requiredQueryString(request, "path");
    if (!path.ok) return validationError(reply, path);

    if (options.assetRead) {
      const context = readOptionalAttachmentContext(request);
      if (!context.ok) return reply.code(400).send({ detail: context.error });
      const download = readDownloadQuery(request);
      if (!download.ok) return reply.code(400).send({ detail: download.error });
      const controller = bindAttachmentReadAbortSignal(request, reply);
      try {
        const result = await options.assetRead.service.legacy(
          () => options.assetRead!.resolveActor(request),
          nodeId.value,
          normalizeAttachmentLegacyPath(path.value),
          context.context,
          {
            method: request.method === "HEAD" ? "HEAD" : "GET",
            ...(request.method === "GET" && typeof request.headers.range === "string"
              ? { range: request.headers.range }
              : {}),
            signal: controller.abort.signal,
            ...(download.value ? { download: true } : {}),
            ...(typeof request.headers["if-none-match"] === "string"
              ? { ifNoneMatch: request.headers["if-none-match"] }
              : {}),
            ...(typeof request.headers["if-modified-since"] === "string"
              ? { ifModifiedSince: request.headers["if-modified-since"] }
              : {}),
          },
        );
        if (result.kind === "response") {
          const cacheable = result.response.status === 200
            || result.response.status === 206
            || result.response.status === 304;
          reply.header(
            "Cache-Control",
            cacheable ? "private, max-age=31536000, immutable" : "private, no-store",
          );
          return sendAttachmentReadResponse(reply, result.response, controller);
        }
        controller.cleanup();
      } catch (error) {
        controller.cleanup();
        reply.header("Cache-Control", "private, no-store");
        return sendAttachmentReadError(reply, error);
      }
    }

    const node = await resolveNode(options.provider, nodeId.value);
    if (!node.ok) return attachmentError(reply, node.error);

    const access = await ensureSessionAccess(options, request, parentName(path.value), null);
    if (!access.ok) return attachmentError(reply, access.error);

    try {
      const result = await options.transport.downloadAttachment(node.value, path.value);
      const projected = projectDownloadResult(result);
      if (!projected.ok) return attachmentError(reply, projected.error);
      const { content, filename, contentType } = projected.value;
      const etag = quotedSha256Etag(content);
      const range = request.method === "GET" && typeof request.headers.range === "string"
        ? parseSingleRange(request.headers.range, content.length)
        : undefined;
      if (range === null) {
        return reply.code(416)
          .header("Content-Range", `bytes */${content.length}`)
          .header("Cache-Control", "private, no-store")
          .send({ detail: "Requested range is not satisfiable" });
      }
      const ifNoneMatch = typeof request.headers["if-none-match"] === "string"
        ? request.headers["if-none-match"]
        : undefined;
      if (etagMatches(ifNoneMatch, etag)) {
        return reply.code(304)
          .header("ETag", etag)
          .header("Cache-Control", "private, max-age=3600")
          .send();
      }
      if (range) {
        reply.code(206)
          .header("Content-Range", `bytes ${range.start}-${range.end}/${content.length}`)
          .header("Accept-Ranges", "bytes");
      }
      return reply
        .header("Content-Disposition", contentDispositionHeader(filename))
        .header("ETag", etag)
        .header("Cache-Control", "private, max-age=3600")
        .type(contentType)
        .send(range ? content.subarray(range.start, range.end + 1) : content);
    } catch (error) {
      return downloadError(reply, error);
    }
  });
}

async function resolveNode(
  provider: AttachmentRouteProvider,
  nodeId: string,
): Promise<{ ok: true; value: AttachmentNode } | { ok: false; error: AttachmentRouteError }> {
  const node = await provider.getNode(nodeId);
  if (node === null) {
    return {
      ok: false,
      error: new AttachmentRouteError("NODE_NOT_FOUND", `Node '${nodeId}' not found`, 404),
    };
  }
  return { ok: true, value: node };
}

async function ensureSessionAccess(
  options: AttachmentRouteOptions,
  request: FastifyRequest,
  sessionId: string,
  accessEmail: string | null,
): Promise<{ ok: true } | { ok: false; error: AttachmentRouteError }> {
  try {
    const access = await options.accessProvider.resolveAccess(request, { accessEmail });
    if (access.restricted) {
      await options.accessProvider.requireSessionAccess({ request, sessionId, accessEmail });
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: routeErrorFromUnknown(error, 403),
    };
  }
}

async function uploadWithFallback(
  options: AttachmentRouteOptions,
  node: AttachmentNode,
  sessionId: string,
  file: MultipartFile,
): Promise<unknown> {
  try {
    return await options.transport.uploadAttachment(node, {
      sessionId,
      filename: file.filename,
      contentType: file.contentType,
      expectedSize: file.content.length,
      chunks: iterAttachmentChunks(file.content),
    });
  } catch (error) {
    if (!isChunkedUploadUnsupported(errorMessage(error))) throw error;
    if (file.content.length > LEGACY_ATTACHMENT_MAX_SIZE_BYTES) {
      throw new AttachmentRouteError(
        "LEGACY_UPLOAD_TOO_LARGE",
        "Node does not support chunked attachment upload and file exceeds legacy 8MB limit",
        502,
      );
    }
    return await options.transport.legacyUploadAttachment(node, {
      sessionId,
      filename: file.filename,
      contentType: file.contentType,
      contentBase64: file.content.toString("base64"),
    });
  }
}

async function* iterAttachmentChunks(content: Buffer): AsyncIterable<Buffer> {
  for (let offset = 0; offset < content.length; offset += ATTACHMENT_UPLOAD_CHUNK_SIZE_BYTES) {
    yield content.subarray(offset, offset + ATTACHMENT_UPLOAD_CHUNK_SIZE_BYTES);
  }
}

// Warm the worker cache for a committed owned upload in legacy mode. A missing
// node is a transport failure (503), and an empty file never falls back to the
// empty-base64 legacy command: an unsupported chunked command becomes 409.
export async function legacyOwnedUploadCache(
  options: AttachmentRouteOptions,
  nodeId: string,
  sessionId: string,
  file: MultipartFile,
): Promise<unknown> {
  const node = await resolveNode(options.provider, nodeId);
  if (!node.ok) {
    throw new AttachmentTransportConnectionError(`Node '${nodeId}' not found`);
  }
  if (file.content.length === 0) {
    try {
      return await options.transport.uploadAttachment(node.value, {
        sessionId,
        filename: file.filename,
        contentType: file.contentType,
        expectedSize: 0,
        chunks: iterAttachmentChunks(file.content),
      });
    } catch (error) {
      if (isChunkedUploadUnsupported(errorMessage(error))) {
        throw new AttachmentUploadHttpError(409, "cache_unsupported", "노드가 첨부 캐시를 지원하지 않습니다");
      }
      throw error;
    }
  }
  return await uploadWithFallback(options, node.value, sessionId, file);
}

function requiredQueryString(request: FastifyRequest, name: string): Validation<string> {
  const query = request.query;
  const value = isRecord(query) ? query[name] : undefined;
  if (typeof value !== "string" || value === "") {
    return { ok: false, message: `${name} is required`, statusCode: 422 };
  }
  return { ok: true, value };
}

function accessEmailFromCallerInfo(callerInfo: string | null): string | null {
  if (callerInfo === null) return null;
  try {
    const parsed: unknown = JSON.parse(callerInfo);
    if (isRecord(parsed) && typeof parsed.email === "string") return parsed.email;
  } catch {
    return null;
  }
  return null;
}

function projectUploadResult(result: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: AttachmentRouteError } {
  if (
    !isRecord(result) ||
    typeof result.path !== "string" ||
    typeof result.filename !== "string" ||
    typeof result.size !== "number" ||
    !Number.isInteger(result.size) ||
    typeof result.content_type !== "string"
  ) {
    return {
      ok: false,
      error: new AttachmentRouteError(
        "MALFORMED_UPLOAD_RESPONSE",
        "Node returned malformed upload response",
        502,
      ),
    };
  }
  return {
    ok: true,
    value: {
      path: result.path,
      filename: result.filename,
      size: result.size,
      content_type: result.content_type,
    },
  };
}

function projectDownloadResult(
  result: unknown,
): { ok: true; value: { content: Buffer; filename: string; contentType: string } } | { ok: false; error: AttachmentRouteError } {
  const object = isRecord(result) ? result : {};
  const contentB64 = object.content_b64;
  const filename = object.filename;
  if (typeof contentB64 !== "string" || typeof filename !== "string") {
    return {
      ok: false,
      error: new AttachmentRouteError(
        "MALFORMED_DOWNLOAD_RESPONSE",
        "Node returned malformed download response",
        502,
      ),
    };
  }
  const decoded = decodeBase64(contentB64);
  if (!decoded.ok) return { ok: false, error: decoded.error };
  const contentType = typeof object.content_type === "string" ? object.content_type : "application/octet-stream";
  return { ok: true, value: { content: decoded.value, filename, contentType } };
}

function decodeBase64(value: string): { ok: true; value: Buffer } | { ok: false; error: AttachmentRouteError } {
  const normalized = value.trim();
  if (normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    return invalidBase64Error("invalid base64");
  }
  const decoded = Buffer.from(normalized, "base64");
  if (decoded.toString("base64").replace(/=+$/, "") !== normalized.replace(/=+$/, "")) {
    return invalidBase64Error("invalid base64");
  }
  return { ok: true, value: decoded };
}

function invalidBase64Error(reason: string): { ok: false; error: AttachmentRouteError } {
  return {
    ok: false,
    error: new AttachmentRouteError(
      "INVALID_BASE64",
      `Node returned invalid base64: ${reason}`,
      502,
    ),
  };
}

function uploadError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof AttachmentRouteError) return legacyUploadRouteError(reply, error);
  if (error instanceof AttachmentTransportConnectionError) {
    return reply.code(503).send({ detail: `Node temporarily unavailable: ${error.message}`, code: "cache_unavailable" });
  }
  if (error instanceof AttachmentTransportTimeoutError) {
    return reply.code(504).send({ detail: `Node attachment upload timed out: ${error.message}`, code: "cache_timeout" });
  }
  return reply.code(502).send({ detail: `Node attachment upload failed: ${errorMessage(error)}`, code: "cache_failed" });
}

function legacyUploadRouteError(reply: FastifyReply, error: AttachmentRouteError): FastifyReply {
  return reply.code(error.statusCode).send({ detail: error.message, code: error.code });
}

function deleteError(reply: FastifyReply, error: unknown): FastifyReply {
  return mappedTransportError(reply, error, {
    timeout: "Node attachment delete timed out",
    failure: "Node attachment delete failed",
  });
}

function downloadError(reply: FastifyReply, error: unknown): FastifyReply {
  return mappedTransportError(reply, error, {
    timeout: "Node download timed out",
    failure: "Node download failed",
  });
}

/**
 * 다운로드 라우트는 성공 경로에서 파일의 Content-Type과 Content-Disposition을 먼저 stage한다.
 * 그 뒤에 실패하면 오류 JSON이 파일 Content-Type 위로 실려 FST_ERR_REP_INVALID_PAYLOAD_TYPE가 되고,
 * stage된 Content-Disposition이 그대로 헤더에 쓰인다. 오류 응답은 항상 깨끗한 reply에서 시작한다.
 */
function resetErrorReply(reply: FastifyReply): FastifyReply {
  reply.removeHeader("Content-Disposition");
  reply.removeHeader("Cache-Control");
  reply.header("Cache-Control", "private, no-store");
  reply.type("application/json; charset=utf-8");
  return reply;
}

function mappedTransportError(
  reply: FastifyReply,
  error: unknown,
  messages: { timeout: string; failure: string },
): FastifyReply {
  resetErrorReply(reply);
  if (error instanceof AttachmentRouteError) return attachmentError(reply, error);
  if (error instanceof AttachmentTransportConnectionError) {
    return reply.code(503).send({ detail: `Node temporarily unavailable: ${error.message}` });
  }
  if (error instanceof AttachmentTransportTimeoutError) {
    return reply.code(504).send({ detail: `${messages.timeout}: ${error.message}` });
  }
  const message = errorMessage(error);
  return reply.code(502).send({ detail: `${messages.failure}: ${message}` });
}

function attachmentError(reply: FastifyReply, error: AttachmentRouteError): FastifyReply {
  return resetErrorReply(reply).code(error.statusCode).send({ detail: error.message });
}

function routeErrorFromUnknown(error: unknown, fallbackStatusCode: number): AttachmentRouteError {
  if (error instanceof AttachmentRouteError) return error;
  return new AttachmentRouteError("ATTACHMENT_ROUTE_ERROR", errorMessage(error), fallbackStatusCode);
}

function isChunkedUploadUnsupported(message: string): boolean {
  return (
    message.includes("upload_attachment_start") &&
    (message.includes("Not implemented") || message.includes("Unknown command"))
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function integerOrDefault(value: unknown, fallback: number): number {
  const numberValue = Number(value ?? fallback);
  return Number.isFinite(numberValue) ? Math.trunc(numberValue) : fallback;
}

function parentName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]+/);
  return parts.length >= 2 ? parts[parts.length - 2] ?? "" : "";
}

function readDownloadQuery(
  request: FastifyRequest,
): { ok: true; value: boolean } | { ok: false; error: string } {
  const query = request.query;
  const value = isRecord(query) ? query.download : undefined;
  if (value === undefined || value === "false") return { ok: true, value: false };
  if (value === "true") return { ok: true, value: true };
  return { ok: false, error: "download must be true or false" };
}

/**
 * Content-Disposition은 latin-1 밖의 문자를 담을 수 없다. 비-ASCII 파일명을 그대로 넣으면
 * Node의 storeHeader가 ERR_INVALID_CHAR로 던지고, 그 시점에는 이미 응답 헤더를 쓰는 중이라
 * 라우트가 복구할 수 없는 500이 된다. RFC 5987 filename*로 원본을 싣고, filename에는
 * ASCII 폴백만 남긴다.
 */
function contentDispositionHeader(filename: string): string {
  return `inline; filename="${asciiFallbackFilename(filename)}"; filename*=UTF-8''${encodeRfc5987(filename)}`;
}

function asciiFallbackFilename(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return ascii.trim().length === 0 ? "download" : ascii;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
