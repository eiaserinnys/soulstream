import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { upsertProfile, type AgentProfile } from '../../../../../packages/wire-schema/src/agent_profile';
import { createApiClient, type ApiClient } from '../../../api/client';
import { translate } from '../../../i18n/appI18n';
import { useAuthStore } from '../../../store/authStore';
import { readAdminFailure } from '../adminSettingsFailure';

type NodeAgent = Awaited<ReturnType<ApiClient['listNodeAgents']>>['agents'][number];
export interface NodeOnlyAgent { id: string; name: string; hasPortrait: boolean; nodeIds: string[] }

export function agentFailureText(cause: unknown, fallback: string) {
  const failure = readAdminFailure(cause);
  return failure.serverMessage ? failure.message : fallback;
}

export function useAgentDirectory(serverUrl: string, visible: boolean) {
  const jwt = useAuthStore(state => state.jwt);
  const revision = useRef(0);
  const [profiles, setProfiles] = useState<AgentProfile[] | null>(null);
  const [nodeIds, setNodeIds] = useState<string[] | null>(null);
  const [lists, setLists] = useState<Record<string, NodeAgent[]>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const request = ++revision.current;
    const current = () => request === revision.current;
    const api = createApiClient(serverUrl);
    setError(null);
    await Promise.all([
      api.listAgentProfiles().then(
        result => { if (current()) setProfiles(result.profiles ?? []); },
        (cause: unknown) => { if (current()) setError(agentFailureText(cause, translate('agents:profile.loadError'))); },
      ),
      api.listNodes().then(async result => {
        const connected = result.nodes.filter(node => node.status === 'connected').map(node => node.nodeId).sort();
        if (!current()) return;
        setNodeIds(connected);
        await Promise.all(connected.map(async nodeId => {
          const agents = await api.listNodeAgents(nodeId).then(body => body.agents ?? [], () => []);
          if (current()) setLists(previous => ({ ...previous, [nodeId]: agents }));
        }));
      }, () => { if (current()) setNodeIds(previous => previous ?? []); }),
    ]);
  }, [serverUrl, jwt]);

  useEffect(() => { if (visible && serverUrl) void load(); }, [visible, serverUrl, load]);
  useEffect(() => () => { ++revision.current; }, []);

  const nodeAgents = useMemo(() => {
    const merged = new Map<string, NodeOnlyAgent>();
    for (const nodeId of nodeIds ?? []) {
      for (const agent of lists[nodeId] ?? []) {
        if (agent.source !== 'yaml') continue;
        const known = merged.get(agent.id);
        if (known) known.nodeIds.push(nodeId);
        else merged.set(agent.id, { id: agent.id, name: agent.name || agent.id, hasPortrait: !!agent.portraitUrl, nodeIds: [nodeId] });
      }
    }
    return Array.from(merged.values());
  }, [nodeIds, lists]);

  const upsert = useCallback((profile: AgentProfile) => setProfiles(previous => upsertProfile(previous ?? [], profile)), []);
  const remove = useCallback((agentId: string) => setProfiles(previous => previous?.filter(profile => profile.agent_id !== agentId) ?? null), []);

  return { profiles, nodeIds, nodeAgents, error, reload: load, upsert, remove };
}

export type AgentDirectory = ReturnType<typeof useAgentDirectory>;
