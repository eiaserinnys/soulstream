import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { groupPresetsByBackend } from '../../../../../packages/wire-schema/src/agent_profile';
import type { ModelPresetAvailability } from '../../../../../packages/soul-ui/src/lib/model-preset-availability';
import { createApiClient } from '../../../api/client';

type NodeCatalog = ModelPresetAvailability[] | 'failed';

export function useAgentModelPresets(serverUrl: string, connected: string[] | null, visible: boolean) {
  const [catalogs, setCatalogs] = useState<Record<string, NodeCatalog>>({});
  const revision = useRef(0);
  const key = connected?.join('\n');

  const fetch = useCallback((nodeIds: string[]) => {
    const request = revision.current;
    const api = createApiClient(serverUrl);
    for (const nodeId of nodeIds) {
      void api.listModelPresets(nodeId)
        .then(result => result.model_presets ?? [], () => 'failed' as const)
        .then(catalog => { if (request === revision.current) setCatalogs(previous => ({ ...previous, [nodeId]: catalog })); });
    }
  }, [serverUrl]);

  useEffect(() => { if (visible && connected) fetch(connected); }, [visible, key, fetch]);
  useEffect(() => () => { ++revision.current; }, []);

  return useMemo(() => {
    const ids = connected ?? [];
    const loaded = ids.flatMap(nodeId => {
      const catalog = catalogs[nodeId];
      return catalog && catalog !== 'failed' ? [[nodeId, catalog] as const] : [];
    });
    const failedNodeIds = ids.filter(nodeId => catalogs[nodeId] === 'failed');
    return {
      loading: !connected || ids.some(nodeId => !catalogs[nodeId]),
      groups: groupPresetsByBackend(loaded),
      nodeIds: loaded.map(([nodeId]) => nodeId),
      failedNodeIds,
      retry() {
        setCatalogs(previous => Object.fromEntries(Object.entries(previous).filter(([, catalog]) => catalog !== 'failed')));
        fetch(failedNodeIds);
      },
    };
  }, [key, catalogs, fetch]);
}

export type AgentModelPresets = ReturnType<typeof useAgentModelPresets>;
