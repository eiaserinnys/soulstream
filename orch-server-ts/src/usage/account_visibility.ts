import { allowsAccount } from "@soulstream/wire-schema/account-scope";
import { parseClaudeUsageWindow, scopedWindowsOf } from "@soulstream/wire-schema/claude-account-usage";
import {
  computeCentralPoolSummary,
  computeCentralScopedPools,
  bestAccountForScope,
} from "../claude_central/usage_projection.js";
import { accountKey, type createBackendPermissionResolver } from "../session/backend_permission.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { NOT_CONFIGURED_PROVIDER_LIMITS, parseProviderLimits } from "./provider_usage_wire.js";
import {
  summarizeProvider,
  type UsageSummaryProvider,
  type UsageSummaryProviderName,
  type UsageSummarySnapshot,
} from "./usage_summary_service.js";

export type UsageAccess = Pick<
  Awaited<ReturnType<ReturnType<typeof createBackendPermissionResolver>>>,
  "useScope" | "canSetUp"
>;

export function claudePermissions(access: UsageAccess, id: string, scope = access.useScope("claude")) {
  return { can_use: allowsAccount(scope, id), can_manage: access.canSetUp("claude", id) };
}

export function projectProviderUsageForScope(
  usage: UsageSummaryProvider,
  backend: UsageSummaryProviderName,
  node: string,
  access: UsageAccess | "admin",
  now: number,
  useOnly = false,
): UsageSummaryProvider {
  if (access === "admin" || backend === "opencode_go") return usage;
  const scope = access.useScope(backend);
  const { authRequired: _auth, limitRejectedUntil: _limit, unavailable: _unavailable, ...baseline } = usage;
  const empty = {
    ...baseline,
    can_use: false,
    can_manage: false,
    source: null,
    sourceKind: "unknown" as const,
    observedAt: null,
    planType: null,
    accounts: [],
    pool: null,
    scoped_pools: {},
    quotas: [],
    weeklyRemainingPercent: null,
    weeklyResetAt: null,
    shortRemainingPercent: null,
    shortResetAt: null,
  };
  if (backend !== "claude" || usage.mode !== "pool") {
    const key = backend === "claude" ? undefined : accountKey(backend, node);
    const can_use = key === undefined ? scope.kind === "all" : allowsAccount(scope, key);
    const can_manage = access.canSetUp(backend, key);
    const result = { ...(can_use || (!useOnly && can_manage) ? usage : empty), can_use, can_manage };
    return result;
  }
  const accounts = (usage.accounts ?? [])
    .map((a) => ({ ...a, ...claudePermissions(access, a.id, scope) }))
    .filter((a) => a.can_use || (!useOnly && a.can_manage));
  if (!accounts.length) return empty;
  const rows = accounts.map((a) => ({
    ...a,
    usage: {
      five_hour: parseClaudeUsageWindow(a.usage.five_hour),
      seven_day: parseClaudeUsageWindow(a.usage.seven_day),
      scoped: [...(a.usage.scoped ?? [])],
    },
  }));
  const scopedPools = computeCentralScopedPools(rows, now);
  const best = bestAccountForScope(rows, "all", now)?.account;
  const general = best?.usage;
  function quota(
    value: { used_percent: number; resets_at: string | null } | null | undefined,
    id: string, label: string, window: string, model: string | null = null,
  ) {
    if (!value) return null;
    const ms = Date.parse(value.resets_at ?? "");
    return {
      id, label, window, model, source: usage.source ?? null,
      remainingPercent: Math.min(100, Math.max(0, 100 - value.used_percent)),
      usedPercent: value.used_percent,
      unit: null,
      used: null,
      remaining: null,
      limit: null,
      resetAt: Number.isFinite(ms) ? Math.floor(ms / 1000) : null,
    };
  }
  const short = quota(general?.five_hour, "claude:five_hour", "5시간", "5h");
  const weekly = quota(general?.seven_day, "claude:seven_day", "7일", "7d");
  const scoped = Object.keys(scopedPools).map(key => {
    const best = bestAccountForScope(rows, key, now);
    const value = scopedWindowsOf(best?.account.usage).find(w => w.key === key);
    return value && quota(value, "claude:weekly_scoped:" + key, value.label, "7d", value.label);
  });
  return {
    ...usage,
    accounts,
    can_use: accounts.some(account => account.can_use),
    can_manage: accounts.some(account => account.can_manage),
    planType: best?.plan ?? accounts[0]?.plan ?? null,
    observedAt: best?.observed_at ?? accounts.find(account => account.observed_at !== null)?.observed_at ?? null,
    pool: computeCentralPoolSummary(rows, "all", now),
    scoped_pools: scopedPools,
    quotas: [short, weekly, ...scoped].filter(q => q != null),
    weeklyRemainingPercent: weekly?.remainingPercent ?? null,
    weeklyResetAt: weekly?.resetAt ?? null,
    shortRemainingPercent: short?.remainingPercent ?? null,
    shortResetAt: short?.resetAt ?? null,
  };
}

export type Viewer = (UsageAccess & { restricted?: boolean }) | "admin";
export type ResolveViewer = (request: FastifyRequest) => Promise<Viewer | null>;

export function projectSummary(
  snapshot: UsageSummarySnapshot,
  viewer: Viewer,
  now: number,
  useOnly = false,
): UsageSummarySnapshot {
  if (viewer === "admin") return snapshot;
  return {
    ...snapshot,
    nodes: snapshot.nodes.map((node) => {
      const providers = { ...node.providers };
      for (const backend of Object.keys(providers) as UsageSummaryProviderName[]) {
        const usage = providers[backend];
        if (usage)
          providers[backend] = projectProviderUsageForScope(
            usage,
            backend,
            node.nodeId,
            viewer,
            now,
            useOnly,
          );
      }
      return { ...node, providers };
    }),
  };
}

export async function accountResponse(
  reply: FastifyReply,
  resolve: ResolveViewer | undefined,
  data: unknown,
) {
  const viewer = resolve ? await resolve(reply.request) : "admin";
  if (!viewer) throw Object.assign(new Error("Authentication required"), { statusCode: 401 });
  if (viewer === "admin") return data;
  if (!isRecord(data) || data.mode === "legacy" || !Array.isArray(data.accounts)) {
    return viewer.useScope("claude").kind === "all" || viewer.canSetUp("claude")
      ? data
      : isRecord(data) && "profiles" in data
        ? { profiles: [] }
        : { mode: "legacy", accounts: [], pool: null };
  }
  const usage = summarizeProvider(
    { ...NOT_CONFIGURED_PROVIDER_LIMITS, mode: "pool", accounts: data.accounts },
    null,
    false,
  );
  const { accounts, pool, scoped_pools } = projectProviderUsageForScope(
    usage,
    "claude",
    "",
    viewer,
    Date.now(),
  );
  return {
    ...("deferred" in data ? { deferred: data.deferred } : {}),
    ...("success" in data ? { success: data.success } : {}),
    mode: data.mode,
    accounts,
    pool,
    scoped_pools,
  };
}

export async function providerResponse(
  reply: FastifyReply,
  resolve: ResolveViewer | undefined,
  node: string,
  data: unknown,
  provider?: string,
) {
  const viewer = resolve ? await resolve(reply.request) : "admin";
  if (!viewer) throw Object.assign(new Error("Authentication required"), { statusCode: 401 });
  if (viewer === "admin") {
    function publicSample(value: unknown) {
      if (!isRecord(value)) return value;
      const { credentialFingerprint: _private, ...sample } = value;
      return sample;
    }
    if (provider || !isRecord(data) || !isRecord(data.providers)) return publicSample(data);
    return { ...data, providers: Object.fromEntries(
      Object.entries(data.providers).map(([name, value]) => [name, publicSample(value)]),
    ) };
  }
  function project(name: string, value: unknown) {
    if (name === "opencode_go") return value;
    if (name !== "claude" && name !== "codex" && name !== "antigravity") throw new Error("Unknown provider");
    if (!viewer) throw new Error("Missing viewer");
    const usage = summarizeProvider(parseProviderLimits(value, name), null, false);
    const { weeklyRemainingPercent, shortRemainingPercent, fetchedAt, stale, ...rest } =
      projectProviderUsageForScope(usage, name, node, viewer, Date.now());
    return {
      ...rest,
      weeklyUsedPercent: weeklyRemainingPercent === null ? null : 100 - weeklyRemainingPercent,
      shortUsedPercent: shortRemainingPercent === null ? null : 100 - shortRemainingPercent,
    };
  }
  if (provider) return project(provider, data);
  if (!isRecord(data) || !isRecord(data.providers)) throw new Error("Missing provider usage");
  return {
    generatedAt: data.generatedAt,
    providers: Object.fromEntries(
      Object.entries(data.providers).map(([key, value]) => [key, project(key, value)]),
    ),
  };
}
