import { buildUsageStatsDayDetail, buildUsageStatsOverview } from '../../../packages/soul-ui/src/lib/usage-stats-fixtures';
import type { UsageStatsDayDetail, UsageStatsOverview, UsageStatsQuery } from '../../../packages/wire-schema/src/session_statistics';

export function createUsageStatsReviewApi() {
  return {
    getSessionStatistics: async (query: UsageStatsQuery): Promise<UsageStatsOverview> => {
      const overview = buildUsageStatsOverview(query);
      overview.options.projects.push({ project_id: 'fixture-long-project', label: '검수용 이름이 아주 긴 프로젝트 선택값 예시입니다' });
      const models = Array.from({ length: 11 }, (_, index) => `fixture-model-${index + 1}`);
      overview.options.model_rosters = overview.options.model_rosters.filter(item => item.provider !== 'claude');
      overview.options.model_rosters.push({ provider: 'claude', models });
      overview.options.models = overview.options.models.filter(item => item.provider !== 'claude');
      overview.options.models.push(...models.map(model => ({ provider: 'claude' as const, model, backend: 'claude', label: model })));
      if (query.provider === 'claude' && !query.model) {
        const row = overview.by_model.find(item => item.model !== null);
        const point = overview.series.find(item => item.provider === 'claude');
        if (row && point) {
          overview.by_model = models.map(model => ({ ...row, model, model_label: model, attribution: 'model' as const }));
          overview.series = models.map(model => ({ ...point, model, label: model }));
        }
      }
      return overview;
    },
    getSessionStatisticsDay: async (date: string, query: UsageStatsQuery): Promise<UsageStatsDayDetail> => {
      const roster = buildUsageStatsOverview(query).by_project
        .flatMap(row => row.project_id && row.project_id !== '__other__' ? [row.project_id] : []);
      return buildUsageStatsDayDetail(date, query, roster);
    },
  };
}
