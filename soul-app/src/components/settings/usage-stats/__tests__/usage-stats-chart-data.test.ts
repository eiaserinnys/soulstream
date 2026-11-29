import {
  buildUsageStatsOverview,
  USAGE_STATS_FIXTURE_ANCHOR,
} from '../../../../../../packages/soul-ui/src/lib/usage-stats-fixtures';
import type { UsageStatsPeriod, UsageStatsProvider, UsageStatsSeriesPoint } from '../../../../../../packages/wire-schema/src/session_statistics';
import { makeUsageStatsBuckets } from '../usage-stats-chart-data';
import { usageStatsModelColor, usageStatsModelColorIndex } from '../../../../../../packages/soul-ui/src/lib/usage-stats-format';

const providerColors: Record<UsageStatsProvider, string> = {
  claude: 'claude',
  codex: 'codex',
  antigravity: 'antigravity',
  deepseek: 'deepseek',
  kimi: 'kimi',
  unknown: 'unknown',
};

test('열한 모델의 차트 색은 roster 순서의 비중 색과 같다', () => {
  const overview = buildUsageStatsOverview({ period: 'week', anchor: USAGE_STATS_FIXTURE_ANCHOR, provider: 'claude' });
  const models = Array.from({ length: 11 }, (_, index) => `fixture-model-${index}`);
  const point = overview.series.find(item => item.provider !== undefined)!;
  const points = models.map(model => ({ ...point, model, provider: 'claude' as const }));
  const colors = Object.fromEntries(models.map(model => [model, usageStatsModelColor(usageStatsModelColorIndex(model, models), 'light')]));
  const buckets = makeUsageStatsBuckets(points, 'week', overview.range, 'tokens', 'model', providerColors, {}, 'muted', overview.projection_status.covered_since, colors);
  const segments = buckets.flatMap(bucket => bucket.segments);
  expect(segments.map(segment => segment.color)).toEqual(models.map(model => colors[model]));
  expect(new Set(segments.map(segment => segment.color)).size).toBe(11);
});

function bucketsFor(period: UsageStatsPeriod, anchor: string) {
  const overview = buildUsageStatsOverview({ period, anchor });
  const points = overview.series.filter(point => point.provider !== undefined && point.project_id === undefined);
  return makeUsageStatsBuckets(
    points,
    period,
    overview.range,
    'tokens',
    'model',
    providerColors,
    {},
    'muted',
    overview.projection_status.covered_since,
  );
}

test('주간과 월간은 기록이 없는 날짜도 균등한 기간 칸으로 만든다', () => {
  const week = bucketsFor('week', USAGE_STATS_FIXTURE_ANCHOR);
  const month = bucketsFor('month', USAGE_STATS_FIXTURE_ANCHOR);

  expect(week.map(bucket => bucket.id)).toEqual([
    'day-2026-10-12', 'day-2026-10-13', 'day-2026-10-14', 'day-2026-10-15',
    'day-2026-10-16', 'day-2026-10-17', 'day-2026-10-18',
  ]);
  expect(month).toHaveLength(31);
  expect(month[17].availability).toBe('available');
  expect(month[18].availability).toBe('available');
  expect(month[19].availability).toBe('future');
  expect(month[19].selectable).toBe(false);
});

test('전체 보기는 월별 칸을 만들고 기록 전 주간은 모두 비활성이다', () => {
  const all = bucketsFor('all', USAGE_STATS_FIXTURE_ANCHOR);
  const beforeCoverage = bucketsFor('week', '2026-08-16');

  expect(all.map(bucket => bucket.id)).toEqual(['month-2026-09-01', 'month-2026-10-01']);
  expect(beforeCoverage.every(bucket => bucket.availability === 'before-coverage' && !bucket.selectable)).toBe(true);
});
test('실제 DeepSeek 필터 응답은 금요일의 미기록 포인트를 보존한다', () => {
  const overview = buildUsageStatsOverview({ period: 'week', anchor: '2026-10-17', provider: 'deepseek' });
  const friday = overview.series.filter(point => point.provider === 'deepseek' && point.bucket_start === '2026-10-16');
  expect(friday.length).toBeGreaterThan(0);
  expect(friday.every(point => point.metrics.total_tokens === null)).toBe(true);
  const buckets = makeUsageStatsBuckets(
    friday, 'week', overview.range, 'tokens', 'model', providerColors, {}, 'muted',
    overview.projection_status.covered_since,
  );
  expect(buckets.find(bucket => bucket.id === 'day-2026-10-16')?.segments.every(segment => segment.value === null && !segment.partial)).toBe(true);
});

test('기록 전 bucket의 양수 known 합은 before-coverage로 가려지지 않는다', () => {
  const overview = buildUsageStatsOverview({ period: 'week', anchor: '2026-08-16' });
  const positive: UsageStatsSeriesPoint = {
    bucket_start: '2026-08-14',
    provider: 'codex',
    model: 'gpt-6-luna',
    label: 'Codex',
    metrics: {
      input_total: 40,
      cache_read: 0,
      cache_write: 0,
      output_total: 10,
      reasoning_output: 0,
      total_tokens: 50,
      provider_total_tokens: 50,
      ordinary_input: 40,
      reference_cost_usd: null,
      reference_cost_breakdown: {
        cache_read: { known_cost_usd: null, is_partial: false },
        non_cache: { known_cost_usd: null, is_partial: false },
      },
    },
  };
  const buckets = makeUsageStatsBuckets(
    [positive], 'week', overview.range, 'tokens', 'model', providerColors, {}, 'muted',
    overview.projection_status.covered_since,
  );
  const friday = buckets.find(bucket => bucket.id === 'day-2026-08-14');
  expect(friday).toMatchObject({ availability: 'available', selectable: true });
  expect(friday?.segments.map(segment => segment.value)).toEqual([50]);
});
