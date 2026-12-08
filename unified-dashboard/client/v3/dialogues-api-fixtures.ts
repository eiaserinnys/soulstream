import type { ClaudeAccount, ClaudeAccountList } from "../../../packages/wire-schema/generated/typescript/index";
import type { SessionStory, UsageSummaryProvider, UsageSummaryQuota, UsageSummarySnapshot } from "@seosoyoung/soul-ui";
import type { AssignmentData } from "./AgentNodeAssignmentFields";
import { reviewFolders } from "./components-review-fixtures";

const usageFixtureNowSeconds = Math.floor(Date.now() / 1000);
const usageFixtureHour = 60 * 60;
const usageFixtureDay = 24 * usageFixtureHour;
const usageFixtureResetSoon = usageFixtureNowSeconds + 3 * usageFixtureHour;
const usageFixtureResetWeek = usageFixtureNowSeconds + 5 * usageFixtureDay;
const usageFixtureResetMonth = usageFixtureNowSeconds + 11 * usageFixtureDay;

function usageFixtureIso(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString();
}

export function usageFixtureQuota(
  id: string,
  label: string,
  window: string | null,
  remainingPercent: number,
  resetAt: number | null,
): UsageSummaryQuota {
  return { id, label, window, model: null, remainingPercent, resetAt };
}

export function usageFixtureProvider(
  quotas: UsageSummaryQuota[],
  overrides: Partial<UsageSummaryProvider> = {},
): UsageSummaryProvider {
  return {
    status: "auto",
    weeklyRemainingPercent: null,
    weeklyResetAt: null,
    shortRemainingPercent: null,
    shortResetAt: null,
    quotas,
    ...overrides,
  };
}

const usageFixtureClaudeQuotas = (): UsageSummaryQuota[] => [
  usageFixtureQuota("claude:5h", "5시간", "5h", 76, usageFixtureResetSoon),
  usageFixtureQuota("claude:weekly", "7일", "7d", 87, usageFixtureResetWeek),
  usageFixtureQuota("claude:weekly_scoped:model-a", "Model A", "7d", 82, usageFixtureResetWeek),
];

const usageFixtureOpencodeQuotas = (): UsageSummaryQuota[] => [
  usageFixtureQuota("opencode:short", "5시간", "5h", 70, usageFixtureResetSoon),
  usageFixtureQuota("opencode:weekly", "7일", "168h", 55, usageFixtureResetWeek),
  usageFixtureQuota("opencode:monthly", "월간", "monthly", 30, usageFixtureResetMonth),
];

// 168시간 한도 하나만 있는 공급자. 둘째 칸에만 값이 차고 1·3열은 빈 채로 남는다.
const usageFixtureCodexQuotas = (): UsageSummaryQuota[] => [
  usageFixtureQuota("codex:weekly", "7일", "168h", 48, usageFixtureResetWeek),
];

const usageFixtureAntigravityQuotas = (): UsageSummaryQuota[] => [
  usageFixtureQuota("antigravity:short", "5시간", "5h", 81, usageFixtureResetSoon),
  usageFixtureQuota("antigravity:weekly", "7일", "7d", 56, usageFixtureResetWeek),
];

const usageFixturePoolAccounts: ClaudeAccount[] = [
  {
    id: "sample-main",
    email: "director@example.com",
    plan: "Max 20x",
    enabled: true,
    priority: 1,
    auth_state: "ok",
    source: "local",
    usage: {
      five_hour: { used_percent: 24, resets_at: usageFixtureIso(usageFixtureResetSoon) },
      seven_day: { used_percent: 13, resets_at: usageFixtureIso(usageFixtureResetWeek) },
      scoped: [{ key: "model-a", label: "Model A", used_percent: 18, resets_at: usageFixtureIso(usageFixtureResetWeek) }],
    },
    observed_at: usageFixtureIso(usageFixtureNowSeconds - 6 * usageFixtureHour),
    blocked: null,
    active_sessions: 2,
  },
  {
    id: "sample-secondary",
    email: "director.sub@example.com",
    plan: "Max 5x",
    enabled: true,
    priority: 2,
    auth_state: "ok",
    source: "local",
    usage: {
      five_hour: { used_percent: 100, resets_at: usageFixtureIso(usageFixtureResetSoon) },
      seven_day: { used_percent: 68, resets_at: usageFixtureIso(usageFixtureResetWeek) },
      scoped: [{ key: "model-a", label: "Model A", used_percent: 82, resets_at: usageFixtureIso(usageFixtureResetWeek) }],
    },
    observed_at: usageFixtureIso(usageFixtureNowSeconds - 8 * usageFixtureHour),
    blocked: { until: usageFixtureIso(usageFixtureResetSoon), scope: "all" },
    active_sessions: 0,
  },
];

export function usageSummaryFixture(refreshed: boolean): UsageSummarySnapshot {
  const fetchedAt = refreshed ? new Date().toISOString() : usageFixtureIso(usageFixtureNowSeconds - 4 * 60);
  const poolList = { accounts: usageFixturePoolAccounts, pool: {
    available_count: 1,
    total_count: 2,
    best_weekly_remaining_percent: 87,
    best_weekly_resets_at: usageFixtureIso(usageFixtureResetWeek),
    earliest_available_at: usageFixtureIso(usageFixtureResetSoon),
  }, scoped_pools: {} };
  return {
    generatedAt: new Date().toISOString(),
    collectedAt: usageFixtureIso(usageFixtureNowSeconds - 4 * 60),
    nodes: [
      {
        nodeId: "sample-node",
        fetchedAt,
        stale: false,
        staleSince: null,
        providers: {
          claude: usageFixtureProvider(usageFixtureClaudeQuotas(), {
            mode: "pool",
            ...poolList,
            weeklyRemainingPercent: 87,
            weeklyResetAt: usageFixtureResetWeek,
            shortRemainingPercent: 76,
            shortResetAt: usageFixtureResetSoon,
          }),
          opencode_go: usageFixtureProvider(usageFixtureOpencodeQuotas()),
          codex: usageFixtureProvider(usageFixtureCodexQuotas()),
          antigravity: usageFixtureProvider(usageFixtureAntigravityQuotas()),
        },
      },
      {
        nodeId: "sample-usage-node",
        fetchedAt: usageFixtureIso(usageFixtureNowSeconds - 25 * 60),
        stale: true,
        staleSince: usageFixtureIso(usageFixtureNowSeconds - 25 * 60),
        providers: {
          claude: usageFixtureProvider(usageFixtureClaudeQuotas(), { mode: "legacy" }),
          opencode_go: usageFixtureProvider([], { status: "not_configured" }),
          codex: null,
          antigravity: usageFixtureProvider([], { status: "error" }),
        },
      },
    ],
  };
}

export const usageFixtureAccountLists: Record<string, ClaudeAccountList> = {
  "sample-node": { mode: "pool", accounts: usageFixturePoolAccounts, pool: usageSummaryFixture(false).nodes[0]!.providers.claude?.pool ?? null, scoped_pools: {} },
  "sample-usage-node": { mode: "legacy", accounts: [], pool: null, scoped_pools: {} },
};
export const persistentSettingsTimeline = [
  { id: 106, event_type: "complete", payload: { usage: { input_tokens: 14320, output_tokens: 2840 }, turn_cost_usd: 0.62 }, created_at: "2026-10-06T03:40:12.418Z" },
  { id: 105, event_type: "user_message", payload: { text: "요약해 주세요." }, created_at: "2026-10-06T03:39:00.000Z" },
  { id: 104, event_type: "context_usage", payload: { used_tokens: 326000, max_tokens: 1000000, percent: 32.6, estimated: false }, created_at: "2026-10-06T03:38:00.000Z" },
  { id: 103, event_type: "generation_started", payload: { generation: 7, reason: "weekly_headroom", current: { model: "gpt-6.1-sol-preview-2026-09-30-long" } }, created_at: "2026-10-06T03:18:12.418Z" },
  { id: 102, event_type: "complete", payload: { usage: { input_tokens: 8900, output_tokens: 1200 }, turn_cost_usd: 0.31 }, created_at: "2026-10-06T02:30:00.000Z" },
  { id: 101, event_type: "context_usage", payload: { used_tokens: 124000, max_tokens: 1000000, percent: 12.4, estimated: false }, created_at: "2026-10-06T02:29:00.000Z" },
  { id: 100, event_type: "generation_started", payload: { generation: 6, reason: "weekly_headroom", current: { model: "gpt-6.1-sol-preview-2026-09-30-long" } }, created_at: "2026-10-06T02:00:00.000Z" },
];
export const persistentSettingsModelPresets = [
  { id: "sample-a", label: "Sample A", backend: "claude", available: true, reason: null, reason_label: null, resets_at: "2026-10-08T00:00:00.000Z", usage_warning: false,
    weekly_headroom: { status: "ok", headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60, resets_at: "2026-10-08T00:00:00.000Z", observed_at: "2026-10-06T02:00:00.000Z", quota_label: "7일" } },
  { id: "sample-sol", label: "Quebec", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: "ok", headroom: -56.6, remaining_percent: 21, window_remaining_percent: 77.6, resets_at: null, observed_at: "2026-10-06T02:01:00.000Z", quota_label: "7일" } },
];
export const persistentSettingsStory: SessionStory = {
  highlight: "설정 탭에서 확인하는 세션의 주요 결정입니다.",
  narrative: Array.from({ length: 36 }, (_, index) =>
    `스토리 구간 ${index + 1}: 대화의 전개와 결정된 내용을 설정 탭에서 확인합니다.`,
  ).join("\n\n"),
  unfolded_turn_summaries: [],
  narrative_through_event_id: 180,
  fold_count: 3,
  updated_at: "2026-10-08T00:00:00.000Z",
};
export const persistentSettingsSummariesOnly: SessionStory = {
  highlight: null,
  narrative: null,
  unfolded_turn_summaries: [
    { event_id: 82, turn_number: 4, content: "첫 번째 요약에는 사용자가 정한 방향이 남아 있습니다.", turn_start_event_id: 77, final_response_event_id: 82, created_at: "2026-10-07T10:00:00.000Z" },
    { event_id: 91, turn_number: 5, content: "다음 요약에는 확인된 후속 결정이 남아 있습니다.", turn_start_event_id: 83, final_response_event_id: 91, created_at: "2026-10-07T11:00:00.000Z" },
  ],
  narrative_through_event_id: null,
  fold_count: 0,
  updated_at: "2026-10-07T11:00:00.000Z",
};
export const persistentSettingsEmptyStory: SessionStory = {
  highlight: null,
  narrative: null,
  unfolded_turn_summaries: [],
  narrative_through_event_id: null,
  fold_count: 0,
  updated_at: null,
};
export const dialoguesFolders = reviewFolders.map((folder) => ({ ...folder, projectPageId: folder.id }));
export const dialoguesAssignment: AssignmentData = {
  nodes: [{ nodeId: "sample-node", status: "connected" }],
  agents: [
    {
      id: "agent-q",
      name: "라온빈",
      backend: "codex",
      default_preset: "sample-sol",
      portraitUrl: "/system-portrait.png",
    },
  ],
  modelPresetCatalog: {
    status: "ready",
    nodeId: "sample-node",
    presets: [
      {
        id: "sample-sol",
        label: "Quebec",
        backend: "codex",
        available: true,
        default_effort: "high",
        supported_efforts: ["low", "medium", "high"],
        reason: null,
        reason_label: null,
        resets_at: null,
        usage_warning: false,
      },
      {
        id: "sample-a",
        label: "Sample A",
        backend: "claude",
        available: true,
        reason: null,
        reason_label: null,
        resets_at: null,
        usage_warning: false,
      },
    ],
  },
};
