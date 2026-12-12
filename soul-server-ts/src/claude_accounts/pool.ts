import type { ClaudeAccountPool, ClaudeAccountScopedWindow } from "@soulstream/wire-schema";
import { ANTHROPIC_USAGE_URL } from "@soulstream/wire-schema/claude-oauth";
import type { ProviderLimits, ProviderQuota } from "../auth/provider_limits.js";
import {
  effectiveWindowUsedPercent,
  isUsageExhaustedForScope,
  scopedWindowsOf,
  usageExhaustionResetMs,
} from "@soulstream/wire-schema/claude-account-usage";
import { isBlockedForScope, isScopeBlockActive } from "./selector.js";
import type {
  ClaudeAccountBlocksRecord,
  ClaudeAccountList,
  ClaudeAccountScope,
  ClaudeAccountView,
  ClaudeScopeBlockEntry,
} from "./types.js";

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function accountAvailableForScope(
  account: ClaudeAccountView,
  blocks: ClaudeAccountBlocksRecord | undefined,
  scope: ClaudeAccountScope,
  nowMs: number,
): boolean {
  if (!account.enabled) {
    return false;
  }
  if (account.auth_state !== "ok" && account.auth_state !== "idle") {
    return false;
  }
  return !isBlockedForScope(blocks, scope, nowMs) && !isUsageExhaustedForScope(account.usage, scope, nowMs);
}

function computeWeeklyRemainingForScope(
  account: ClaudeAccountView,
  scope: ClaudeAccountScope,
  nowMs: number,
): { remainingPercent: number; resetsAt: string | null } | null {
  if (account.stale || account.auth_state !== "ok") {
    return null;
  }

  const sevenDay = account.usage.seven_day;
  const scoped = scopedWindowsOf(account.usage).find((window) => window.key === scope);

  if (scope === "all") {
    const used = effectiveWindowUsedPercent(sevenDay, nowMs);
    if (used === null || !sevenDay) {
      return null;
    }
    return {
      remainingPercent: clampPercent(100 - used),
      resetsAt: sevenDay.resets_at,
    };
  }

  // 모델 범위 scope: seven_day와 전용 창이 있으면 둘 다 통과해야 한다
  const candidates: Array<{ remaining: number; resetsAt: string | null }> = [];
  const sevenUsed = effectiveWindowUsedPercent(sevenDay, nowMs);
  if (sevenUsed !== null && sevenDay) {
    candidates.push({
      remaining: clampPercent(100 - sevenUsed),
      resetsAt: sevenDay.resets_at,
    });
  }
  const scopedUsed = effectiveWindowUsedPercent(scoped, nowMs);
  if (scopedUsed !== null && scoped) {
    candidates.push({
      remaining: clampPercent(100 - scopedUsed),
      resetsAt: scoped.resets_at,
    });
  }

  if (candidates.length === 0) {
    return null;
  }

  // Bottleneck is the minimum remaining percent across applicable weekly windows
  let bottleneck = candidates[0]!;
  for (const item of candidates.slice(1)) {
    if (item.remaining < bottleneck.remaining) {
      bottleneck = item;
    } else if (item.remaining === bottleneck.remaining && !bottleneck.resetsAt && item.resetsAt) {
      bottleneck = item;
    }
  }

  return {
    remainingPercent: bottleneck.remaining,
    resetsAt: bottleneck.resetsAt ?? scoped?.resets_at ?? sevenDay?.resets_at ?? null,
  };
}

export function computeEarliestAvailableAt(
  accounts: Array<Pick<ClaudeAccountView, "id" | "enabled" | "auth_state" | "usage">>,
  blocksByAccount: Record<string, ClaudeAccountBlocksRecord | undefined>,
  scope: ClaudeAccountScope | readonly string[],
  nowMs: number,
): string | null {
  let earliestMs = Number.POSITIVE_INFINITY;
  let earliestIso: string | null = null;

  for (const account of accounts) {
    if (!account.enabled) {
      continue;
    }
    if (account.auth_state !== "ok" && account.auth_state !== "idle") {
      continue;
    }
    const blocks = blocksByAccount[account.id];
    const blocked = isBlockedForScope(blocks, scope, nowMs);
    const exhausted = isUsageExhaustedForScope(account.usage, scope, nowMs);
    if (!blocked && !exhausted) {
      continue;
    }

    const activeEntries: ClaudeScopeBlockEntry[] = [];
    for (const key of new Set(["all", ...(typeof scope === "string" ? [scope] : scope)])) {
      const entry = blocks?.[key];
      if (entry && isScopeBlockActive(entry, nowMs)) {
        activeEntries.push(entry);
      }
    }

    // If any applicable active block has resets_at === null (indefinite), this account's unblock time is unknown
    let hasUnknownReset = false;
    let accountMaxMs = Number.NEGATIVE_INFINITY;

    for (const entry of activeEntries) {
      if (entry.resets_at === null) {
        hasUnknownReset = true;
        break;
      }
      const parsedMs = Date.parse(entry.resets_at);
      if (!Number.isFinite(parsedMs)) {
        hasUnknownReset = true;
        break;
      }
      if (parsedMs > accountMaxMs) {
        accountMaxMs = parsedMs;
      }
    }

    const usageResetMs = exhausted ? usageExhaustionResetMs(account.usage, scope, nowMs) : null;
    if (hasUnknownReset || (exhausted && usageResetMs === null)) {
      continue;
    }
    if (usageResetMs !== null) accountMaxMs = Math.max(accountMaxMs, usageResetMs);

    if (accountMaxMs < earliestMs) {
      earliestMs = accountMaxMs;
      earliestIso = new Date(accountMaxMs).toISOString();
    }
  }

  return earliestIso;
}

export function pickBestAccountForScope(
  accounts: ClaudeAccountView[],
  blocksByAccount: Record<string, ClaudeAccountBlocksRecord | undefined>,
  scope: ClaudeAccountScope,
  nowMs: number,
): {
  account: ClaudeAccountView;
  remainingPercent: number;
  resetsAt: string | null;
} | null {
  let best: {
    account: ClaudeAccountView;
    remainingPercent: number;
    resetsAt: string | null;
  } | null = null;

  for (const account of accounts) {
    if (!accountAvailableForScope(account, blocksByAccount[account.id], scope, nowMs)) {
      continue;
    }
    const weekly = computeWeeklyRemainingForScope(account, scope, nowMs);
    if (!weekly) {
      continue;
    }
    if (!best || weekly.remainingPercent > best.remainingPercent) {
      best = {
        account,
        remainingPercent: weekly.remainingPercent,
        resetsAt: weekly.resetsAt,
      };
    }
  }

  return best;
}

export function computePoolSummary(
  accounts: ClaudeAccountView[],
  blocksByAccount: Record<string, ClaudeAccountBlocksRecord | undefined>,
  scope: ClaudeAccountScope,
  nowMs: number,
): ClaudeAccountPool {
  const enabledAccounts = accounts.filter((acc) => acc.enabled);
  const total_count = enabledAccounts.length;

  const availableAccounts = enabledAccounts.filter((acc) =>
    accountAvailableForScope(acc, blocksByAccount[acc.id], scope, nowMs),
  );
  const available_count = availableAccounts.length;

  const best = pickBestAccountForScope(accounts, blocksByAccount, scope, nowMs);

  const earliest_available_at =
    available_count === 0
      ? computeEarliestAvailableAt(accounts, blocksByAccount, scope, nowMs)
      : null;

  return {
    total_count,
    available_count,
    best_weekly_remaining_percent: best ? best.remainingPercent : null,
    best_weekly_resets_at: best ? best.resetsAt : null,
    earliest_available_at,
  };
}

function scopedKeys(
  accounts: readonly ClaudeAccountView[],
  blocksByAccount: Record<string, ClaudeAccountBlocksRecord | undefined>,
): string[] {
  const keys = accounts.flatMap((account) => [
    ...scopedWindowsOf(account.usage).map((window) => window.key),
    ...Object.keys(blocksByAccount[account.id] ?? {}),
  ]);
  return [...new Set(keys)].filter((key) => key !== "all");
}

export function computeScopedPools(
  accounts: ClaudeAccountView[],
  blocksByAccount: Record<string, ClaudeAccountBlocksRecord | undefined>,
  nowMs: number,
): Record<string, ClaudeAccountPool> {
  return Object.fromEntries(scopedKeys(accounts, blocksByAccount).map((key) =>
    [key, computePoolSummary(accounts, blocksByAccount, key, nowMs)]));
}

/** 창 key마다 가장 여유 있는 계정의 모델 범위 창. */
export function pickBestScopedWindows(
  accounts: ClaudeAccountView[],
  blocksByAccount: Record<string, ClaudeAccountBlocksRecord | undefined>,
  nowMs: number,
): ClaudeAccountScopedWindow[] {
  return scopedKeys(accounts, blocksByAccount).flatMap((key) => {
    const best = pickBestAccountForScope(accounts, blocksByAccount, key, nowMs);
    return scopedWindowsOf(best?.account.usage).find((window) => window.key === key) ?? [];
  });
}

function isoToEpochSeconds(iso: string | null | undefined): number | null {
  if (!iso) {
    return null;
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return null;
  }
  return Math.floor(ms / 1000);
}

export function claudeLimitsFromAccountPool(params: {
  accountList: ClaudeAccountList;
  bestGeneralAccount: ClaudeAccountView | null;
  bestScopedWindows: readonly ClaudeAccountScopedWindow[];
  source?: string;
}): ProviderLimits {
  const { accountList, bestGeneralAccount, bestScopedWindows } = params;
  const source = params.source ?? ANTHROPIC_USAGE_URL;
  const quotas: ProviderQuota[] = [];

  let shortUsedPercent: number | null = null;
  let shortWindowMinutes: number | null = null;
  let shortResetAt: number | null = null;
  let weeklyUsedPercent: number | null = null;
  let weeklyResetAt: number | null = null;

  if (bestGeneralAccount?.usage.five_hour) {
    const fiveHour = bestGeneralAccount.usage.five_hour;
    const usedPct = clampPercent(fiveHour.used_percent);
    const resetEpoch = isoToEpochSeconds(fiveHour.resets_at);
    shortUsedPercent = usedPct;
    shortWindowMinutes = 300;
    shortResetAt = resetEpoch;
    quotas.push({
      id: "claude:five_hour",
      label: "5시간",
      window: "5h",
      unit: null,
      used: null,
      remaining: null,
      limit: null,
      usedPercent: usedPct,
      remainingPercent: clampPercent(100 - usedPct),
      resetAt: resetEpoch,
      model: null,
      source,
    });
  }

  if (bestGeneralAccount?.usage.seven_day) {
    const sevenDay = bestGeneralAccount.usage.seven_day;
    const usedPct = clampPercent(sevenDay.used_percent);
    const resetEpoch = isoToEpochSeconds(sevenDay.resets_at);
    weeklyUsedPercent = usedPct;
    weeklyResetAt = resetEpoch;
    quotas.push({
      id: "claude:seven_day",
      label: "7일",
      window: "7d",
      unit: null,
      used: null,
      remaining: null,
      limit: null,
      usedPercent: usedPct,
      remainingPercent: clampPercent(100 - usedPct),
      resetAt: resetEpoch,
      model: null,
      source,
    });
  }

  for (const scoped of bestScopedWindows) {
    const usedPct = clampPercent(scoped.used_percent);
    quotas.push({
      id: `claude:weekly_scoped:${scoped.key}`,
      label: scoped.label,
      window: "7d",
      unit: null,
      used: null,
      remaining: null,
      limit: null,
      usedPercent: usedPct,
      remainingPercent: clampPercent(100 - usedPct),
      resetAt: isoToEpochSeconds(scoped.resets_at),
      model: scoped.label,
      source,
    });
  }

  const observedAt =
    bestGeneralAccount?.observed_at ??
    accountList.accounts.find((acc) => acc.observed_at !== null)?.observed_at ??
    null;

  const planType =
    bestGeneralAccount?.plan ??
    accountList.accounts[0]?.plan ??
    null;

  return {
    status: accountList.accounts.length > 0 ? "auto" : "not_configured",
    source: accountList.accounts.length > 0 ? source : "none",
    sourceKind: accountList.accounts.length > 0 ? "remote" : undefined,
    observedAt,
    weeklyTokens: null,
    monthlyTokens: null,
    sessionTokens: null,
    weeklyUsedPercent,
    weeklyResetAt,
    shortUsedPercent,
    shortWindowMinutes,
    shortResetAt,
    planType,
    quotas,
    mode: "pool",
    accounts: accountList.accounts,
    pool: accountList.pool,
    scoped_pools: accountList.scoped_pools,
  };
}
