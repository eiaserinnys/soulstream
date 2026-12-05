import type {
  ClaudeAccountPool,
  ClaudeAccountUsage,
  ClaudeAccountUsageWindow,
} from "@soulstream/wire-schema";
import {
  effectiveWindowUsedPercent,
  isUsageExhaustedForScope,
  parseClaudeScopedWindows,
  scopedWindowsOf,
  usageExhaustionResetMs,
} from "@soulstream/wire-schema/claude-account-usage";

export function emptyCentralUsage(): ClaudeAccountUsage {
  return { five_hour: null, seven_day: null, scoped: [] };
}

function normalizeResetIso(raw: unknown): string | null {
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return trimmed;
    const num = Number(trimmed);
    if (Number.isFinite(num) && num > 0) {
      return new Date(num > 1e11 ? num : num * 1000).toISOString();
    }
    return null;
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return new Date(raw > 1e11 ? raw : raw * 1000).toISOString();
  }
  return null;
}

function parseWindowNode(node: unknown): ClaudeAccountUsageWindow | null {
  if (!node || typeof node !== "object") return null;
  const obj = node as Record<string, unknown>;
  const rawPct =
    obj.utilization ??
    obj.percent ??
    obj.used_percent ??
    obj.usedPercent ??
    obj.percent_used ??
    obj.percentage;
  const numPct = typeof rawPct === "number" ? rawPct : Number(rawPct);
  if (!Number.isFinite(numPct)) return null;
  return {
    used_percent: Math.max(0, Math.min(100, numPct)),
    resets_at: normalizeResetIso(obj.resets_at ?? obj.reset_at ?? obj.resetsAt ?? obj.resetAt),
  };
}

export function parseCentralUsagePayload(payload: unknown): ClaudeAccountUsage {
  if (!payload || typeof payload !== "object") return emptyCentralUsage();
  const obj = payload as Record<string, unknown>;
  return {
    five_hour: parseWindowNode(obj.five_hour ?? obj.fiveHour),
    seven_day: parseWindowNode(obj.seven_day ?? obj.sevenDay),
    scoped: parseClaudeScopedWindows(payload),
  };
}

export type ClaudeCentralSummaryAccount = {
  readonly id: string;
  readonly enabled: boolean;
  readonly auth_state: "ok" | "needs_relogin";
  readonly usage: ClaudeAccountUsage;
};

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function accountAvailableForScope(
  account: ClaudeCentralSummaryAccount,
  scope: string,
  nowMs: number,
): boolean {
  if (!account.enabled) return false;
  if (account.auth_state !== "ok") return false;
  return !isUsageExhaustedForScope(account.usage, scope, nowMs);
}

function weeklyRemainingForScope(
  account: ClaudeCentralSummaryAccount,
  scope: string,
  nowMs: number,
): { remainingPercent: number; resetsAt: string | null } | null {
  if (account.auth_state !== "ok") return null;
  const candidates: Array<{ remaining: number; resetsAt: string | null }> = [];
  const sevenDay = account.usage.seven_day;
  const sevenUsed = effectiveWindowUsedPercent(sevenDay, nowMs);
  if (sevenUsed !== null && sevenDay) {
    candidates.push({ remaining: clampPercent(100 - sevenUsed), resetsAt: sevenDay.resets_at });
  }
  const scoped = scopedWindowsOf(account.usage).find((window) => window.key === scope);
  const scopedUsed = effectiveWindowUsedPercent(scoped, nowMs);
  if (scopedUsed !== null && scoped) {
    candidates.push({ remaining: clampPercent(100 - scopedUsed), resetsAt: scoped.resets_at });
  }
  if (candidates.length === 0) return null;
  let bottleneck = candidates[0]!;
  for (const item of candidates.slice(1)) {
    if (item.remaining < bottleneck.remaining) bottleneck = item;
    else if (item.remaining === bottleneck.remaining && !bottleneck.resetsAt && item.resetsAt) {
      bottleneck = item;
    }
  }
  return {
    remainingPercent: bottleneck.remaining,
    resetsAt: bottleneck.resetsAt ?? scoped?.resets_at
      ?? account.usage.seven_day?.resets_at ?? null,
  };
}

function earliestAvailableAt(
  accounts: readonly ClaudeCentralSummaryAccount[],
  scope: string,
  nowMs: number,
): string | null {
  let earliestMs = Number.POSITIVE_INFINITY;
  let earliestIso: string | null = null;
  for (const account of accounts) {
    if (!account.enabled || account.auth_state !== "ok") continue;
    if (!isUsageExhaustedForScope(account.usage, scope, nowMs)) continue;
    const resetMs = usageExhaustionResetMs(account.usage, scope, nowMs);
    if (resetMs === null) continue;
    if (resetMs < earliestMs) {
      earliestMs = resetMs;
      earliestIso = new Date(resetMs).toISOString();
    }
  }
  return earliestIso;
}

export function computeCentralPoolSummary(
  accounts: readonly ClaudeCentralSummaryAccount[],
  scope: string,
  nowMs: number,
): ClaudeAccountPool {
  const enabledAccounts = accounts.filter((account) => account.enabled);
  const availableAccounts = enabledAccounts.filter((account) =>
    accountAvailableForScope(account, scope, nowMs));

  let best: { remainingPercent: number; resetsAt: string | null } | null = null;
  for (const account of accounts) {
    if (!accountAvailableForScope(account, scope, nowMs)) continue;
    const weekly = weeklyRemainingForScope(account, scope, nowMs);
    if (!weekly) continue;
    if (!best || weekly.remainingPercent > best.remainingPercent) best = weekly;
  }

  return {
    total_count: enabledAccounts.length,
    available_count: availableAccounts.length,
    best_weekly_remaining_percent: best ? best.remainingPercent : null,
    best_weekly_resets_at: best ? best.resetsAt : null,
    earliest_available_at: availableAccounts.length === 0
      ? earliestAvailableAt(accounts, scope, nowMs)
      : null,
  };
}

export function computeCentralScopedPools(
  accounts: readonly ClaudeCentralSummaryAccount[],
  nowMs: number,
): Record<string, ClaudeAccountPool> {
  const keys = accounts.flatMap((account) => scopedWindowsOf(account.usage).map((window) => window.key));
  return Object.fromEntries([...new Set(keys)].map((key) =>
    [key, computeCentralPoolSummary(accounts, key, nowMs)]));
}
