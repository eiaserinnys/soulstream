import type { McpPreviewResult, McpPreviewVariant } from '../../../packages/wire-schema/generated/typescript/index';
import type { McpBinding, McpBindingInput, McpConfig } from '../../../packages/wire-schema/src/agent_profile_mcp';
import type { ApiRequestContext } from './clientCore';

type PreviewVariant = Omit<McpPreviewVariant, 'servers'> & { servers: (McpPreviewVariant['servers'][number] & { node_override?: boolean })[] };
export type AgentMcpPreview = Omit<McpPreviewResult, 'normal' | 'restricted'> & { current_revision: number; normal: PreviewVariant; restricted: PreviewVariant };

export function createAgentMcpEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  const agent = (agentId: string) => `${base}/api/mcp/agents/${encodeURIComponent(agentId)}`;
  return {
    getMcpConfig: (): Promise<McpConfig> =>
      authFetch(`${base}/api/mcp/config`).then((r) => readJson(r, 'getMcpConfig')),
    previewAgentMcp: (agentId: string, nodeId: string, profileId?: string): Promise<AgentMcpPreview> =>
      authFetch(`${agent(agentId)}/preview?node_id=${encodeURIComponent(nodeId)}${profileId === undefined ? '' : `&mcp_profile_id=${encodeURIComponent(profileId)}`}`)
        .then((r) => readJson(r, 'previewAgentMcp')),
    putAgentMcpBinding: (agentId: string, input: McpBindingInput): Promise<{ current_revision: number; bindings: McpBinding[] }> =>
      authFetch(agent(agentId), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
        .then((r) => readJson(r, 'putAgentMcpBinding')),
  };
}
