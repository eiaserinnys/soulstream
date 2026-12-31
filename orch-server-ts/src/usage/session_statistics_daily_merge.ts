// Known difference: missing-input counts can add across dates for the same cross-midnight input.
// Known difference: the resulting ended-only evidence can also mark field partials true.
import type { UsageStatsCoverage, UsageStatsMetrics, UsageStatsOptions } from "@soulstream/wire-schema/session-statistics";
import { statisticsModelKey, type ModelCatalogConfig } from "@soulstream/model-catalog";
import { emptySessionStatisticsMetricState, finalizeSessionStatisticsMetrics, sessionStatisticsProjectMatches,
  type SessionStatisticsMetricState, type SessionStatisticsScope } from "./session_statistics_aggregate.js";
import { addDecimal, decimalString, parseDecimal } from "./session_statistics_decimal.js";
import { buildSessionStatisticsMaterial } from "./session_statistics_material.js";
import { finalizeSessionStatisticsOptions } from "./session_statistics_options.js";
import { visibleProject } from "./session_statistics_visible_project.js";
import { buildDay, buildOverview, finalizeSessionStatisticsAggregate, type SessionStatisticsView } from "./session_statistics_service.js";
import { dailySelectorKey, type DailyAggregateState, type DailyMaterial, type DailySessionState, type DailyGroupState, type DailyOverviewAggregateState,
  type SessionStatisticsDailyState } from "./session_statistics_daily_state.js";
import type { SessionStatisticsReadResult } from "./session_statistics_types.js";

const COUNT_KEYS = ["usage_complete_events", "usage_partial_events", "terminal_missing_usage",
  "ended_input_without_usage", "missing_usage_turns", "pending_inputs", "priced_events",
  "unpriced_events", "unknown_total_token_events"] as const;
const TOKEN_FLAGS = ["total_tokens", "provider_total_tokens", "ordinary_input", "cache_read"] as const;

function knownSum(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return left + right;
}

export function mergeSessionStatisticsMetricStates(
  states: readonly SessionStatisticsMetricState[]): SessionStatisticsMetricState {
  const result = emptySessionStatisticsMetricState();
  for (const state of states) {
    for (const key of Object.keys(result.tokens) as Array<keyof typeof result.tokens>) {
      result.tokens[key] = knownSum(result.tokens[key], state.tokens[key]);
    }
    for (const key of ["total", "cache_read", "non_cache"] as const) {
      const value = state.costs[key];
      if (value !== null) result.costs[key] = decimalString(addDecimal(
        result.costs[key] === null ? null : parseDecimal(result.costs[key]!), parseDecimal(value)));
    }
    for (const key of ["cache_read", "non_cache"] as const) result.costPartials[key] ||= state.costPartials[key];
  }
  for (const key of Object.keys(result.tokens) as Array<keyof typeof result.tokens>) {
    if (result.tokens[key] !== null && !Number.isSafeInteger(result.tokens[key])) result.tokens[key] = null;
  }
  return result;
}

export function emptyDailyCoverage(): UsageStatsCoverage {
  return { usage_complete_events: 0, usage_partial_events: 0, terminal_missing_usage: 0,
    ended_input_without_usage: 0, missing_usage_turns: 0, pending_inputs: 0, priced_events: 0,
    unpriced_events: 0, priced_total_tokens: null, unpriced_total_tokens: null,
    unknown_total_token_events: 0, unattributed_missing_usage: false,
    token_partials: { total_tokens: false, provider_total_tokens: false, ordinary_input: false, cache_read: false } };
}

/** Counts intentionally add across dates; cross-midnight identity dedup is a documented difference. */
export function mergeDailyCoverage(states: readonly DailyOverviewAggregateState[]): UsageStatsCoverage {
  const coverage = emptyDailyCoverage();
  let evidence = false;
  for (const state of states) {
    for (const key of COUNT_KEYS) coverage[key] += state.coverage[key];
    coverage.priced_total_tokens = knownSum(coverage.priced_total_tokens, state.coverage.priced_total_tokens);
    coverage.unpriced_total_tokens = knownSum(coverage.unpriced_total_tokens, state.coverage.unpriced_total_tokens);
    coverage.unattributed_missing_usage ||= state.coverage.unattributed_missing_usage;
    if (state.tokenEvidence) {
      evidence = true;
      for (const key of TOKEN_FLAGS) coverage.token_partials[key] ||= state.coverage.token_partials[key];
    }
  }
  if (!evidence) for (const key of TOKEN_FLAGS) coverage.token_partials[key] = true;
  return coverage;
}

function mergeMaterial(read: SessionStatisticsReadResult, date: string, values: readonly DailyMaterial[]): DailyMaterial {
  const empty = buildSessionStatisticsMaterial({ ...read, rows: [] }, date);
  const parts = new Map<string, DailyMaterial["input_material"]["parts"][number]>();
  const reasons = new Set<string>();
  const coverage = empty.input_material.coverage;
  let toolCalls = 0;
  for (const value of values) {
    toolCalls += value.tool_calls;
    for (const key of Object.keys(coverage) as Array<keyof typeof coverage>) coverage[key] += value.input_material.coverage[key];
    for (const reason of value.input_material.calibration.reasons) reasons.add(reason);
    for (const part of value.input_material.parts) {
      if (part.category === "harness_internal") continue;
      const key = JSON.stringify([part.category, part.source_key, part.measurement]);
      const prior = parts.get(key);
      parts.set(key, {
        ...part,
        raw_chars_utf16: knownSum(prior?.raw_chars_utf16 ?? null, part.raw_chars_utf16 ?? null),
        approximate_tokens: knownSum(prior?.approximate_tokens ?? null, part.approximate_tokens),
        share: null,
      });
    }
  }
  const total = [...parts.values()].reduce<number | null>((sum, part) => knownSum(sum, part.approximate_tokens), null);
  const sorted = [...parts.values()].sort((a, b) => {
    for (const [left, right] of [[a.category, b.category], [a.source_key ?? "", b.source_key ?? ""], [a.measurement, b.measurement]]) {
      if (left !== right) return left! < right! ? -1 : 1;
    }
    return 0;
  }).map(part => ({ ...part, share: total !== null && total > 0 && part.approximate_tokens !== null ? part.approximate_tokens / total : null }));
  return { tool_calls: toolCalls, input_material: { ...empty.input_material,
    observed_chars_utf16: values.reduce<number | null>((sum, value) => knownSum(sum, value.input_material.observed_chars_utf16 ?? null), null),
    observed_approximate_tokens: total,
    parts: [...sorted, ...empty.input_material.parts], coverage,
    calibration: { ...empty.input_material.calibration, reasons: [...new Set([...empty.input_material.calibration.reasons, ...reasons])].sort() },
  } };
}

function dailyView(read: SessionStatisticsReadResult, days: readonly SessionStatisticsDailyState[],
  catalog: ModelCatalogConfig): SessionStatisticsView {
  const authorized = new Map(read.sessions.map(session => [session.sessionId, session]));
  const pairs = new Map(read.sessions.map(session => [JSON.stringify([session.folderId, session.cardFolderId]), session]));
  type Cell = { day: string; cell: DailySessionState | DailyGroupState; projectId: string | null; projectLabel: string };
  const cells = days.filter(day => read.range.since <= day.day && day.day < read.range.effective_until)
    .flatMap(day => {
      const result: Cell[] = [];
      for (const cell of day.groups ?? day.sessions) {
        const isSession = "sessionId" in cell;
        const session = isSession ? authorized.get(cell.sessionId)
          : pairs.get(JSON.stringify([cell.folderId, cell.cardFolderId]));
        const project = session ? null
          : isSession || read.visibleFolders === undefined ? null
            : visibleProject(read.visibleFolders, cell.folderId ?? cell.cardFolderId);
        if (session || project) result.push({ day: day.day, cell,
          projectId: session?.projectId ?? project?.id ?? null,
          projectLabel: session?.projectLabel ?? project?.label ?? "미분류" });
      }
      return result;
    });
  const models: UsageStatsOptions["models"] = [];
  const projects: UsageStatsOptions["projects"] = [];
  const weights = new Map<string, number>();
  for (const { cell, projectId, projectLabel } of cells) {
    models.push(...cell.options);
    if (projectId !== null) {
      if (cell.options.length > 0) projects.push({ project_id: projectId, label: projectLabel });
      weights.set(projectId, (weights.get(projectId) ?? 0)
        + (cell.selectors[dailySelectorKey({})]!.metrics.tokens.total_tokens ?? 0));
    }
  }
  const emptyMetric = emptySessionStatisticsMetricState();
  const emptyMaterial = buildSessionStatisticsMaterial({ ...read, rows: [] }, read.range.since);
  const fallback = (cell: DailySessionState | DailyGroupState): DailyAggregateState => {
    const coverage = emptyDailyCoverage();
    coverage.unattributed_missing_usage = cell.selectors[dailySelectorKey({})]!.coverage.unattributed_missing_usage;
    if (cell.unattributedAllFields) for (const key of TOKEN_FLAGS) coverage.token_partials[key] = true;
    return { metrics: emptyMetric, coverage, sourceCount: 0, tokenEvidence: cell.unattributedAllFields, material: emptyMaterial };
  };
  const cellsByDay = new Map<string, Cell[]>();
  const cellsByMonth = new Map<string, Cell[]>();
  for (const cell of cells) {
    const daily = cellsByDay.get(cell.day) ?? [];
    daily.push(cell);
    cellsByDay.set(cell.day, daily);
    const month = cell.day.slice(0, 7);
    const monthly = cellsByMonth.get(month) ?? [];
    monthly.push(cell);
    cellsByMonth.set(month, monthly);
  }
  const select = (scope: SessionStatisticsScope) => {
    const respects = scope.respectQueryFilters !== false;
    const query = respects ? read.query : { provider: null, model: null, project_ids: undefined };
    const provider = scope.provider ?? query.provider ?? undefined;
    const queryModel = query.model == null ? undefined : provider === undefined ? query.model
      : statisticsModelKey(catalog, provider, query.model);
    const scopeModel = scope.model === undefined ? undefined : provider === undefined ? scope.model.value
      : statisticsModelKey(catalog, provider, scope.model.value);
    const conflict = (scope.provider !== undefined && query.provider != null && scope.provider !== query.provider)
      || (scopeModel !== undefined && queryModel !== undefined && scopeModel !== queryModel);
    let keys: string[];
    if (provider === undefined && scope.model === undefined && query.model != null) {
      const matches = [...new Map(models.filter(option => option.model === statisticsModelKey(catalog, option.provider, query.model!))
        .map(option => [JSON.stringify([option.provider, option.model]), option])).values()];
      const modelKeys = new Set(matches.map(option => option.model));
      keys = modelKeys.size > 1
        ? matches.map(option => dailySelectorKey({ provider: option.provider, model: { value: option.model } }))
        : [dailySelectorKey({ model: { value: matches[0]?.model ?? query.model } })];
    } else {
      const model = scope.model !== undefined ? { value: scopeModel! }
        : queryModel === undefined ? undefined : { value: queryModel };
      keys = [dailySelectorKey({ provider, model })];
    }
    const scopedCells = scope.date === undefined ? cells
      : scope.date.length === 7 ? cellsByMonth.get(scope.date) ?? [] : cellsByDay.get(scope.date) ?? [];
    return scopedCells.filter(({ projectId: project }) => {
      return (query.project_ids === undefined || sessionStatisticsProjectMatches(project, query.project_ids))
        && (scope.projectIds === undefined || scope.projectIds.includes(project));
    }).flatMap(({ cell }) => conflict ? [fallback(cell)] : keys.map(key => {
      const state = cell.selectors[key] ?? fallback(cell);
      if (!("sessionId" in cell) || !read.hiddenSessions?.has(cell.sessionId) || !("material" in state)) return state;
      const { material } = state as DailyAggregateState;
      return { ...state, material: { ...material, input_material: {
        ...material.input_material, parts: material.input_material.parts.map(part => ({ ...part, source_key: null })),
      } } };
    }));
  };
  const aggregateCache = new Map<string, ReturnType<SessionStatisticsView["aggregate"]>>();
  return {
    options: finalizeSessionStatisticsOptions(models, projects, weights, catalog),
    hasUsage: cells.some(({ cell }) => cell.hasUsage),
    hasUnclassifiedUsage: cells.some(({ cell, projectId }) => cell.hasUsage && projectId === null),
    aggregate(scope) {
      const key = JSON.stringify(scope);
      let result = aggregateCache.get(key);
      if (result === undefined) {
        const selected = select(scope);
        const metrics: UsageStatsMetrics = finalizeSessionStatisticsMetrics(mergeSessionStatisticsMetricStates(selected.map(state => state.metrics)));
        result = finalizeSessionStatisticsAggregate(read, metrics, mergeDailyCoverage(selected));
        aggregateCache.set(key, result);
      }
      return result;
    },
    rowCount: scope => select(scope).reduce((total, state) => total + state.sourceCount, 0),
    material: date => mergeMaterial(read, date, select({ date }).map(state =>
      "material" in state ? (state as DailyAggregateState).material : emptyMaterial)),
  };
}

export function buildDailyOverview(read: SessionStatisticsReadResult,
  days: readonly SessionStatisticsDailyState[], catalog: ModelCatalogConfig) {
  return buildOverview(read, catalog, dailyView(read, days, catalog));
}

export function buildDailyDay(read: SessionStatisticsReadResult,
  days: readonly SessionStatisticsDailyState[], date: string, catalog: ModelCatalogConfig) {
  return buildDay(read, date, catalog, dailyView(read, days, catalog));
}
