import type {
  ClaudeAccountScopedWindow,
  ClaudeAccountUsage,
  ClaudeAccountUsageWindow,
} from "../generated/typescript/index.js";
import { asRecord } from "./json_record.js";

export function effectiveWindowUsedPercent(
  window: ClaudeAccountUsageWindow | null | undefined,
  nowMs: number,
): number | null {
  if (!window || typeof window.used_percent !== "number" || !Number.isFinite(window.used_percent)) {
    return null;
  }
  if (window.resets_at) {
    const resetMs = Date.parse(window.resets_at);
    if (Number.isFinite(resetMs) && resetMs <= nowMs) return 0;
  }
  return window.used_percent;
}

export function effectiveWindowResetMs(
  window: ClaudeAccountUsageWindow | null | undefined,
  nowMs: number,
): number | null {
  if (!window || typeof window.used_percent !== "number" || !Number.isFinite(window.used_percent)) {
    return null;
  }
  if (!window.resets_at) return null;
  const resetMs = Date.parse(window.resets_at);
  if (!Number.isFinite(resetMs) || resetMs <= nowMs) return null;
  return resetMs;
}

export function normalizeModelIdentity(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/\[[^\]]+\]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function modelIdentityMatches(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}-`) || right.startsWith(`${left}-`);
}

function decodeScopeKey(key: string): string {
  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}

function matchesModelName(model: string, name: string): boolean {
  const left = normalizeModelIdentity(model);
  const right = normalizeModelIdentity(name);
  return left !== "" && right !== "" && modelIdentityMatches(left, right);
}

export function scopedWindowsOf(
  usage: ClaudeAccountUsage | null | undefined,
): ClaudeAccountScopedWindow[] {
  return Array.isArray(usage?.scoped) ? usage.scoped : [];
}

export function scopedKeysForModel(
  windows: readonly ClaudeAccountScopedWindow[],
  model: string | null | undefined,
): string[] {
  if (!model) return [];
  return [...new Set(windows
    .filter((window) =>
      matchesModelName(model, window.label) || matchesModelName(model, decodeScopeKey(window.key)))
    .map((window) => window.key))];
}

/** 차단·거부 기록의 scope("all" 또는 창 key)가 이 모델에 걸리는지 판정한다. */
export function scopeAppliesToModel(
  scope: string,
  model: string | null | undefined,
  windows: readonly ClaudeAccountScopedWindow[],
): boolean {
  if (scope === "all") return true;
  if (!model) return false;
  return matchesModelName(model, decodeScopeKey(scope))
    || scopedKeysForModel(windows, model).includes(scope);
}

export function claudeWeeklyScopedIdentity(
  entry: unknown,
): { key: string; label: string } | null {
  const record = asRecord(entry);
  if (record?.kind !== "weekly_scoped") return null;
  const model = asRecord(asRecord(record.scope)?.model);
  const id = nonEmptyString(model?.id);
  const label = nonEmptyString(model?.display_name) ?? id;
  if (!label) return null;
  return { key: encodeURIComponent((id ?? label).toLowerCase()), label };
}

export function parseClaudeScopedWindows(payload: unknown): ClaudeAccountScopedWindow[] {
  const limits = asRecord(payload)?.limits;
  if (!Array.isArray(limits)) return [];
  const windows: ClaudeAccountScopedWindow[] = [];
  for (const entry of limits) {
    const identity = claudeWeeklyScopedIdentity(entry);
    if (!identity || windows.some((window) => window.key === identity.key)) continue;
    const record = entry as Record<string, unknown>;
    const percent = finiteNumber(record.percent ?? record.utilization);
    if (percent === null) continue;
    windows.push({
      ...identity,
      used_percent: Math.max(0, Math.min(100, percent)),
      resets_at: resetIso(record.resets_at ?? record.reset_at),
    });
  }
  return windows;
}

export function parseClaudeUsageWindow(node: unknown): ClaudeAccountUsageWindow | null {
  if (!node || typeof node !== "object") return null;
  const window = node as Record<string, unknown>;
  const rawPercent = window.utilization ?? window.percent ?? window.used_percent
    ?? window.usedPercent ?? window.percent_used ?? window.percentage;
  const percent = Number(rawPercent);
  if (!Number.isFinite(percent)) return null;
  return {
    used_percent: Math.max(0, Math.min(100, percent)),
    resets_at: windowResetIso(window.resets_at ?? window.reset_at ?? window.resetsAt ?? window.resetAt),
  };
}

function windowResetIso(raw: unknown): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    return Number.isFinite(Date.parse(trimmed)) ? trimmed : epochIso(Number(trimmed));
  }
  return typeof raw === "number" ? epochIso(raw) : null;
}

function epochIso(epoch: number): string | null {
  return Number.isFinite(epoch) && epoch > 0
    ? new Date(epoch > 1e11 ? epoch : epoch * 1000).toISOString()
    : null;
}

/** 남은 비율이 가장 낮은 창. 화면의 모델 범위 칸에 쓴다. */
export function mostUsedScopedWindow(
  usage: ClaudeAccountUsage | null | undefined,
): ClaudeAccountScopedWindow | null {
  return scopedWindowsOf(usage).reduce<ClaudeAccountScopedWindow | null>(
    (most, window) => most === null || window.used_percent > most.used_percent ? window : most,
    null,
  );
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number.parseFloat(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
}

function resetIso(value: unknown): string | null {
  const numeric = typeof value === "number" ? value : Number(value);
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return value.trim();
  return epochIso(numeric);
}

export function scopedWindowLabel(
  usage: ClaudeAccountUsage | null | undefined,
  key: string,
): string {
  return scopedWindowsOf(usage).find((window) => window.key === key)?.label ?? decodeScopeKey(key);
}

/** scope는 "all"(공통 창만) 또는 모델 범위 창 key(들)이다. */
function exhaustedWindows(
  usage: ClaudeAccountUsage,
  scope: string | readonly string[],
  nowMs: number,
): ClaudeAccountUsageWindow[] {
  const keys = typeof scope === "string" ? [scope] : scope;
  const windows: Array<ClaudeAccountUsageWindow | null> = [
    usage.five_hour,
    usage.seven_day,
    ...scopedWindowsOf(usage).filter((window) => keys.includes(window.key)),
  ];
  return windows.filter((window): window is ClaudeAccountUsageWindow =>
    window !== null && (effectiveWindowUsedPercent(window, nowMs) ?? 0) >= 100,
  );
}

export function isUsageExhaustedForScope(
  usage: ClaudeAccountUsage,
  scope: string | readonly string[],
  nowMs: number,
): boolean {
  return exhaustedWindows(usage, scope, nowMs).length > 0;
}

export function usageExhaustionResetMs(
  usage: ClaudeAccountUsage,
  scope: string | readonly string[],
  nowMs: number,
): number | null {
  const windows = exhaustedWindows(usage, scope, nowMs);
  if (windows.length === 0) return null;
  const resets = windows.map((window) => (window.resets_at ? Date.parse(window.resets_at) : NaN));
  return resets.every(Number.isFinite) ? Math.max(...resets) : null;
}
