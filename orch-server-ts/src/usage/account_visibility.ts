import { allowsAccount } from "@soulstream/wire-schema/account-scope";
import { effectiveWindowUsedPercent } from "@soulstream/wire-schema/claude-account-usage";
import {
  computeCentralPoolSummary,
  computeCentralScopedPools,
  parseCentralUsagePayload,
} from "../claude_central/usage_projection.js";
import { accountKey, type createBackendPermissionResolver } from "../session/backend_permission.js";
import type { UsageSummaryProvider, UsageSummaryProviderName } from "./usage_summary_service.js";
import type { FastifyRequest } from "fastify";
import type { UsageSummarySnapshot } from "./usage_summary_service.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { NOT_CONFIGURED_PROVIDER_LIMITS, parseProviderLimits } from "./provider_usage_wire.js";
import { summarizeProvider } from "./usage_summary_service.js";
import type { FastifyReply } from "fastify";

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
  const empty = {
    ...usage,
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
    auth_state: a.auth_state === "ok" ? ("ok" as const) : ("needs_relogin" as const),
    usage: parseCentralUsagePayload(a.usage),
  }));
  function best(id: "five_hour" | "seven_day") {
    let remainingPercent: number | null = null,
      resetAt: number | null = null;
    for (const row of rows) {
      if (!row.enabled || row.auth_state !== "ok") continue;
      const window = row.usage[id];
      const used = effectiveWindowUsedPercent(window, now);
      if (used === null || (remainingPercent !== null && 100 - used <= remainingPercent)) continue;
      remainingPercent = 100 - used;
      resetAt = window?.resets_at ? Date.parse(window.resets_at) / 1000 : null;
    }
    return {
      id,
      label: id === "five_hour" ? "5h" : "7d",
      window: id,
      model: null,
      remainingPercent,
      resetAt,
    };
  }
  const short = best("five_hour"),
    weekly = best("seven_day");
  return {
    ...usage,
    accounts,
    pool: computeCentralPoolSummary(rows, "all", now),
    scoped_pools: computeCentralScopedPools(rows, now),
    quotas: [short, weekly].filter((q) => q.remainingPercent !== null),
    weeklyRemainingPercent: weekly.remainingPercent,
    weeklyResetAt: weekly.resetAt,
    shortRemainingPercent: short.remainingPercent,
    shortResetAt: short.resetAt,
  };
}

export type Viewer = UsageAccess | "admin";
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
  if (viewer === "admin") return data;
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
