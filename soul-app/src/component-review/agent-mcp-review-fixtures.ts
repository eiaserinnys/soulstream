import type { AgentMcpPreview } from '../api/agentMcpEndpoints';
import type { ApiClient } from '../api/client';
import type { McpBinding, McpConfig, McpProfile } from '../../../packages/wire-schema/src/agent_profile_mcp';
import { failure, held, state } from './agent-settings-review-fixtures';

// 공개 예시 값만 쓴다.
const profile = (id: string, name: string): McpProfile => ({ id, name, description: null, mcp_servers: [], hosted_tools: [], node_scope: [], version: 1 });
const managed = (node_id: string, connected: boolean) => ({ node_id, connected, central_sync_supported: true, applied_revision: 7, ack: null });
const binding = (agent_id: string, node_id: string, mcp_profile_id: string, version: number): McpBinding => ({ agent_id, node_id, mcp_profile_id, version });

let config: McpConfig = {
  current_revision: 7, servers: [], secrets: [],
  profiles: [
    profile('public-mcp-a', '공개 예시 프로필 A'),
    profile('public-mcp-b', '공개 예시 프로필 B'),
    profile('public-mcp-c', '이름이 아주 길어서 한 줄에 다 들어가지 않는 공개 예시 MCP 프로필 이름'),
  ],
  bindings: [binding('public-writer', 'public-node', 'public-mcp-a', 2), binding('public-helper', 'public-node-1', 'public-mcp-a', 1)],
  managed_nodes: [managed('public-node', true), managed('public-node-1', true), managed('public-node-3', false)],
};

const server = (server_id: string, name: string, type: string, included: boolean, excluded_reason?: string) => ({
  server_id, name, type, included, ...(excluded_reason ? { excluded_reason } : {}),
});
const variant = (servers: ReturnType<typeof server>[]) => ({ runnable: true, servers });
const preview = (): AgentMcpPreview => ({
  applied_mode: 'central', applied_revision: 7, current_revision: 7, effective_backend: 'claude', default_preset: 'public-model',
  isolation_enabled: state() === 'agents-mcp-isolation',
  normal: variant([
    server('public-search', '공개 예시 검색 서버', 'streamable_http', true),
    server('public-docs', '공개 예시 문서 서버', 'stdio', false, '이 노드 범위에 없는 서버입니다.'),
    server('soulstream', 'soulstream', 'streamable_http', true),
  ]),
  restricted: variant([server('soulstream', 'soulstream', 'streamable_http', true), server('public-search', '공개 예시 검색 서버', 'streamable_http', false, '격리 세션에서는 쓰지 않습니다.')]),
});

export const agentMcpReviewApi = {
  getMcpConfig: async () => {
    if (state() === 'agents-mcp-403' || state() === 'agents-ovr-403') throw failure(403, { message: '공개 예시: 관리자만 볼 수 있습니다.' });
    if (state() === 'agents-mcp-error') throw failure(500, { message: '' });
    return held('agents-mcp-slow', () => config);
  },
  previewAgentMcp: async (_agentId: string, nodeId: string) => {
    if (state() === 'agents-mcp-preview-503') throw failure(503, { message: '' });
    if (state() === 'agents-mcp-preview-slow') return new Promise<never>(() => {});
    return { ...preview(), default_preset: nodeId === 'public-node' ? 'public-model' : null };
  },
  putAgentMcpBinding: async (agentId: string, input: Parameters<ApiClient['putAgentMcpBinding']>[1]) => {
    if (state() === 'agents-mcp-409') throw failure(409, { code: 'MCP_REVISION_CONFLICT', message: '공개 예시 충돌' });
    if (state() === 'agents-mcp-fail') throw failure(500, { code: 'MCP_REQUEST', message: '공개 예시: 중앙 설정 저장소에 연결할 수 없습니다.' });
    const copied = input.fork ? profile('public-mcp-a-copy', '공개 예시 프로필 A 복사본') : null;
    const target = copied?.id ?? input.mcp_profile_id ?? '';
    const written = target ? input.node_ids.map(node_id => binding(agentId, node_id, target, 1)) : [];
    config = {
      ...config, current_revision: config.current_revision + 1,
      profiles: copied ? [...config.profiles, copied] : config.profiles,
      bindings: [...config.bindings.filter(item => item.agent_id !== agentId || !input.node_ids.includes(item.node_id)), ...written],
    };
    return { current_revision: config.current_revision, bindings: written };
  },
};
