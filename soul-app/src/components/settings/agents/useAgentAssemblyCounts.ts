import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buildRows, countRows, effectiveContexts, previewRequestBody } from '../../../../../packages/wire-schema/src/agent_profile_context';
import { placedNodeIds } from '../../../../../packages/wire-schema/src/agent_profile_overrides';
import { createApiClient } from '../../../api/client';
import type { AgentEditor } from './useAgentEditor';
import { useContextBundles } from './useContextBundles';

export type AssemblyCount = { status: 'loading' } | { status: 'ready'; included: number } | { status: 'error' };

/** 노드 탭의 지침 조립 수. 탭에 처음 들어온 뒤 배치되고 연결된 노드마다 한 번만 읽는다. */
export function useAgentAssemblyCounts({ serverUrl, editor, active, connectedNodeIds }: {
  serverUrl: string;
  editor: AgentEditor;
  active: boolean;
  connectedNodeIds: string[];
}) {
  const { t: translate } = useTranslation();
  const { draft } = editor;
  const [opened, setOpened] = useState(false);
  const [counts, setCounts] = useState<Record<string, AssemblyCount>>({});
  const requested = useRef(new Set<string>());
  const needsBundles = !!draft?.context_bundles.length;
  const list = useContextBundles(serverUrl, opened && needsBundles);
  const targets = draft ? placedNodeIds(draft.node_bindings).filter(nodeId => connectedNodeIds.includes(nodeId)) : [];
  const ready = !needsBundles || !!list.bundles;

  useEffect(() => { if (active) setOpened(true); }, [active]);
  useEffect(() => {
    if (!active || !opened || !draft || !ready) return;
    const specs = effectiveContexts(draft.context_bundles, list.bundles ?? [], draft.atom_contexts, translate('agents:profile.label'));
    for (const nodeId of targets) {
      if (requested.current.has(nodeId)) continue;
      requested.current.add(nodeId);
      const put = (count: AssemblyCount) => setCounts(current => ({ ...current, [nodeId]: count }));
      const backend = draft.node_bindings.find(binding => binding.node_id === nodeId)?.overrides?.backend ?? draft.backend ?? 'claude';
      put({ status: 'loading' });
      createApiClient(serverUrl)
        .previewAgentContext(nodeId, previewRequestBody({ kind: 'central', agentId: draft.agent_id, specs }, { source: 'browser', backend, cardRole: '' }))
        .then(data => {
          if (!data.manifest || !Array.isArray(data.sections)) throw new Error('context preview');
          put({ status: 'ready', included: countRows(buildRows(specs, data, '')).included });
        })
        .catch(() => put({ status: 'error' }));
    }
  }, [active, opened, ready, targets.join('\n')]);

  return (nodeId: string): AssemblyCount => counts[nodeId] ?? (list.failed ? { status: 'error' } : { status: 'loading' });
}

export type AssemblyCountOf = ReturnType<typeof useAgentAssemblyCounts>;
