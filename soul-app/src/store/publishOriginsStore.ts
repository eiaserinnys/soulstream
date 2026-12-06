import { useEffect } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { validPublishOrigins } from '../../../packages/soul-ui/src/lib/custom-view-binding';
import { useAuthStore } from './authStore';
import { useSettingsStore } from './settingsStore';

type State = { origins: string[]; scope: string | null; refresh(serverUrl: string, jwt: string): Promise<void>; clear(): void };
let revision = 0;
export const usePublishOriginsStore = create<State>((set) => ({
  origins: [], scope: null,
  async refresh(serverUrl, jwt) {
    const scope = JSON.stringify([serverUrl, jwt]);
    const turn = ++revision;
    set({ scope, origins: [] });
    try {
      const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/status`, { headers: { Authorization: `Bearer ${jwt}` } });
      if (!response.ok) return;
      const body = await response.json() as { publish_origins?: unknown };
      if (turn === revision) set({ origins: validPublishOrigins(body.publish_origins) });
    } catch { if (turn === revision) set({ origins: [] }); }
  },
  clear() { revision++; set({ origins: [], scope: null }); },
}));
export function usePublishOriginsSync(): void {
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  useEffect(() => {
    if (!serverUrl || !jwt) { usePublishOriginsStore.getState().clear(); return; }
    const refresh = () => { void usePublishOriginsStore.getState().refresh(serverUrl, jwt); };
    refresh();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { subscription.remove(); usePublishOriginsStore.getState().clear(); };
  }, [serverUrl, jwt]);
}

export function usePublishOrigins(): string[] {
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  const origins = usePublishOriginsStore(state => state.origins);
  const scope = usePublishOriginsStore(state => state.scope);
  useEffect(() => {
    if (serverUrl && jwt) void usePublishOriginsStore.getState().refresh(serverUrl, jwt);
  }, [serverUrl, jwt]);
  return scope === JSON.stringify([serverUrl, jwt]) ? origins : EMPTY_ORIGINS;
}
const EMPTY_ORIGINS: string[] = [];
