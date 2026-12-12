import type { AgentProfile, AgentProfileNodeBinding, profileBody } from '../../../packages/wire-schema/src/agent_profile';
import type { ApiRequestContext } from './clientCore';

export interface AgentPortraitWrite { data_base64: string; mime: string }

export function createAgentProfileEndpoints({ base, authFetch, readJson, requireOk }: ApiRequestContext) {
  const profile = (agentId: string) => `${base}/api/agent-profiles/${encodeURIComponent(agentId)}`;
  const portrait = (agentId: string) => `${base}/api/agent-portraits/${encodeURIComponent(agentId)}`;
  const json = (method: string, input: object): RequestInit =>
    ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  return {
    listAgentProfiles: (): Promise<{ profiles: AgentProfile[] }> =>
      authFetch(`${base}/api/agent-profiles`).then((r) => readJson(r, 'listAgentProfiles')),
    getAgentProfile: (agentId: string): Promise<AgentProfile> =>
      authFetch(profile(agentId)).then((r) => readJson(r, 'getAgentProfile')),
    putAgentProfile: (agentId: string, input: Omit<ReturnType<typeof profileBody>, 'node_bindings'> & { node_bindings: AgentProfileNodeBinding[] }): Promise<AgentProfile> =>
      authFetch(profile(agentId), json('PUT', input)).then((r) => readJson(r, 'putAgentProfile')),
    deleteAgentProfile: (agentId: string, expectedVersion: number): Promise<void> =>
      authFetch(profile(agentId), json('DELETE', { expected_version: expectedVersion }))
        .then((r) => requireOk(r, 'deleteAgentProfile')),
    putAgentPortrait: (agentId: string, input: AgentPortraitWrite): Promise<void> =>
      authFetch(portrait(agentId), json('PUT', input)).then((r) => requireOk(r, 'putAgentPortrait')),
    deleteAgentPortrait: (agentId: string): Promise<void> =>
      authFetch(portrait(agentId), { method: 'DELETE' }).then((r) => requireOk(r, 'deleteAgentPortrait')),
  };
}
