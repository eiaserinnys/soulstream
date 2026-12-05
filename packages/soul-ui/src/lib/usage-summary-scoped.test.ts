import { describe, expect, it } from "vitest";

import {
  providerQuotaSlots,
  weeklyUsageGauges,
  type UsageSummaryNode,
  type UsageSummaryProvider,
} from "./usage-summary";

function scoped(key: string, label: string, remainingPercent: number) {
  return {
    id: `claude:weekly_scoped:${key}`,
    label,
    window: "7d",
    model: label,
    remainingPercent,
    resetAt: null,
  };
}

const claude: UsageSummaryProvider = {
  status: "auto",
  weeklyRemainingPercent: 70,
  weeklyResetAt: null,
  shortRemainingPercent: 70,
  shortResetAt: null,
  quotas: [scoped("model-a", "Model A", 60), scoped("model-b", "Model B", 20)],
};

describe("third usage column with two scoped windows", () => {
  it("shows the window with the least remaining under the provider label", () => {
    expect(providerQuotaSlots(claude)[2]).toMatchObject({
      kind: "scoped",
      label: "Model B",
      usedPercent: 80,
      sevenDay: true,
    });
  });

  it("uses the same window for the summary gauge", () => {
    const node: UsageSummaryNode = {
      nodeId: "node-1",
      fetchedAt: null,
      stale: false,
      staleSince: null,
      providers: { claude, codex: null, antigravity: null, opencode_go: null },
    };

    expect(weeklyUsageGauges(node)[1]).toMatchObject({
      id: "scoped",
      label: "Model B",
      remainingPercent: 20,
    });
  });
});
