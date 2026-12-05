export interface AgentCharacter {
  agent_id: string;
  base_url: string;
  motion: boolean;
}

export interface AgentCharacterListResponse {
  characters: AgentCharacter[];
}

export function buildAgentCharacterDictionary(response: AgentCharacterListResponse): ReadonlyMap<string, AgentCharacter> {
  return new Map((response.characters ?? []).filter(item => typeof item.agent_id === 'string' && item.agent_id !== '').map(item => [item.agent_id, item]));
}
