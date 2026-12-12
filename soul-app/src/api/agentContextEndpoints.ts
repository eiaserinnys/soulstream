import type { AgentAtomContext, PreviewResponse } from '../../../packages/wire-schema/src/agent_profile_context';
import type { ApiRequestContext } from './clientCore';

export interface ContextBundle {
  bundle_id: string;
  description: string;
  atom_contexts: AgentAtomContext[];
  version: number;
}

/** 새 번들은 expected_version 이 null 이어야 한다. */
export type ContextBundleWrite = Pick<ContextBundle, 'description' | 'atom_contexts'> & { expected_version: number | null };

export function createAgentContextEndpoints({ base, authFetch, readJson, requireOk }: ApiRequestContext) {
  const bundleUrl = (bundleId: string) => `${base}/api/context-bundles/${encodeURIComponent(bundleId)}`;
  return {
    listContextBundles: (): Promise<{ bundles: ContextBundle[] }> =>
      authFetch(`${base}/api/context-bundles`).then((r) => readJson(r, 'listContextBundles')),
    putContextBundle: (bundleId: string, input: ContextBundleWrite): Promise<ContextBundle> =>
      authFetch(bundleUrl(bundleId), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      }).then((r) => readJson(r, 'putContextBundle')),
    deleteContextBundle: (bundleId: string, expectedVersion: number): Promise<void> =>
      authFetch(bundleUrl(bundleId), {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expected_version: expectedVersion }),
      }).then((r) => requireOk(r, 'deleteContextBundle')),
    previewAgentContext: (nodeId: string, body: object): Promise<PreviewResponse> =>
      authFetch(`${base}/api/nodes/${encodeURIComponent(nodeId)}/agents/context-preview`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then((r) => readJson(r, 'previewAgentContext')),
  };
}
