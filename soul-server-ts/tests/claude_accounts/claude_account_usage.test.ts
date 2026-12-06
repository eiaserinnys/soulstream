import { describe, expect, it } from "vitest";
import type { ClaudeAccountUsage } from "@soulstream/wire-schema";
import {
  effectiveWindowResetMs,
  effectiveWindowUsedPercent,
  isUsageExhaustedForScope,
  usageExhaustionResetMs,
} from "@soulstream/wire-schema/claude-account-usage";
import { parseAnthropicOAuthUsagePayload } from "../../src/claude_accounts/usage.js";

const NOW = Date.parse("2026-11-26T00:00:00.000Z");
const FUTURE_A = "2026-11-26T03:00:00.000Z";
const FUTURE_B = "2026-12-01T00:00:00.000Z";
const PAST = "2026-11-25T00:00:00.000Z";

function usage(overrides: Partial<ClaudeAccountUsage>): ClaudeAccountUsage {
  return { five_hour: null, seven_day: null, scoped: [], ...overrides };
}

describe("shared Claude account usage judgement", () => {
  it("reads a window as 0 percent once its reset time has passed", () => {
    expect(effectiveWindowUsedPercent({ used_percent: 100, resets_at: PAST }, NOW)).toBe(0);
    expect(effectiveWindowUsedPercent({ used_percent: 100, resets_at: FUTURE_A }, NOW)).toBe(100);
    expect(effectiveWindowUsedPercent({ used_percent: Number.NaN, resets_at: null }, NOW)).toBeNull();
    expect(effectiveWindowUsedPercent(null, NOW)).toBeNull();
  });

  it("returns a window's reset time only while it is still in the future", () => {
    expect(effectiveWindowResetMs({ used_percent: 10, resets_at: FUTURE_A }, NOW)).toBe(Date.parse(FUTURE_A));
    expect(effectiveWindowResetMs({ used_percent: 10, resets_at: PAST }, NOW)).toBeNull();
    expect(effectiveWindowResetMs({ used_percent: 10, resets_at: null }, NOW)).toBeNull();
  });

  it("counts a model scoped window only for its own scope key", () => {
    const scopedFull = usage({ scoped: [{ key: "model-a", label: "Model A", used_percent: 100, resets_at: FUTURE_A }] });
    expect(isUsageExhaustedForScope(scopedFull, "all", NOW)).toBe(false);
    expect(isUsageExhaustedForScope(scopedFull, "model-a", NOW)).toBe(true);
  });

  it("treats exactly 100 percent as exhausted and ignores a window that already reset", () => {
    expect(isUsageExhaustedForScope(usage({ five_hour: { used_percent: 99.9, resets_at: FUTURE_A } }), "all", NOW)).toBe(false);
    expect(isUsageExhaustedForScope(usage({ five_hour: { used_percent: 100, resets_at: FUTURE_A } }), "all", NOW)).toBe(true);
    expect(isUsageExhaustedForScope(usage({ five_hour: { used_percent: 100, resets_at: PAST } }), "all", NOW)).toBe(false);
  });

  it("releases exhaustion at the latest reset, or never when one reset time is unknown", () => {
    const both = usage({
      five_hour: { used_percent: 100, resets_at: FUTURE_A },
      seven_day: { used_percent: 100, resets_at: FUTURE_B },
    });
    expect(usageExhaustionResetMs(both, "all", NOW)).toBe(Date.parse(FUTURE_B));
    const unknown = usage({
      five_hour: { used_percent: 100, resets_at: FUTURE_A },
      seven_day: { used_percent: 100, resets_at: null },
    });
    expect(usageExhaustionResetMs(unknown, "all", NOW)).toBeNull();
    expect(usageExhaustionResetMs(usage({}), "all", NOW)).toBeNull();
  });
});

const WINDOW_EPOCH_S = 1_800_000_000;
const WINDOW_ISO = new Date(WINDOW_EPOCH_S * 1000).toISOString();

const WINDOW_CASES: ReadonlyArray<[string, unknown, { used_percent: number; resets_at: string | null } | null]> = [
  ["a missing window", undefined, null],
  ["a window without a percent", { resets_at: WINDOW_ISO }, null],
  ["a non-numeric percent", { percent: "abc" }, null],
  ["a blank numeric string", { percent: "  " }, { used_percent: 0, resets_at: null }],
  ["utilization before percent", { utilization: 30, percent: 80 }, { used_percent: 30, resets_at: null }],
  ["percent before used_percent", { percent: 10, used_percent: 20 }, { used_percent: 10, resets_at: null }],
  ["used_percent before usedPercent", { used_percent: 20, usedPercent: 30 }, { used_percent: 20, resets_at: null }],
  ["usedPercent before percent_used", { usedPercent: 30, percent_used: 40 }, { used_percent: 30, resets_at: null }],
  ["percent_used before percentage", { percent_used: 40, percentage: 50 }, { used_percent: 40, resets_at: null }],
  ["percentage alone", { percentage: "50" }, { used_percent: 50, resets_at: null }],
  ["a percent above 100", { percent: 140 }, { used_percent: 100, resets_at: null }],
  ["a negative percent", { percent: -5 }, { used_percent: 0, resets_at: null }],
  ["an epoch-second reset", { percent: 1, resets_at: WINDOW_EPOCH_S }, { used_percent: 1, resets_at: WINDOW_ISO }],
  ["an epoch-millisecond reset", { percent: 1, reset_at: WINDOW_EPOCH_S * 1000 }, { used_percent: 1, resets_at: WINDOW_ISO }],
  ["a numeric string reset", { percent: 1, resetsAt: ` ${WINDOW_EPOCH_S} ` }, { used_percent: 1, resets_at: WINDOW_ISO }],
  ["a padded date string reset", { percent: 1, resetAt: " 2027-01-15T08:00:00Z " }, { used_percent: 1, resets_at: "2027-01-15T08:00:00Z" }],
  ["an unreadable reset", { percent: 1, resets_at: "soon" }, { used_percent: 1, resets_at: null }],
  ["a zero reset", { percent: 1, resets_at: 0 }, { used_percent: 1, resets_at: null }],
  ["a boolean reset", { percent: 1, resets_at: true }, { used_percent: 1, resets_at: null }],
];

describe("worker Claude usage windows", () => {
  it.each(WINDOW_CASES)("reads %s", (_name, node, expected) => {
    const usage = parseAnthropicOAuthUsagePayload({ five_hour: node, sevenDay: node });
    expect(usage.five_hour).toEqual(expected);
    expect(usage.seven_day).toEqual(expected);
  });

  it("returns empty windows for an empty payload and reads camel-case windows with scoped limits", () => {
    for (const payload of [null, undefined, "text", {}, []]) {
      expect(parseAnthropicOAuthUsagePayload(payload)).toEqual({ five_hour: null, seven_day: null, scoped: [] });
    }
    expect(parseAnthropicOAuthUsagePayload({
      fiveHour: { percent: 5 },
      limits: [{ kind: "weekly_scoped", scope: { model: { display_name: "Mike" } }, percent: 120 }],
    })).toEqual({
      five_hour: { used_percent: 5, resets_at: null },
      seven_day: null,
      scoped: [{ key: "mike", label: "Mike", used_percent: 100, resets_at: null }],
    });
  });
});
