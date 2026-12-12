import { asRecord } from "@soulstream/wire-schema/json-record";

export function nonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function anyStringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function anyStringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function coercedNumberOrNull(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function coercedNumberOrUndefined(value: unknown): number | undefined {
  return coercedNumberOrNull(value) ?? undefined;
}

export function coercedPositiveIntegerOrNull(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function coercedNonNegativeIntegerOrZero(value: unknown): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function parseJsonOrKeep(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function recordOrEmptyFromJson(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return recordOrEmptyFromJson(JSON.parse(value) as unknown);
    } catch {
      return {};
    }
  }
  return asRecord(value) ?? {};
}

export function timestampTextOrUndefined(value: unknown): string | undefined {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : undefined;
}

export function timestampTextOrNull(value: unknown): string | null {
  return timestampTextOrUndefined(value) ?? null;
}

export function normalizeEmailText(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeEmailOrEmpty(value: unknown): string {
  return typeof value === "string" ? normalizeEmailText(value) : "";
}
