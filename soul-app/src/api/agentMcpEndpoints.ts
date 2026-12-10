import type { Brand } from '../../../packages/wire-schema/src/agent_profile_mcp_icons';
import type { McpPreviewResult, McpPreviewVariant } from '../../../packages/wire-schema/generated/typescript/index';
import type { Definition, McpBinding, McpBindingInput, McpConfig, McpProfile, McpServer, McpServerIcon, McpTestInput, McpTestResult } from '../../../packages/wire-schema/src/agent_profile_mcp';
import type { ApiRequestContext } from './clientCore';

type PreviewVariant = Omit<McpPreviewVariant, 'servers'> & { servers: (McpPreviewVariant['servers'][number] & { node_override?: boolean })[] };
export type AgentMcpPreview = Omit<McpPreviewResult, 'normal' | 'restricted'> & { current_revision: number; normal: PreviewVariant; restricted: PreviewVariant };

export type McpProfileInput = {
  name: string;
  description: string;
  mcp_servers: string[];
  hosted_tools: unknown[];
  expected_version?: number;
  expected_revision?: number;
};
export type McpServerInput = Definition & {
  node_scope: string[];
  node_overrides: Record<string, Definition>;
  icon: McpServerIcon | null;
  expected_version?: number;
  expected_revision?: number;
};
export type McpRevision = { id: number; target: string; target_id: string; created_at: string };

export function createAgentMcpEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  const agent = (agentId: string) => `${base}/api/mcp/agents/${encodeURIComponent(agentId)}`;
  const profile = (profileId: string) => `${base}/api/mcp/profiles/${encodeURIComponent(profileId)}`;
  const server = (serverId: string) => `${base}/api/mcp/servers/${encodeURIComponent(serverId)}`;
  const json = (method: string, body: unknown): RequestInit =>
    ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    putMcpProfile: (profileId: string, input: McpProfileInput): Promise<{ current_revision: number; profile: McpProfile }> =>
      authFetch(profile(profileId), json('PUT', input)).then((r) => readJson(r, 'putMcpProfile')),
    deleteMcpProfile: (profileId: string, version: number): Promise<{ current_revision: number }> =>
      authFetch(`${profile(profileId)}?expected_version=${version}`, { method: 'DELETE' }).then((r) => readJson(r, 'deleteMcpProfile')),
    testMcpServer: (input: McpTestInput): Promise<McpTestResult> =>
      authFetch(`${base}/api/mcp/servers/test`, json('POST', input)).then((r) => readJson(r, 'testMcpServer')),
    getMcpBrandIcons: (): Promise<Brand[]> => fetch(`${base}/brand-icons/index.json`).then(response => {
      if (!response.ok) throw new Error('brand index');
      return response.json() as Promise<Brand[]>;
    }),
    uploadMcpServerIcon: (data_base64: string): Promise<{ ref: string; content_hash: string; url?: string }> =>
      authFetch(`${base}/api/mcp/server-icons`, json('POST', { data_base64 })).then((r) => readJson(r, 'uploadMcpServerIcon')),
    putMcpServer: (serverId: string, input: McpServerInput): Promise<{ current_revision: number; server: McpServer }> =>
      authFetch(server(serverId), json('PUT', input)).then((r) => readJson(r, 'putMcpServer')),
    deleteMcpServer: (serverId: string, version: number): Promise<{ current_revision: number }> =>
      authFetch(`${server(serverId)}?expected_version=${version}`, { method: 'DELETE' }).then((r) => readJson(r, 'deleteMcpServer')),
    getMcpRevisions: (target: 'server' | 'profile', targetId: string): Promise<{ revisions: McpRevision[] }> =>
      authFetch(`${base}/api/mcp/revisions?target=${target}&target_id=${encodeURIComponent(targetId)}`)
        .then((r) => readJson(r, 'getMcpRevisions')),
    rollbackMcpRevision: (revisionId: number, currentRevision: number): Promise<{ current_revision: number }> =>
      authFetch(`${base}/api/mcp/revisions/${revisionId}/rollback`, json('POST', { expected_revision: currentRevision }))
        .then((r) => readJson(r, 'rollbackMcpRevision')),
    getMcpConfig: (): Promise<McpConfig> =>
      authFetch(`${base}/api/mcp/config`).then((r) => readJson(r, 'getMcpConfig')),
    previewAgentMcp: (agentId: string, nodeId: string, profileId?: string): Promise<AgentMcpPreview> =>
      authFetch(`${agent(agentId)}/preview?node_id=${encodeURIComponent(nodeId)}${profileId === undefined ? '' : `&mcp_profile_id=${encodeURIComponent(profileId)}`}`)
        .then((r) => readJson(r, 'previewAgentMcp')),
    putAgentMcpBinding: (agentId: string, input: McpBindingInput): Promise<{ current_revision: number; bindings: McpBinding[] }> =>
      authFetch(agent(agentId), json('PUT', input))
        .then((r) => readJson(r, 'putAgentMcpBinding')),
  };
}
