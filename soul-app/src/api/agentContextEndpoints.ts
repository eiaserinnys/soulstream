import type { AgentAtomContext, PreviewResponse } from '../../../packages/wire-schema/src/agent_profile_context';
import type { ApiRequestContext } from './clientCore';

export interface ContextBundle {
  bundle_id: string;
  description: string;
  atom_contexts: AgentAtomContext[];
  version: number;
}

export function createAgentContextEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  return {
    listContextBundles: (): Promise<{ bundles: ContextBundle[] }> =>
      authFetch(`${base}/api/context-bundles`).then((r) => readJson(r, 'listContextBundles')),
    previewAgentContext: (nodeId: string, body: object): Promise<PreviewResponse> =>
      authFetch(`${base}/api/nodes/${encodeURIComponent(nodeId)}/agents/context-preview`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then((r) => readJson(r, 'previewAgentContext')),
  };
}
