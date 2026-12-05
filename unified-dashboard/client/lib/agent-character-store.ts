import { create } from 'zustand';
import { buildAgentCharacterDictionary, type AgentCharacter, type AgentCharacterListResponse } from './agent-character';

const REFRESH_INTERVAL_MS = 60_000;

interface AgentCharacterState {
  dictionary: ReadonlyMap<string, AgentCharacter>;
  etag: string | null;
  lastFetchedAt: number;
  refresh(): Promise<void>;
}

export const useAgentCharacterStore = create<AgentCharacterState>((set, get) => ({
  dictionary: new Map(), etag: null, lastFetchedAt: 0,
  async refresh() {
    set({ lastFetchedAt: Date.now() });
    try {
      const etag = get().etag;
      const response = await fetch('/api/agent-characters', {
        credentials: 'same-origin',
        ...(etag === null ? {} : { headers: { 'If-None-Match': etag } }),
      });
      if (response.status === 304 || !response.ok) return;
      const dictionary = buildAgentCharacterDictionary(await response.json() as AgentCharacterListResponse);
      set({ dictionary, etag: response.headers.get('ETag') });
    } catch (error) {
      console.error('Failed to refresh agent characters', error);
    }
  },
}));

export function startAgentCharacterSync(): () => void {
  void useAgentCharacterStore.getState().refresh();
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    const { lastFetchedAt, refresh } = useAgentCharacterStore.getState();
    if (Date.now() - lastFetchedAt >= REFRESH_INTERVAL_MS) void refresh();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => document.removeEventListener('visibilitychange', onVisible);
}
