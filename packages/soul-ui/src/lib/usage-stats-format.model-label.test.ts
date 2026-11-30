import { describe, expect, it } from "vitest";

import { formatUsageStatsModelLabel } from "./usage-stats-format";
import { createI18n } from "@soulstream/i18n";

const ko = createI18n("ko").t;

describe("usage statistics model labels", () => {
  it("uses the catalogue label first, then the raw model, then the unknown wording", () => {
    expect(formatUsageStatsModelLabel("claude-opus-5-5", "Claude Opus 5.5", ko))
      .toBe("Claude Opus 5.5");
    expect(formatUsageStatsModelLabel("vendor/team:model:v2", "Vendor Model", ko))
      .toBe("Vendor Model");
    expect(formatUsageStatsModelLabel("vendor/team:model:v2", null, ko))
      .toBe("vendor/team:model:v2");
    expect(formatUsageStatsModelLabel("vendor/team:model:v2", undefined, ko))
      .toBe("vendor/team:model:v2");
    expect(formatUsageStatsModelLabel("vendor/team:model:v2", "", ko))
      .toBe("vendor/team:model:v2");
    expect(formatUsageStatsModelLabel(null, "Vendor Model", ko)).toBe("Vendor Model");
    expect(formatUsageStatsModelLabel(null, undefined, ko)).toBe("모델 미상");
    expect(formatUsageStatsModelLabel(undefined, undefined, ko)).toBe("모델 미상");
  });

  it("keeps no model display-name table in the formatter", () => {
    expect(formatUsageStatsModelLabel("claude-opus-5.5", undefined, ko)).toBe("claude-opus-5.5");
    expect(formatUsageStatsModelLabel("claude-sonnet-5.5", undefined, ko)).toBe("claude-sonnet-5.5");
    expect(formatUsageStatsModelLabel("gpt-6.1-sol", undefined, ko)).toBe("gpt-6.1-sol");
    expect(formatUsageStatsModelLabel("kimi-for-coding/k3", undefined, ko)).toBe("kimi-for-coding/k3");
  });
});
