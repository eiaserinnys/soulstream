import type { Translate } from "../../../i18n/src/languages";
// soul-app imports this source file directly. Keep it import-free and avoid
// destructuring/spread so Metro does not need to inject Babel runtime helpers.
export function formatUsageStatsTokenCount(value: number | null | undefined, locale: string, t: Translate, compact = true): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return t("admin.stats.missingUsage");
  if (value === 0) return "0";
  if (compact) {
    return new Intl.NumberFormat(locale, {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(value);
  }
  return value.toLocaleString(locale);
}

export function formatUsageStatsUsd(value: number | null | undefined, t: Translate): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return t("admin.stats.unknownCost");
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatUsageStatsCoverage(
  pricedTokens: number | null | undefined,
  observedTokens: number | null | undefined,
  locale: string,
  t: Translate,
  denominatorPartial = false,
): string {
  if (typeof observedTokens !== "number" || !Number.isFinite(observedTokens) || observedTokens <= 0) return "";
  if (denominatorPartial) return t("admin.stats.partialCoverage");
  if (typeof pricedTokens !== "number" || !Number.isFinite(pricedTokens) || pricedTokens < 0 || pricedTokens > observedTokens) return t("admin.stats.partialCoverage");
  const percent = (pricedTokens / observedTokens).toLocaleString(locale, { style: "percent" });
  return t("admin.stats.pricedCoverage", { percent });
}

export function formatUsageStatsApproximateTokens(value: number | null, locale: string, t: Translate, observed = false, partial = false): string {
  if (value === null) return t(observed ? "admin.stats.unobserved" : "admin.stats.missingUsage");
  if (partial && value === 0) return t("admin.stats.missingUsage");
  return t(observed ? "admin.stats.estimated" : "admin.stats.approximate", {
    value: `${value.toLocaleString(locale)}${partial ? "+" : ""}`,
  });
}

export function formatUsageStatsInputSize(tokens: number | null, chars: number | null | undefined, locale: string, t: Translate, observed = false, partial = false): string {
  if (chars === undefined) return formatUsageStatsApproximateTokens(tokens, locale, t, observed, partial);
  if (chars === null || (partial && chars === 0)) return t(observed ? "admin.stats.unobserved" : "admin.stats.missingUsage");
  return t("admin.stats.characters", { value: `${chars.toLocaleString(locale)}${partial ? "+" : ""}` });
}

export function formatUsageStatsValue(
  metrics: {
    total_tokens: number | null;
    provider_total_tokens: number | null;
    reference_cost_usd: number | null;
    reference_cost_breakdown: {
      non_cache: { known_cost_usd: number | null; is_partial: boolean };
    };
  },
  coverage: {
    usage_partial_events: number;
    missing_usage_turns: number;
    unknown_total_token_events: number;
    unpriced_events: number;
    unattributed_missing_usage: boolean;
    token_partials: {
      total_tokens: boolean;
      provider_total_tokens: boolean;
      ordinary_input: boolean;
      cache_read: boolean;
    };
  },
  metric: "tokens" | "cost",
  locale: string,
  t: Translate,
  row = false,
  includeCacheRead = false,
): string {
  if (metric === "tokens") {
    const value = includeCacheRead ? metrics.provider_total_tokens : metrics.total_tokens;
    const partial = includeCacheRead
      ? coverage.token_partials.provider_total_tokens
      : coverage.token_partials.total_tokens;
    if (value === null || (value === 0 && partial)) return t("admin.stats.missingUsage");
    return `${formatUsageStatsTokenCount(value, locale, t)}${partial ? "+" : ""}`;
  }
  if (row && metrics.provider_total_tokens === null) return t("admin.stats.missingUsage");
  if (!includeCacheRead) return formatUsageStatsSplitCost(metrics.reference_cost_breakdown.non_cache, t, row);
  const partial = isUsageStatsCostPartial(coverage);
  if (metrics.reference_cost_usd === null || (metrics.reference_cost_usd === 0 && partial)) return t(row ? "admin.stats.unknownPrice" : "admin.stats.unknownCost");
  return `${formatUsageStatsUsd(metrics.reference_cost_usd, t)}${partial ? "+" : ""}`;
}

export function usageStatsMetricValue(
  metrics: {
    total_tokens: number | null;
    provider_total_tokens: number | null;
    reference_cost_usd: number | null;
    reference_cost_breakdown: {
      non_cache: { known_cost_usd: number | null; is_partial: boolean };
    };
  },
  metric: "tokens" | "cost",
  includeCacheRead: boolean,
): number | null {
  if (metric === "tokens") return includeCacheRead ? metrics.provider_total_tokens : metrics.total_tokens;
  return includeCacheRead
    ? metrics.reference_cost_usd
    : metrics.reference_cost_breakdown.non_cache.known_cost_usd;
}

export function formatUsageStatsCacheSplit(
  metrics: {
    cache_read: number | null;
    reference_cost_breakdown: {
      cache_read: { known_cost_usd: number | null; is_partial: boolean };
    };
  } | null | undefined,
  coverage: {
    token_partials: {
      cache_read: boolean;
    };
  } | null | undefined,
  includeCacheRead: boolean,
  locale: string,
  t: Translate,
): { cacheReadLine: string; cacheReadCostLine: string } {
  const rule = t(includeCacheRead ? "admin.stats.cacheReadIncludedRule" : "admin.stats.cacheReadExcludedRule");
  if (!metrics || !coverage) {
    return {
      cacheReadLine: rule,
      cacheReadCostLine: rule,
    };
  }
  const valueKey = includeCacheRead ? "admin.stats.cacheReadValueIncluded" : "admin.stats.cacheReadValueExcluded";
  const cacheReadPartial = coverage.token_partials.cache_read;
  const cacheReadLine = metrics.cache_read === null || (metrics.cache_read === 0 && cacheReadPartial)
    ? t("admin.stats.cacheReadMissing")
    : t(valueKey, { value: `${formatUsageStatsTokenCount(metrics.cache_read, locale, t)}${cacheReadPartial ? "+" : ""}` });
  const cacheReadCost = metrics.reference_cost_breakdown.cache_read;
  const cacheReadCostLine = cacheReadCost.known_cost_usd === null || (cacheReadCost.known_cost_usd === 0 && cacheReadCost.is_partial)
    ? t("admin.stats.cacheReadUnknownCost")
    : t(valueKey, { value: formatUsageStatsSplitCost(cacheReadCost, t) });
  return {
    cacheReadLine,
    cacheReadCostLine,
  };
}

function formatUsageStatsSplitCost(component: { known_cost_usd: number | null; is_partial: boolean }, t: Translate, row = false): string {
  if (component.known_cost_usd === null || (component.known_cost_usd === 0 && component.is_partial)) {
    return t(row ? "admin.stats.unknownPrice" : "admin.stats.unknownCost");
  }
  return `${formatUsageStatsUsd(component.known_cost_usd, t)}${component.is_partial ? "+" : ""}`;
}

export function usageStatsModelColorIndex(model: string | null | undefined, roster: readonly (string | null)[]): number {
  if (!model) return -1;
  return roster.indexOf(model);
}

const USAGE_STATS_MODEL_COLORS = {
  light: ["#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#06b6d4", "#780203", "#fc0ca6", "#ff0005", "#656210", "#10024e", "#aa7997", "#000e08"],
  dark: ["hsl(217, 70%, 68%)", "hsl(160, 60%, 52%)", "hsl(38, 75%, 58%)", "hsl(258, 65%, 72%)", "hsl(189, 65%, 52%)", "#ff0a02", "#1cfe5a", "#6a3dff", "#eafe00", "#bc3d57", "#fa08c1", "#ffdfd6"],
} as const;

export function usageStatsModelColor(index: number, theme: "light" | "dark"): string {
  if (index < 12) return USAGE_STATS_MODEL_COLORS[theme][index]!;
  const hue = Math.round((index - 12) * 137.508 * 1000) / 1000 % 360;
  return `hsl(${hue}, 70%, ${theme === "dark" ? 68 : 40}%)`;
}

export function usageStatsMonthAnchor(bucket: string, asOf: string, timezone: string = "UTC"): string {
  const parsed = parseDate(bucket);
  const monthEnd = formatDate(Date.UTC(parsed.year, parsed.month, 0));
  const today = usageStatsDate(asOf, timezone);
  return monthEnd < today ? monthEnd : today;
}

// Fixture/legacy pure helper only. Production must consume the server's range instead of rebuilding it here.
export function usageStatsRange(period: "week" | "month" | "all", anchor: string, asOf: string, coveredSince: string, timezone: string = "UTC") {
  const today = usageStatsDate(asOf, timezone);
  const todayEnd = addDays(today, 1);
  let since = coveredSince;
  let until = todayEnd;
  let bucket: "day" | "month" = "month";
  if (period !== "all") {
    const calendar = usageStatsCalendarRange(period, anchor);
    since = calendar.since;
    until = calendar.until;
    bucket = "day";
  }
  const effective = until < todayEnd ? until : todayEnd;
  return { period, since, until, effective_until: effective < since ? since : effective, timezone, bucket };
}

export function usageStatsDate(instant: string | number, timezone: string): string {
  const date = typeof instant === "number" ? new Date(instant) : new Date(instant);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return `${year}-${month}-${day}`;
}

export function usageStatsCalendarRange(period: "week" | "month", anchor: string): {
  since: string;
  until: string;
  bucket: "day";
} {
  const parsed = parseDate(anchor);
  if (period === "week") {
    const weekday = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay();
    const since = formatDate(Date.UTC(parsed.year, parsed.month - 1, parsed.day - ((weekday + 6) % 7)));
    const start = parseDate(since);
    return { since, until: formatDate(Date.UTC(start.year, start.month - 1, start.day + 7)), bucket: "day" };
  }
  return {
    since: formatDate(Date.UTC(parsed.year, parsed.month - 1, 1)),
    until: formatDate(Date.UTC(parsed.year, parsed.month, 1)),
    bucket: "day",
  };
}

export function usageStatsBucketStarts(range: {
  since: string;
  until: string;
  effective_until: string;
  bucket: "day" | "month";
}): string[] {
  const buckets: string[] = [];
  if (range.bucket === "day") {
    let cursor = range.since;
    while (cursor < range.until) {
      buckets.push(cursor);
      cursor = addDays(cursor, 1);
    }
    return buckets;
  }
  const start = parseDate(range.since);
  let year = start.year;
  let month = start.month;
  let cursor = formatDate(Date.UTC(year, month - 1, 1));
  while (cursor < range.effective_until) {
    buckets.push(cursor);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    cursor = formatDate(Date.UTC(year, month - 1, 1));
  }
  return buckets;
}

function addDays(date: string, amount: number): string {
  const parsed = parseDate(date);
  return formatDate(Date.UTC(parsed.year, parsed.month - 1, parsed.day + amount));
}

export function isUsageStatsTokenPartial(coverage: {
  token_partials: {
    total_tokens: boolean;
    provider_total_tokens: boolean;
    ordinary_input: boolean;
    cache_read: boolean;
  };
}): boolean {
  return coverage.token_partials.total_tokens;
}

export function isUsageStatsCostPartial(coverage: {
  unpriced_events: number;
  token_partials: {
    total_tokens: boolean;
    provider_total_tokens: boolean;
    ordinary_input: boolean;
    cache_read: boolean;
  };
}): boolean {
  return coverage.unpriced_events > 0 || coverage.token_partials.provider_total_tokens;
}

export function formatUsageStatsPeriodLabel(
  period: "week" | "month" | "all",
  since: string,
  until: string,
  locale: string,
  t: Translate,
): string {
  const date = (value: string) => new Date(`${value}T00:00:00Z`);
  const format = (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...options }).format(date(value));
  const lastDate = formatDate(date(until).getTime() - 86_400_000);
  const first = parseDate(since);
  const last = parseDate(lastDate);
  const yearMonth = (value: string) => format(value, { year: "numeric", month: "long" });
  if (period === "month" || (period === "all" && first.year === last.year && first.month === last.month)) return yearMonth(since);
  if (period === "all") {
    return t("shared.dateRange", { start: yearMonth(since), end: first.year === last.year ? format(lastDate, { month: "long" }) : yearMonth(lastDate) });
  }
  const withYear = first.year !== last.year;
  const dateOptions: Intl.DateTimeFormatOptions = { ...(withYear ? { year: "numeric" } : {}), month: "long", day: "numeric" };
  const endOptions: Intl.DateTimeFormatOptions = locale.startsWith("ko") && !withYear && first.month === last.month ? { day: "numeric" } : dateOptions;
  return t("shared.dateRange", { start: format(since, dateOptions), end: format(lastDate, endOptions) });
}

export function formatUsageStatsDateWithWeekday(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "long", day: "numeric", weekday: "short" })
    .format(new Date(`${date}T00:00:00Z`));
}

export function shiftUsageStatsAnchor(
  period: "week" | "month" | "all",
  anchor: string,
  direction: number,
): string {
  const parsed = parseDate(anchor);
  if (period === "all" || !Number.isFinite(direction) || direction === 0) return anchor;
  if (period === "week") return formatDate(Date.UTC(parsed.year, parsed.month - 1, parsed.day + (direction < 0 ? -7 : 7)));

  const targetMonth = new Date(Date.UTC(parsed.year, parsed.month - 1 + (direction < 0 ? -1 : 1), 1));
  const year = targetMonth.getUTCFullYear();
  const month = targetMonth.getUTCMonth() + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(parsed.day, lastDay);
  return formatDate(Date.UTC(year, month - 1, day));
}

/** Provider names come from the statistics options; an unlisted id is shown as written. */
export function formatUsageStatsProviderLabel(
  provider: string,
  providers: ReadonlyArray<{ provider: string; label: string }> | undefined,
  t: Translate,
): string {
  if (provider === "unknown") return t("admin.stats.unknownProvider");
  return providers?.find(item => item.provider === provider)?.label ?? provider;
}

/** Catalogue label first, then the raw model id, then the unknown wording. */
export function formatUsageStatsModelLabel(
  model: string | null | undefined,
  label: string | null | undefined,
  t: Translate,
): string {
  if (label) return label;
  if (!model) return t("admin.stats.unknownModel");
  return model;
}

const USAGE_STATS_INPUT_CATEGORIES = new Set([
  "system_prompt",
  "soulstream_injection",
  "user_prompt",
  "tool_result",
  "history_replay",
  "tool_definition",
  "framing",
  "combined_visible",
  "unknown",
  "harness_internal",
]);

export function formatUsageStatsInputCategoryLabel(category: string, t: Translate): string {
  return USAGE_STATS_INPUT_CATEGORIES.has(category) ? t(`admin.stats.${category}`) : category;
}

function parseDate(value: string): { year: number; month: number; day: number } {
  const parts = value.split("-");
  return {
    year: Number(parts[0]),
    month: Number(parts[1]),
    day: Number(parts[2]),
  };
}

export function formatDate(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}
