import type { runtimePoolBlocks } from "../claude_central/usage_projection.js";
import type { ClaudeAccountScopedWindow } from "@soulstream/wire-schema";

import type {
  UsageSummaryProviderName,
  UsageSummaryQuota,
} from "./usage_summary_service.js";

export type UsageSummaryClaudeAccount = {
  readonly [runtimePoolBlocks]?: ReadonlyMap<string, string | null>;
  readonly can_use?: boolean;
  readonly can_manage?: boolean;
  readonly id: string;
  readonly email: string;
  readonly plan: string | null;
  readonly enabled: boolean;
  readonly priority: number | null;
  readonly auth_state: "ok" | "idle" | "needs_relogin" | "logging_in";
  /** "central"이면 중앙 풀 계정. 없으면 로컬 계정으로 본다. */
  readonly source?: "central" | "local";
  readonly usage: {
    readonly five_hour: unknown;
    readonly seven_day: unknown;
    readonly scoped?: readonly ClaudeAccountScopedWindow[];
  };
  readonly observed_at: string | null;
  readonly blocked: { readonly until: string | null; readonly scope: string } | null;
  readonly active_sessions: number;
};

export type UsageSummaryClaudeAccountPool = {
  readonly available_count: number;
  readonly total_count: number;
  readonly best_weekly_remaining_percent: number | null;
  readonly best_weekly_resets_at: string | null;
  readonly earliest_available_at: string | null;
};

export type ProviderLimits = {
  readonly unavailable?: true;
  readonly credentialFingerprint?: string | null;
  readonly status: "auto" | "not_configured" | "error";
  readonly source?: string | null;
  readonly sourceKind?: "remote" | "rollout" | "unknown";
  readonly observedAt?: string | null;
  readonly planType?: string | null;
  readonly weeklyUsedPercent: number | null;
  readonly weeklyResetAt: number | null;
  readonly shortUsedPercent: number | null;
  readonly shortResetAt: number | null;
  readonly quotas: readonly UsageSummaryQuota[];
  readonly mode?: "legacy" | "pool";
  readonly accounts?: readonly UsageSummaryClaudeAccount[];
  readonly pool?: UsageSummaryClaudeAccountPool | null;
  readonly scoped_pools?: Readonly<Record<string, UsageSummaryClaudeAccountPool>>;
};

export type ProviderUsageSnapshot = {
  readonly providers: Readonly<Record<UsageSummaryProviderName, ProviderLimits>>;
};

export const NOT_CONFIGURED_PROVIDER_LIMITS: ProviderLimits = {
  status: "not_configured",
  weeklyUsedPercent: null,
  weeklyResetAt: null,
  shortUsedPercent: null,
  shortResetAt: null,
  quotas: [],
};

export function parseProviderUsageSnapshot(value: unknown): ProviderUsageSnapshot {
  const record = requiredRecord(value, "provider usage snapshot");
  const providers = requiredRecord(record.providers, "provider usage providers");
  return {
    providers: {
      claude: parseProviderLimits(providers.claude, "claude"),
      codex: parseProviderLimits(providers.codex, "codex"),
      antigravity: providers.antigravity === undefined
        ? NOT_CONFIGURED_PROVIDER_LIMITS
        : parseProviderLimits(providers.antigravity, "antigravity"),
      opencode_go: providers.opencode_go === undefined
        ? NOT_CONFIGURED_PROVIDER_LIMITS
        : parseProviderLimits(providers.opencode_go, "opencode_go"),
    },
  };
}

export function parseProviderLimits(value: unknown, provider: string): ProviderLimits {
  const record = requiredRecord(value, `${provider} limits`);
  const status = record.status;
  if (status !== "auto" && status !== "not_configured" && status !== "error") {
    throw new Error(`${provider} limits status is invalid`);
  }
  if (!Array.isArray(record.quotas)) throw new Error(`${provider} limits quotas must be an array`);
  return {
    status,
    ...(record.unavailable === true ? { unavailable: true as const } : {}),
    credentialFingerprint: typeof record.credentialFingerprint === "string" ? record.credentialFingerprint : null,
    source: typeof record.source === "string" ? record.source : null,
    sourceKind: record.sourceKind === "remote" || record.sourceKind === "rollout"
      ? record.sourceKind : "unknown",
    observedAt: typeof record.observedAt === "string" ? record.observedAt : null,
    planType: typeof record.planType === "string" ? record.planType : null,
    weeklyUsedPercent: nullableNumber(record.weeklyUsedPercent, `${provider}.weeklyUsedPercent`),
    weeklyResetAt: nullableNumber(record.weeklyResetAt, `${provider}.weeklyResetAt`),
    shortUsedPercent: nullableNumber(record.shortUsedPercent, `${provider}.shortUsedPercent`),
    shortResetAt: nullableNumber(record.shortResetAt, `${provider}.shortResetAt`),
    quotas: record.quotas.map((quota, index) => parseQuota(quota, provider, index)),
    ...(provider === "claude" ? parseClaudeAccountFields(record) : {}),
  };
}

function parseClaudeAccountFields(record: Record<string, unknown>): Pick<
  ProviderLimits,
  "mode" | "accounts" | "pool" | "scoped_pools"
> | Record<string, never> {
  const keys = ["mode", "accounts", "pool", "scoped_pools"] as const;
  if (!keys.some((key) => Object.hasOwn(record, key))) return {};
  if (record.mode !== "legacy" && record.mode !== "pool") {
    throw new Error("claude account pool mode is invalid");
  }
  if (!Array.isArray(record.accounts)) throw new Error("claude accounts must be an array");
  return {
    mode: record.mode,
    accounts: record.accounts.map(parseClaudeAccount),
    pool: parseAccountPool(record.pool, "claude pool"),
    scoped_pools: parseScopedPools(record.scoped_pools),
  };
}

function parseClaudeAccount(value: unknown): UsageSummaryClaudeAccount {
  const record = requiredRecord(value, "claude account");
  if (typeof record.enabled !== "boolean") throw new Error("claude account enabled must be a boolean");
  if (
    record.auth_state !== "ok" && record.auth_state !== "idle"
    && record.auth_state !== "needs_relogin" && record.auth_state !== "logging_in"
  ) throw new Error("claude account auth_state is invalid");
  if (record.blocked !== null) {
    const blocked = requiredRecord(record.blocked, "claude account blocked");
    if (typeof blocked.scope !== "string" || blocked.scope === "") {
      throw new Error("claude account blocked scope is invalid");
    }
    if (blocked.until !== null && typeof blocked.until !== "string") {
      throw new Error("claude account blocked until is invalid");
    }
  }
  return withScopedUsage(record) as unknown as UsageSummaryClaudeAccount;
}

/** 모르는 사용량 칸은 버린다. scoped를 보내지 않는 워커는 빈 목록이다. */
function withScopedUsage(account: Record<string, unknown>): Record<string, unknown> {
  const usage = account.usage;
  if (typeof usage !== "object" || usage === null) return account;
  const { five_hour, seven_day, scoped } = usage as Record<string, unknown>;
  return {
    ...account,
    usage: { five_hour, seven_day, scoped: Array.isArray(scoped) ? scoped : [] },
  };
}

function parseScopedPools(value: unknown): Record<string, UsageSummaryClaudeAccountPool> {
  if (value === undefined || value === null) return {};
  const record = requiredRecord(value, "claude scoped_pools");
  return Object.fromEntries(Object.entries(record).flatMap(([key, entry]) => {
    const pool = parseAccountPool(entry, `claude scoped_pools.${key}`);
    return pool === null ? [] : [[key, pool]];
  }));
}

function parseAccountPool(
  value: unknown,
  label: string,
): UsageSummaryClaudeAccountPool | null {
  if (value === null) return null;
  const record = requiredRecord(value, label);
  return {
    available_count: requiredNumber(record.available_count, `${label}.available_count`),
    total_count: requiredNumber(record.total_count, `${label}.total_count`),
    best_weekly_remaining_percent: nullableNumber(
      record.best_weekly_remaining_percent,
      `${label}.best_weekly_remaining_percent`,
    ),
    best_weekly_resets_at: nullableString(record.best_weekly_resets_at, `${label}.best_weekly_resets_at`),
    earliest_available_at: nullableString(record.earliest_available_at, `${label}.earliest_available_at`),
  };
}

function parseQuota(value: unknown, provider: string, index: number): UsageSummaryQuota {
  const record = requiredRecord(value, `${provider}.quotas[${index}]`);
  return {
    source: typeof record.source === "string" ? record.source : null,
    purpose: record.purpose === "execution" || record.purpose === "code_review"
      ? record.purpose : "other",
    id: requiredWireString(record.id, `${provider}.quotas[${index}].id`),
    label: requiredWireString(record.label, `${provider}.quotas[${index}].label`),
    window: nullableString(record.window, `${provider}.quotas[${index}].window`),
    model: nullableString(record.model, `${provider}.quotas[${index}].model`),
    remainingPercent: nullableNumber(
      record.remainingPercent,
      `${provider}.quotas[${index}].remainingPercent`,
    ),
    usedPercent: nullableNumber(record.usedPercent ?? null, `${provider}.quotas[${index}].usedPercent`),
    unit: nullableString(record.unit ?? null, `${provider}.quotas[${index}].unit`),
    used: nullableNumber(record.used ?? null, `${provider}.quotas[${index}].used`),
    remaining: nullableNumber(record.remaining ?? null, `${provider}.quotas[${index}].remaining`),
    limit: nullableNumber(record.limit ?? null, `${provider}.quotas[${index}].limit`),
    resetAt: nullableNumber(record.resetAt, `${provider}.quotas[${index}].resetAt`),
  };
}

function requiredRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requiredWireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} must be a string`);
  return value;
}

function requiredNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} must be a finite number`);
  return value;
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new Error(`${label} must be a string or null`);
  return value;
}

function nullableNumber(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number or null`);
  }
  return value;
}
