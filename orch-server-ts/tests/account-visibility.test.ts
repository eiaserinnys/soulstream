import { expect, it } from "vitest";
import { projectProviderUsageForScope } from "../src/usage/account_visibility.js";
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
