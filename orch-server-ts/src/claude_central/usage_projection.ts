import type { UsageSummaryClaudeAccount } from "../usage/provider_usage_wire.js";

import type {
  ClaudeAccountPool,
  ClaudeAccountUsage,
} from "@soulstream/wire-schema";
import {
  effectiveWindowUsedPercent,
  isUsageExhaustedForScope,
  parseClaudeScopedWindows,
  parseClaudeUsageWindow,
  scopedWindowsOf,
  usageExhaustionResetMs,
} from "@soulstream/wire-schema/claude-account-usage";

export function emptyCentralUsage(): ClaudeAccountUsage {
  return { five_hour: null, seven_day: null, scoped: [] };
}

export function parseCentralUsagePayload(payload: unknown): ClaudeAccountUsage {
  if (!payload || typeof payload !== "object") return emptyCentralUsage();
  const obj = payload as Record<string, unknown>;
  return {
    five_hour: parseClaudeUsageWindow(obj.five_hour ?? obj.fiveHour),
    seven_day: parseClaudeUsageWindow(obj.seven_day ?? obj.sevenDay),
    scoped: parseClaudeScopedWindows(payload),
  };
}

// Carry snapshot-local blocks through viewer projection without serializing them.
export const runtimePoolBlocks = Symbol("runtime Claude pool blocks");

export function normalizePoolAccount(account: UsageSummaryClaudeAccount) {
  return {
    ...account,
    usage: {
      five_hour: parseClaudeUsageWindow(account.usage.five_hour),
      seven_day: parseClaudeUsageWindow(account.usage.seven_day),
      scoped: [...(account.usage.scoped ?? [])],
    },
  };
}

export type ClaudeCentralSummaryAccount = {
  readonly id: string;
  readonly enabled: boolean;
  readonly auth_state: "ok" | "idle" | "logging_in" | "needs_relogin";
  readonly blocked?: { readonly scope: string; readonly until: string | null } | null;
  readonly [runtimePoolBlocks]?: ReadonlyMap<string, string | null>;
  readonly stale?: boolean;
  readonly usage: ClaudeAccountUsage;
};

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

// No matching block is undefined. An active block with no known end is null.
function activeBlockEnd(account: ClaudeCentralSummaryAccount, scope: string, nowMs: number) {
  const observed = account.blocked;
  const runtime = account[runtimePoolBlocks];
  const deadlines = [
    observed && (observed.scope === "all" || observed.scope === scope) ? observed.until : undefined,
    runtime?.get("all"),
    runtime?.get(scope),
  ];
  let latest: number | undefined;
  for (const deadline of deadlines) {
    if (deadline === undefined) continue;
    if (deadline === null) return null;
    const end = Date.parse(deadline);
    if (!Number.isFinite(end)) return null;
    if (end > nowMs && (latest === undefined || end > latest)) latest = end;
  }
  return latest;
}

function usable(account: ClaudeCentralSummaryAccount) {
  return account.enabled && (account.auth_state === "ok" || account.auth_state === "idle");
}

function accountAvailableForScope(
  account: ClaudeCentralSummaryAccount,
  scope: string,
  nowMs: number,
): boolean {
  if (!usable(account) || activeBlockEnd(account, scope, nowMs) !== undefined) return false;
  return !isUsageExhaustedForScope(account.usage, scope, nowMs);
}

function weeklyRemainingForScope(
  account: ClaudeCentralSummaryAccount,
  scope: string,
  nowMs: number,
): { remainingPercent: number; resetsAt: string | null } | null {
  if (account.stale || account.auth_state !== "ok") return null;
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
    if (!usable(account)) continue;
    const blockEnd = activeBlockEnd(account, scope, nowMs);
    if (blockEnd === null) continue;
    const exhausted = isUsageExhaustedForScope(account.usage, scope, nowMs);
    if (!exhausted && blockEnd === undefined) continue;
    const usageEnd = exhausted ? usageExhaustionResetMs(account.usage, scope, nowMs) : null;
    if (exhausted && usageEnd === null) continue;
    const resetMs = Math.max(blockEnd ?? 0, usageEnd ?? 0);
    if (resetMs < earliestMs) {
      earliestMs = resetMs;
      earliestIso = new Date(resetMs).toISOString();
    }
  }
  return earliestIso;
}

export function bestAccountForScope<Account extends ClaudeCentralSummaryAccount>(
  accounts: readonly Account[],
  scope: string,
  nowMs: number,
) {
  let best: { account: Account; remainingPercent: number; resetsAt: string | null } | null = null;
  for (const account of accounts) {
    if (!accountAvailableForScope(account, scope, nowMs)) continue;
    const weekly = weeklyRemainingForScope(account, scope, nowMs);
    if (weekly && (!best || weekly.remainingPercent > best.remainingPercent)) best = { account, ...weekly };
  }
  return best;
}

export function computeCentralPoolSummary(
  accounts: readonly ClaudeCentralSummaryAccount[],
  scope: string,
  nowMs: number,
): ClaudeAccountPool {
  const enabledAccounts = accounts.filter((account) => account.enabled);
  const availableAccounts = enabledAccounts.filter((account) =>
    accountAvailableForScope(account, scope, nowMs));

  const best = bestAccountForScope(accounts, scope, nowMs);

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
  const keys = accounts.flatMap((account) => [
    ...scopedWindowsOf(account.usage).map((window) => window.key),
    ...[...(account[runtimePoolBlocks]?.keys() ?? [])].filter(key => key !== "all"),
    ...(account.blocked && account.blocked.scope !== "all" ? [account.blocked.scope] : []),
  ]);
  return Object.fromEntries([...new Set(keys)].map((key) =>
    [key, computeCentralPoolSummary(accounts, key, nowMs)]));
}
