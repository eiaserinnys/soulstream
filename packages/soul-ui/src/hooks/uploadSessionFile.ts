import type { useTranslation } from "react-i18next";
import { readServerError, ServerHttpError } from "../lib/server-http-error";
import {orchestratorFetch} from "../lib/orchestrator-connection";
const LARGE_FILE_THRESHOLD = 64 * 1024 ** 2;
const MAX_FILE_SIZE = 5 * 1024 ** 3;
const PART_SIZE = 16 * 1024 ** 2;
interface UploadInput {
  file: File; uploadUrl: string; sessionId: string; folderId?: string | null; signal: AbortSignal;
}
interface MultipartInit {
  ticket: string; partSize: number;
  parts: { partNumber: number; uploadUrl: string }[];
}
function multipartUrl(uploadUrl: string, action: string) {
  const [path, query] = uploadUrl.split("?");
  return `${path}/multipart/${action}${query ? `?${query}` : ""}`;
}
class AttachmentUploadResponseError extends Error {
  constructor(readonly key: string) {
    super(key);
  }
}
async function jsonResponse(response: Response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ServerHttpError(response.status, readServerError(data));
  if (!data) throw new AttachmentUploadResponseError("shared.attachments.invalidResponse");
  return data;
}
function attachmentPath(data: { path?: unknown; file_path?: unknown }): string {
  const path = data.path ?? data.file_path;
  if (typeof path !== "string" || !path) throw new AttachmentUploadResponseError("shared.attachments.missingPath");
  return path;
}
export async function uploadSessionFile(input: UploadInput): Promise<string> {
  const { file, uploadUrl, sessionId, signal, folderId } = input;
  if (file.size > MAX_FILE_SIZE) {
    throw new ServerHttpError(400, { code: "file_too_large", params: { limit: MAX_FILE_SIZE / 1024 ** 3, unit: "GiB" } });
  }
  if (file.size < LARGE_FILE_THRESHOLD) {
    const form = new FormData();
    form.append("file", file);
    form.append("session_id", sessionId);
    return attachmentPath(await jsonResponse(await orchestratorFetch(fetch,uploadUrl, { method: "POST", body: form, signal })));
  }
  let init: MultipartInit | undefined;
  const partsController = new AbortController();
  const partSignal = AbortSignal.any([signal, partsController.signal]);
  const post = (action: string, body: unknown, requestSignal: AbortSignal) => orchestratorFetch(fetch,multipartUrl(uploadUrl, action), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: requestSignal,
  });
  try {
    init = await jsonResponse(await post("init", { session_id: sessionId, filename: file.name,
      size: file.size, content_type: file.type || "application/octet-stream",
      ...(folderId ? { folder_id: folderId } : {}) }, signal)) as MultipartInit;
    if (init.partSize !== PART_SIZE || init.parts.length !== Math.ceil(file.size / PART_SIZE)) {
      throw new AttachmentUploadResponseError("shared.attachments.invalidMultipart");
    }
    const completed: { partNumber: number; etag: string }[] = new Array(init.parts.length);
    let next = 0;
    async function putParts() {
      while (next < init!.parts.length) {
        partSignal.throwIfAborted();
        const index = next++;
        const part = init!.parts[index]!;
        const start = index * PART_SIZE;
        const response = await orchestratorFetch(fetch,part.uploadUrl, { method: "PUT",
          body: file.slice(start, Math.min(start + PART_SIZE, file.size)), signal: partSignal });
        if (!response.ok) throw new ServerHttpError(response.status, { code: "part_upload_failed" });
        const etag = response.headers.get("ETag");
        if (!etag) throw new AttachmentUploadResponseError("shared.attachments.missingEtag");
        completed[index] = { partNumber: part.partNumber, etag };
      }
    }
    await Promise.all([putParts(), putParts()]);
    return attachmentPath(await jsonResponse(await post("complete", { ticket: init.ticket, parts: completed }, signal)));
  } catch (error) {
    partsController.abort();
    if (init?.ticket) await post("abort", { ticket: init.ticket }, AbortSignal.timeout(5000)).catch(() => undefined);
    throw error;
  }
}

const uploadErrorKeys = new Map([
  ["unauthenticated", "ui.chat.uploadError.signIn"],
  ["invalid_upload_ticket", "ui.chat.uploadError.restart"],
  ["upload_restart_required", "ui.chat.uploadError.restart"],
  ["storage_unavailable", "ui.chat.uploadError.storage"],
  ["cache_unavailable", "ui.chat.uploadError.nodeOffline"],
  ["NODE_NOT_FOUND", "ui.chat.uploadError.nodeOffline"],
  ["cache_unsupported", "ui.chat.uploadError.cacheUnsupported"],
  ["folder_not_found", "ui.chat.uploadError.folderMissing"],
  ["LEGACY_UPLOAD_TOO_LARGE", "ui.chat.uploadError.legacySize"],
  ...["part_upload_failed", "invalid_upload", "invalid_upload_contract", "upload_contract_conflict", "upload_conflict",
    "already_committed", "checksum_mismatch", "object_mismatch", "storage_failed", "cache_failed", "cache_timeout",
    "alias_conflict", "ATTACHMENT_ROUTE_ERROR", "INVALID_ATTACHMENT_REQUEST", "MALFORMED_UPLOAD_RESPONSE"]
    .map(code => [code, "ui.chat.uploadError.http"] as const),
]);

export function uploadErrorMessage(error: unknown, t: ReturnType<typeof useTranslation>["t"]): string {
  if (error instanceof AttachmentUploadResponseError) return t(error.key);
  if (!(error instanceof ServerHttpError)) return error instanceof Error ? error.message : t("ui.chat.uploadFailed");
  const { code, reason, message, params } = error.failure;
  if (code === "file_too_large" && typeof params?.limit === "number") {
    return t("ui.chat.uploadError.size", { limit: params.limit, unit: params.unit === "GiB" ? "GiB" : "MB" });
  }
  if (code === "invalid_upload" && reason === "size_out_of_range" && typeof params?.limit === "number") {
    return t("ui.chat.uploadError.sizeRange", { limit: params.limit });
  }
  if (code === "cache_unsupported" && reason === "large_upload_unsupported") return t("ui.chat.uploadError.workerUpdate");
  const key = code === undefined ? undefined : uploadErrorKeys.get(code);
  return key ? t(key, { status: error.status }) : message ?? t("ui.chat.uploadError.http", { status: error.status });
}
