import type { AgentProfile } from '../../../packages/wire-schema/src/agent_profile';
import type { ApiClient } from '../api/client';
import { ApiHttpError } from '../api/clientCore';
import { dialogueApi } from './dialogue-fixtures';

// 공개 예시 값만 쓴다.
export const state = () => new URLSearchParams(window.location.search).get('state');
export const reviewingAgents = () => state()?.startsWith('agents') === true;
export const reviewingScopes = () => state()?.startsWith('agents-ovr') === true;
const never = () => new Promise<never>(() => {});
export const failure = (status: number, body: object) => new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify(body));

const profile = (agent_id: string, name: string, overrides: Partial<AgentProfile> = {}): AgentProfile => ({
  agent_id, name, context_bundles: [], atom_contexts: [], effective_atom_contexts: [], default_preset: 'public-model', aliases: [],
  allowed_tools: null, disallowed_tools: null, always_load_tools: null, claude_permission_mode: null,
  backend: null, max_turns: null, context_scope: null, dedicated_purpose: null, claude_auto_memory_enabled: null, requires_trusted_execution: null,
  node_bindings: [{ node_id: 'public-node', workspace_dir: '/home/public/workspace' }],
  has_portrait: false, portrait: null, version: 1, created_at: '2026-10-04T00:00:00Z', updated_at: '2026-10-04T00:00:00Z',
  ...overrides,
});
let profiles: AgentProfile[] = [
  profile('public-helper', '공개 예시 도우미', { default_preset: null }),
  profile('public-reviewer-with-a-very-long-agent-identifier-for-wrapping', '이름이 아주 긴 공개 예시 검토 담당 에이전트 프로필', {
    node_bindings: [{ node_id: 'public-node-2', workspace_dir: '/home/public/workspace' }],
  }),
  profile('public-writer', '공개 예시 작성자', {
    aliases: [{ id: 'writer', default_preset: 'claude-sigma' }, 'scribe'], backend: 'claude', context_scope: 'focused', has_portrait: true,
    claude_permission_mode: 'plan', disallowed_tools: null,
    context_bundles: ['public-bundle-a', 'public-bundle-b', 'public-bundle-with-a-very-long-identifier-for-wrapping'],
    atom_contexts: [
      { node_id: '00000000-0000-4000-8000-000000000005', mode: 'full', depth: 2, titles_only: true, applies_when: { card_role: ['assignee'], agent: ['public-writer'] } },
      { node_id: '00000000-0000-4000-8000-000000000001', mode: 'index' },
    ],
    allowed_tools: ['Read', 'Edit', 'Bash(git status)', 'Bash(git diff)', 'mcp__public-search__query', 'mcp__public-search__fetch', ...Array.from({ length: 24 }, (_, index) => `mcp__public-docs__tool_${index + 1}`)],
    node_bindings: ['public-node', 'public-node-1', 'public-node-2'].map(node_id => ({ node_id, workspace_dir: '/home/public/workspace' })),
  }),
];

const placements = (nodeIds: string[], overrides: Record<string, object>): AgentProfile['node_bindings'] =>
  nodeIds.map(node_id => ({ node_id, workspace_dir: '/home/public/workspace', ...(overrides[node_id] ? { overrides: overrides[node_id] } : {}) }));
const scoped = (item: AgentProfile): AgentProfile => {
  if (!reviewingScopes() || item.agent_id !== 'public-writer' || item.version !== 1) return item;
  const nodeIds = state() === 'agents-ovr' ? ['public-node', 'public-node-1', 'public-node-2'] : ['public-node', 'public-node-2'];
  return { ...item, max_turns: 200, node_bindings: placements(nodeIds, {
    'public-node': { max_turns: 80, default_preset: 'claude-sigma', claude_permission_mode: 'acceptEdits', allowed_tools: ['Read'], claude_auto_memory_enabled: false },
    'public-node-1': { max_turns: 40, backend: 'codex', default_preset: 'public-node-only-model' },
    'public-node-2': { default_preset: 'claude-sigma' },
  }) };
};

export function held<T>(gate: string, value: () => T): Promise<T> {
  if (state() !== gate) return Promise.resolve(value());
  const hold = window as Window & { __reviewReleaseAgents?: () => void; __reviewAgentsGate?: Promise<void> };
  hold.__reviewAgentsGate ??= new Promise<void>(resolve => { hold.__reviewReleaseAgents = resolve; });
  return hold.__reviewAgentsGate.then(value);
}

export const agentSettingsReviewApi = {
  listAgentProfiles: async () => {
    if (state() === 'agents-error') throw failure(503, { detail: '공개 예시: 프로필 저장소에 연결할 수 없습니다.' });
    if (state() === 'agents-empty') return { profiles: [] };
    return held('agents-slow-list', () => ({ profiles: profiles.map(scoped) }));
  },
  getAgentProfile: async (agentId: string) => {
    return held('agents-slow', () => scoped(profiles.find(item => item.agent_id === agentId) ?? profile(agentId, agentId)));
  },
  putAgentProfile: async (agentId: string, input: Parameters<ApiClient['putAgentProfile']>[1]) => {
    if (state() === 'agents-saving') return never();
    if (state() === 'agents-conflict') throw failure(409, { code: 'agent_profile_version_conflict' });
    if (state() === 'agents-422') throw failure(422, { detail: '공개 예시: 최대 턴은 1 이상의 정수여야 합니다.' });
    const { expected_version: _expected, ...body } = input;
    const previous = profiles.find(item => item.agent_id === agentId) ?? profile(agentId, input.name);
    const saved: AgentProfile = { ...previous, ...body, version: (input.expected_version ?? 0) + 1 };
    profiles = [...profiles.filter(item => item.agent_id !== agentId), saved].sort((a, b) => a.agent_id.localeCompare(b.agent_id));
    return saved;
  },
  deleteAgentProfile: async (agentId: string) => { profiles = profiles.filter(item => item.agent_id !== agentId); },
  putAgentPortrait: async () => {
    if (state() === 'agents-portrait-fail') throw failure(422, { detail: '공개 예시: 초상 그림을 저장할 수 없습니다.' });
  },
  deleteAgentPortrait: async () => {},
  listNodeAgents: async (nodeId: string) => {
    if (!reviewingAgents()) return dialogueApi.listNodeAgents(nodeId);
    return { agents: nodeId === 'public-node' ? [{ id: 'public-file-agent', name: '노드 파일 예시', source: 'yaml' as const }] : [] };
  },
};
