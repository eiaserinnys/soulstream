import type { ApiClient } from '../api/client';
import type { CardDispatchSettings, CardOrchestrationPayload, PersistentDefaultsPayload, SummarySettingsPayload } from '../api/adminSettingsEndpoints';
import { ApiHttpError } from '../api/clientCore';

// Public in-memory fixtures for the admin session settings. `?state=` selects the case.
const state = () => new URLSearchParams(window.location.search).get('state');
const failure = (status: number, code: string, message: string, issues?: unknown[]) =>
  new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ detail: { error: { code, message, ...(issues ? { issues } : {}) } } }));

let defaults: PersistentDefaultsPayload = { version: 4, source: 'settings', value: {
  model_preset: 'claude-sigma', reasoning_effort: 'xhigh',
  fallback_models: [{ model_preset: 'codex-6.1-quebec', reasoning_effort: 'high' }, { model_preset: 'public-model', reasoning_effort: null }],
} };
let summaries: SummarySettingsPayload = { version: 2, selectable_preset_ids: ['claude-sigma', 'codex-6.1-quebec', 'public-model'], value: {
  turn: { enabled: true, model_presets: ['public-model', 'claude-sigma'] },
  session: { enabled: false, model_presets: [] },
} };
let dispatch: CardDispatchSettings = { version: 3, nodeConcurrency: { default: 2, 'public-node': 4, 'public-node-with-a-very-long-identifier-that-must-truncate-in-one-line': 100 }, reviewMeetsDependency: false, startReleasedDependents: true };
let orchestration: CardOrchestrationPayload = { settings: { key: 'card_orchestration', version: 5, updatedAt: '2026-12-01T00:00:00Z', updatedBy: '공개 예시', policy: {
  enabled: true, usageMaxAgeMs: 300000, sessionFolderId: null, systemFolderParentId: null,
  candidates: [
    { agentId: 'public-agent', nodeId: 'public-node', modelPreset: 'claude-sigma', minimumRemainingPercent: 15 },
    { agentId: 'public-agent-with-a-very-long-profile-identifier-that-must-stay-inside-the-field', nodeId: 'public-node-1', modelPreset: 'codex-6.1-quebec', minimumRemainingPercent: 100 },
  ],
} }, status: { state: 'ready', reason: null } };

const isEmpty = () => state() === 'admin-empty';
let loadFailures = 0;
async function guardLoad() {
  if (state() === 'admin-loading') await new Promise<never>(() => {});
  if (state() === 'admin-load-error' || (state() === 'admin-load-error-once' && loadFailures++ < 1)) throw failure(503, 'NODE_UNAVAILABLE', '설정 서버에 연결하지 못했습니다.');
}
async function guardSave(issues?: unknown[]) {
  if (state() === 'admin-save-loading') await new Promise<never>(() => {});
  if (state() === 'admin-conflict') throw failure(409, 'VERSION_CONFLICT', 'version conflict');
  if (state() === 'admin-invalid') throw failure(400, issues ? 'SUMMARY_SETTINGS_INVALID' : 'SETTINGS_INVALID', '선택한 모델 프리셋을 이 노드의 카탈로그에서 찾을 수 없습니다.', issues);
}

export const adminSettingsReviewApi = {
  getPersistentDefaults: async () => {
    await guardLoad();
    return isEmpty() ? { version: 0, source: 'catalog' as const, value: { model_preset: 'public-model', reasoning_effort: null, fallback_models: [] } } : defaults;
  },
  updatePersistentDefaults: async (input: Parameters<ApiClient['updatePersistentDefaults']>[0]) => {
    await guardSave();
    return defaults = { value: input.value, version: input.expectedVersion + 1, source: 'settings' };
  },
  getSummarySettings: async () => {
    await guardLoad();
    return isEmpty() ? { ...summaries, version: 0, value: { turn: { enabled: false, model_presets: [] }, session: { enabled: false, model_presets: [] } } } : summaries;
  },
  updateSummarySettings: async (input: Parameters<ApiClient['updateSummarySettings']>[0]) => {
    await guardSave([
      { code: 'model_unsupported', params: { section: 'turn', model: 'claude-sigma' } },
      { code: 'model_duplicate', params: { section: 'session', model: 'codex-6.1-quebec' } },
    ]);
    return summaries = { ...summaries, value: input.value, version: input.expectedVersion + 1 };
  },
  getCardDispatchSettings: async () => {
    await guardLoad();
    return { settings: isEmpty() ? { version: 0, nodeConcurrency: { default: 2 } } : dispatch };
  },
  updateCardDispatchSettings: async ({ expectedVersion, ...value }: Parameters<ApiClient['updateCardDispatchSettings']>[0]) => {
    if (state() === 'admin-save-loading') await new Promise<never>(() => {});
    if (state() === 'admin-invalid') throw failure(422, 'CARD_DISPATCH_INVALID', '동시 실행 상한은 0 이상의 정수여야 합니다.');
    return { settings: dispatch = { ...value, version: expectedVersion + 1 } };
  },
  getCardOrchestrationSettings: async () => {
    await guardLoad();
    return isEmpty() ? { settings: { ...orchestration.settings, version: 0, policy: { enabled: false, candidates: [], usageMaxAgeMs: 300000 as const, sessionFolderId: null, systemFolderParentId: null } } } : orchestration;
  },
  updateCardOrchestrationSettings: async (input: Parameters<ApiClient['updateCardOrchestrationSettings']>[0]) => {
    await guardSave();
    return orchestration = { ...orchestration, settings: { ...orchestration.settings, policy: input.policy, version: input.expectedVersion + 1 } };
  },
};
