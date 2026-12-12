import type { McpRevision } from '../api/agentMcpEndpoints';
import type { McpConfig, McpServer } from '../../../packages/wire-schema/src/agent_profile_mcp';

// 서버 편집 견본. 운영 노드 이름, 실제 서버 주소, 로컬 경로를 쓰지 않고 같은 꼴의 공개 예시 값만 쓴다.
export const LONG_SERVER_ID = 'public-server-with-a-very-long-identifier-for-wrapping-on-narrow-screens';
export const LONG_SERVER_URL = 'https://example.invalid/public/sample/endpoint/with/a/very/long/path/for/wrapping/mcp';

export const reviewServer = (
  id: string, name: string | null, type: McpServer['type'], config: Record<string, unknown>,
  node_scope: string[], icon: McpServer['icon'] = null, node_overrides: McpServer['node_overrides'] = {},
): McpServer => ({ id, name, type, config, node_scope, node_overrides, icon, version: 1 });

export const reviewMcpServers = (): McpServer[] => [
  reviewServer('public-search', '공개 예시 검색 서버', 'streamable_http', {
    url: `${LONG_SERVER_URL}?key={{secret:public-search-token}}`,
    headers: { Authorization: 'Bearer {{secret:public-search-token}}', 'X-Public-Key': '{{secret:public-missing-token}}' },
    timeout: 20, cache_tools_list: true, future_key: { nested: true },
  }, ['public-node', 'public-node-1'], { kind: 'symbol', name: 'search', color: 'node-tool' },
  { 'public-node-1': { type: 'sse', config: { url: 'https://example.invalid/public/node/override' } } }),
  reviewServer('public-docs', '공개 예시 문서 서버', 'stdio', {
    command: 'public-docs-server', args: ['--root', '/srv/public/documents'],
    env: { PUBLIC_TOKEN: '{{env:PUBLIC_DOCS_TOKEN}}' },
  }, ['public-node']),
  reviewServer(LONG_SERVER_ID, null, 'sse', { url: LONG_SERVER_URL }, []),
  reviewServer('public-brand', '공개 예시 브랜드 서버', 'sse', { url: LONG_SERVER_URL }, ['public-node'], { kind: 'brand', slug: 'public-brand', hex: '#df7020' }),
  reviewServer('public-upload', '공개 예시 그림 서버', 'sse', { url: LONG_SERVER_URL }, ['public-node'], { kind: 'upload', ref: 'public-icon', content_hash: 'public-hash', url: '/public-icon.png' }),
];

/** 서버 목록이 하나뿐인 견본(지운 뒤 「새 서버」 단추로 초점이 가는지)과 서버를 더한 견본. */
export const reviewMcpServerVariant = (name: string, base: McpConfig): McpConfig => {
  if (name === 'mcp-server-only') return { ...base, servers: base.servers.filter(item => item.id === LONG_SERVER_ID), profiles: [], secrets: [], bindings: [] };
  if (name === 'mcp-server-three') return {
    ...base,
    servers: [...base.servers, reviewServer('public-extra', '공개 예시 추가 서버', 'stdio', { command: 'public-extra-server' }, ['public-node'])],
    profiles: base.profiles.map(item => item.id === 'public-mcp-a' ? { ...item, mcp_servers: [...item.mcp_servers, LONG_SERVER_ID] } : item),
  };
  return base;
};

export const reviewServerRevisions = (serverId: string): McpRevision[] => [21, 18].map((id, index) =>
  ({ id, target: 'server', target_id: serverId, created_at: `2026-10-0${4 - index}T02:00:00Z` }));
