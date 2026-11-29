import { isRecord } from "@soulstream/wire-schema/json-record";

type ServerErrorFields = {
  code?: string;
  reason?: string;
  message?: string;
  nestedMessage?: string;
  params?: Record<string, unknown>;
  issues?: unknown[];
};

export function readServerError(payload: unknown): ServerErrorFields {
  if (!isRecord(payload)) return {};
  const detail = payload.detail;
  const nested = isRecord(detail) && isRecord(detail.error) ? detail.error : undefined;
  const envelope = nested ?? (isRecord(payload.error) ? payload.error : payload);
  const message = [envelope.message, detail, isRecord(detail) ? detail.message : undefined, payload.error, payload.message]
    .find((value): value is string => typeof value === "string" && Boolean(value.trim()));
  return {
    code: typeof envelope.code === "string" ? envelope.code : undefined,
    reason: typeof envelope.reason === "string" ? envelope.reason : undefined,
    message,
    nestedMessage: typeof nested?.message === "string" ? nested.message : undefined,
    params: isRecord(envelope.params) ? envelope.params : undefined,
    issues: Array.isArray(envelope.issues) ? envelope.issues as unknown[] : undefined,
  };
}

export class ServerHttpError extends Error {
  constructor(readonly status: number, readonly failure: ServerErrorFields) {
    super(failure.message ?? `HTTP ${status}`);
  }
}
