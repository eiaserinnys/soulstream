import { setTimeout as delay } from "node:timers/promises";
import type { FastifyBaseLogger } from "fastify";
import { parseContentLength } from "./attachment_read_http.js";

export type AttachmentStorageLogger = Pick<FastifyBaseLogger, "warn">;
export type AttachmentStorageRetryWait = (ms: number, signal?: AbortSignal) => Promise<void>;

const delays = [300, 1000] as const;
const maxAttempts = delays.length + 1;

type ReadContext = {
  readonly attachmentId: string;
  readonly operation: "head" | "get";
  readonly logger?: AttachmentStorageLogger;
  readonly signal?: AbortSignal;
  readonly retryWait?: AttachmentStorageRetryWait;
};

export async function openAttachmentWithRetry(
  open: () => Promise<Response>,
  context: ReadContext,
): Promise<{ response: Response; attempt: number; startedAt: number }> {
  const startedAt = Date.now();
  const wait = context.retryWait ?? (async (ms, signal) => { await delay(ms, undefined, { signal }); });
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await open();
    } catch (error) {
      const details = errorSummary(error);
      if (attempt === maxAttempts || context.signal?.aborted) {
        log(context, "ATTACHMENT_STORAGE_READ_FAILED", attempt, startedAt, details);
        throw error;
      }
      log(context, "ATTACHMENT_STORAGE_READ_RETRY", attempt, startedAt, details);
      try {
        await wait(delays[attempt - 1]!, context.signal);
        if (context.signal?.aborted) throw context.signal.reason;
      } catch {
        log(context, "ATTACHMENT_STORAGE_READ_FAILED", attempt, startedAt, details);
        throw error;
      }
      continue;
    }
    if ((response.status !== 429 && response.status < 500) || attempt === maxAttempts || context.signal?.aborted) {
      return { response, attempt, startedAt };
    }
    const details = { status: response.status };
    await cancelAttachmentBody(response);
    log(context, "ATTACHMENT_STORAGE_READ_RETRY", attempt, startedAt, details);
    try {
      await wait(delays[attempt - 1]!, context.signal);
      if (context.signal?.aborted) throw context.signal.reason;
    } catch (error) {
      log(context, "ATTACHMENT_STORAGE_READ_FAILED", attempt, startedAt, { ...details, reason: "aborted" });
      throw error;
    }
  }
}

export async function failAttachmentStorageResponse(
  context: ReadContext,
  attempt: number,
  startedAt: number,
  response: Response,
  reason: string,
): Promise<void> {
  log(context, "ATTACHMENT_STORAGE_READ_FAILED", attempt, startedAt, { status: response.status, reason });
  await cancelAttachmentBody(response);
}

export function validAttachmentRange(response: Response, expectedRange: string, length: number): boolean {
  return response.status === 206 && response.headers.get("content-range") === expectedRange &&
    parseContentLength(response.headers.get("content-length")) === length && response.body !== null;
}

export function validAttachmentFull(response: Response, size: number): boolean {
  const length = parseContentLength(response.headers.get("content-length"));
  return response.status === 200 && (length === null || length === size) &&
    (size === 0 || response.body !== null);
}

export async function cancelAttachmentBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {}
}

function log(
  context: ReadContext,
  code: "ATTACHMENT_STORAGE_READ_RETRY" | "ATTACHMENT_STORAGE_READ_FAILED",
  attempt: number,
  startedAt: number,
  details: Record<string, unknown>,
): void {
  context.logger?.warn({
    code, attachmentId: context.attachmentId, operation: context.operation,
    attempt, maxAttempts, elapsedMs: Date.now() - startedAt, ...details,
  }, code === "ATTACHMENT_STORAGE_READ_RETRY" ? "Retrying attachment storage read" : "Attachment storage read failed");
}

function errorSummary(error: unknown): Record<string, unknown> {
  const source = errorFields(error);
  const cause = errorFields(source.cause);
  return {
    ...(source.name === undefined ? {} : { errorName: source.name }),
    ...(source.code === undefined ? {} : { errorCode: source.code }),
    ...(source.message === undefined ? {} : { errorMessage: safeMessage(source.message) }),
    ...(cause.name === undefined ? {} : { causeName: cause.name }),
    ...(cause.code === undefined ? {} : { causeCode: cause.code }),
    ...(cause.message === undefined ? {} : { causeMessage: safeMessage(cause.message) }),
  };
}

function errorFields(value: unknown): { name?: string; code?: string; message?: string; cause?: unknown } {
  if (typeof value !== "object" || value === null) return {};
  const record = value as Record<string, unknown>;
  return {
    ...(typeof record.name === "string" ? { name: record.name } : {}),
    ...(typeof record.code === "string" ? { code: record.code } : {}),
    ...(typeof record.message === "string" ? { message: record.message } : {}),
    cause: record.cause,
  };
}

function safeMessage(message: string): string {
  return /https?:\/\/|authorization|credential|secret|token|signature/i.test(message)
    ? "Storage error contains request details"
    : message;
}
