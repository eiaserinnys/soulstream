import React from 'react';
import { TouchableOpacity } from 'react-native';
import { createUsageStatsMockFetch, trackUsageStatsResponse, type UsageStatsMockState } from '../../../../test-support/usage-stats-mock-api';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import {
  buildUsageStatsDayDetail,
  buildUsageStatsOverview,
  USAGE_STATS_FIXTURE_ANCHOR,
} from '../../../../../../packages/soul-ui/src/lib/usage-stats-fixtures';
import {
  formatUsageStatsTokenCount,
  formatUsageStatsUsd,
} from '../../../../../../packages/soul-ui/src/lib/usage-stats-format';
import { UsageStatsSettingsSection } from '../UsageStatsSettingsSection';
import { UsageShareRow } from '../UsageShareRow';
import { translateShared } from '../../../../i18n/appI18n';
import { usePublishOriginsStore } from '../../../../store/publishOriginsStore';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
const originalFetch = global.fetch;
let pendingResponses: Promise<unknown>[];
beforeEach(() => {
  usePublishOriginsStore.setState({ systemTimezone: 'Asia/Seoul' });
  pendingResponses = [];
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-18T03:00:00.000Z'));
  jest.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue(USAGE_STATS_FIXTURE_ANCHOR);
  global.fetch = jest.fn(createUsageStatsMockFetch('ready', originalFetch, pendingResponses));
});
afterEach(() => { usePublishOriginsStore.getState().clear(); jest.restoreAllMocks(); global.fetch = originalFetch; });

test.each(['loading', 'error', 'forbidden'] as const)('%s 응답 상태에서도 기간과 두 필터를 유지한다', async state => {
  const screen = render(<UsageStatsTestHarness initialState={state}><UsageStatsSettingsSection /></UsageStatsTestHarness>);
  await flushResponses();
  if (state === 'error') expect(screen.getByText('다시 불러오기')).toBeTruthy();
  if (state === 'forbidden') expect(screen.getByText('이 통계를 볼 권한이 없습니다.')).toBeTruthy();
  expect(screen.getByTestId('usage-stats-controls')).toBeTruthy();
  expect(screen.getByTestId('settings-section-usage-stats-summary')).toBeTruthy();
  expect(screen.getByLabelText('모델: 모든 모델')).toBeTruthy();
  expect(screen.getByLabelText('프로젝트: 모든 프로젝트')).toBeTruthy();
});

test('unknown share는 track을 숨기고 실측0 share는 track을 유지한다', () => {
  const screen = render(<UsageShareRow testID="share" label="DeepSeek" value="미기록" color="blue" share={null} />);
  expect(screen.queryByTestId('share-track', { includeHiddenElements: true })).toBeNull();
  screen.rerender(<UsageShareRow testID="share" label="Codex" value="0" color="blue" share={0} />);
  expect(screen.getByTestId('share-track', { includeHiddenElements: true })).toBeTruthy();
});

test('비대화형 share 행은 눌림 표면을 만들지 않고 대화형 행은 기존 동작을 유지한다', () => {
  const staticRow = render(<UsageShareRow testID="static-share" label="캐시 읽기" value="$1.00" color="blue" share={null} />);
  expect(staticRow.UNSAFE_root.findAllByType(TouchableOpacity)).toHaveLength(0);
  expect(staticRow.getByTestId('static-share').props.accessibilityRole).toBeUndefined();

  const onPress = jest.fn();
  const interactiveRow = render(<UsageShareRow testID="interactive-share" label="Codex" value="$1.00" color="blue" share={0.5} onPress={onPress} />);
  expect(interactiveRow.UNSAFE_root.findAllByType(TouchableOpacity)).toHaveLength(1);
  fireEvent.press(interactiveRow.getByTestId('interactive-share'));
  expect(onPress).toHaveBeenCalledTimes(1);
});
function UsageStatsTestHarness({ initialState = 'ready', children }: { initialState?: UsageStatsMockState; children: React.ReactNode }) {
  global.fetch = jest.fn(createUsageStatsMockFetch(initialState, originalFetch, pendingResponses));
  return <>{children}</>;
}
async function ready(screen: ReturnType<typeof render>) {
  await flushResponses();
  expect(screen.getByTestId('usage-stats-total-tokens')).toBeTruthy();
}

async function flushResponses() {
  do {
    await act(async () => { await Promise.allSettled(pendingResponses.splice(0)); });
  } while (pendingResponses.length > 0);
}

function immediateResponse(response: Response): Promise<Response> {
  return trackUsageStatsResponse(pendingResponses, Promise.resolve(response));
}

test.each([true, false])('집계되지 않은 날 안내는 해당 정보가 있을 때만 보인다: %s', async incomplete => {
  const data = { ...buildUsageStatsOverview({ period: 'week', anchor: USAGE_STATS_FIXTURE_ANCHOR }),
    ...(incomplete ? { unprepared_days: { count: 8, from: '2026-10-01', to: '2026-10-08' } } : {}) };
  global.fetch = jest.fn(() => immediateResponse(new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  const notice = screen.queryByTestId('usage-stats-unprepared-days');
  expect(Boolean(notice)).toBe(incomplete);
  if (notice) {
    expect(notice.props.children).toContain('2026-10-01');
    expect(notice.props.children).toContain('2026-10-08');
  }
});

function expectCacheReadIncluded(screen: ReturnType<typeof render>) {
  expect(screen.getByTestId('settings-segment-usage-stats-cache-read-include').props.accessibilityState)
    .toMatchObject({ selected: true });
}

function requestUrl(input: unknown): URL {
  return new URL(String(input), 'https://usage-stats.mock');
}

async function chooseView(screen: ReturnType<typeof render>, name: '모델별' | '프로젝트별') {
  fireEvent.press(screen.getByLabelText(name));
}

test('보기 단추 아래에 두 필터가 있고 빈 화면에서도 보인다', async () => {
  const screen = render(<UsageStatsTestHarness initialState="loading"><UsageStatsSettingsSection /></UsageStatsTestHarness>);
  expect(screen.getByTestId('settings-segment-usage-stats-view-model').props.accessibilityState.selected).toBe(true);
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-view-project'));
  expect(screen.getByTestId('settings-segment-usage-stats-view-project').props.accessibilityState.selected).toBe(true);
  expect(within(screen.getByTestId('usage-stats-models')).getByLabelText('모델: 모든 모델')).toBeTruthy();
  expect(within(screen.getByTestId('usage-stats-models')).getByLabelText('프로젝트: 모든 프로젝트')).toBeTruthy();
});

test('조작 영역은 폭 측정 상태 없이 내용 폭으로 줄을 나눈다', async () => {
  const screen = render(<UsageStatsTestHarness><UsageStatsSettingsSection /></UsageStatsTestHarness>);
  await ready(screen);
  expect(screen.getByTestId('usage-stats-models').props.onLayout).toBeUndefined();
  expect(screen.getByTestId('usage-stats-view-measure-bundle').props.style).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
  expect(screen.getByTestId('usage-stats-filters').props.style).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
});

test('조작 영역은 로딩, 오류, 정상 전환에서도 같은 인스턴스를 유지한다', async () => {
  const resolveRequests: Array<(response: Response) => void> = [];
  global.fetch = jest.fn(() => new Promise<Response>(resolve => { resolveRequests.push(resolve); }));
  const screen = render(<UsageStatsSettingsSection />);
  const controls = screen.getByTestId('usage-stats-models');
  const overview = (period: 'week' | 'month') => new Response(JSON.stringify(buildUsageStatsOverview({
    period, anchor: USAGE_STATS_FIXTURE_ANCHOR, provider: null, model: null, project_ids: [],
  })), { status: 200, headers: { 'Content-Type': 'application/json' } });

  await act(async () => { resolveRequests.shift()!(overview('week')); });
  expect(screen.getByTestId('usage-stats-models')).toBe(controls);
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-period-month'));
  expect(screen.getByTestId('usage-stats-models')).toBe(controls);
  await act(async () => { resolveRequests.shift()!(new Response('{}', { status: 503 })); });
  expect(screen.getByText('다시 불러오기')).toBeTruthy();
  expect(screen.getByTestId('usage-stats-models')).toBe(controls);
  fireEvent.press(screen.getByText('다시 불러오기'));
  expect(screen.getByTestId('usage-stats-models')).toBe(controls);
  await act(async () => { resolveRequests.shift()!(overview('month')); });
  expect(screen.getByTestId('usage-stats-models')).toBe(controls);
});

test('모델 roster의 열한 색을 차트와 비중 행에 같이 쓴다', async () => {
  const data = buildUsageStatsOverview({ period: 'week', anchor: USAGE_STATS_FIXTURE_ANCHOR, provider: 'claude' });
  const models = Array.from({ length: 11 }, (_, index) => `fixture-model-${index}`);
  const modelRow = data.by_model[0];
  const point = data.series.find(item => item.provider !== undefined)!;
  data.options.providers = [{ provider: 'claude', label: 'Claude' }];
  data.options.models = models.map(model => ({ provider: 'claude', model, backend: 'claude', label: model }));
  data.options.model_rosters = [{ provider: 'claude', models }];
  data.by_model = models.map(model => ({ ...modelRow, provider: 'claude', model, attribution: 'model' }));
  data.series = models.map(model => ({ ...point, provider: 'claude', model, label: model }));
  global.fetch = jest.fn(() => immediateResponse(new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  fireEvent.press(screen.getByLabelText('모델: 모든 모델'));
  fireEvent.press(screen.getByLabelText('Claude'));
  await ready(screen);
  const colors = models.map(model => screen.UNSAFE_getByType(UsageStatsSettingsSection).findAllByType(UsageShareRow)
    .find(row => row.props.testID === `usage-stats-model-row-claude-${model}`)!.props.color);
  expect(new Set(colors).size).toBe(11);
  expect(colors).not.toContain('#53575d');
});

test('요약 토큰과 정가는 캐시 포함으로 열리고 단추에 함께 반응한다', async () => {
  const overview = buildUsageStatsOverview({ period: 'week', anchor: USAGE_STATS_FIXTURE_ANCHOR, provider: null, model: null, project_ids: [] });
  Object.assign(overview.totals.metrics, {
    total_tokens: 100, provider_total_tokens: 160, cache_read: 60, reference_cost_usd: 123.45,
    reference_cost_breakdown: {
      non_cache: { known_cost_usd: 78.45, is_partial: false },
      cache_read: { known_cost_usd: 45, is_partial: false },
    },
  });
  overview.totals.coverage.token_partials.total_tokens = false;
  overview.totals.coverage.token_partials.provider_total_tokens = false;
  overview.totals.coverage.token_partials.cache_read = false;
  overview.totals.coverage.unpriced_events = 0;
  overview.totals.coverage.missing_usage_turns = 0;
  overview.totals.coverage.unattributed_missing_usage = false;
  global.fetch = jest.fn(() => immediateResponse(new Response(JSON.stringify(overview), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })));
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  expect(screen.getByTestId('usage-stats-total-tokens').props.children).toBe('160');
  expect(screen.getByTestId('usage-stats-cache-read-excluded').props.children).toBe('캐시 읽기 60 포함');
  expect(screen.getByTestId('usage-stats-reference-cost').props.children).toBe('$123.45');
  expect(screen.getByTestId('usage-stats-cache-read-cost-included').props.children).toBe('캐시 읽기 $45.00 포함');
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-cache-read-exclude'));
  expect(screen.getByTestId('usage-stats-total-tokens').props.children).toBe('100');
  expect(screen.getByTestId('usage-stats-cache-read-excluded').props.children).toBe('캐시 읽기 60 제외');
  expect(screen.getByTestId('usage-stats-reference-cost').props.children).toBe('$78.45');
  expect(screen.getByTestId('usage-stats-cache-read-cost-included').props.children).toBe('캐시 읽기 $45.00 제외');
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-cache-read-include'));
  expect(screen.getByTestId('usage-stats-total-tokens').props.children).toBe('160');
  expect(screen.getByTestId('usage-stats-reference-cost').props.children).toBe('$123.45');
});

test('첫 진입은 overview 하나를 받고 날짜 선택만 day 요청을 추가한다', async () => {
  (Date.prototype.toLocaleDateString as jest.Mock).mockReturnValue('2026-10-20');
  const request = jest.spyOn(global, 'fetch');
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  expect(request).toHaveBeenCalledTimes(1);
  const initialUrl = requestUrl(request.mock.calls[0][0]);
  expect(initialUrl.pathname).toBe('/api/session-statistics');
  expect(initialUrl.searchParams.get('anchor')).toBe('2026-10-18');

  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  await ready(screen);
  expect(request).toHaveBeenCalledTimes(2);
  expect(requestUrl(request.mock.calls[1][0]).pathname).toBe('/api/session-statistics/days/2026-10-16');
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-measure-cost'));
  await chooseView(screen, '프로젝트별');
  expect(request).toHaveBeenCalledTimes(2);
});

test('날짜 상세 로딩 중에는 기존 요약과 그래프를 유지하고 선택 날짜 자료만 기다린다', async () => {
  const query = { period: 'week' as const, anchor: '2026-10-18', ...emptyFilter };
  const overview = buildUsageStatsOverview(query);
  const projectRoster = overview.by_project.flatMap(row => row.project_id && row.project_id !== '__other__' ? [row.project_id] : []);
  const detail = buildUsageStatsDayDetail('2026-10-16', emptyFilter, projectRoster);
  const mockFetch = createUsageStatsMockFetch('ready', originalFetch, pendingResponses);
  let finishDay!: (value: Response) => void;
  const request = jest.fn((input: RequestInfo | URL, init?: RequestInit) => requestUrl(input).pathname.includes('/days/')
    ? new Promise<Response>(resolve => { finishDay = resolve; })
    : mockFetch(input, init));
  global.fetch = request;
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);

  expect(request).toHaveBeenCalledTimes(1);
  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  expect(finishDay).toBeDefined();
  expect(request).toHaveBeenCalledTimes(2);
  expect(requestUrl(request.mock.calls[0][0]).pathname).toBe('/api/session-statistics');
  expect(requestUrl(request.mock.calls[1][0]).pathname).toBe('/api/session-statistics/days/2026-10-16');

  expect(screen.getByTestId('usage-stats-model-chart-chart')).toBeTruthy();
  expect(screen.getByTestId('usage-stats-model-chart-day-2026-10-16').props.accessibilityState)
    .toMatchObject({ selected: true });
  expect(screen.getByLabelText('10월 16일 (금) 선택 해제')).toBeTruthy();
  expect(screen.getByTestId('usage-stats-total-tokens').props.children).toBe('불러오는 중…');
  expect(screen.getByTestId('usage-stats-reference-cost').props.children).toBe('불러오는 중…');
  expect(screen.getByTestId('usage-stats-cache-read-excluded').props.children).toBe('캐시 읽기 포함');
  expect(screen.getByTestId('usage-stats-cache-read-cost-included').props.children).toBe('캐시 읽기 포함');
  expect(screen.queryByTestId('usage-stats-cost-split')).toBeNull();
  expect(screen.getByTestId('usage-stats-observed-tokens').props.children).toBe('불러오는 중…');
  expect(within(screen.getByTestId('usage-stats-models')).getByText('불러오는 중…')).toBeTruthy();
  for (const row of overview.by_model) {
    const rowId = row.model !== null
      ? `usage-stats-model-row-${row.provider}-${row.model}`
      : `usage-stats-model-row-${row.provider}-provider`;
    expect(screen.queryByTestId(`${rowId}-value`)).toBeNull();
  }

  await chooseView(screen, '프로젝트별');
  expect(screen.getByTestId('usage-stats-project-chart-day-2026-10-16').props.accessibilityState)
    .toMatchObject({ selected: true });
  expect(within(screen.getByTestId('usage-stats-models')).getByText('불러오는 중…')).toBeTruthy();
  for (const row of overview.by_project) {
    const rowId = `usage-stats-project-row-${row.project_id === null ? '__unclassified__' : row.project_id}`;
    expect(screen.queryByTestId(`${rowId}-value`)).toBeNull();
  }
  expect(request).toHaveBeenCalledTimes(2);

  await chooseView(screen, '모델별');
  await act(async () => {
    finishDay(new Response(JSON.stringify(detail), { headers: { 'Content-Type': 'application/json' } }));
  });
  expect(screen.getByTestId('usage-stats-total-tokens').props.children)
    .toBe(tokenDisplay(detail.totals.metrics.provider_total_tokens, detail.totals.coverage));
  expect(screen.getByTestId('usage-stats-reference-cost').props.children)
    .toBe(detail.totals.metrics.reference_cost_usd === null
      ? '미확인'
      : `${formatUsageStatsUsd(detail.totals.metrics.reference_cost_usd, translateShared)}${detail.totals.is_partial ? '+' : ''}`);
  expect(screen.getByTestId('usage-stats-observed-tokens').props.children)
    .toBe(detail.input_material.observed_approximate_tokens === null
      ? '미기록'
      : `추정 약 ${detail.input_material.observed_approximate_tokens.toLocaleString('ko-KR')} 토큰`);
  expect(screen.getByTestId('usage-stats-input-harness').props.children).toBe('관측 안 됨');
  expect(request).toHaveBeenCalledTimes(2);
});

test('새 날짜 응답은 호환용 토큰 추정치가 있어도 글자 수를 표시한다', async () => {
  const detail = buildUsageStatsDayDetail('2026-10-16', emptyFilter);
  detail.input_material.observed_chars_utf16 = 27_331;
  detail.input_material.observed_approximate_tokens = 6_831;
  detail.input_material.parts = [
    { category: 'soulstream_injection', source_key: 'atom', raw_chars_utf16: 27_323, approximate_tokens: 6_831, share: 1, measurement: 'estimate' },
    { category: 'user_prompt', source_key: 'user', raw_chars_utf16: 8, approximate_tokens: null, share: null, measurement: 'unobserved' },
    { category: 'harness_internal', source_key: null, raw_chars_utf16: null, approximate_tokens: null, share: null, measurement: 'unobserved' },
  ];
  const mockFetch = global.fetch;
  global.fetch = jest.fn((input, init) => requestUrl(input).pathname.includes('/days/')
    ? trackUsageStatsResponse(pendingResponses, Promise.resolve(new Response(JSON.stringify(detail), { headers: { 'Content-Type': 'application/json' } })))
    : mockFetch(input, init));
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  await ready(screen);
  expect(screen.getByTestId('usage-stats-observed-tokens').props.children).toBe('27,331자');
  expect(screen.getByText('27,323자')).toBeTruthy();
  expect(screen.getByText('8자')).toBeTruthy();
  expect(screen.getByTestId('usage-stats-input-harness').props.children).toBe('관측 안 됨');
});

test('KST 오늘에 시작하는 다음 주는 이전 주에서 이동할 수 있다', async () => {
  (Date.now as jest.Mock).mockReturnValue(Date.parse('2026-10-19T00:00:00.000Z'));
  (Date.prototype.toLocaleDateString as jest.Mock).mockReturnValue('2026-10-19');
  const request = jest.spyOn(global, 'fetch');
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);

  fireEvent.press(screen.getByLabelText('이전 기간'));
  await ready(screen);
  expect(screen.getByLabelText('다음 기간').props.accessibilityState?.disabled).toBe(false);
  fireEvent.press(screen.getByLabelText('다음 기간'));
  await ready(screen);
  expect(requestUrl(request.mock.calls.at(-1)?.[0]).searchParams.get('anchor')).toBe('2026-10-19');
});

test('비교 보기 전환은 금요일·정가·요약·입력을 유지하고 추가 조회 없이 그래프와 행만 바꾼다', async () => {
  const screen = render(<UsageStatsTestHarness><UsageStatsSettingsSection /></UsageStatsTestHarness>);
  await ready(screen);
  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  await ready(screen);
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-measure-cost'));
  const values = [screen.getByTestId('usage-stats-total-tokens').props.children, screen.getByTestId('usage-stats-reference-cost').props.children, screen.getByTestId('usage-stats-observed-tokens').props.children];
  const requests = (global.fetch as jest.Mock).mock.calls.length;
  await chooseView(screen, '프로젝트별');
  expect(screen.queryByTestId('usage-stats-model-chart-chart')).toBeNull();
  expect(screen.getByTestId('usage-stats-project-chart-day-2026-10-16').props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.getByTestId('settings-segment-usage-stats-measure-cost').props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.getByLabelText('10월 16일 (금) 선택 해제')).toBeTruthy();
  expect([screen.getByTestId('usage-stats-total-tokens').props.children, screen.getByTestId('usage-stats-reference-cost').props.children, screen.getByTestId('usage-stats-observed-tokens').props.children]).toEqual(values);
  expect(screen.getByTestId('usage-stats-project-row-project-web-dashboard')).toBeTruthy();
  await chooseView(screen, '모델별');
  expect(screen.getByTestId('usage-stats-model-chart-day-2026-10-16').props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.queryByTestId('usage-stats-project-chart-chart')).toBeNull();
  expect((global.fetch as jest.Mock).mock.calls.length).toBe(requests);
});

test('캐시 선택은 요약과 그래프와 모델·프로젝트 행의 토큰과 비중을 바꾼다', async () => {
  const overview = buildUsageStatsOverview(weekQuery);
  overview.series.forEach(point => {
    point.metrics.total_tokens = 10;
    point.metrics.provider_total_tokens = 40;
    point.metrics.reference_cost_usd = 2;
    point.metrics.reference_cost_breakdown.non_cache.known_cost_usd = 1;
    point.metrics.reference_cost_breakdown.non_cache.is_partial = false;
    point.metrics.reference_cost_breakdown.cache_read.known_cost_usd = 1;
    point.metrics.reference_cost_breakdown.cache_read.is_partial = false;
  });
  overview.by_model.forEach((row, index) => {
    row.metrics.total_tokens = 100;
    row.metrics.provider_total_tokens = index === 0 ? 300 : 100;
    row.metrics.reference_cost_usd = 50;
    row.metrics.reference_cost_breakdown.non_cache.known_cost_usd = index === 0 ? 25 : 50;
    row.metrics.reference_cost_breakdown.non_cache.is_partial = false;
    row.metrics.reference_cost_breakdown.cache_read.known_cost_usd = index === 0 ? 25 : 50;
    row.metrics.reference_cost_breakdown.cache_read.is_partial = false;
    row.coverage.token_partials.total_tokens = false;
    row.coverage.token_partials.provider_total_tokens = false;
    row.coverage.unpriced_events = 0;
  });
  overview.by_project.forEach((row, index) => {
    row.metrics.total_tokens = 100;
    row.metrics.provider_total_tokens = index === 0 ? 300 : 100;
    row.metrics.reference_cost_usd = 50;
    row.metrics.reference_cost_breakdown.non_cache.known_cost_usd = index === 0 ? 25 : 50;
    row.metrics.reference_cost_breakdown.non_cache.is_partial = false;
    row.metrics.reference_cost_breakdown.cache_read.known_cost_usd = index === 0 ? 25 : 50;
    row.metrics.reference_cost_breakdown.cache_read.is_partial = false;
    row.coverage.token_partials.total_tokens = false;
    row.coverage.token_partials.provider_total_tokens = false;
    row.coverage.unpriced_events = 0;
  });
  const request = jest.fn(() => immediateResponse(new Response(JSON.stringify(overview), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })));
  global.fetch = request;
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);

  const summary = [
    screen.getByTestId('usage-stats-total-tokens').props.children,
    screen.getByTestId('usage-stats-reference-cost').props.children,
    screen.getByTestId('usage-stats-cache-read-excluded').props.children,
    screen.getByTestId('usage-stats-cache-read-cost-included').props.children,
  ];
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-cache-read-exclude'));
  const model = overview.by_model[0];
  const modelId = model.model !== null
    ? `usage-stats-model-row-${model.provider}-${model.model}`
    : `usage-stats-model-row-${model.provider}-provider`;
  const excludedShare = Math.round(100 / overview.by_model.length);
  const includedShare = Math.round(300 / (300 + 100 * (overview.by_model.length - 1)) * 100);
  const excludedCostShare = Math.round(25 / (25 + 50 * (overview.by_model.length - 1)) * 100);
  const includedCostShare = Math.round(50 / (50 * overview.by_model.length) * 100);
  const bucketSeries = overview.series.filter(point => point.bucket_start === '2026-10-16'
    && point.provider !== undefined && point.project_id === undefined);
  const cacheExcludedGraphValue = bucketSeries.length * 10;
  const cacheIncludedGraphValue = bucketSeries.length * 40;
  const projectBucketSeries = overview.series.filter(point => point.bucket_start === '2026-10-16'
    && point.project_id !== undefined);

  expect(screen.getByTestId('settings-segment-usage-stats-cache-read-exclude').props.accessibilityState)
    .toMatchObject({ selected: true });
  expect(screen.getByTestId(`${modelId}-value`).props.children).toBe(formatUsageStatsTokenCount(100, 'ko-KR', translateShared));
  expect(within(screen.getByTestId(modelId)).getByText(`${excludedShare}%`)).toBeTruthy();
  expect(screen.getByTestId('usage-stats-model-chart-day-2026-10-16').props.accessibilityLabel)
    .toContain(formatUsageStatsTokenCount(cacheExcludedGraphValue, 'ko-KR', translateShared));
  expect(request).toHaveBeenCalledTimes(1);

  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-cache-read-include'));

  expect(screen.getByTestId('settings-segment-usage-stats-cache-read-include').props.accessibilityState)
    .toMatchObject({ selected: true });
  expect(screen.getByTestId(`${modelId}-value`).props.children).toBe(formatUsageStatsTokenCount(300, 'ko-KR', translateShared));
  expect(within(screen.getByTestId(modelId)).getByText(`${includedShare}%`)).toBeTruthy();
  expect(screen.getByTestId('usage-stats-model-chart-day-2026-10-16').props.accessibilityLabel)
    .toContain(formatUsageStatsTokenCount(cacheIncludedGraphValue, 'ko-KR', translateShared));
  expect([
    screen.getByTestId('usage-stats-total-tokens').props.children,
    screen.getByTestId('usage-stats-reference-cost').props.children,
    screen.getByTestId('usage-stats-cache-read-excluded').props.children,
    screen.getByTestId('usage-stats-cache-read-cost-included').props.children,
  ]).toEqual(summary);
  expect(request).toHaveBeenCalledTimes(1);

  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-measure-cost'));
  expect(screen.getByTestId(`${modelId}-value`).props.children).toBe('$50.00');
  expect(within(screen.getByTestId(modelId)).getByText(`${includedCostShare}%`)).toBeTruthy();
  expect(screen.getByTestId('usage-stats-model-chart-day-2026-10-16').props.accessibilityLabel)
    .toContain(formatUsageStatsUsd(bucketSeries.length * 2, translateShared));

  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-cache-read-exclude'));
  expect(screen.getByTestId(`${modelId}-value`).props.children).toBe('$25.00');
  expect(within(screen.getByTestId(modelId)).getByText(`${excludedCostShare}%`)).toBeTruthy();
  expect(screen.getByTestId('usage-stats-model-chart-day-2026-10-16').props.accessibilityLabel)
    .toContain(formatUsageStatsUsd(bucketSeries.length, translateShared));
  expect([
    screen.getByTestId('usage-stats-total-tokens').props.children,
    screen.getByTestId('usage-stats-reference-cost').props.children,
    screen.getByTestId('usage-stats-cache-read-excluded').props.children,
    screen.getByTestId('usage-stats-cache-read-cost-included').props.children,
  ]).not.toEqual(summary);

  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-cache-read-include'));
  await chooseView(screen, '프로젝트별');
  expect(screen.getByTestId('settings-segment-usage-stats-measure-cost').props.accessibilityState)
    .toMatchObject({ selected: true });
  const project = overview.by_project[0];
  const projectId = `usage-stats-project-row-${project.project_id === null ? '__unclassified__' : project.project_id}`;
  expect(screen.getByTestId(`${projectId}-value`).props.children).toBe('$50.00');
  expect(screen.getByTestId('usage-stats-project-chart-day-2026-10-16').props.accessibilityLabel)
    .toContain(formatUsageStatsUsd(projectBucketSeries.length * 2, translateShared));
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-measure-tokens'));
  expect(screen.getByTestId(`${projectId}-value`).props.children).toBe(formatUsageStatsTokenCount(300, 'ko-KR', translateShared));
  expect(screen.getByTestId('usage-stats-project-chart-day-2026-10-16').props.accessibilityLabel)
    .toContain(formatUsageStatsTokenCount(projectBucketSeries.length * 40, 'ko-KR', translateShared));
  expect(request).toHaveBeenCalledTimes(1);
});

test('캐시 읽기 선택은 기간·필터·날짜·보기·측정값을 바꿔도 유지된다', async () => {
  const screen = render(<UsageStatsTestHarness><UsageStatsSettingsSection /></UsageStatsTestHarness>);
  await ready(screen);
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-cache-read-include'));

  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-measure-cost'));
  expectCacheReadIncluded(screen);
  await chooseView(screen, '프로젝트별');
  expectCacheReadIncluded(screen);
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-period-month'));
  await ready(screen);
  expectCacheReadIncluded(screen);

  fireEvent.press(screen.getByLabelText('모델: 모든 모델'));
  fireEvent.press(screen.getByLabelText('Claude'));
  await ready(screen);
  expectCacheReadIncluded(screen);
  fireEvent.press(screen.getByLabelText('프로젝트: 모든 프로젝트'));
  fireEvent.press(screen.getByLabelText('미분류'));
  await ready(screen);
  expectCacheReadIncluded(screen);

  fireEvent(screen.getByTestId('usage-stats-project-chart-day-2026-10-16'), 'accessibilityTap');
  await ready(screen);
  expectCacheReadIncluded(screen);
  await chooseView(screen, '모델별');
  expectCacheReadIncluded(screen);
});

test('캐시 include 세그먼트는 보이는 글자 「포함」과 접근성 이름 「캐시 포함」을 함께 쓴다', async () => {
  const screen = render(<UsageStatsTestHarness><UsageStatsSettingsSection /></UsageStatsTestHarness>);
  await ready(screen);

  expect(screen.getByTestId('settings-segment-usage-stats-cache-read-include-label').props.children).toBe('포함');
  const include = screen.getByTestId('settings-segment-usage-stats-cache-read-include');
  expect(include.props.accessibilityLabel).toBe('캐시 포함');
  expect(screen.getByLabelText('캐시 포함').props.testID).toBe('settings-segment-usage-stats-cache-read-include');
});

test('보기와 측정·캐시는 각각 버튼 묶음으로 놓인다', async () => {
  const screen = render(<UsageStatsTestHarness><UsageStatsSettingsSection /></UsageStatsTestHarness>);
  await ready(screen);

  const viewMeasureRow = screen.getByTestId('usage-stats-view-measure-row');
  expect(within(viewMeasureRow).getByTestId('settings-segment-usage-stats-view-model')).toBeTruthy();
  expect(within(viewMeasureRow).getByTestId('settings-segment-usage-stats-view-project')).toBeTruthy();

  const bundle = screen.getByTestId('usage-stats-view-measure-bundle');
  expect(within(bundle).getByTestId('settings-segment-usage-stats-measure-tokens')).toBeTruthy();
  expect(within(bundle).getByTestId('settings-segment-usage-stats-cache-read-exclude')).toBeTruthy();
  expect(screen.queryByTestId('usage-stats-cache-read-row')).toBeNull();

  const cacheReadLine = screen.getByTestId('usage-stats-cache-read-excluded');
  expect(cacheReadLine.props.numberOfLines).toBe(2);
  expect(cacheReadLine.props.lineBreakStrategyIOS).toBe('hangul-word');
});


const emptyFilter = { provider: null, model: null, project_ids: [] as string[] };
const weekQuery = {
  period: 'week' as const,
  anchor: USAGE_STATS_FIXTURE_ANCHOR,
  ...emptyFilter,
};

test('미확인 빈 기간에는 입력 자료 안내를 숨기고 그래프는 미기록으로 둔다', async () => {
  const overview = buildUsageStatsOverview({
    period: 'week',
    anchor: '2026-10-18',
    provider: 'deepseek',
    project_ids: ['folder-infra'],
  });
  overview.series = [];
  overview.totals.metrics.total_tokens = null;
  overview.totals.metrics.provider_total_tokens = null;
  overview.totals.metrics.reference_cost_usd = null;
  overview.by_model = [];
  overview.by_project = [];
  global.fetch = jest.fn(() => immediateResponse(new Response(JSON.stringify(overview), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })));
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);

  expect(screen.queryByTestId('usage-stats-summary-meta')).toBeNull();
  expect(screen.getByTestId('usage-stats-total-tokens').props.children).toBe('미기록');
  expect(within(screen.getByTestId('usage-stats-model-chart-chart')).getByText('미기록')).toBeTruthy();
  expect(screen.queryByTestId('settings-section-usage-stats-input')).toBeNull();
  expect(screen.queryByText('막대에서 날짜를 고르세요')).toBeNull();
  expect(screen.queryByTestId('usage-stats-observed-tokens')).toBeNull();
});

test('선택한 금요일의 요약과 입력 구성은 같은 날짜 상세로 바뀐다', async () => {
  const overview = buildUsageStatsOverview(weekQuery);
  const projectRoster = overview.by_project.flatMap(row => row.project_id && row.project_id !== '__other__' ? [row.project_id] : []);
  const detail = buildUsageStatsDayDetail('2026-10-16', emptyFilter, projectRoster);
  const screen = render(
    <UsageStatsTestHarness>
      <UsageStatsSettingsSection />
    </UsageStatsTestHarness>,
  );
  await ready(screen);

  expect(screen.getByTestId('usage-stats-total-tokens').props.children)
    .toBe(tokenDisplay(overview.totals.metrics.provider_total_tokens, overview.totals.coverage));
  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  await ready(screen);
  expect(screen.getByTestId('usage-stats-total-tokens').props.children)
    .toBe(tokenDisplay(detail.totals.metrics.provider_total_tokens, detail.totals.coverage));
  await chooseView(screen, '프로젝트별');
  expect(screen.getByTestId('usage-stats-project-chart-day-2026-10-16').props.accessibilityState)
    .toMatchObject({ selected: true });
  expect(screen.getByTestId('usage-stats-observed-tokens').props.children)
    .toBe(detail.input_material.observed_approximate_tokens === null
      ? '미기록'
      : `추정 약 ${detail.input_material.observed_approximate_tokens.toLocaleString('ko-KR')} 토큰`);
  if (detail.totals.coverage.missing_usage_turns > 0) {
    expect(screen.getByText(
      `미기록 턴 ${detail.totals.coverage.missing_usage_turns}`,
    )).toBeTruthy();
  } else {
    expect(screen.queryByTestId('usage-stats-missing-turns')).toBeNull();
  }
  expect(screen.getByTestId('usage-stats-input-harness').props.children).toBe('관측 안 됨');
});

test('월 정가 모드는 미확인 Kimi 비캐시 비용을 표시하고 전체 월 막대는 월간 보기로 연다', async () => {
  const screen = render(
    <UsageStatsTestHarness>
      <UsageStatsSettingsSection />
    </UsageStatsTestHarness>,
  );
  await ready(screen);

  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-period-month'));
  await ready(screen);
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-measure-cost'));
  const month = buildUsageStatsOverview({ ...weekQuery, period: 'month' });
  const cost = month.totals.metrics.reference_cost_usd;
  expect(screen.getByTestId('usage-stats-reference-cost').props.children)
    .toBe(cost === null
      ? '미확인'
      : `${formatUsageStatsUsd(cost, translateShared)}${month.totals.is_partial ? '+' : ''}`);
  expect(screen.getByTestId('usage-stats-model-row-kimi-provider-value').props.children)
    .toBe('정가 미확인');

  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-period-all'));
  await ready(screen);
  fireEvent(screen.getByTestId('usage-stats-model-chart-month-2026-10-01'), 'accessibilityTap');
  await ready(screen);
  expect(screen.getByTestId('settings-segment-usage-stats-period-month').props.accessibilityState)
    .toMatchObject({ selected: true });
});

test('기록 없음은 0 요약과 빈 차트를 보이고 프로젝트와 입력 상자는 숨긴다', async () => {
  const screen = render(
    <UsageStatsTestHarness initialState="empty">
      <UsageStatsSettingsSection />
    </UsageStatsTestHarness>,
  );
  await ready(screen);

  expect(screen.getByTestId('usage-stats-total-tokens').props.children).toBe('0');
  expect(screen.getByTestId('usage-stats-reference-cost').props.children).toBe('$0.00');
  expect(screen.getByTestId('usage-stats-cache-read-excluded').props.children).toBe('캐시 읽기 0 포함');
  expect(screen.getByTestId('usage-stats-cache-read-cost-included').props.children).toBe('캐시 읽기 $0.00 포함');
  expect(screen.queryByTestId('usage-stats-cost-split')).toBeNull();
  expect(screen.getByText('이 기간에 기록이 없습니다')).toBeTruthy();
  expect(screen.getByTestId('settings-segment-usage-stats-view-project')).toBeTruthy();
  expect(screen.queryByText('입력 자료 구성')).toBeNull();
});

const cacheSplitScenarios = [
  {
    name: '확정 수',
    totalTokens: 140_000_000,
    providerTotalTokens: 450_000_000,
    cacheRead: 310_000_000,
    ordinaryInput: 50_000_000,
    totalCost: 123.45,
    nonCacheCost: 45,
    nonCacheCostPartial: false,
    cacheReadCost: 78.45,
    cacheReadCostPartial: false,
    cacheReadPartial: false,
    providerTotalPartial: false,
    pricedTokens: 225_000_000,
    expected: {
      cacheReadLine: '캐시 읽기 3.1억 포함',
      cacheReadCostLine: '캐시 읽기 $78.45 포함',
      coverageLabel: '기록 토큰 50% 환산',
    },
  },
  {
    name: '부분+',
    totalTokens: 140_000_000,
    providerTotalTokens: 450_000_000,
    cacheRead: 310_000_000,
    ordinaryInput: 50_000_000,
    totalCost: 123.45,
    nonCacheCost: 45,
    nonCacheCostPartial: true,
    cacheReadCost: 78.45,
    cacheReadCostPartial: true,
    cacheReadPartial: true,
    providerTotalPartial: true,
    pricedTokens: 225_000_000,
    expected: {
      cacheReadLine: '캐시 읽기 3.1억+ 포함',
      cacheReadCostLine: '캐시 읽기 $78.45+ 포함',
      coverageLabel: '일부만 환산',
    },
  },
  {
    name: '미확인',
    totalTokens: null,
    providerTotalTokens: 450_000_000,
    cacheRead: null,
    ordinaryInput: null,
    totalCost: null,
    nonCacheCost: null,
    nonCacheCostPartial: true,
    cacheReadCost: null,
    cacheReadCostPartial: true,
    cacheReadPartial: true,
    providerTotalPartial: false,
    pricedTokens: null,
    expected: {
      cacheReadLine: '캐시 읽기 미기록',
      cacheReadCostLine: '캐시 읽기 미확인',
      coverageLabel: '일부만 환산',
    },
  },
] as const;

test.each(cacheSplitScenarios)('$name 캐시 읽기 정가 줄과 캐시 포함 환산 분모를 표시한다', async scenario => {
  const overview = buildUsageStatsOverview(weekQuery);
  Object.assign(overview.totals.metrics, {
    total_tokens: scenario.totalTokens,
    provider_total_tokens: scenario.providerTotalTokens,
    cache_read: scenario.cacheRead,
    ordinary_input: scenario.ordinaryInput,
    reference_cost_usd: scenario.totalCost,
    reference_cost_breakdown: {
      non_cache: { known_cost_usd: scenario.nonCacheCost, is_partial: scenario.nonCacheCostPartial },
      cache_read: { known_cost_usd: scenario.cacheReadCost, is_partial: scenario.cacheReadCostPartial },
    },
  });
  overview.totals.coverage.priced_total_tokens = scenario.pricedTokens;
  overview.totals.coverage.token_partials.cache_read = scenario.cacheReadPartial;
  overview.totals.coverage.token_partials.provider_total_tokens = scenario.providerTotalPartial;
  global.fetch = jest.fn(() => immediateResponse(new Response(JSON.stringify(overview), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })));

  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);

  expect(screen.getByTestId('usage-stats-cache-read-excluded').props.children).toBe(scenario.expected.cacheReadLine);
  expect(screen.getByTestId('usage-stats-cache-read-cost-included').props.children).toBe(scenario.expected.cacheReadCostLine);
  expect(screen.queryByTestId('usage-stats-cost-split')).toBeNull();
  expect(screen.queryByText('토큰 상세')).toBeNull();
  expect(screen.queryByText('집계 기준')).toBeNull();
  expect(screen.queryByText('비캐시')).toBeNull();
  expect(screen.getByText(scenario.expected.coverageLabel)).toBeTruthy();
});

test('모델 필터는 해제할 수 있고 실패 상태의 재시도는 데이터를 다시 표시한다', async () => {
  const screen = render(
    <UsageStatsTestHarness initialState="error">
      <UsageStatsSettingsSection />
    </UsageStatsTestHarness>,
  );
  await flushResponses();

  expect(screen.getByText('다시 불러오기')).toBeTruthy();
  fireEvent.press(screen.getByText('다시 불러오기'));
  await ready(screen);
  expect(screen.getByTestId('usage-stats-model-row-kimi-provider')).toBeTruthy();

  fireEvent.press(screen.getByLabelText('모델: 모든 모델'));
  fireEvent.press(screen.getByLabelText('Claude'));
  await ready(screen);
  expect(screen.getByLabelText('모델: Claude')).toBeTruthy();
  expect(screen.queryByTestId('usage-stats-model-row-kimi-provider')).toBeNull();

  fireEvent.press(screen.getByLabelText('모델: Claude'));
  fireEvent.press(screen.getByLabelText('모든 모델'));
  await ready(screen);
  expect(screen.getByTestId('usage-stats-model-row-kimi-provider')).toBeTruthy();
});

test('프로젝트 행은 단일 프로젝트 필터를 적용하고 날짜 선택을 푼다', async () => {
  const overview = buildUsageStatsOverview(weekQuery);
  const project = overview.by_project.find(row => row.project_id !== null && row.project_id !== '__other__');
  if (!project?.project_id) throw new Error('fixture에 이름 있는 프로젝트가 없습니다.');
  const screen = render(
    <UsageStatsTestHarness>
      <UsageStatsSettingsSection />
    </UsageStatsTestHarness>,
  );
  await ready(screen);

  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  await ready(screen);
  await chooseView(screen, '프로젝트별');
  fireEvent.press(screen.getByTestId(`usage-stats-project-row-${project.project_id}`));
  await ready(screen);

  expect(screen.getByLabelText(`프로젝트: ${project.label}`)).toBeTruthy();
  expect(screen.queryByLabelText('10월 16일 (금) 선택 해제')).toBeNull();
  expect(screen.getByTestId(`usage-stats-project-row-${project.project_id}`)).toBeTruthy();
  expect(screen.queryByTestId('usage-stats-project-row-__other__')).toBeNull();
});

test('프로젝트 선택 목록에 미분류가 있고 선택하면 날짜를 풀고 sentinel query를 보낸다', async () => {
  const request = jest.spyOn(global, 'fetch');
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  await ready(screen);

  fireEvent.press(screen.getByLabelText('프로젝트: 모든 프로젝트'));
  fireEvent.press(screen.getByLabelText('미분류'));
  await ready(screen);

  expect(screen.queryByLabelText('10월 16일 (금) 선택 해제')).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
  expect(requestUrl(request.mock.calls[2][0]).searchParams.get('project_ids')).toBe('__unclassified__');
});

test('모델 attribution의 null 행은 모델 미상으로 표시한다', async () => {
  const overview = buildUsageStatsOverview(weekQuery);
  const first = overview.by_model[0];
  overview.by_model = [{ ...first, model: null, attribution: 'model' }];
  global.fetch = jest.fn(() => immediateResponse(new Response(JSON.stringify(overview), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })));
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);

  expect(screen.getByText('모델 미상')).toBeTruthy();
});

test('웹 대시보드 프로젝트의 미기록 턴은 요약 전체 정가와 행 비캐시 비용의 부분합에 반영한다', async () => {
  const screen = render(<UsageStatsTestHarness><UsageStatsSettingsSection /></UsageStatsTestHarness>);
  await ready(screen);
  await chooseView(screen, '프로젝트별');
  fireEvent.press(screen.getByTestId('usage-stats-project-row-project-web-dashboard'));
  await ready(screen);
  const metaChildren = React.Children.toArray(
    screen.getByTestId('usage-stats-summary-meta').props.children,
  ) as React.ReactElement<{ testID?: string; children?: React.ReactNode }>[];
  expect(metaChildren.map(child => child.props.testID ?? child.props.children)).toEqual([
    'usage-stats-missing-turns',
    expect.stringMatching(/환산$/),
  ]);
  expect(screen.getByTestId('usage-stats-reference-cost').props.children).toBe('$13.00+');
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-measure-cost'));
  expect(screen.getByTestId('usage-stats-project-row-project-web-dashboard-value').props.children).toBe('$13.00+');
});

test('화면 진입은 실제 API 요청을 보낸다', async () => {
  const request = jest.spyOn(global, 'fetch').mockImplementation(() =>
    trackUsageStatsResponse(pendingResponses, Promise.reject(new Error('offline'))));
  const screen = render(<UsageStatsSettingsSection />);
  await flushResponses();
  expect(request).toHaveBeenCalledWith(expect.stringContaining('/api/session-statistics?'), expect.anything());
  expect(screen.getByText('다시 불러오기')).toBeTruthy();
  request.mockRestore();
});

test('재시도도 실패 응답이면 오류를 유지하고 403은 권한 상태로 표시한다', async () => {
  const request = jest.fn(() => immediateResponse(new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } })));
  global.fetch = request;
  const screen = render(<UsageStatsSettingsSection />);
  await flushResponses();
  expect(screen.getByText('다시 불러오기')).toBeTruthy();
  const before = request.mock.calls.length;
  fireEvent.press(screen.getByText('다시 불러오기'));
  await flushResponses();
  expect(request.mock.calls.length).toBeGreaterThan(before);
  expect(screen.getByText('다시 불러오기')).toBeTruthy();
  expect(screen.queryByTestId('usage-stats-total-tokens')).toBeNull();
  request.mockImplementation(() => immediateResponse(new Response('{}', { status: 403, headers: { 'Content-Type': 'application/json' } })));
  fireEvent.press(screen.getByText('다시 불러오기'));
  await flushResponses();
  expect(screen.getByText('이 통계를 볼 권한이 없습니다.')).toBeTruthy();
});

test('날짜 조회 실패는 같은 query와 날짜를 재시도하고 두 요청만 다시 보낸다', async () => {
  const mockFetch = createUsageStatsMockFetch('ready', originalFetch, pendingResponses);
  let dayCalls = 0;
  const request = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/days/')) {
      dayCalls += 1;
      if (dayCalls === 1) return immediateResponse(new Response('{}', { status: 503 }));
    }
    return mockFetch(input, init);
  });
  global.fetch = request;
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  await flushResponses();
  expect(screen.getByText('다시 불러오기')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);

  fireEvent.press(screen.getByText('다시 불러오기'));
  await ready(screen);
  expect(request).toHaveBeenCalledTimes(4);
  expect(requestUrl(request.mock.calls[2][0]).pathname).toBe('/api/session-statistics');
  expect(requestUrl(request.mock.calls[3][0]).pathname).toBe('/api/session-statistics/days/2026-10-16');
});

test('날짜 조회 403은 현재 query 데이터도 지우고 권한 상태를 보인다', async () => {
  const mockFetch = createUsageStatsMockFetch('ready', originalFetch, pendingResponses);
  global.fetch = jest.fn((input, init) => String(input).includes('/days/')
    ? immediateResponse(new Response('{}', { status: 403 }))
    : mockFetch(input, init));
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  await flushResponses();
  expect(screen.getByText('이 통계를 볼 권한이 없습니다.')).toBeTruthy();
  expect(screen.queryByTestId('usage-stats-total-tokens')).toBeNull();
  expect(screen.queryByLabelText('10월 16일 (금) 선택 해제')).toBeNull();
});

test('늦은 이전 날짜 응답은 현재 기간을 덮지 않는다', async () => {
  const mockFetch = createUsageStatsMockFetch('ready', originalFetch, pendingResponses);
  let finishFriday!: (value: Response) => void;
  global.fetch = jest.fn((input, init) => String(input).includes('/days/2026-10-16')
    ? new Promise<Response>(resolve => { finishFriday = resolve; })
    : mockFetch(input, init));
  const screen = render(<UsageStatsSettingsSection />);
  await ready(screen);
  fireEvent(screen.getByTestId('usage-stats-model-chart-day-2026-10-16'), 'accessibilityTap');
  expect(finishFriday).toBeDefined();
  fireEvent.press(screen.getByTestId('settings-segment-usage-stats-period-month'));
  await ready(screen);
  const expected = screen.getByTestId('usage-stats-total-tokens').props.children;
  await act(async () => { finishFriday(new Response(JSON.stringify(buildUsageStatsDayDetail('2026-10-16', emptyFilter)), { headers: { 'Content-Type': 'application/json' } })); });
  expect(screen.getByTestId('usage-stats-total-tokens').props.children).toBe(expected);
  expect(screen.getByTestId('settings-segment-usage-stats-period-month').props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.queryByLabelText('10월 16일 (금) 선택 해제')).toBeNull();
});

function tokenDisplay(
  value: number | null,
  coverage: { token_partials: { total_tokens: boolean; provider_total_tokens: boolean; ordinary_input: boolean; cache_read: boolean } },
): string {
  if (value === null) return '미기록';
  return `${formatUsageStatsTokenCount(value, 'ko-KR', translateShared)}${coverage.token_partials.provider_total_tokens ? '+' : ''}`;
}
