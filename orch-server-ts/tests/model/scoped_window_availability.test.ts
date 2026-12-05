import { describe, expect, it } from "vitest";

import {
  resolvePresetAvailability,
  type StaticModelPreset,
} from "../../src/model/model_preset_availability.js";
import type { UsageSummarySnapshot } from "../../src/usage/usage_summary_service.js";

const now = new Date("2031-03-01T00:00:00.000Z");
const reset = "2031-03-05T00:00:00.000Z";

function preset(name: "model-a" | "model-b"): StaticModelPreset {
  return {
    id: `preset-${name}`,
    label: `Preset ${name}`,
    backend: "claude",
    available: true,
    usage_provider: "claude",
    usage_model_id: name,
  };
}

const pool = (available: number) => ({
  available_count: available,
  total_count: 1,
  best_weekly_remaining_percent: available > 0 ? 60 : null,
  best_weekly_resets_at: null,
  earliest_available_at: available > 0 ? null : reset,
});

const summary: UsageSummarySnapshot = {
  generatedAt: now.toISOString(),
  collectedAt: now.toISOString(),
  nodes: [{
    nodeId: "node-1",
    fetchedAt: now.toISOString(),
    stale: false,
    staleSince: null,
    providers: {
      claude: {
        status: "auto",
        weeklyRemainingPercent: 60,
        weeklyResetAt: null,
        shortRemainingPercent: 60,
        shortResetAt: null,
        quotas: [],
        stale: false,
        fetchedAt: now.toISOString(),
        mode: "pool",
        accounts: [{
          id: "account-1",
          email: "one@example.test",
          plan: null,
          enabled: true,
          priority: null,
          auth_state: "ok",
          usage: {
            five_hour: null,
            seven_day: { used_percent: 40, resets_at: reset },
            scoped: [{ key: "model-a", label: "Model A", used_percent: 100, resets_at: reset }],
          },
          observed_at: now.toISOString(),
          blocked: null,
          active_sessions: 0,
        }],
        pool: pool(1),
        scoped_pools: { "model-a": pool(0) },
      },
      codex: null,
      antigravity: null,
      opencode_go: null,
    },
  }],
};

describe("pool availability with a model scoped window", () => {
  it("blocks only the preset whose scoped window is exhausted", () => {
    const first = resolvePresetAvailability("node-1", preset("model-a"), summary, now);
    const second = resolvePresetAvailability("node-1", preset("model-b"), summary, now);

    expect(first).toMatchObject({ available: false, resets_at: reset });
    expect(second).toMatchObject({ available: true });
    expect(first.account_pool?.accounts[0]?.remaining_percent).toBe(0);
    expect(second.account_pool?.accounts[0]?.remaining_percent).toBe(60);
  });
});
