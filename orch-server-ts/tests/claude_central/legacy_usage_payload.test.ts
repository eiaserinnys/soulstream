import { describe, expect, it } from "vitest";

import { parseProviderUsageSnapshot } from "../../src/usage/provider_usage_wire.js";

const limits = {
  status: "auto",
  weeklyUsedPercent: null,
  weeklyResetAt: null,
  shortUsedPercent: null,
  shortResetAt: null,
  quotas: [],
};

describe("usage reported by an older worker", () => {
  it("reads name-specific fields without throwing and drops the unknown pool", () => {
    const pool = {
      available_count: 0,
      total_count: 1,
      best_weekly_remaining_percent: null,
      best_weekly_resets_at: null,
      earliest_available_at: null,
    };
    const snapshot = parseProviderUsageSnapshot({
      providers: {
        claude: {
          ...limits,
          mode: "pool",
          accounts: [{
            id: "account-1",
            enabled: true,
            auth_state: "ok",
            usage: {
              five_hour: null,
              seven_day: null,
              fable_weekly: { used_percent: 100, resets_at: null },
              later_field: 1,
            },
            blocked: { until: null, scope: "fable" },
          }],
          pool,
          fable_pool: pool,
        },
        codex: limits,
      },
    });

    const claude = snapshot.providers.claude;
    expect(claude.accounts?.[0]?.usage).toEqual({ five_hour: null, seven_day: null, scoped: [] });
    expect(claude.accounts?.[0]?.blocked).toEqual({ until: null, scope: "fable" });
    expect(claude.scoped_pools).toEqual({});
    expect(claude).not.toHaveProperty("fable_pool");
  });
});
