import { useCallback, useEffect, useRef, useState } from 'react';
import type { NodeGitSetupSnapshot } from '../../../../../packages/wire-schema/src/node_git';
import { createApiClient } from '../../../api/client';
import { nodeGitFailureOf, type NodeGitFailure } from '../../../api/nodeGitEndpoints';
import { useAuthStore } from '../../../store/authStore';

export interface NodeGitSectionProps {
  serverUrl: string;
  nodeId: string;
  snapshot: NodeGitSetupSnapshot;
  onSnapshot(next: NodeGitSetupSnapshot): void;
}

type Loaded = { nodeId: string; snapshot: NodeGitSetupSnapshot | null; failure: NodeGitFailure | null };

/** 고른 노드의 Git 설정 읽기. nodeId가 없으면 요청하지 않는다. */
export function useNodeGit(serverUrl: string, nodeId: string | null, active: boolean) {
  const jwt = useAuthStore(state => state.jwt);
  const revision = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  const load = useCallback(async () => {
    if (nodeId === null) return;
    const request = ++revision.current;
    const keep = (current: Loaded | null) => current?.nodeId === nodeId ? current.snapshot : null;
    setLoaded(current => ({ nodeId, snapshot: keep(current), failure: null }));
    try {
      const snapshot = await createApiClient(serverUrl).getNodeGit(nodeId);
      if (request === revision.current) setLoaded({ nodeId, snapshot, failure: null });
    } catch (error) {
      if (request === revision.current) setLoaded(current => ({ nodeId, snapshot: keep(current), failure: nodeGitFailureOf(error) }));
    }
  }, [serverUrl, nodeId, jwt]);

  useEffect(() => { if (active) void load(); }, [active, load]);
  useEffect(() => () => { ++revision.current; }, [nodeId]);

  const current = loaded?.nodeId === nodeId ? loaded : null;
  return {
    snapshot: current?.snapshot ?? null,
    failure: current?.failure ?? null,
    load,
    apply: (snapshot: NodeGitSetupSnapshot) => {
      if (nodeId === null) return;
      ++revision.current;
      setLoaded({ nodeId, snapshot, failure: null });
    },
  };
}
