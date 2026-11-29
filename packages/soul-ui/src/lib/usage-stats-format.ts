// soul-app imports this source file directly. Keep it import-free and avoid
// destructuring/spread so Metro does not need to inject Babel runtime helpers.
export function formatUsageStatsTokenCount(value: number | null | undefined, compact = true): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "미기록";
  if (value === 0) return "0";
  if (compact) {
    return new Intl.NumberFormat("ko-KR", {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(value);
  }
  return value.toLocaleString("en-US");
}

export function formatUsageStatsUsd(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "미확인";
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
  denominatorPartial = false,
): string {
  if (typeof observedTokens !== "number" || !Number.isFinite(observedTokens) || observedTokens <= 0) return "";
  if (denominatorPartial) return "일부만 환산";
  if (typeof pricedTokens !== "number" || !Number.isFinite(pricedTokens) || pricedTokens < 0 || pricedTokens > observedTokens) return "일부만 환산";
  const percent = Math.round((pricedTokens / observedTokens) * 100);
  return `기록 토큰 ${percent}% 환산`;
}

export const USAGE_STATS_LABELS = {
  missingUsage: "미기록", unknownPrice: "정가 미확인", unknownCost: "미확인",
  cacheReadCost: "캐시 읽기",
  cacheReadExcludedRule: "캐시 읽기 제외", cacheReadIncludedRule: "캐시 읽기 포함",
  cacheReadToggleGroup: "캐시 읽기", cacheReadExclude: "캐시 제외", cacheReadInclude: "캐시 포함",
  beforeCoverage: "이 기간은 기록 전입니다", emptyRange: "이 기간에 기록이 없습니다",
  missingInput: "일부 세션 미기록",
};

export function formatUsageStatsApproximateTokens(value: number | null, observed = false, partial = false): string {
  if (value === null) return observed ? "관측 안 됨" : "미기록";
  if (partial && value === 0) return "미기록";
  return `${observed ? "추정 " : ""}약 ${value.toLocaleString("ko-KR")}${partial ? "+" : ""} 토큰`;
}

export function formatUsageStatsInputSize(tokens: number | null, chars: number | null | undefined, observed = false, partial = false): string {
  if (chars === undefined) return formatUsageStatsApproximateTokens(tokens, observed, partial);
  if (chars === null || (partial && chars === 0)) return observed ? "관측 안 됨" : "미기록";
  return `${chars.toLocaleString("ko-KR")}${partial ? "+" : ""}자`;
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
  metric: "tokens" | "cost", row = false, includeCacheRead = false,
): string {
  if (metric === "tokens") {
    const value = includeCacheRead ? metrics.provider_total_tokens : metrics.total_tokens;
    const partial = includeCacheRead
      ? coverage.token_partials.provider_total_tokens
      : coverage.token_partials.total_tokens;
    if (value === null || (value === 0 && partial)) return USAGE_STATS_LABELS.missingUsage;
    return `${formatUsageStatsTokenCount(value)}${partial ? "+" : ""}`;
  }
  if (row && metrics.provider_total_tokens === null) return USAGE_STATS_LABELS.missingUsage;
  if (!includeCacheRead) return formatUsageStatsSplitCost(metrics.reference_cost_breakdown.non_cache, row);
  const partial = isUsageStatsCostPartial(coverage);
  if (metrics.reference_cost_usd === null || (metrics.reference_cost_usd === 0 && partial)) return row ? USAGE_STATS_LABELS.unknownPrice : USAGE_STATS_LABELS.unknownCost;
  return `${formatUsageStatsUsd(metrics.reference_cost_usd)}${partial ? "+" : ""}`;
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
): { cacheReadLine: string; cacheReadCostLine: string } {
  const rule = includeCacheRead ? USAGE_STATS_LABELS.cacheReadIncludedRule : USAGE_STATS_LABELS.cacheReadExcludedRule;
  if (!metrics || !coverage) {
    return {
      cacheReadLine: rule,
      cacheReadCostLine: rule,
    };
  }
  const tokenPartials = coverage.token_partials;
  const cacheReadPartial = tokenPartials.cache_read;
  let cacheReadLine = `${USAGE_STATS_LABELS.cacheReadCost} ${USAGE_STATS_LABELS.missingUsage}`;
  if (metrics.cache_read !== null && !(metrics.cache_read === 0 && cacheReadPartial)) {
    cacheReadLine = `${USAGE_STATS_LABELS.cacheReadCost} ${formatUsageStatsTokenCount(metrics.cache_read)}${cacheReadPartial ? "+" : ""} ${includeCacheRead ? "포함" : "제외"}`;
  }
  const cacheReadCost = metrics.reference_cost_breakdown.cache_read;
  const cacheReadCostLine = cacheReadCost.known_cost_usd === null || (cacheReadCost.known_cost_usd === 0 && cacheReadCost.is_partial)
    ? `${USAGE_STATS_LABELS.cacheReadCost} ${USAGE_STATS_LABELS.unknownCost}`
    : `${USAGE_STATS_LABELS.cacheReadCost} ${formatUsageStatsSplitCost(cacheReadCost)} ${includeCacheRead ? "포함" : "제외"}`;
  return {
    cacheReadLine,
    cacheReadCostLine,
  };
}

function formatUsageStatsSplitCost(component: { known_cost_usd: number | null; is_partial: boolean }, row = false): string {
  if (component.known_cost_usd === null || (component.known_cost_usd === 0 && component.is_partial)) {
    return row ? USAGE_STATS_LABELS.unknownPrice : USAGE_STATS_LABELS.unknownCost;
  }
  return `${formatUsageStatsUsd(component.known_cost_usd)}${component.is_partial ? "+" : ""}`;
}

export function usageStatsModelColorIndex(model: string | null | undefined, roster: readonly (string | null)[]): number {
  if (!model) return -1;
  return roster.indexOf(model);
}

const USAGE_STATS_MODEL_COLORS = {
  light: ["#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#06b6d4", "#f97316", "#ef4444", "#ec4899", "#84a900", "#0d9488", "#a855f7", "#b45309"],
  dark: ["hsl(217, 70%, 68%)", "hsl(160, 60%, 52%)", "hsl(38, 75%, 58%)", "hsl(258, 65%, 72%)", "hsl(189, 65%, 52%)", "hsl(25, 70%, 60%)", "hsl(0, 65%, 66%)", "hsl(330, 72%, 70%)", "hsl(75, 65%, 58%)", "hsl(175, 65%, 55%)", "hsl(280, 70%, 75%)", "hsl(45, 70%, 70%)"],
} as const;

export function usageStatsModelColor(index: number, theme: "light" | "dark"): string {
  if (index < 12) return USAGE_STATS_MODEL_COLORS[theme][index]!;
  const hue = Math.round((index - 12) * 137.508 * 1000) / 1000 % 360;
  return `hsl(${hue}, 70%, ${theme === "dark" ? 68 : 40}%)`;
}

export function usageStatsMonthAnchor(bucket: string, asOf: string): string {
  const parsed = parseDate(bucket);
  const monthEnd = formatDate(Date.UTC(parsed.year, parsed.month, 0));
  const today = usageStatsKstDate(asOf);
  return monthEnd < today ? monthEnd : today;
}

// Fixture/legacy pure helper only. Production must consume the server's range instead of rebuilding it here.
export function usageStatsRange(period: "week" | "month" | "all", anchor: string, asOf: string, coveredSince: string) {
  const today = usageStatsKstDate(asOf);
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
  return { period, since, until, effective_until: effective < since ? since : effective, timezone: "Asia/Seoul" as const, bucket };
}

export function usageStatsKstDate(instant: string | number): string {
  const date = typeof instant === "number" ? new Date(instant) : new Date(instant);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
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
): string {
  if (period === "month") return formatYearMonth(since);

  const untilDate = parseDate(until);
  const lastDate = formatDate(Date.UTC(untilDate.year, untilDate.month - 1, untilDate.day - 1));
  if (period === "week") {
    const start = parseDate(since);
    const end = parseDate(lastDate);
    if (start.year !== end.year) {
      return `${formatYearDate(since)} ~ ${formatYearDate(lastDate)}`;
    }
    if (start.month !== end.month) {
      return `${formatMonthDate(since)} ~ ${formatMonthDate(lastDate)}`;
    }
    return `${formatMonthDate(since)} ~ ${end.day}일`;
  }

  const first = parseDate(since);
  const last = parseDate(lastDate);
  if (first.year === last.year && first.month === last.month) return formatYearMonth(since);
  const firstLabel = formatYearMonth(since);
  const lastLabel = first.year === last.year ? `${last.month}월` : formatYearMonth(lastDate);
  return `${firstLabel} ~ ${lastLabel}`;
}

export function formatUsageStatsDateWithWeekday(date: string): string {
  const parsed = parseDate(date);
  const weekday = ["일", "월", "화", "수", "목", "금", "토"][
    new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay()
  ];
  return `${parsed.month}월 ${parsed.day}일 (${weekday})`;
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

export function formatUsageStatsProviderLabel(provider: string): string {
  if (provider === "claude") return "Claude";
  if (provider === "codex") return "Codex";
  if (provider === "antigravity") return "Antigravity";
  if (provider === "deepseek") return "DeepSeek";
  if (provider === "kimi") return "Kimi";
  if (provider === "unknown") return "공급자 미확인";
  return provider;
}

/** Catalogue label first, then the raw model id, then the unknown wording. */
export function formatUsageStatsModelLabel(
  model: string | null | undefined,
  label?: string | null,
): string {
  if (label) return label;
  if (!model) return "모델 미상";
  return model;
}

export function formatUsageStatsInputCategoryLabel(category: string): string {
  if (category === "system_prompt") return "시스템 프롬프트";
  if (category === "soulstream_injection") return "소울스트림 주입";
  if (category === "user_prompt") return "사용자 프롬프트";
  if (category === "tool_result") return "툴 결과";
  if (category === "history_replay") return "이전 대화 재전달";
  if (category === "tool_definition") return "툴 정의";
  if (category === "framing") return "구분자·형식";
  if (category === "combined_visible") return "합쳐진 입력 자료";
  if (category === "unknown") return "분류 미확인";
  if (category === "harness_internal") return "하네스 내부 입력";
  return category;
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

function formatYearMonth(value: string): string {
  const date = parseDate(value);
  return `${date.year}년 ${date.month}월`;
}

function formatMonthDate(value: string): string {
  const date = parseDate(value);
  return `${date.month}월 ${date.day}일`;
}

function formatYearDate(value: string): string {
  const date = parseDate(value);
  return `${date.year}년 ${date.month}월 ${date.day}일`;
}
