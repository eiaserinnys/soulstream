import { useState } from 'react';
import {
  DashboardIconCap,
  nextUsageSummaryNodeId,
  selectUsageSummaryNode,
  weeklyUsageGauges,
  type UsageSummaryNode,
  type UsageSummaryProvider,
  type UsageSummarySnapshot,
} from '@seosoyoung/soul-ui';
import { Gauge, RefreshCw } from 'lucide-react';
import type { ClaudeAccount } from '../../../packages/wire-schema/generated/typescript/index';
import type { UseUsageSummaryResult } from '../hooks/useUsageSummary';
import { PersistentSessionWeeklyUsage } from './PersistentSessionWeeklyUsage';

type SampleState = 'normal' | 'loading' | 'pending' | 'empty' | 'error' | 'stale';
const evaluatedAtMs = 1_800_000_000_000;
const DAY = 24 * 60 * 60;
const HOUR = 60 * 60;
const resetAt = evaluatedAtMs / 1000 + 4 * DAY + 2 * HOUR;
const isoAt = (seconds: number) => new Date(seconds * 1000).toISOString();

function provider(weeklyRemainingPercent: number, quotas: UsageSummaryProvider['quotas'] = []): UsageSummaryProvider {
  return { status: 'auto', weeklyRemainingPercent, weeklyResetAt: resetAt, shortRemainingPercent: null, shortResetAt: null, quotas };
}

function claudePoolProvider(accounts: ClaudeAccount[]): UsageSummaryProvider {
  return {
    ...provider(73),
    mode: 'pool',
    accounts,
    pool: {
      available_count: accounts.filter(account => account.blocked?.scope !== 'all').length,
      total_count: accounts.length,
      best_weekly_remaining_percent: 73,
      best_weekly_resets_at: isoAt(resetAt),
      earliest_available_at: isoAt(evaluatedAtMs / 1000 + 3 * HOUR),
    },
    scoped_pools: {},
  };
}

const reviewAccounts: ClaudeAccount[] = [
  {
    id: 'review-primary',
    source: 'local',
    email: 'primary@example.com',
    plan: 'Max 20x',
    enabled: true,
    priority: 1,
    auth_state: 'ok',
    usage: {
      five_hour: null,
      seven_day: { used_percent: 27, resets_at: isoAt(evaluatedAtMs / 1000 + 4 * DAY + 2 * HOUR) },
      scoped: [{ key: 'model-a', label: 'Model A', used_percent: 18, resets_at: isoAt(evaluatedAtMs / 1000 + 3 * DAY + HOUR) }],
    },
    observed_at: isoAt(evaluatedAtMs / 1000),
    blocked: null,
    active_sessions: 1,
  },
  {
    id: 'review-secondary',
    source: 'local',
    email: 'secondary@example.com',
    plan: 'Max 5x',
    enabled: true,
    priority: 2,
    auth_state: 'ok',
    usage: {
      five_hour: null,
      seven_day: { used_percent: 62, resets_at: isoAt(evaluatedAtMs / 1000 + 6 * DAY + 5 * HOUR) },
      scoped: [],
    },
    observed_at: isoAt(evaluatedAtMs / 1000),
    blocked: null,
    active_sessions: 0,
  },
  {
    id: 'review-long',
    source: 'local',
    email: 'operations.long.account.name@workspace.example.com',
    plan: 'Pro',
    enabled: true,
    priority: 3,
    auth_state: 'ok',
    usage: { five_hour: null, seven_day: null, scoped: [] },
    observed_at: isoAt(evaluatedAtMs / 1000),
    blocked: { until: isoAt(evaluatedAtMs / 1000 + 3 * HOUR), scope: 'all' },
    active_sessions: 0,
  },
];

function reviewNode(nodeId: string, providers: UsageSummaryNode['providers']): UsageSummaryNode {
  return { nodeId, fetchedAt: '2026-10-13T08:00:00.000Z', stale: false, staleSince: null, providers };
}

const threeGauges = reviewNode('node-a', {
  claude: claudePoolProvider(reviewAccounts),
  codex: provider(18),
  antigravity: null,
  opencode_go: null,
});
const twoGauges = reviewNode('node-b', { claude: provider(66), codex: provider(42), antigravity: null, opencode_go: null });
const noGauges = reviewNode('node-c', { claude: null, codex: null, antigravity: null, opencode_go: null });
const summary: UsageSummarySnapshot = {
  generatedAt: '2026-10-13T08:00:00.000Z',
  collectedAt: null,
  nodes: [reviewNode('node-four', { ...threeGauges.providers, antigravity: provider(96) }), threeGauges, twoGauges, reviewNode('node-one', { claude: provider(73), codex: null, antigravity: null, opencode_go: null }), noGauges],
};
const stateLabels: Record<SampleState, string> = {
  normal: '정상', loading: '불러오는 중', pending: '수집 대기', empty: '주간 한도 없음', error: '조회 실패', stale: '갱신 지연',
};
const sampleStates: SampleState[] = ['normal', 'loading', 'pending', 'empty', 'error', 'stale'];

function resultFor(state: SampleState, selectedNodeId: string | null): UseUsageSummaryResult {
  const available = state === 'normal' || state === 'empty' || state === 'stale';
  const snapshot = available ? summary : null;
  const currentSelection = state === 'empty' ? 'node-c' : selectedNodeId;
  const node = selectUsageSummaryNode(snapshot, 'node-four', currentSelection);
  const loadState = state === 'pending' ? 'serverPending'
    : state === 'error' || state === 'stale' ? 'connectionError'
      : available ? 'ready' : 'idle';
  return {
    summary: snapshot,
    node: state === 'stale' && node ? { ...node, stale: true } : node,
    gauges: weeklyUsageGauges(node),
    loading: state === 'loading',
    loadState,
    evaluatedAtMs,
    retry: () => undefined,
  };
}

export function PersistentSessionWeeklyUsageReviewSample() {
  const [enabled, setEnabled] = useState(true);
  const [sampleState, setSampleState] = useState<SampleState>('normal');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const usage = resultFor(sampleState, selectedNodeId);
  const nextNode = () => setSelectedNodeId(nextUsageSummaryNodeId(usage.summary, usage.node?.nodeId ?? null));
  const changeState = () => {
    setSampleState(current => sampleStates[(sampleStates.indexOf(current) + 1) % sampleStates.length]!);
    setSelectedNodeId(null);
  };

  return <div className="persistent-session-weekly-usage-review-sample">
    <div className="persistent-session-weekly-usage-review-controls">
      <DashboardIconCap appearance="bare" size="small" label="주간 사용량" aria-pressed={enabled} onClick={() => setEnabled(value => !value)}>
        <Gauge className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
      </DashboardIconCap>
      <span aria-live="polite">{stateLabels[sampleState]}</span>
      <DashboardIconCap appearance="bare" size="small" label={`주간 사용량 샘플 상태 변경: ${stateLabels[sampleState]}`} onClick={changeState}>
        <RefreshCw className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
      </DashboardIconCap>
    </div>
    {enabled ? <div className="persistent-session-weekly-usage-review-seat">
      <PersistentSessionWeeklyUsage {...usage} onRetry={() => { setSampleState('normal'); setSelectedNodeId(null); }} onNextNode={nextNode} />
    </div> : null}
  </div>;
}
