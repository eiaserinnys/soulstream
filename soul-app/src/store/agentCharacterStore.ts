import { create } from 'zustand';

interface AgentCharacter {
  agent_id: string;
  base_url: string;
  motion: boolean;
}

interface AgentCharacterState {
  scope: string | null;
  characters: ReadonlyMap<string, AgentCharacter>;
  load(serverUrl: string, jwt: string): Promise<void>;
}

export function agentCharacterScope(serverUrl: string, jwt: string): string {
  return JSON.stringify([serverUrl.replace(/\/$/, ''), jwt]);
}

let request = 0;

export const useAgentCharacterStore = create<AgentCharacterState>((set) => ({
  scope: null,
  characters: new Map(),
  async load(serverUrl, jwt) {
    const scope = agentCharacterScope(serverUrl, jwt);
    const current = ++request;
    set({ scope, characters: new Map() });
    try {
      const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/agent-characters`, {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!response.ok) return;
      const body = await response.json() as { characters: AgentCharacter[] };
      if (current !== request) return;
      set({ characters: new Map((body.characters ?? []).map(character => [character.agent_id, character])) });
    } catch {
      return;
    }
  },
}));
