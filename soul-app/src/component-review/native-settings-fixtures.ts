import type { ApiClient, PersistentSessionCreate, PersistentSessionCreateDefaults, PersistentSessionInstruction, PersistentSessionResource, PersistentSessionWrite, RecurringJobDto } from '../api/client';
import type { SessionReviewPolicyPayload } from '../api/settingsEndpoints';
import type { ProviderUsageSnapshot, ProviderQuota } from '../api/claudeAuthTypes';
import { ApiHttpError } from '../api/clientCore';
import { dialogueApi } from './dialogue-fixtures';
import { adminSettingsReviewApi } from './admin-settings-review-fixtures';
import { reviewUsageSummary } from './usage-summary-fixtures';
import { nodeAccountList } from './claude-account-pool-fixtures';
import { nodeSettingsFixtures, reviewNodes, withStaleNode } from './node-settings-fixtures';
import { nodeGitFixtures } from './node-git-fixtures';
import { agentSettingsReviewApi, reviewingAgents, reviewingScopes } from './agent-settings-review-fixtures';
import { agentInstructionsReviewApi } from './agent-instructions-review-fixtures';
import { agentMcpReviewApi } from './agent-mcp-review-fixtures';
import { mcpSettingsReviewApi } from './mcp-settings-review-fixtures';
import { contextBundleReviewApi } from './context-bundle-review-fixtures';
import { modelCatalogFixtures } from './model-catalog-fixtures';
import { skillGuidesFixtures } from './skill-guides-fixtures';
import { recordsSettingsFixtures } from './records-settings-fixtures';
import { accessLinksFixtures } from './access-links-review-fixtures';
import { webhooksFixtures } from './webhooks-review-fixtures';

// Public in-memory DTO fixtures only. No production configuration or credentials.
const quota = (id: string, usedPercent: number | null): ProviderQuota => ({ id, label: `공개 예시 ${id}`, usedPercent, remainingPercent: usedPercent === null ? null : 100 - usedPercent, window: null, unit: null, model: null, source: 'public-fixture', used: null, remaining: null, limit: null, resetAt: 1800000000 });
const usage: ProviderUsageSnapshot = { generatedAt: '2026-10-04T00:00:00Z', providers: {
  claude: { status: 'auto', source: 'public-fixture', planType: '공개 예시', quotas: [quota('5h', 0), quota('weekly', 50.125), quota('amount-only', null)] },
  codex: { status: 'auto', source: 'public-fixture', planType: '공개 예시', quotas: [quota('primary', 120.125), quota('secondary', null)] },
  antigravity: { status: 'auto', source: 'agy:/usage', planType: null, quotas: [
    { ...quota('antigravity:gemini:5h', 4.0193), label: '5시간', window: '5h' },
    { ...quota('antigravity:gemini:weekly', 4.0193), label: '7일', window: '7d' },
  ] },
  opencode_go: { status: 'auto', source: 'https://opencode.ai/inference/go/v1/usage', planType: '구독', quotas: [
    { ...quota('opencode_go:rolling', 2), label: '5시간', window: '5h', resetAt: 1794044581 },
    { ...quota('opencode_go:weekly', 18), label: '7일', window: '7d', resetAt: 1794182400 },
    { ...quota('opencode_go:monthly', 9), label: '월', window: 'monthly', resetAt: 1796563056 },
  ] },
} };
let policy: SessionReviewPolicyPayload = { policy: { key: 'session_review_policy', sourceAllowlist: ['slack'], version: 1, updatedBy: '공개 예시', updatedAt: '2026-10-04T00:00:00Z' }, conditionalRules: [], sourceCatalog: ['slack', 'soul-app', 'external-llm', 'clipper', 'llm', 'agent', 'system', 'cron', 'channel_observer'].map(source => ({ source, label: source, description: '공개 예시 출처', automatic: ['llm', 'agent', 'system', 'cron', 'channel_observer'].includes(source) })) };
let jobs: RecurringJobDto[] = Array.from({ length: 12 }, (_, index) => ({
  job_id: `review-job-${index}`, name: `매일 아침 프로젝트 진행 상황 정리 ${index + 1}`, prompt: '최근 작업과 남은 확인 사항을 살펴보고 중요한 내용을 짧게 정리해 주세요.', timezone: 'Asia/Seoul', schedule_expressions: ['0 9 * * 1-5'], node_id: 'public-node', agent_id: 'public-agent', model_preset: null, folder_id: 'public-project', late_run_window_seconds: 1800, enabled: true, archived_at: null, version: 1, next_run_at: '2026-10-05T00:00:00Z', created_at: '2026-10-04T00:00:00Z', updated_at: '2026-10-04T00:00:00Z',
}));
const state = () => new URLSearchParams(window.location.search).get('state');

// Persistent agent sessions. Ids, agents and presets match the public node fixtures served by dialogueApi.
// The store keeps every session the way the server does: GET answers for released and plain sessions too, the list shows persistent ones only.
type PasModelSelection = { model_preset: string | null; reasoning_effort: string | null };
type PasInit = { id: string; name: string; agentId: string; preset: string; effort?: string | null; current?: string; currentEffort?: string | null; pending?: { preset: string; effort: string | null } | null; folderId?: string; persistent?: boolean; fallbackModels?: PasModelSelection[] };
const pasAgentNames: Record<string, string> = { 'public-agent': '공개 예시 에이전트', 'public-other-agent': '다른 예시 에이전트' };
const pasSettings = (preset: string, effort: string | null, fallbackModels: PasModelSelection[] = []) => ({ default_model: { model_preset: preset, reasoning_effort: effort }, fallback_models: fallbackModels, show_generation_separator: true, show_character: true, show_jev_candidates: true, show_work_details: false, notify_node_connected: true, animate_character: true, turn_usage_mode: 'collapsed' as const, show_turn_usage: true });
const pasSession = (init: PasInit): PersistentSessionResource => ({
  session_id: init.id, display_name: init.name, node_id: 'public-node', folder_id: init.folderId ?? 'public-project', agent_id: init.agentId, agent_name: pasAgentNames[init.agentId] ?? init.agentId,
  persistent: init.persistent ?? true, settings: pasSettings(init.preset, init.effort ?? null, init.fallbackModels),
  runtime: { current_model: { model_preset: init.current ?? init.preset, reasoning_effort: init.currentEffort === undefined ? init.effort ?? null : init.currentEffort, model: `${init.current ?? init.preset}-내부 모델` },
    pending: init.pending ? { target_model_preset: init.pending.preset, target_reasoning_effort: init.pending.effort } : null },
});
const pasStore = new Map<string, PersistentSessionResource>([
  pasSession({ id: 'review-pas-1', name: '공개 예시 관제 세션', agentId: 'public-agent', preset: 'public-model' }),
  pasSession({ id: 'review-pas-2', name: '공개 예시 두 번째 영구 세션', agentId: 'public-other-agent', preset: 'claude-sigma', current: 'claude-sigma', fallbackModels: [
    { model_preset: 'gemini-4-argon', reasoning_effort: 'high' },
    { model_preset: 'codex-6.1-quebec', reasoning_effort: 'high' },
  ] }),
  pasSession({ id: 'review-pas-3', name: '공개 예시 세 번째 영구 세션 이름이 길어지면 줄바꿈되거나 말줄임으로 끊깁니다', agentId: 'public-agent', preset: 'public-exhausted-model', current: 'public-model' }),
].map(item => [item.session_id, item]));
const pasInstructions = new Map<string, PersistentSessionInstruction[]>([
  ['review-pas-2', [
    { id: 'review-instruction-1', text: '요청한 범위부터 확인하고 결과를 짧게 보고합니다.', source_turns: ['T195', 'T210'], created_at: '2026-10-01T08:00:00Z', updated_at: '2026-10-06T07:20:00Z', origin: 'user' },
    { id: 'review-instruction-2', text: '중요한 설정 변경은 저장 후 다시 읽어 확인합니다.', source_turns: ['T202'], created_at: '2026-10-02T08:00:00Z', updated_at: '2026-10-05T08:15:00Z', origin: 'user' },
  ]],
]);
// A session whose stored row has neither a node nor a profile (`persistent-owner-missing`): the server reads it but cannot act on it.
const pasOwnerless: PersistentSessionResource = { ...pasSession({ id: 'review-pas-ownerless', name: '공개 예시 노드 없는 세션', agentId: 'unused', preset: 'public-model' }), node_id: null, agent_id: null, agent_name: null, folder_id: null };
const pasCreateDefaults: PersistentSessionCreateDefaults = {
  node_id: 'public-node', preferred_agent_id: 'public-agent', settings: pasSettings('public-model', null),
  initial_instruction: '새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤 다음 지시를 기다려 주십시오.', unavailable_reason: null,
};
const pasFailure = (status: number, code: string, message: string, extra: object = {}) => new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ error: { code, message }, ...extra }));
const requirePas = (id: string) => { const found = id === pasOwnerless.session_id ? pasOwnerless : pasStore.get(id); if (!found) throw pasFailure(404, 'SESSION_NOT_FOUND', '영구 에이전트 세션을 찾을 수 없습니다.'); return found; };
const sameEffort = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);
const operational = () => state() === 'pas-operational';
const operationalNodes = ['node-m', 'node-k-wsl', 'node-n-ts'];
const operationalPreset = (id: string, label: string, supported_efforts: string[], default_effort?: string) => ({
  id, label, backend: 'claude', supported_efforts, ...(default_effort ? { default_effort } : {}), available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
});
const operationalPresets = [
  operationalPreset('claude-sigma', 'Claude - Opus', ['low', 'medium', 'high', 'xhigh', 'max'], 'xhigh'),
  operationalPreset('codex-6.2-quebec', 'Codex - 6.2 Quebec', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], 'high'),
  operationalPreset('gemini-4-papa', 'Gemini - 4 Papa', ['low', 'medium', 'high', 'xhigh'], 'high'),
  operationalPreset('opencode-flash-free', 'OpenCode - DeepSeek V4.1 Flash Free', []),
];
const asOperational = (item: PersistentSessionResource): PersistentSessionResource => operational() ? {
  ...item, node_id: operationalNodes[0],
  settings: { ...item.settings, default_model: { model_preset: 'claude-sigma', reasoning_effort: 'xhigh' } },
  runtime: { current_model: { model_preset: 'claude-sigma', reasoning_effort: 'xhigh', model: 'claude-opus-5-5' }, pending: null },
} : item;
const persistentSessionFixtures = {
  listPersistentSessions: async () => {
    if (state() === 'persistent-error') throw pasFailure(503, 'NODE_UNAVAILABLE', '영구 에이전트 세션을 불러오지 못했습니다.');
    const sessions = state() === 'empty' ? [] : [...pasStore.values(), ...(state() === 'persistent-owner-missing' ? [pasOwnerless] : [])].filter(item => item.persistent);
    return { sessions: sessions.map(asOperational), total: sessions.length,
      create_defaults: operational() ? { ...pasCreateDefaults, node_id: operationalNodes[0], settings: pasSettings('codex-6.2-quebec', null) } : pasCreateDefaults };
  },
  getPersistentSession: async (id: string) => {
    if (state() === 'persistent-load-error') throw pasFailure(503, 'NODE_UNAVAILABLE', '세션을 불러오지 못했습니다.');
    return { session: asOperational(requirePas(id)) };
  },
  updatePersistentSession: async (id: string, input: PersistentSessionWrite) => {
    if (state() === 'pas-save-loading') return new Promise<never>(() => {});
    if (state() === 'persistent-save-error') throw pasFailure(503, 'NODE_COMMAND_TIMEOUT', '노드가 응답하지 않았습니다.');
    const base = requirePas(id);
    const enabled = 'enabled' in input ? input.enabled : undefined;
    if (enabled === undefined && !base.persistent) throw pasFailure(409, 'NOT_PERSISTENT', '영구 에이전트 세션이 아닙니다.');
    if (enabled === false) { if (!base.node_id) throw pasFailure(404, 'SESSION_OWNER_MISSING', '세션의 소유 노드가 없습니다.'); pasStore.set(id, { ...base, persistent: false }); return { session: pasStore.get(id)!, model_change: 'none' as const }; }
    // The server accepts a name alone or settings alone; a missing default model is only an error when no model is stored either.
    const patch = 'settings' in input ? input.settings : undefined;
    const display_name = 'display_name' in input && input.display_name !== undefined ? input.display_name : base.display_name;
    if (!base.node_id) throw patch?.default_model ? pasFailure(422, 'INVALID_MODEL_PRESET', '노드 없이는 모델을 확인할 수 없습니다.') : pasFailure(404, 'SESSION_OWNER_MISSING', '세션의 소유 노드가 없습니다.');
    const target = patch?.default_model ?? base.settings.default_model;
    if (!target.model_preset) throw pasFailure(422, 'INVALID_REQUEST', '저장된 기본 모델이 없습니다.');
    // Same comparison as the worker: preset and applied effort, against the running model and against a pending target.
    const running = base.runtime.current_model;
    const pending = base.runtime.pending;
    const alreadyRunning = running.model_preset === target.model_preset && sameEffort(running.reasoning_effort, target.reasoning_effort);
    const alreadyPending = Boolean(pending) && pending!.target_model_preset === target.model_preset && sameEffort(pending!.target_reasoning_effort, target.reasoning_effort);
    const changed = !alreadyRunning && !alreadyPending;
    const settings = { ...base.settings, ...patch, default_model: target };
    if (patch?.turn_usage_mode !== undefined) settings.show_turn_usage = patch.turn_usage_mode !== 'hidden';
    const saved: PersistentSessionResource = { ...base, display_name, persistent: true, settings,
      runtime: { ...base.runtime, pending: changed ? { target_model_preset: target.model_preset, target_reasoning_effort: target.reasoning_effort } : pending } };
    pasStore.set(id, saved);
    return { session: saved, model_change: changed ? 'next_execution_start' as const : 'none' as const };
  },
  createPersistentSession: async (input: PersistentSessionCreate) => {
    const target = input.settings.default_model;
    const created = pasSession({ id: `review-pas-created-${pasStore.size}`, name: input.display_name, agentId: input.agent_id, folderId: input.folder_id, preset: target.model_preset, effort: target.reasoning_effort });
    const plain = { ...created, persistent: false };
    if (state() === 'persistent-registration-error') {
      pasStore.set(created.session_id, plain);
      throw pasFailure(503, 'PERSISTENT_REGISTRATION_FAILED', '이름과 설정을 기록하지 못했습니다.', { created_session: { session_id: created.session_id, display_name: input.display_name } });
    }
    if (state() === 'persistent-lost-response') { pasStore.set(created.session_id, created); throw new TypeError('Network request failed'); }
    pasStore.set(created.session_id, created);
    return { session: created, creation: 'started' as const, warnings: [] };
  },
};
export const nativeSettingsReviewApi = { ...dialogueApi, ...persistentSessionFixtures, ...nodeSettingsFixtures, ...adminSettingsReviewApi, ...nodeGitFixtures, ...modelCatalogFixtures, ...skillGuidesFixtures, ...agentSettingsReviewApi, ...agentMcpReviewApi, ...mcpSettingsReviewApi, ...agentInstructionsReviewApi, ...contextBundleReviewApi, ...recordsSettingsFixtures, ...accessLinksFixtures, ...webhooksFixtures,
  getSessionStory: async (sessionId: string) => {
    if (state() === 'pas-story-error') throw new Error('공개 예시 스토리 조회 실패');
    if (state() === 'pas-story-empty') return null;
    if (state() === 'pas-story-long') return {
      highlight: '요청한 범위를 확인하고 짧게 보고합니다.',
      narrative: Array.from({ length: 24 }, (_, index) => `[T${index + 1}] 공개 예시 스토리의 ${index + 1}번째 구간입니다.`).join('\n\n'),
      unfolded_turn_summaries: [{ event_id: 50, turn_number: 5, content: '최근 대화 요약을 펼쳐 읽습니다.', turn_start_event_id: 45,
        final_response_event_id: 49, created_at: '2026-10-06T01:00:00Z' }],
      narrative_through_event_id: 44, fold_count: 1, updated_at: '2026-10-06T01:00:00Z',
    };
    if (state() === 'pas-story-partial') return {
      highlight: null, narrative: null,
      unfolded_turn_summaries: [{ event_id: 50, turn_number: 5, content: '요약만 남은 공개 예시 스토리입니다.', turn_start_event_id: 45,
        final_response_event_id: 49, created_at: '2026-10-06T01:00:00Z' }],
      narrative_through_event_id: null, fold_count: 0, updated_at: null,
    };
    if (!sessionId.startsWith('review-pas-')) return null;
    return {
      highlight: '요청한 범위를 확인하고 짧게 보고합니다.',
      narrative: '[T1-T4] 공개 예시 스토리가 접혀 있습니다.',
      unfolded_turn_summaries: [{ event_id: 50, turn_number: 5, content: '최근 대화 요약을 펼쳐 읽습니다.',
        turn_start_event_id: 45, final_response_event_id: 49, created_at: '2026-10-06T01:00:00Z' }],
      narrative_through_event_id: 44, fold_count: 1, updated_at: '2026-10-06T01:00:00Z',
    };
  },
  getPersistentSessionInstructions: async (sessionId: string) => {
    if (state() === 'pas-instructions-error') throw pasFailure(503, 'NODE_UNAVAILABLE', '지속 지시를 불러오지 못했습니다.');
    if (state() === 'pas-instructions-empty') return { instructions: [] };
    return { instructions: pasInstructions.get(sessionId) ?? [] };
  },
  createPersistentSessionInstruction: async (sessionId: string, text: string) => {
    if (state() === 'pas-instructions-cap') throw pasFailure(409, 'INVALID_REQUEST', 'cap reached', { error: 'cap_reached' });
    const instruction: PersistentSessionInstruction = {
      id: `review-instruction-${Date.now()}`, text, source_turns: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString(), origin: 'user',
    };
    const current = pasInstructions.get(sessionId) ?? [];
    pasInstructions.set(sessionId, [instruction, ...current]);
    return { instruction };
  },
  updatePersistentSessionInstruction: async (sessionId: string, instructionId: string, input: { text?: string; status?: 'active' | 'removed' }) => {
    const current = pasInstructions.get(sessionId) ?? [];
    const found = current.find((item) => item.id === instructionId);
    if (!found) throw pasFailure(404, 'INVALID_REQUEST', 'instruction not found');
    const instruction = { ...found, ...(input.text === undefined ? {} : { text: input.text }), updated_at: new Date().toISOString() };
    pasInstructions.set(sessionId, input.status === 'removed' ? current.filter((item) => item.id !== instructionId) : [instruction, ...current.filter((item) => item.id !== instructionId)]);
    return { instruction: { ...instruction, ...(input.status === 'removed' ? { status: 'removed' } : {}) } };
  },
  listModelPresets: async (nodeId: string) => {
    if (state() === 'persistent-targets-error') throw new Error('공개 예시 오류');
    if (state() === 'agents-model-fail' && nodeId === 'public-node-1') throw new Error('공개 예시 오류');
    if (operational()) return { model_presets: operationalPresets };
    const result = await dialogueApi.listModelPresets(nodeId);
    const nodeOnly = reviewingScopes() && nodeId === 'public-node-1'
      ? [{ ...result.model_presets[0]!, id: 'public-node-only-model', label: '이 노드에만 있는 공개 예시 모델' }] : [];
    return {
      ...result,
      model_presets: [...nodeOnly, ...result.model_presets.map((preset) => ({
        ...preset,
        weekly_headroom: preset.id === 'public-unavailable-model' ? {
          status: 'unavailable' as const,
          headroom: null,
          remaining_percent: null,
          window_remaining_percent: null,
          resets_at: null,
          observed_at: '2026-10-06T01:00:00Z',
          quota_label: null,
        } : {
          status: 'ok' as const,
          headroom: 12.5,
          remaining_percent: 72.5,
          window_remaining_percent: 50,
          resets_at: '2026-10-09T01:00:00Z',
          observed_at: '2026-10-06T01:00:00Z',
          quota_label: '7일',
        },
      })), {
        id: 'claude-sigma',
        label: 'Claude Opus',
        backend: 'claude',
        supported_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        default_effort: 'xhigh',
        available: true,
        reason: null,
        reason_label: null,
        resets_at: null,
        usage_warning: false,
        weekly_headroom: {
          status: 'ok' as const,
          headroom: 12.5,
          remaining_percent: 72.5,
          window_remaining_percent: 50,
          resets_at: '2026-10-09T01:00:00Z',
          observed_at: '2026-10-06T01:00:00Z',
          quota_label: state() === 'pas-headroom-name' ? 'Model A' : '7일',
        },
      }, {
        id: 'codex-6.1-quebec',
        label: 'Codex 6.1 Quebec',
        backend: 'codex',
        supported_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        default_effort: 'high',
        available: true,
        reason: null,
        reason_label: null,
        resets_at: null,
        usage_warning: false,
        weekly_headroom: {
          status: 'ok' as const,
          headroom: 12.5,
          remaining_percent: 72.5,
          window_remaining_percent: 50,
          resets_at: '2026-10-09T01:00:00Z',
          observed_at: '2026-10-06T01:00:00Z',
          quota_label: '7일',
        },
      }],
    };
  },
  getTimeline: async (_sessionId: string, params?: { eventTypes?: string[]; debugKinds?: string[]; before?: string }) => {
    if (state() === 'pas-monitor-loading') return new Promise<never>(() => {});
    if (state() === 'pas-monitor-error') throw new Error('공개 예시 기록 조회 실패');
    if (state() === 'pas-monitor-empty') return { messages: [], next_cursor: null };
    const latestGeneration = { id: 118, parent_event_id: null, event_type: 'generation_started', payload: { generation: 7 }, created_at: '2026-10-06T01:12:00Z' };
    if (params?.eventTypes?.length === 1 && params.eventTypes[0] === 'generation_started') return { messages: [latestGeneration], next_cursor: null };
    if (params?.eventTypes?.includes('debug') && params.debugKinds?.includes('persistent_decision')) {
      if (state() === 'pas-monitor-decision') return { messages: [
        { id: 122, parent_event_id: null, event_type: 'debug', payload: { kind: 'persistent_decision', trigger: 'turn_end', action: 'continue', rule: 'continue_active_session', reason: '현재 설정으로 다음 실행을 이어갑니다.', inputs_snapshot: {} }, created_at: '2026-10-06T01:20:00Z' },
      ], next_cursor: null };
      if (state() === 'pas-monitor-no-decision') return { messages: [], next_cursor: null };
    }
    if (params?.before === 'public-older') return { messages: [
      { id: 117, parent_event_id: null, event_type: 'complete', payload: { usage: { input_tokens: 842, output_tokens: 126 }, turn_cost_usd: 0.02 }, created_at: '2026-10-05T22:46:00Z' },
      { id: 116, parent_event_id: null, event_type: 'context_usage', payload: { used_tokens: 842, max_tokens: 100000, percent: 0.8 }, created_at: '2026-10-05T22:45:00Z' },
      { id: 115, parent_event_id: null, event_type: 'generation_started', payload: { generation: 6 }, created_at: '2026-10-05T22:44:00Z' },
    ], next_cursor: null };
    return { messages: [
      { id: 120, parent_event_id: null, event_type: 'complete', payload: { usage: { input_tokens: 12540, output_tokens: 912 }, turn_cost_usd: 0.18 }, created_at: '2026-10-06T01:18:00Z' },
      { id: 119, parent_event_id: null, event_type: 'context_usage', payload: { used_tokens: 35200, max_tokens: 200000, percent: 17.6 }, created_at: '2026-10-06T01:17:00Z' },
      latestGeneration,
    ], next_cursor: 'public-older' };
  },
  getAuthStatus: async () => ({ authenticated: true, user: { isAdmin: state() !== 'non-admin' } }),
  listNodes: async () => { if (state() === 'nodes-loading') return new Promise<never>(() => {}); if (state() === 'nodes-error') throw new Error('공개 예시 오류'); if (operational()) return { nodes: operationalNodes.map(nodeId => ({ nodeId })) }; return { nodes: reviewingAgents() ? reviewNodes().slice(0, state() === 'agents-nodes' ? 4 : 3) : reviewNodes() }; },
  getProviderUsage: async () => { if (state() === 'usage-error') throw new Error('공개 예시 오류'); return usage; },
  getUsageSummary: async () => withStaleNode(reviewUsageSummary('public-node', state())),
  refreshUsageSummary: async () => {
    if (state() === 'usage-error') throw new Error('공개 예시 오류');
    return withStaleNode(reviewUsageSummary('public-node', state()));
  },
  // The backends screen mounts the legacy Claude provider section, which asks
  // for the account list and auth state before it can render any provider.
  getClaudeAuthAccounts: async () => nodeAccountList(state() === 'claude-received' ? 'received-mixed' : state()?.replace(/^claude-/, ''), true)
    ?? { mode: 'legacy', accounts: [], pool: null, scoped_pools: {} },
  getClaudeAuthStatus: async () => ({ has_token: false }),
  getClaudeProfile: async () => null,
  startClaudeAuth: async () => { throw new Error('공개 예시에서는 실제 계정 로그인을 시작하지 않습니다.'); },
  submitClaudeCode: async () => ({ ok: true }),
  deleteClaudeToken: async () => ({ ok: true }),
  listRecurringJobs: async () => { if (state() === 'recurring-loading') return new Promise<never>(() => {}); return { jobs: state() === 'empty' ? [] : jobs }; },
  createRecurringJob: async (input: any) => { if (state() === 'recurring-save-error') throw new ApiHttpError('HTTP 503', 503, '{}'); const job = { ...jobs[0], ...input, job_id: 'review-created', version: 1 }; jobs = [...jobs, job]; return { job }; },
  updateRecurringJob: async (id: string, input: any) => { if (state() === 'recurring-save-error') throw new ApiHttpError('HTTP 503', 503, '{}'); const job = jobs.find(item => item.job_id === id)!; if (input.expected_version !== job.version) throw new ApiHttpError('conflict', 409, '{}'); const saved = { ...job, ...input, version: job.version + 1 }; jobs = jobs.map(item => item.job_id === id ? saved : item); return { job: saved }; },
  archiveRecurringJob: async (id: string) => { const job = jobs.find(item => item.job_id === id)!; const saved = { ...job, archived_at: new Date().toISOString(), enabled: false, version: job.version + 1 }; jobs = jobs.map(item => item.job_id === id ? saved : item); return { job: saved }; },
  runRecurringJob: async () => ({ run_id: 'public-run', session_id: 'public-session' }),
  previewRecurringSchedule: async () => ({ nextRuns: ['2026-10-05T00:00:00Z', '2026-10-06T00:00:00Z'] }),
  listRecurringJobRuns: async () => ({ runs: [] }),
  getSessionReviewPolicy: async () => policy,
  updateSessionReviewPolicy: async (input: any) => { if (input.expectedVersion !== policy.policy.version) throw new ApiHttpError('conflict', 409, '{}'); policy = { ...policy, policy: { ...policy.policy, sourceAllowlist: input.sourceAllowlist, version: policy.policy.version + 1 } }; return policy; },
} as unknown as ApiClient;
