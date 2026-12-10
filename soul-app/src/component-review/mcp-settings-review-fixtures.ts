import type { McpProfileInput, McpRevision, McpServerInput } from '../api/agentMcpEndpoints';
import type { McpConfig, McpProfile, McpServer } from '../../../packages/wire-schema/src/agent_profile_mcp';
import { LONG_SERVER_ID, reviewMcpServerVariant, reviewMcpServers, reviewServer, reviewServerRevisions } from './mcp-server-review-fixtures';
import { agentMcpReviewApi } from './agent-mcp-review-fixtures';
import { failure, held, state } from './agent-settings-review-fixtures';

// 공개 예시 값만 쓴다. `?state=mcp*`가 아니면 앞선 견본을 그대로 돌려준다.
const reviewingMcp = () => state()?.startsWith('mcp') === true;

const profile = (id: string, name: string | null, mcp_servers: string[], node_scope: string[] = []): McpProfile =>
  ({ id, name, description: '공개 예시 프로필 설명입니다. 여러 노드의 에이전트가 함께 쓰는 서버를 모아 둡니다.', mcp_servers, hosted_tools: [], node_scope, version: 3 });
const node = (node_id: string, connected: boolean, applied_revision: number, ack: { revision: number } | null = null) =>
  ({ node_id, connected, central_sync_supported: true, applied_revision, ack });

let config: McpConfig = {
  current_revision: 7,
  servers: reviewMcpServers(),
  profiles: [
    profile('public-mcp-a', '공개 예시 프로필 A', ['public-search', 'public-docs'], ['public-node', 'public-node-1']),
    profile('public-mcp-b', '공개 예시 프로필 B', []),
    profile('public-mcp-profile-with-a-very-long-identifier-for-wrapping', null, ['public-docs']),
  ],
  secrets: [
    { name: 'public-search-token', updated_at: '2026-10-04T01:00:00Z', servers: ['public-search'], profiles: ['public-mcp-a'] },
    { name: 'public-unused-token', updated_at: null, servers: [], profiles: [] },
  ],
  bindings: [
    { agent_id: 'public-writer', node_id: 'public-node', mcp_profile_id: 'public-mcp-a', version: 2 },
    { agent_id: 'public-writer', node_id: 'public-node-1', mcp_profile_id: 'public-mcp-a', version: 1 },
  ],
  managed_nodes: [node('public-node', true, 7), node('public-node-1', true, 5, { revision: 6 }), node('public-node-3', false, 7)],
};

// 서버 셋을 저장한 프로필(껐다 켜기)과 프로필 하나뿐인 목록(지운 뒤 빈 목록)의 견본.
const variants: Record<string, (base: McpConfig) => McpConfig> = {
  'mcp-three': base => ({
    ...base,
    servers: [...base.servers, reviewServer('public-extra', '공개 예시 추가 서버', 'stdio', { command: 'public-extra-server' }, ['public-node'])],
    profiles: base.profiles.map(item => item.id === 'public-mcp-a' ? { ...item, mcp_servers: [...item.mcp_servers, LONG_SERVER_ID] } : item),
  }),
  'mcp-single': base => ({ ...base, profiles: base.profiles.filter(item => item.id === 'public-mcp-b') }),
};
let seeded = false;
const seed = () => {
  if (!seeded) {
    config = variants[state() ?? '']?.(config) ?? config;
    config = reviewMcpServerVariant(state() ?? '', config);
  }
  seeded = true;
};

const bump = () => {
  config = { ...config, current_revision: config.current_revision + 1 };
  return config.current_revision;
};
const revisions = (profileId: string): McpRevision[] => [12, 9].map((id, index) =>
  ({ id, target: 'profile', target_id: profileId, created_at: `2026-10-0${4 - index}T01:00:00Z` }));

export const mcpSettingsReviewApi = {
  getMcpConfig: async () => {
    if (!reviewingMcp()) return agentMcpReviewApi.getMcpConfig();
    if (state() === 'mcp-error') throw failure(500, { message: '' });
    seed();
    const reads = window as Window & { __reviewMcpConfigReads?: number };
    reads.__reviewMcpConfigReads = (reads.__reviewMcpConfigReads ?? 0) + 1;
    return held('mcp-slow', () => config);
  },
  putMcpProfile: async (profileId: string, input: McpProfileInput) => {
    const sent = window as Window & { __reviewMcpPuts?: McpProfileInput[] };
    (sent.__reviewMcpPuts ??= []).push(input);
    if (state() === 'mcp-profile-partial' && profileId === 'public-mcp-b') throw failure(409, { code: 'MCP_PROFILE_VERSION_CONFLICT', message: '공개 예시 판 충돌' });
    if (state() === 'mcp-conflict') throw failure(409, { code: 'MCP_PROFILE_VERSION_CONFLICT', message: '공개 예시 판 충돌' });
    const previous = config.profiles.find(item => item.id === profileId);
    const saved: McpProfile = {
      id: profileId, name: input.name, description: input.description, mcp_servers: input.mcp_servers, hosted_tools: input.hosted_tools,
      node_scope: previous?.node_scope ?? [], version: (previous?.version ?? 0) + 1,
    };
    config = { ...config, profiles: previous ? config.profiles.map(item => item.id === profileId ? saved : item) : [...config.profiles, saved] };
    return { current_revision: bump(), profile: saved };
  },
  deleteMcpProfile: async (profileId: string) => {
    if (config.bindings.some(item => item.mcp_profile_id === profileId)) throw failure(409, { code: 'MCP_PROFILE_INUSE', message: '공개 예시 사용 중' });
    config = { ...config, profiles: config.profiles.filter(item => item.id !== profileId) };
    return { current_revision: bump() };
  },
  getMcpBrandIcons: async () => {
    if (state() === 'mcp-brand-fail') throw failure(500, { message: '' });
    const brands = [
      { slug: 'publicsearch', title: '공개 예시 검색 서비스', hex: '336699' },
      { slug: 'public-brand', title: '아주 긴 공개 예시 브랜드 이름을 좁은 화면에서 살펴봅니다', hex: 'df7020' },
    ];
    if (state() === 'mcp-brand-slow') return new Promise<typeof brands>(resolve => setTimeout(() => resolve(brands), 2000));
    return brands;
  },
  uploadMcpServerIcon: async () => {
    if (state() === 'mcp-icon-upload-fail') throw failure(400, { message: '' });
    if (state() === 'mcp-icon-upload-slow') return new Promise<never>(() => {});
    return { ref: 'public-icon', content_hash: 'public-hash', url: '/public-icon.png' };
  },
  testMcpServer: async () => {
    if (state() === 'mcp-test-portable') throw failure(403, { code: 'MCP_PORTABLE_NODE', message: '공개 예시 노드' });
    if (state() === 'mcp-test-unavailable') throw failure(503, { message: 'unavailable' });
    if (state() === 'mcp-test-fail') return { ok: false as const, latency_ms: 20, error_stage: 'connect' as const, error_message: '공개 예시 연결 실패: 긴 오류 설명이 좁은 화면에서도 자연스럽게 줄을 바꾸며 원인을 알려 줍니다.' };
    if (state() === 'mcp-test-slow') return new Promise<never>(() => {});
    if (state() === 'mcp-test-few') return { ok: true as const, latency_ms: 42, tool_count: 2, tools: ['public-one', 'public-two'] };
    return { ok: true as const, latency_ms: 42, server_info: { name: '공개 예시 서버', version: '1' }, tool_count: 12,
      tools: Array.from({ length: 12 }, (_, index) => index === 11 ? 'public-tool-with-a-very-long-identifier-for-wrapping-on-narrow-screens' : `public-tool-${index + 1}`) };
  },
  putMcpServer: async (serverId: string, input: McpServerInput) => {
    const sent = window as Window & { __reviewMcpServerPuts?: McpServerInput[] };
    (sent.__reviewMcpServerPuts ??= []).push(input);
    if (state() === 'mcp-server-conflict') throw failure(409, { code: 'MCP_SERVER_VERSION_CONFLICT', message: '공개 예시 서버 판 충돌' });
    if (state() === 'mcp-server-duplicate') throw failure(409, { code: 'MCP_DUPLICATE_SERVER_NAME', message: '공개 예시 이름 중복' });
    if (state() === 'mcp-server-save-error') throw failure(500, { message: '' });
    const previous = config.servers.find(item => item.id === serverId);
    const saved: McpServer = {
      id: serverId, name: input.name ?? null, type: input.type, config: input.config,
      node_scope: input.node_scope, node_overrides: input.node_overrides, icon: input.icon,
      version: (previous?.version ?? 0) + 1,
    };
    config = { ...config, servers: previous ? config.servers.map(item => item.id === serverId ? saved : item) : [...config.servers, saved] };
    return { current_revision: bump(), server: saved };
  },
  deleteMcpServer: async (serverId: string) => {
    if (config.profiles.some(item => item.mcp_servers.includes(serverId))) throw failure(409, { code: 'MCP_SERVER_INUSE', message: '공개 예시 사용 중' });
    config = { ...config, servers: config.servers.filter(item => item.id !== serverId) };
    return { current_revision: bump() };
  },
  getMcpRevisions: async (target: 'server' | 'profile', targetId: string) => ({ revisions: target === 'server' ? reviewServerRevisions(targetId) : revisions(targetId) }),
  rollbackMcpRevision: async () => {
    if (state() === 'mcp-rollback-fail' || state() === 'mcp-server-rollback-fail') throw failure(409, { code: 'MCP_ROLLBACK_BROKEN_REFERENCE', message: '공개 예시 참조 없음' });
    return { current_revision: bump() };
  },
};
