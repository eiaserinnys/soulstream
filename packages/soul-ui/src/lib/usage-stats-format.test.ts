import { createI18n } from "@soulstream/i18n";
const koT = createI18n("ko").t;
import { describe, expect, it } from "vitest";
import type { UsageStatsMetrics } from "../../../wire-schema/src/session_statistics";

import {
  formatUsageStatsCacheSplit,
  formatUsageStatsCoverage,
  formatUsageStatsDateWithWeekday,
  formatUsageStatsPeriodLabel,
  formatUsageStatsApproximateTokens,
  formatUsageStatsTokenCount,
  formatUsageStatsUsd,
  isUsageStatsTokenPartial,
  shiftUsageStatsAnchor,
  usageStatsBucketStarts,
  usageStatsCalendarRange,
  usageStatsDate,
  usageStatsMonthAnchor,
  usageStatsModelColorIndex,
  usageStatsModelColor,
  formatUsageStatsValue,
  usageStatsMetricValue,
  usageStatsRange,
} from "./usage-stats-format";

const ko = createI18n("ko").t;

it("uses the supplied timezone for calendar dates", () => {
  const instant = "2027-03-15T01:00:00Z";
  expect(usageStatsDate(instant, "America/New_York")).toBe("2027-03-14");
  expect(usageStatsDate(instant, "Pacific/Auckland")).toBe("2027-03-15");
});

const EMPTY_TOKEN_PARTIALS = {
  total_tokens: false,
  provider_total_tokens: false,
  ordinary_input: false,
  cache_read: false,
};

const EMPTY_COVERAGE = {
  usage_partial_events: 0,
  missing_usage_turns: 0,
  unknown_total_token_events: 0,
  unpriced_events: 0,
  unattributed_missing_usage: false,
  token_partials: EMPTY_TOKEN_PARTIALS,
};

function coverageWith(tokenPartials: Partial<typeof EMPTY_TOKEN_PARTIALS> = {}) {
  return {
    ...EMPTY_COVERAGE,
    token_partials: { ...EMPTY_TOKEN_PARTIALS, ...tokenPartials },
  };
}

function splitMetrics(): UsageStatsMetrics {
  return {
    input_total: 100,
    cache_read: 60,
    cache_write: 0,
    output_total: 20,
    reasoning_output: 0,
    total_tokens: 60,
    provider_total_tokens: 120,
    ordinary_input: 40,
    reference_cost_usd: 3,
    reference_cost_breakdown: {
      cache_read: { known_cost_usd: 45, is_partial: false },
      non_cache: { known_cost_usd: 78.45, is_partial: false },
    },
  };
}

function modelColorLab(color: string): number[] {
  const rgb = color.startsWith("#")
    ? [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255)
    : (() => {
        const [h, s, l] = color.match(/[\d.]+/g)!.map(Number);
        const saturation = s! / 100, lightness = l! / 100;
        const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
        const hue = h! / 60, x = chroma * (1 - Math.abs(hue % 2 - 1));
        const components = hue < 1 ? [chroma, x, 0] : hue < 2 ? [x, chroma, 0] : hue < 3 ? [0, chroma, x]
          : hue < 4 ? [0, x, chroma] : hue < 5 ? [x, 0, chroma] : [chroma, 0, x];
        return components.map(value => value + lightness - chroma / 2);
      })();
  const [r, g, b] = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const xyz = [
    (r! * 0.4124564 + g! * 0.3575761 + b! * 0.1804375) / 0.95047,
    r! * 0.2126729 + g! * 0.7151522 + b! * 0.072175,
    (r! * 0.0193339 + g! * 0.119192 + b! * 0.9503041) / 1.08883,
  ].map(value => value > (6 / 29) ** 3 ? Math.cbrt(value) : value / (3 * (6 / 29) ** 2) + 4 / 29);
  return [116 * xyz[1]! - 16, 500 * (xyz[0]! - xyz[1]!), 200 * (xyz[1]! - xyz[2]!)];
}

describe("usage statistics formatting", () => {
  it.each([["light", 36], ["dark", 25]] as const)("keeps %s model colors perceptually separated", (theme, minimum) => {
    const colors = Array.from({ length: 12 }, (_, index) => modelColorLab(usageStatsModelColor(index, theme)));
    const distances = colors.flatMap((color, index) => colors.slice(index + 1).map(other =>
      Math.hypot(...color.map((value, component) => value - other[component]!))));
    expect(Math.min(...distances)).toBeGreaterThanOrEqual(minimum);
  });
  it("assigns every roster model a distinct themed color", () => {
    const roster = Array.from({ length: 11 }, (_, index) => `model-${index}`);
    expect(usageStatsModelColorIndex(roster[6], roster)).toBe(6);
    expect(usageStatsModelColorIndex(roster[9], roster)).toBe(9);
    expect(usageStatsModelColorIndex(null, roster)).toBe(-1);
    expect(usageStatsModelColorIndex("outside", roster)).toBe(-1);
    for (const theme of ["light", "dark"] as const) {
      expect(new Set(Array.from({ length: 24 }, (_, index) => usageStatsModelColor(index, theme))).size).toBe(24);
    }
  });
  it("shares month drilldown anchors, stable model ranks, and estimated input token units", () => {
    expect(usageStatsMonthAnchor("2026-10-01", "2026-10-18T15:00:00Z", "Asia/Tokyo")).toBe("2026-10-19");
    expect(usageStatsMonthAnchor("2026-09-01", "2026-10-18T15:00:00Z", "Asia/Tokyo")).toBe("2026-09-30");
    expect(usageStatsRange("week", usageStatsMonthAnchor("2026-09-01", "2026-10-19"), "2026-10-19", "2026-09-01")).toMatchObject({ since: "2026-09-28", until: "2026-10-05" });
    expect(usageStatsModelColorIndex("sonnet", ["opus", "sonnet"])).toBe(1);
    expect(usageStatsModelColorIndex(null, ["opus", "sonnet"])).toBe(-1);
    expect(formatUsageStatsApproximateTokens(283000, "ko-KR", ko, true)).toBe("추정 약 283,000 토큰");
    expect(formatUsageStatsApproximateTokens(283000, "ko-KR", ko)).toBe("약 283,000 토큰");
    expect(formatUsageStatsApproximateTokens(0, "ko-KR", ko, true)).toBe("추정 약 0 토큰");
    expect(formatUsageStatsApproximateTokens(null, "ko-KR", ko, true)).toBe("관측 안 됨");
    expect(formatUsageStatsApproximateTokens(8, "ko-KR", ko, false, true)).toBe("약 8+ 토큰");
    expect(formatUsageStatsApproximateTokens(0, "ko-KR", ko, false, true)).toBe("미기록");
    expect(formatUsageStatsCoverage(0, 0, "ko-KR", ko)).toBe("");
    expect(formatUsageStatsCoverage(null, null, "ko-KR", ko)).toBe("");
  });
  it("shares unknown price wording and never invents a zero partial total", () => {
    const coverage = coverageWith({ total_tokens: true });
    const unknownCost = { non_cache: { known_cost_usd: null, is_partial: true } };
    expect(formatUsageStatsValue({ total_tokens: null, provider_total_tokens: null, reference_cost_usd: null, reference_cost_breakdown: unknownCost }, coverage, "cost", "ko-KR", ko)).toBe("미확인");
    expect(formatUsageStatsValue({ total_tokens: null, provider_total_tokens: null, reference_cost_usd: null, reference_cost_breakdown: unknownCost }, coverage, "cost", "ko-KR", ko, true)).toBe("미기록");
    expect(formatUsageStatsValue({ total_tokens: 5, provider_total_tokens: 5, reference_cost_usd: null, reference_cost_breakdown: unknownCost }, coverage, "cost", "ko-KR", ko, true)).toBe("정가 미확인");
    expect(formatUsageStatsValue({ total_tokens: 0, provider_total_tokens: 0, reference_cost_usd: 0, reference_cost_breakdown: { non_cache: { known_cost_usd: 0, is_partial: false } } }, coverage, "tokens", "ko-KR", ko)).toBe("미기록");
  });
  it("does not mark positive totals partial for pending-only or unknown collection evidence", () => {
    const pendingOnly = {
      ...coverageWith(),
      pending_inputs: 1,
      collection_state: "unknown",
    };
    expect(formatUsageStatsValue({ total_tokens: 8, provider_total_tokens: 8, reference_cost_usd: null, reference_cost_breakdown: { non_cache: { known_cost_usd: null, is_partial: true } } }, pendingOnly, "tokens", "ko-KR", ko)).toBe("8");
  });
  it("keeps measured zero distinct from missing data", () => {
    expect(formatUsageStatsTokenCount(0, "ko-KR", ko)).toBe("0");
    expect(formatUsageStatsTokenCount(null, "ko-KR", ko)).toBe("미기록");
    expect(formatUsageStatsUsd(0, ko)).toBe("$0.00");
    expect(formatUsageStatsUsd(null, ko)).toBe("미확인");
  });

  it("names the observed-token denominator in coverage", () => {
    expect(formatUsageStatsCoverage(8_200, 10_000, "ko-KR", ko)).toBe("기록 토큰 82% 환산");
    expect(formatUsageStatsCoverage(1, null, "ko-KR", ko)).toBe("");
    expect(formatUsageStatsCoverage(120, 120, "ko-KR", ko)).toBe("기록 토큰 100% 환산");
    expect(formatUsageStatsCoverage(60, 120, "ko-KR", ko)).toBe("기록 토큰 50% 환산");
    expect(formatUsageStatsCoverage(0, 120, "ko-KR", ko)).toBe("기록 토큰 0% 환산");
  });

  it("reports a partial denominator when pricing or the token breakdown is incomplete", () => {
    expect(formatUsageStatsCoverage(120, 120, "ko-KR", ko, true)).toBe("일부만 환산");
    expect(formatUsageStatsCoverage(121, 120, "ko-KR", ko)).toBe("일부만 환산");
    expect(formatUsageStatsCoverage(-1, 120, "ko-KR", ko)).toBe("일부만 환산");
    expect(formatUsageStatsCoverage(null, 120, "ko-KR", ko)).toBe("일부만 환산");
    expect(formatUsageStatsCoverage(1, 0, "ko-KR", ko)).toBe("");
    expect(formatUsageStatsCoverage(1, -1, "ko-KR", ko)).toBe("");
  });

  it("marks token totals partial from the token_partials canon, not raw evidence counts", () => {
    expect(isUsageStatsTokenPartial(coverageWith())).toBe(false);
    expect(isUsageStatsTokenPartial(coverageWith({ total_tokens: true }))).toBe(true);
    expect(isUsageStatsTokenPartial(coverageWith({ provider_total_tokens: true }))).toBe(false);
    expect(isUsageStatsTokenPartial(coverageWith({ ordinary_input: true }))).toBe(false);
    expect(isUsageStatsTokenPartial(coverageWith({ cache_read: true }))).toBe(false);
    const rawEvidence = {
      ...coverageWith(),
      usage_partial_events: 1,
      missing_usage_turns: 1,
      unknown_total_token_events: 1,
      unattributed_missing_usage: true,
    };
    expect(isUsageStatsTokenPartial(rawEvidence)).toBe(false);
  });

  it("formats the cache split with per-component and per-line partial marks", () => {
    expect(["cacheReadExcludedRule", "cacheReadIncludedRule", "cacheRead", "cacheReadExclude", "cacheReadInclude"]
      .map(key => ko(`admin.stats.${key}`))).toEqual(["캐시 읽기 제외", "캐시 읽기 포함", "캐시 읽기", "캐시 제외", "캐시 포함"]);
    expect(formatUsageStatsCacheSplit(null, null, true, "ko-KR", ko)).toEqual({
      cacheReadLine: "캐시 읽기 포함",
      cacheReadCostLine: "캐시 읽기 포함",
    });
    expect(formatUsageStatsCacheSplit(splitMetrics(), coverageWith(), true, "ko-KR", ko)).toEqual({
      cacheReadLine: "캐시 읽기 60 포함",
      cacheReadCostLine: "캐시 읽기 $45.00 포함",
    });
    expect(formatUsageStatsCacheSplit(splitMetrics(), coverageWith(), false, "ko-KR", ko)).toEqual({
      cacheReadLine: "캐시 읽기 60 제외",
      cacheReadCostLine: "캐시 읽기 $45.00 제외",
    });
    const partialCosts = splitMetrics();
    partialCosts.reference_cost_breakdown = {
      cache_read: { known_cost_usd: 45, is_partial: true },
      non_cache: { known_cost_usd: 78.45, is_partial: true },
    };
    expect(formatUsageStatsCacheSplit(partialCosts, coverageWith({ cache_read: true, ordinary_input: true, provider_total_tokens: true }), true, "ko-KR", ko
    )).toEqual({
      cacheReadLine: "캐시 읽기 60+ 포함",
      cacheReadCostLine: "캐시 읽기 $45.00+ 포함",
    });
  });

  it("keeps missing, partial zero, and measured zero distinct in the cache split", () => {
    const missing = splitMetrics();
    missing.cache_read = null;
    missing.ordinary_input = null;
    missing.reference_cost_breakdown = {
      cache_read: { known_cost_usd: null, is_partial: true },
      non_cache: { known_cost_usd: null, is_partial: true },
    };
    expect(formatUsageStatsCacheSplit(missing, coverageWith({ cache_read: true, ordinary_input: true }), true, "ko-KR", ko)).toEqual({
      cacheReadLine: "캐시 읽기 미기록",
      cacheReadCostLine: "캐시 읽기 미확인",
    });

    const partialZero = splitMetrics();
    partialZero.cache_read = 0;
    partialZero.ordinary_input = 0;
    partialZero.reference_cost_breakdown = {
      cache_read: { known_cost_usd: 0, is_partial: true },
      non_cache: { known_cost_usd: 0, is_partial: true },
    };
    expect(formatUsageStatsCacheSplit(partialZero, coverageWith({ cache_read: true, ordinary_input: true }), true, "ko-KR", ko)).toEqual({
      cacheReadLine: "캐시 읽기 미기록",
      cacheReadCostLine: "캐시 읽기 미확인",
    });

    const measuredZero = splitMetrics();
    measuredZero.cache_read = 0;
    measuredZero.ordinary_input = 0;
    measuredZero.reference_cost_breakdown = {
      cache_read: { known_cost_usd: 0, is_partial: false },
      non_cache: { known_cost_usd: 0, is_partial: false },
    };
    expect(formatUsageStatsCacheSplit(measuredZero, coverageWith(), true, "ko-KR", ko)).toEqual({
      cacheReadLine: "캐시 읽기 0 포함",
      cacheReadCostLine: "캐시 읽기 $0.00 포함",
    });
  });

  it("does not spread partial marks across independent cache lines", () => {
    const result = formatUsageStatsCacheSplit(splitMetrics(), coverageWith({ ordinary_input: true }), true, "ko-KR", ko
    );
    expect(result.cacheReadLine).toBe("캐시 읽기 60 포함");
    expect(result.cacheReadCostLine).toBe("캐시 읽기 $45.00 포함");

    const components = splitMetrics();
    components.reference_cost_breakdown = {
      cache_read: { known_cost_usd: 45, is_partial: true },
      non_cache: { known_cost_usd: 78.45, is_partial: false },
    };
    expect(formatUsageStatsCacheSplit(components, coverageWith(), true, "ko-KR", ko).cacheReadCostLine).toBe("캐시 읽기 $45.00+ 포함");
  });

  it("guards the cost row with provider_total_tokens instead of total_tokens", () => {
    expect(formatUsageStatsValue({
        total_tokens: null,
        provider_total_tokens: 120,
        reference_cost_usd: 3,
        reference_cost_breakdown: { non_cache: { known_cost_usd: 3, is_partial: false } },
      }, coverageWith(), "cost", "ko-KR", ko, true
    )).toBe("$3.00");
    expect(formatUsageStatsValue({
        total_tokens: 120,
        provider_total_tokens: null,
        reference_cost_usd: null,
        reference_cost_breakdown: { non_cache: { known_cost_usd: null, is_partial: true } },
      }, coverageWith(), "cost", "ko-KR", ko, true
    )).toBe("미기록");
  });

  it("selects cache-inclusive and cache-excluded metrics with independent partial states", () => {
    const metrics = { ...splitMetrics(), reference_cost_usd: 123.45 };
    const complete = coverageWith();

    expect(usageStatsMetricValue(metrics, "tokens", false)).toBe(60);
    expect(usageStatsMetricValue(metrics, "tokens", true)).toBe(120);
    expect(usageStatsMetricValue(metrics, "cost", false)).toBe(78.45);
    expect(usageStatsMetricValue(metrics, "cost", true)).toBe(123.45);
    expect(formatUsageStatsValue(metrics, complete, "tokens", "ko-KR", ko, false, false)).toBe("60");
    expect(formatUsageStatsValue(metrics, complete, "tokens", "ko-KR", ko, false, true)).toBe("120");
    expect(formatUsageStatsValue(metrics, complete, "cost", "ko-KR", ko, false, false)).toBe("$78.45");
    expect(formatUsageStatsValue(metrics, complete, "cost", "ko-KR", ko, false, true)).toBe("$123.45");
    expect(formatUsageStatsValue(metrics, complete, "cost", "ko-KR", ko)).toBe("$78.45");

    const partialCoverage = coverageWith({ total_tokens: true, provider_total_tokens: true });
    partialCoverage.unpriced_events = 1;
    const partialMetrics = { ...metrics };
    partialMetrics.reference_cost_breakdown = {
      ...metrics.reference_cost_breakdown,
      non_cache: { known_cost_usd: 78.45, is_partial: true },
    };
    expect(formatUsageStatsValue(partialMetrics, partialCoverage, "tokens", "ko-KR", ko, false, false)).toBe("60+");
    expect(formatUsageStatsValue(partialMetrics, partialCoverage, "tokens", "ko-KR", ko, false, true)).toBe("120+");
    expect(formatUsageStatsValue(partialMetrics, partialCoverage, "cost", "ko-KR", ko, false, false)).toBe("$78.45+");
    expect(formatUsageStatsValue(partialMetrics, partialCoverage, "cost", "ko-KR", ko, false, true)).toBe("$123.45+");

    const unknown = {
      ...metrics,
      total_tokens: null,
      provider_total_tokens: null,
      reference_cost_usd: null,
      reference_cost_breakdown: {
        cache_read: { known_cost_usd: null, is_partial: true },
        non_cache: { known_cost_usd: null, is_partial: true },
      },
    };
    expect(usageStatsMetricValue(unknown, "tokens", false)).toBeNull();
    expect(usageStatsMetricValue(unknown, "tokens", true)).toBeNull();
    expect(usageStatsMetricValue(unknown, "cost", false)).toBeNull();
    expect(usageStatsMetricValue(unknown, "cost", true)).toBeNull();
    expect(formatUsageStatsValue(unknown, complete, "tokens", "ko-KR", ko, false, false)).toBe("미기록");
    expect(formatUsageStatsValue(unknown, complete, "tokens", "ko-KR", ko, false, true)).toBe("미기록");
    expect(formatUsageStatsValue(unknown, complete, "cost", "ko-KR", ko, false, false)).toBe("미확인");
    expect(formatUsageStatsValue(unknown, complete, "cost", "ko-KR", ko, false, true)).toBe("미확인");

    const confirmedZero = {
      ...unknown,
      total_tokens: 0,
      provider_total_tokens: 0,
      reference_cost_usd: 0,
      reference_cost_breakdown: {
        cache_read: { known_cost_usd: 0, is_partial: false },
        non_cache: { known_cost_usd: 0, is_partial: false },
      },
    };
    expect(usageStatsMetricValue(confirmedZero, "tokens", false)).toBe(0);
    expect(usageStatsMetricValue(confirmedZero, "tokens", true)).toBe(0);
    expect(usageStatsMetricValue(confirmedZero, "cost", false)).toBe(0);
    expect(usageStatsMetricValue(confirmedZero, "cost", true)).toBe(0);
    expect(formatUsageStatsValue(confirmedZero, complete, "tokens", "ko-KR", ko, false, false)).toBe("0");
    expect(formatUsageStatsValue(confirmedZero, complete, "tokens", "ko-KR", ko, false, true)).toBe("0");
    expect(formatUsageStatsValue(confirmedZero, complete, "cost", "ko-KR", ko, false, false)).toBe("$0.00");
    expect(formatUsageStatsValue(confirmedZero, complete, "cost", "ko-KR", ko, false, true)).toBe("$0.00");
  });

  it("formats the corrected KST week, month, and full-period ranges", () => {
    expect(formatUsageStatsPeriodLabel("week", "2026-10-12", "2026-10-19", "ko-KR", koT))
      .toBe("10월 12일 ~ 18일");
    expect(formatUsageStatsPeriodLabel("month", "2026-10-01", "2026-11-01", "ko-KR", koT))
      .toBe("2026년 10월");
    expect(formatUsageStatsPeriodLabel("all", "2026-09-01", "2026-10-19", "ko-KR", koT))
      .toBe("2026년 9월 ~ 10월");
    expect(formatUsageStatsDateWithWeekday("2026-10-16", "ko-KR")).toBe("10월 16일 (금)");
  });

  it("uses KST civil dates and includes the current day in effective ranges", () => {
    expect(usageStatsDate("2026-10-19T15:00:01Z", "Asia/Tokyo")).toBe("2026-10-20");
    expect(usageStatsDate(Date.parse("2026-10-19T15:00:01Z"), "Asia/Tokyo")).toBe("2026-10-20");
    expect(usageStatsDate("2026-10-31T15:00:01Z", "Asia/Tokyo")).toBe("2026-11-01");
    expect(usageStatsCalendarRange("week", "2026-10-20")).toEqual({
      since: "2026-10-19", until: "2026-10-26", bucket: "day",
    });
    expect(usageStatsCalendarRange("month", "2026-10-20")).toEqual({
      since: "2026-10-01", until: "2026-11-01", bucket: "day",
    });
    expect(usageStatsRange("all", "2026-10-20", "2026-10-19T15:00:01Z", "2026-09-01", "Asia/Tokyo"))
      .toMatchObject({ since: "2026-09-01", until: "2026-10-21", effective_until: "2026-10-21" });
    expect(usageStatsRange("week", "2026-10-20", "2026-10-19T15:00:01Z", "2026-09-01", "Asia/Tokyo"))
      .toMatchObject({ since: "2026-10-19", until: "2026-10-26", effective_until: "2026-10-21" });
    expect(usageStatsMonthAnchor("2026-10-01", "2026-10-19T15:00:01Z", "Asia/Tokyo")).toBe("2026-10-20");
    expect(usageStatsMonthAnchor("2026-10-01", "2026-09-30T15:00:00Z", "Asia/Tokyo")).toBe("2026-10-01");
  });

  it("keeps calendar buckets half-open at the effective end", () => {
    expect(usageStatsBucketStarts({
      since: "2026-10-19", until: "2026-10-26", effective_until: "2026-10-21", bucket: "day",
    })).toEqual(["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24", "2026-10-25"]);
    expect(usageStatsBucketStarts({
      since: "2026-09-25", until: "2026-11-02", effective_until: "2026-11-01", bucket: "month",
    })).toEqual(["2026-09-01", "2026-10-01"]);
    expect(usageStatsBucketStarts({
      since: "2026-09-25", until: "2026-11-02", effective_until: "2026-11-02", bucket: "month",
    })).toEqual(["2026-09-01", "2026-10-01", "2026-11-01"]);
  });

  it("moves anchors by calendar week or month across year boundaries", () => {
    expect(shiftUsageStatsAnchor("week", "2026-10-18", -1)).toBe("2026-10-11");
    expect(shiftUsageStatsAnchor("month", "2026-01-18", -1)).toBe("2025-12-18");
    expect(shiftUsageStatsAnchor("all", "2026-10-18", 1)).toBe("2026-10-18");
  });
});
