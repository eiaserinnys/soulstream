import type { UsageStatsAggregate, UsageStatsPeriod } from '../../../../../packages/wire-schema/src/session_statistics';
import { isUsageStatsCostPartial, formatUsageStatsPeriodLabel as koreanPeriodLabel } from '../../../../../packages/soul-ui/src/lib/usage-stats-format';
import { getAppLanguage, getAppLocale, translate } from '../../../i18n/appI18n';

type Metrics = UsageStatsAggregate['metrics'];
type Coverage = UsageStatsAggregate['coverage'];
type Measure = 'tokens' | 'cost';

export function usageDate(date: string, options: Intl.DateTimeFormatOptions): string {
  const format = new Intl.DateTimeFormat(getAppLocale(), { ...options, timeZone: 'UTC' });
  return format.format(new Date(`${date}T00:00:00Z`));
}

export function formatUsageStatsDateWithWeekday(date: string): string {
  return usageDate(date, { month: 'long', day: 'numeric', weekday: 'short' });
}

export function formatUsageStatsPeriodLabel(period: UsageStatsPeriod, since: string, until: string): string {
  if (getAppLanguage() === 'ko') return koreanPeriodLabel(period, since, until);
  const last = new Date(Date.parse(`${until}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const options: Intl.DateTimeFormatOptions = period === 'week'
    ? { month: 'short', day: 'numeric', ...(since.slice(0, 4) === last.slice(0, 4) ? {} : { year: 'numeric' }) }
    : { year: 'numeric', month: 'short' };
  const first = usageDate(since, options);
  return period === 'month' ? first : `${first} ~ ${usageDate(last, options)}`;
}

export function formatUsageNumber(value: number, metric: Measure): string {
  return value.toLocaleString(getAppLocale(), metric === 'tokens'
    ? { notation: 'compact', maximumFractionDigits: 1 }
    : { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' });
}

export function formatUsageStatsValue(
  metrics: Metrics, coverage: Coverage, metric: Measure, row: boolean, includeCacheRead: boolean,
): string {
  if (metric === 'tokens') {
    const value = includeCacheRead ? metrics.provider_total_tokens : metrics.total_tokens;
    const partial = includeCacheRead ? coverage.token_partials.provider_total_tokens : coverage.token_partials.total_tokens;
    return value === null || (value === 0 && partial)
      ? translate('admin:stats.missingUsage')
      : `${formatUsageNumber(value, metric)}${partial ? '+' : ''}`;
  }
  if (row && metrics.provider_total_tokens === null) return translate('admin:stats.missingUsage');
  const { known_cost_usd: value, is_partial: partial } = includeCacheRead
    ? { known_cost_usd: metrics.reference_cost_usd, is_partial: isUsageStatsCostPartial(coverage) }
    : metrics.reference_cost_breakdown.non_cache;
  return value === null || (value === 0 && partial)
    ? translate(row ? 'admin:stats.unknownPrice' : 'admin:stats.unknownCost')
    : `${formatUsageNumber(value, metric)}${partial ? '+' : ''}`;
}

export function formatUsageStatsCacheSplit(metrics: Metrics | null | undefined, coverage: Coverage | null | undefined, includeCacheRead: boolean) {
  const rule = translate(includeCacheRead ? 'admin:stats.cacheReadIncludedRule' : 'admin:stats.cacheReadExcludedRule');
  if (!metrics || !coverage) return { cacheReadLine: rule, cacheReadCostLine: rule };
  const valueLabel = includeCacheRead ? 'admin:stats.cacheReadValueIncluded' : 'admin:stats.cacheReadValueExcluded';
  const tokens = metrics.cache_read;
  const partial = coverage.token_partials.cache_read;
  const cost = metrics.reference_cost_breakdown.cache_read;
  return {
    cacheReadLine: tokens === null || (tokens === 0 && partial)
      ? translate('admin:stats.cacheReadMissing')
      : translate(valueLabel, { value: `${formatUsageNumber(tokens, 'tokens')}${partial ? '+' : ''}` }),
    cacheReadCostLine: cost.known_cost_usd === null || (cost.known_cost_usd === 0 && cost.is_partial)
      ? translate('admin:stats.cacheReadUnknownCost')
      : translate(valueLabel, { value: `${formatUsageNumber(cost.known_cost_usd, 'cost')}${cost.is_partial ? '+' : ''}` }),
  };
}

export function formatUsageStatsCoverage(priced: number | null, observed: number | null, partial = false): string {
  if (!observed || !Number.isFinite(observed) || observed <= 0) return '';
  if (partial || priced === null || !Number.isFinite(priced) || priced < 0 || priced > observed) {
    return translate('admin:stats.partialCoverage');
  }
  const percent = (priced / observed).toLocaleString(getAppLocale(), { style: 'percent' });
  return translate('admin:stats.pricedCoverage', { percent });
}

export function formatUsageStatsApproximateTokens(value: number | null, observed = false, partial = false): string {
  if (value === null) return translate(observed ? 'admin:stats.unobserved' : 'admin:stats.missingUsage');
  if (partial && value === 0) return translate('admin:stats.missingUsage');
  return translate(observed ? 'admin:stats.estimated' : 'admin:stats.approximate', {
    value: `${value.toLocaleString(getAppLocale())}${partial ? '+' : ''}`,
  });
}
