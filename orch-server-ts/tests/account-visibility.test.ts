import { expect, it } from "vitest";
import { projectProviderUsageForScope, providerResponse } from "../src/usage/account_visibility.js";
import type { UsageSummaryProvider } from "../src/usage/usage_summary_service.js";

const usage: UsageSummaryProvider = {
  status: "auto",
  mode: "pool",
  stale: false,
  fetchedAt: null,
  weeklyRemainingPercent: 99,
  shortRemainingPercent: 99,
  weeklyResetAt: 1,
  shortResetAt: 1,
  quotas: [],
  accounts: ["a", "b"].map((id) => ({
    id,
    email: id + "@example.org",
    enabled: true,
    auth_state: "ok",
    priority: null,
    plan: null,
    observed_at: null,
    blocked: null,
    active_sessions: 0,
    usage: {
      five_hour: null,
      seven_day: { used_percent: id === "a" ? 60 : 1, resets_at: "2030-01-01T00:00:00Z" },
    },
  })),
};
it("recomputes pool and quotas without the denied account", () => {
  const result = projectProviderUsageForScope(
    usage,
    "claude",
    "local",
    {
      useScope: () => ({ kind: "all_except", deniedAccountIds: ["b"] }),
      canSetUp: () => false,
    },
    0,
  );
  expect(result).toMatchObject({
    pool: { total_count: 1 },
    weeklyRemainingPercent: 40,
    weeklyResetAt: 1893456000,
    shortRemainingPercent: null,
  });
  expect(JSON.stringify(result)).not.toContain("b@example.org");
  expect(result.accounts).toMatchObject([{ id: "a", can_use: true, can_manage: false }]);
});

const visible = usage.accounts![0]!;
const until = "2030-01-01T00:00:00.000Z";
function project(account: typeof visible) {
  return projectProviderUsageForScope(
    { ...usage, accounts: [account, usage.accounts![1]!] },
    "claude",
    "local",
    { useScope: () => ({ kind: "accounts", accountIds: ["a"] }), canSetUp: () => false },
    0,
  );
}

it("counts idle accounts without using their weekly figures", () => {
  expect(project({ ...visible, auth_state: "idle" })).toMatchObject({
    pool: { available_count: 1, best_weekly_remaining_percent: null },
    weeklyRemainingPercent: null,
    quotas: [],
  });
});

it("combines active blocks with usage resets and distinguishes scoped blocks", () => {
  const blocked = project({ ...visible, blocked: { scope: "all", until } });
  expect(blocked.pool).toMatchObject({ available_count: 0, earliest_available_at: until });
  expect(blocked.quotas).toEqual([]);
  const scoped = project({ ...visible, blocked: { scope: "mike", until } });
  expect(scoped.pool?.available_count).toBe(1);
  expect(scoped.scoped_pools?.mike).toMatchObject({ available_count: 0, earliest_available_at: until });
  const later = "2031-01-01T00:00:00.000Z";
  expect(
    project({
      ...visible,
      blocked: { scope: "all", until },
      usage: {
        ...visible.usage,
        five_hour: { used_percent: 100, resets_at: later },
      },
    }).pool?.earliest_available_at,
  ).toBe(later);
});

it("returns the client quota IDs and windows from visible accounts only", () => {
  const result = project({
    ...visible,
    usage: {
      ...visible.usage,
      five_hour: { used_percent: 30, resets_at: until },
      scoped: [{ key: "mike", label: "Mike", used_percent: 75, resets_at: until }],
    },
  });
  expect(result.quotas).toMatchObject([
    { id: "claude:five_hour", window: "5h", remainingPercent: 70 },
    { id: "claude:seven_day", window: "7d", remainingPercent: 40 },
    {
      id: "claude:weekly_scoped:mike",
      window: "7d",
      model: "Mike",
      remainingPercent: 25,
      resetAt: 1893456000,
    },
  ]);
  expect(result.scoped_pools?.mike?.best_weekly_remaining_percent).toBe(25);
});

it("preserves visible provider quota fields and clears hidden provider metadata", async () => {
  const quota = {
    id: "weekly", label: "Weekly", window: "7d", model: null, resetAt: 1,
    remainingPercent: 80, usedPercent: 20, unit: "tokens", used: 20, remaining: 80, limit: 100,
  };
  const raw = {
    status: "auto", source: "/local/usage.json", sourceKind: "rollout",
    observedAt: until, planType: "pro", weeklyUsedPercent: 20, weeklyResetAt: 1,
    shortUsedPercent: null, shortResetAt: null, quotas: [quota],
  };
  const reply = { request: {} } as Parameters<typeof providerResponse>[0];
  const resolve = async () => ({
    useScope: () => ({ kind: "accounts" as const, accountIds: ["node:visible"] }),
    canSetUp: () => false,
  });
  expect(await providerResponse(reply, resolve, "visible", raw, "codex"))
    .toMatchObject({ planType: "pro", quotas: [quota] });
  expect(await providerResponse(reply, resolve, "hidden", raw, "codex"))
    .toMatchObject({ source: null, sourceKind: "unknown", observedAt: null, planType: null, quotas: [] });
});

it("uses the visible Claude account's plan and observation in the provider response", async () => {
  const visibleAt = "2026-01-01T00:00:00Z";
  const hiddenAt = "2026-02-02T02:02:02Z";
  const raw = {
    ...usage,
    planType: "max_20x",
    observedAt: hiddenAt,
    weeklyUsedPercent: 1,
    shortUsedPercent: null,
    pool: null,
    accounts: [
      { ...usage.accounts![0]!, plan: "pro", observed_at: visibleAt },
      { ...usage.accounts![1]!, plan: "max_20x", observed_at: hiddenAt },
    ],
  };
  const reply = { request: {} } as Parameters<typeof providerResponse>[0];
  const resolve = async () => ({
    useScope: () => ({ kind: "accounts" as const, accountIds: ["a"] }),
    canSetUp: () => false,
  });
  const result = await providerResponse(reply, resolve, "local", raw, "claude");
  expect(result).toMatchObject({
    planType: "pro",
    observedAt: visibleAt,
    weeklyUsedPercent: 60,
    quotas: [{ id: "claude:seven_day", usedPercent: 60, remainingPercent: 40 }],
  });
  expect(JSON.stringify(result)).not.toContain("max_20x");
  expect(JSON.stringify(result)).not.toContain(hiddenAt);
});

it("omits credential fingerprints on both public admin usage routes", async () => {
  const sample = { status: "auto", credentialFingerprint: "private" };
  expect(await providerResponse({} as never, undefined, "node", sample, "codex")).toEqual({ status: "auto" });
  expect(await providerResponse({} as never, undefined, "node", { providers: { codex: sample } }))
    .toEqual({ providers: { codex: { status: "auto" } } });
});
