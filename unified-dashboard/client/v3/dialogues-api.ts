import { createInstallationSettingsFixture } from "./installation-settings-fixture";
import type { ConfigModalApi } from "../components/ConfigModal";
import { sampleCogitoBriefs } from "../components/CogitoNodeHealthSample";
import { accessLinkSessions, createAccessLinksFixture } from "./access-links-fixture";
import { createWebhooksFixture } from "./webhooks-fixture";
import { createOwnedAgentsFixture } from "./owned-agents-fixture";
import { createModelCatalogFixture } from "./model-catalog-fixture";
import { createNodePlacementFixture } from "./node-placement-fixture";
import { useOrchestratorStore } from "../store/orchestrator-store";
import { assemblyAgents, assemblyBundles, assemblyContexts, assemblyPreview, assemblyToolLimits } from "./agent-profile-assembly-fixture";
import { assemblyPreviewDocuments, guidesSampleRoute } from "./guides-api";
import { createPersistentSessionsFixture } from "./persistent-sessions-fixture";
import type { ClaudeAccount, ClaudeAccountList } from "../../../packages/wire-schema/generated/typescript/index";
import type { SessionStory, UsageSummaryProvider, UsageSummaryQuota, UsageSummarySnapshot } from "@seosoyoung/soul-ui";
import type { RecurringJob, RecurringJobRun } from "../lib/recurring-jobs";
import type { AssignmentData } from "./AgentNodeAssignmentFields";
import { reviewFolder, reviewFolders } from "./components-review-fixtures";
const now = "2026-10-03T00:00:00Z";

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

function usageSummaryFixture(refreshed: boolean): UsageSummarySnapshot {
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

const usageFixtureAccountLists: Record<string, ClaudeAccountList> = {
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
const persistentSettingsSummariesOnly: SessionStory = {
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
const persistentSettingsEmptyStory: SessionStory = {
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
/** A per-gallery in-memory API. Unknown routes fail instead of falling through to fetch. */
export function createDialoguesApi() {
  const local = {
    folder: structuredClone(dialoguesFolders[0]!),
    sessionName: "검수 이름",
    cards: [] as Array<{ title: string }>,
  };
  let configValue = "기본값";
  const page = reviewFolder("검수 프로젝트", dialoguesFolders[0]!.id).page;
  const contextBlock = (id: string, block_type: string, text: string, properties: Record<string, unknown>) => ({
    id, page_id: page.id, parent_id: null, position_key: id, block_type, text, properties, collapsed: false,
  });
  let blocks: Array<Record<string, unknown>> = [
    contextBlock("sample-guidance", "guidance", "결정은 실제 근거와 함께 기록하고, 구현 뒤 다크와 라이트 화면을 모두 검증한다.", { enabled: true, scope: "project" }),
    contextBlock("sample-atom-block", "atom_ref", "", { instance: "atom", nodeId: "sample-atom", nodeTitle: "검수 지식", depth: 2, titlesOnly: true, limit: 10, mode: "index" }),
    contextBlock("sample-defaults", "session_defaults", "", { nodeId: "sample-node", agentId: "agent-q", modelPreset: "sample-sol", scope: "session" }),
  ];
  let users = [
    {
      email: "sample@example.invalid",
      displayName: "검수 사용자",
      isAdmin: false,
      allowedFolderIds: [dialoguesFolders[0]!.id],
      createdAt: now,
      createdBy: "sample",
    },
  ];
  let profile = {
    agent_id: "agent-q",
    name: "검수 프로필",
    context_bundles: assemblyBundles.map((bundle) => bundle.bundle_id),
    atom_contexts: assemblyContexts,
    effective_atom_contexts: [...assemblyBundles.flatMap((bundle) => bundle.atom_contexts), ...assemblyContexts],
    default_preset: "sample-sol",
    aliases: [],
    has_portrait: false,
    portrait: null,
    version: 1,
    backend: "codex",
    model: "model-a",
    max_turns: 24,
    context_scope: "focused",
    dedicated_purpose: null,
    claude_auto_memory_enabled: true,
    requires_trusted_execution: false,
    node_bindings: [{ node_id: "node-a", workspace_dir: "/workspace/a" }, { node_id: "node-b", workspace_dir: "/workspace/b" }],
    created_at: now,
    updated_at: now,
    ...(new URLSearchParams(window.location.search).get("toolLimits") === "worst" ? structuredClone(assemblyToolLimits) : {}),
  };
  let bundles: Record<string, unknown>[] = structuredClone(assemblyBundles);
  let document = {
    id: "sample-document",
    title: "검수 문서",
    body:
      "# 검수 문서\n\n실제 문서 편집기에서 입력하고 저장합니다.\n\n" +
      "문서의 줄바꿈과 스크롤을 확인합니다.\n\n".repeat(20),
    version: 1,
    created_at: now,
    updated_at: now,
  };
  let storage = {
    endpoint: "https://sample.invalid",
    bucket: "sample-bucket",
    accessKeyId: "sample-key",
    secretAccessKeyConfigured: true,
    version: 1,
  };
  let policy = { key: "session_review", sourceAllowlist: ["agent"], version: 1, updatedAt: now, updatedBy: "sample" };
  let dispatch = { version: 1, nodeConcurrency: { default: 2, "sample-node": 1 } };
  let orchestration: import("../components/CardOrchestrationSettingsForm").CardOrchestrationSettingsPayload = {
    settings: {
      key: "card_orchestration",
      version: 1,
      policy: {
        enabled: false,
        candidates: [
          { agentId: "agent-q", nodeId: "sample-node", modelPreset: "sample-sol", minimumRemainingPercent: 15 },
        ],
        usageMaxAgeMs: 300000,
        sessionFolderId: null,
        systemFolderParentId: null,
      },
      updatedAt: now,
      updatedBy: "sample",
    },
    status: { state: "idle", reason: null },
  };
  let jobs: RecurringJob[] = [
    {
      job_id: "sample-job",
      name: "검수 반복 작업",
      prompt: "샘플을 점검합니다.",
      timezone: "Asia/Seoul",
      schedule_kind: "recurring",
      run_at: null,
      schedule_expressions: ["0 9 * * *"],
      node_id: "sample-node",
      agent_id: "agent-q",
      model_preset: "sample-sol",
      folderId: dialoguesFolders[0]!.id,
      enabled: true,
      archived_at: null,
      late_run_window_seconds: 1800,
      next_run_at: now,
      version: 1,
      created_at: now,
      updated_at: now,
    },
  ];
  const requests: Array<{ path: string; method: string }> = [];
  const mutations: string[] = [];
  const record = (name: string) => {
    mutations.push(name);
  };
  const recurring: ConfigModalApi["recurring"] = {
    listRecurringJobs: async () => structuredClone(jobs),
    listRecurringJobRuns: async () => [],
    createRecurringJob: async (input) => {
      const job = { ...jobs[0]!, ...input, job_id: crypto.randomUUID(), version: 1, archived_at: null };
      jobs.push(job);
      record("반복 작업 생성");
      return job;
    },
    updateRecurringJob: async (id, input) => {
      const job = jobs.find((j) => j.job_id === id)!;
      Object.assign(job, input, { version: job.version + 1 });
      record("반복 작업 저장");
      return { ...job };
    },
    archiveRecurringJob: async (id) => {
      const job = jobs.find((j) => j.job_id === id)!;
      job.archived_at = now;
      record("반복 작업 보관");
      return { ...job };
    },
    previewRecurringSchedule: async (input) => ({
      ...input,
      scheduleExpressions: input.schedule_expressions,
      nextRuns: [now],
    }),
    runRecurringJob: async (id) => {
      record("반복 작업 실행");
      return {
        run_id: crypto.randomUUID(),
        job_id: id,
        trigger: "manual",
        scheduled_for: null,
        session_id: "sample-session",
        state: "completed",
        reason_code: null,
        reason_message: null,
        job_snapshot: {},
        created_at: now,
        started_at: now,
        finished_at: now,
        updated_at: now,
      } satisfies RecurringJobRun;
    },
  };
  const accessLinks = createAccessLinksFixture();
  const webhooks = createWebhooksFixture();
  const ownedAgents = createOwnedAgentsFixture(new URLSearchParams(window.location.search).get('ownedState') ?? 'normal');
  const modelCatalog = createModelCatalogFixture(window.location.search);
  const nodePlacement = createNodePlacementFixture(window.location.search);
  const installation = createInstallationSettingsFixture(window.location.search);
  const sample = new URLSearchParams(window.location.search).get("sample");
  const persistentState = new URLSearchParams(window.location.search).get("persistentState") ?? (
    sample === "persistent-settings-window-saving" ? "display-save-delayed"
      : sample === "persistent-settings-window-failure" ? "display-save-failure"
        : "normal"
  );
  const persistentSessions = createPersistentSessionsFixture({
    scenario: persistentState,
    nodeId: "sample-node",
    folderId: dialoguesFolders[0]!.id,
  });
  const persistentStoryState = new URLSearchParams(window.location.search).get("persistentStoryState") ?? "full";
  const cogitoState = new URLSearchParams(window.location.search).get("cogitoState") ?? "normal";
  const assemblyState = new URLSearchParams(window.location.search).get("assemblyState") ?? "normal";
  const guidesState = () => new URLSearchParams(window.location.search).get("guidesState") ?? "normal";
  let persistentStoryRequestCount = 0;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const path = url.pathname;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    requests.push({ path, method });
    if (method !== "GET") record(`${method} ${path}`);
    const guides = await guidesSampleRoute(path, method, init, guidesState());
    if (guides) return guides;
    if (path.startsWith('/api/webhooks')) {
      if (new URLSearchParams(window.location.search).has('webhooksVisual')) return fetch(input, init);
      return webhooks(input, init);
    }
    if (path.startsWith('/api/access-links') || (sample === 'settings' && path === '/api/persistent-sessions' && method === 'GET')) {
      if (new URLSearchParams(window.location.search).has('accessLinksVisual')) return fetch(path, init);
      if (path === '/api/persistent-sessions') {
        const response = await persistentSessions(input, init);
        if (!response.ok) return response;
        const payload = await response.json();
        const sessions = accessLinkSessions.map((session, index) => ({ ...payload.sessions[index % payload.sessions.length], ...session }));
        return Response.json({ ...payload, sessions, total: sessions.length });
      }
      return accessLinks(input, init);
    }
    if (path.startsWith('/api/owned-agents')) return ownedAgents(input, init);
    if (path === "/api/admin/settings/model-catalog" || path === "/api/admin/settings/model-catalog/discovered") return modelCatalog(input, init);
    if (/^\/api\/admin\/settings\/(default-execution-node|session-isolation)$/.test(path)) return nodePlacement(input, init);
    if (/^\/api\/admin\/settings\/(publish-origins|skill-catalogs|system-timezone)$/.test(path)) return installation(input, init);
    if (path.startsWith("/api/persistent-sessions")) return persistentSessions(input, init);
    if (method === "GET" && /^\/api\/sessions\/[^/]+\/story$/.test(path) && sample?.startsWith("persistent-settings-window")) {
      persistentStoryRequestCount += 1;
      if (persistentStoryState === "loading") {
        const signal = init?.signal;
        return await new Promise<Response>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException("The operation was aborted.", "AbortError"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true });
        });
      }
      // React StrictMode replays the initial loading effect; both initial attempts fail before the explicit retry succeeds.
      if (persistentStoryState === "failure" || (persistentStoryState === "retry" && persistentStoryRequestCount <= 2)) {
        return new Response(JSON.stringify({ error: "sample story unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      const story = persistentStoryState === "empty"
        ? persistentSettingsEmptyStory
        : persistentStoryState === "summaries-only"
          ? persistentSettingsSummariesOnly
          : persistentSettingsStory;
      return new Response(JSON.stringify(story), { headers: { "content-type": "application/json" } });
    }
    if (path === "/cogito/briefs") {
      if (cogitoState === "loading") {
        const signal = init?.signal;
        return await new Promise<Response>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new DOMException("The operation was aborted.", "AbortError"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true });
        });
      }
      if (cogitoState === "failure") {
        return new Response(JSON.stringify({ error: "sample cogito unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(sampleCogitoBriefs([
        { nodeId: "sample-node" },
        { nodeId: "sample-usage-node", status: "timeout", warnings: [{ code: "cogito_timeout", message: "cogito brief timed out after 8s" }] },
      ])), { headers: { "content-type": "application/json" } });
    }
    let value: unknown;
    if (path.startsWith("/api/nodes/") && path.endsWith("/model-presets")) value = { model_presets: persistentSettingsModelPresets };
    else if (path.startsWith("/api/sessions/") && path.endsWith("/timeline")) {
      const messages = sample?.startsWith("persistent-settings-window") ? persistentSettingsTimeline : [];
      const eventTypes = url.searchParams.get("event_types")?.split(",");
      const filtered = eventTypes ? messages.filter((message) => eventTypes.includes(message.event_type)) : messages;
      value = { messages: filtered.slice(0, Number(url.searchParams.get("limit") ?? filtered.length)), next_cursor: null };
    }
    else if (path === "/api/config/settings") {
      if (method === "PUT") configValue = body.changes?.sample ?? configValue;
      value =
        method === "GET"
          ? {
              categories: [
                {
                  name: "runtime",
                  label: "실행 설정",
                  fields: [
                    {
                      key: "sample",
                      field_name: "sample",
                      label: "검수 값",
                      description: "이 페이지에서만 저장합니다.",
                      value: configValue,
                      value_type: "str",
                      hot_reloadable: true,
                      read_only: false,
                      sensitive: false,
                    },
                  ],
                },
              ],
            }
          : { applied: Object.keys(body.changes ?? {}), restart_required: [], errors: [] };
    } else if (path === "/api/admin/users" || path.startsWith("/api/admin/users/")) {
      if (method === "POST") users.push({ ...body, createdAt: now, createdBy: "sample" });
      if (method === "PATCH")
        users = users.map((user) =>
          user.email === decodeURIComponent(path.split("/").pop()!) ? { ...user, ...body } : user,
        );
      if (method === "DELETE")
        users = users.filter((user) => user.email !== decodeURIComponent(path.split("/").pop()!));
      value = { users, folders: dialoguesFolders };
    } else if (path.startsWith("/api/admin/settings/") && path.includes("-r2")) {
      if (path.endsWith("/check")) value = { message: "샘플 연결을 확인했습니다." };
      else {
        if (method === "PUT")
          storage = {
            ...storage,
            ...body,
            secretAccessKeyConfigured: body.secretAccessKey === "" ? false : true,
            version: storage.version + 1,
          };
        value = storage;
      }
    } else if (path === "/api/admin/settings/session-review-policy") {
      if (method === "PUT") policy = { ...policy, sourceAllowlist: body.sourceAllowlist, version: policy.version + 1 };
      value = {
        policy,
        conditionalRules: [],
        sourceCatalog: [{ source: "agent", label: "에이전트", description: "위임 요청", automatic: false }],
      };
    } else if (path === "/api/settings/card-dispatch") {
      if (method === "PUT")
        dispatch = { ...dispatch, nodeConcurrency: body.nodeConcurrency, version: dispatch.version + 1 };
      value = { settings: dispatch };
    } else if (path === "/api/settings/card-orchestration") {
      if (method === "PUT")
        orchestration = {
          ...orchestration,
          settings: { ...orchestration.settings, policy: body.policy, version: orchestration.settings.version + 1 },
        };
      value = orchestration;
    } else if (path === "/api/agent-profiles") {
      if (new URLSearchParams(window.location.search).get("profileList") === "loading") await new Promise((resolve) => setTimeout(resolve, 5000));
      value = { profiles: [profile, { ...profile, agent_id: "empty-sample", name: "소스 없는 프로필", context_bundles: [], atom_contexts: [], effective_atom_contexts: [] }] };
    }
    else if (path.startsWith("/api/agent-profiles/")) {
      if (method !== "GET" && new URLSearchParams(window.location.search).get("profileSave") === "failure") {
        return Response.json({ detail: "프로필을 저장하지 못했습니다. 잠시 뒤 다시 시도하세요." }, { status: 500 });
      }
      if (method !== "GET") {
        const contextBundles: string[] = body.context_bundles ?? profile.context_bundles;
        const atomContexts = body.atom_contexts ?? profile.atom_contexts;
        const effective = contextBundles.flatMap(id => {
          const bundle = bundles.find(item => item.bundle_id === id);
          return Array.isArray(bundle?.atom_contexts) ? bundle.atom_contexts : [];
        });
        profile = { ...profile, ...body, effective_atom_contexts: [...effective, ...atomContexts], version: profile.version + 1 };
      }
      value = profile;
    } else if (path === "/api/context-bundles") {
      const bundleState = new URLSearchParams(window.location.search).get("bundleState");
      if (bundleState === "loading") await new Promise((resolve) => setTimeout(resolve, 5000));
      if (bundleState === "failure") return Response.json({ detail: "번들을 불러오지 못했습니다." }, { status: 503 });
      value = { bundles: bundleState === "empty" ? [] : bundles };
    } else if (path.startsWith("/api/context-bundles/")) {
      const id = decodeURIComponent(path.split("/").pop()!);
      const existing = bundles.find((b) => b.bundle_id === id);
      if (method === "DELETE") bundles = bundles.filter((b) => b.bundle_id !== id);
      if (method === "PUT") {
        const next = {
          bundle_id: id,
          ...body,
          version: Number(existing?.version ?? 0) + 1,
          created_at: now,
          updated_at: now,
        };
        bundles = [...bundles.filter((b) => b.bundle_id !== id), next];
        value = next;
      } else value = existing ?? {};
    } else if (path.includes("/agents/context-preview")) {
      if (assemblyState === "loading") {
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
      const currentAssemblyState = new URLSearchParams(window.location.search).get("assemblyState");
      if (currentAssemblyState === "failure" || currentAssemblyState === "retry") {
        return Response.json({ detail: "노드에 연결하지 못했습니다." }, { status: 503 });
      }
      // 서버가 실린 문서 목록과 부모 제목까지 주는 새 꼴이 기본이고, legacy는 그 칸이 없는 옛 꼴이다.
      value = currentAssemblyState === "legacy" ? assemblyPreview(body) : assemblyPreviewDocuments(body);
    }
    else if (path.endsWith("/agents")) value = { agents: path.includes("sample-usage-node") ? [assemblyAgents[1]] : assemblyAgents };
    else if (path === "/api/usage/summary" || path === "/api/usage/refresh")
      value = usageSummaryFixture(path === "/api/usage/refresh");
    else if (path.includes("/claude-auth/")) {
      const authNodeId = path.match(/^\/api\/nodes\/([^/]+)\/claude-auth\//)?.[1] ?? "";
      value = path.endsWith("/accounts")
        ? usageFixtureAccountLists[authNodeId] ?? { mode: "legacy", accounts: [], pool: null, scoped_pools: {} }
        : path.endsWith("/headless/start")
          ? { authUrl: "/dialogues#sample-auth" }
          : path.endsWith("/profile")
            ? { account: { email: "sample@example.invalid", display_name: "검수 계정", has_claude_max: true } }
            : { has_token: true };
    }
    else if (path.endsWith("/provider-usage")) value = path === "/api/nodes/sample-usage-node/provider-usage" ? { generatedAt: "2026-10-14T00:00:00Z", providers: {
      claude: { status: "auto", source: "public-fixture", planType: "Max", quotas: [
        { id: "claude:weekly", label: "7일", window: "7d", model: null, unit: null, used: null, remaining: null, limit: null, usedPercent: 50, remainingPercent: 50, resetAt: 1792515242, source: "public-fixture" },
      ] },
      codex: { status: "auto", source: "public-fixture", planType: "Plus", quotas: [
        { id: "codex:weekly", label: "7일", window: "7d", model: null, unit: null, used: null, remaining: null, limit: null, usedPercent: 50, remainingPercent: 50, resetAt: 1792515242, source: "public-fixture" },
      ] },
      antigravity: { status: "auto", source: "agy:/usage", planType: null, quotas: [
        { id: "antigravity:gemini:5h", label: "5시간", window: "5h", model: null, unit: null, used: null, remaining: null, limit: null, usedPercent: 1.1, remainingPercent: 98.9, resetAt: 1791928442, source: "agy:/usage" },
        { id: "antigravity:gemini:weekly", label: "7일", window: "7d", model: null, unit: null, used: null, remaining: null, limit: null, usedPercent: 0.3, remainingPercent: 99.7, resetAt: 1792515242, source: "agy:/usage" },
      ] },
    } } : { providers: [] };
    else if (path === "/api/ui-events") value = { events: [] };
    else if (path === "/api/ui-events/installs") value = { installs: [] };
    else if (path === "/api/atom/nodes" || path.startsWith("/api/atom/nodes/"))
      value = {
        children: [
          { id: "sample-atom", card_id: "sample-atom-card", card: { title: "검수 지식", card_type: "knowledge" } },
        ],
      };
    else if (path.startsWith("/api/pages/")) {
      const temp_id_mapping: Record<string, string> = {};
      for (const op of body.operations ?? []) {
        if (op.op === "create_block") {
          const id = crypto.randomUUID();
          temp_id_mapping[op.temp_id] = id;
          blocks.push({
            id,
            page_id: page.id,
            parent_id: op.parent_id,
            position_key: "a",
            block_type: op.block_type,
            text: op.text,
            properties: op.properties,
            collapsed: op.collapsed,
          });
        } else if (op.op === "delete_block_subtree") blocks = blocks.filter((block) => block.id !== op.block_id);
        else {
          const block = blocks.find((block) => block.id === op.block_id);
          if (block)
            Object.assign(block, {
              text: op.text ?? block.text,
              block_type: op.block_type ?? block.block_type,
              properties: op.properties ?? block.properties,
            });
        }
      }
      if (method !== "GET") page.version += 1;
      value = { page, blocks, state_vector: "", operation: { id: "sample-op" }, temp_id_mapping };
    } else if (path.startsWith("/api/markdown-documents/")) {
      if (method === "PUT") document = { ...document, ...body, version: document.version + 1 };
      value = document;
    } else if (path.includes("search")) value = { results: [], navigation_results: [], session_results: [] };
    else throw new Error(`샘플 API가 정의되지 않았습니다: ${method} ${path}`);
    return new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  };
  const cards: ConfigModalApi["cards"] = async <T>(path: string, method = "GET", body?: unknown) =>
    (await (await request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })).json()) as T;
  const config: ConfigModalApi = {
    nodes: new Map([
      [
        "sample-node",
        {
          nodeId: "sample-node",
          host: "sample.invalid",
          port: 0,
          status: "connected",
          capabilities: {},
          connectedAt: 0,
          sessionCount: 1,
        },
      ],
      [
        "sample-usage-node",
        {
          nodeId: "sample-usage-node",
          host: "sample.invalid",
          port: 0,
          status: "connected",
          capabilities: {},
          connectedAt: 0,
          sessionCount: 1,
        },
      ],
    ]),
    request,
    recurring,
    cards,
    orchestration: {
      read: async () => orchestration,
      write: async (input) => {
        record("카드 배정 정책 저장");
        orchestration = {
          ...orchestration,
          settings: { ...orchestration.settings, policy: input.policy, version: orchestration.settings.version + 1 },
        };
        return orchestration;
      },
    },
    assignment: dialoguesAssignment,
  };
  if (sample === "settings") {
    if (new URLSearchParams(window.location.search).has("longNode")) {
      config.nodes.set("sample-remote-node", { ...config.nodes.get("sample-node")!, nodeId: "sample-remote-node" });
    }
    useOrchestratorStore.setState({ nodes: assemblyState === "no-nodes" ? new Map() : config.nodes });
  }
  return { request, config, record, requests, mutations, local };
}
