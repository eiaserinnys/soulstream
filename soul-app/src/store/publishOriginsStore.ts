import { useEffect } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { validPublishOrigins } from '../../../packages/soul-ui/src/lib/custom-view-binding';
import { useAuthStore } from './authStore';
import { useSettingsStore } from './settingsStore';

type State = {
  origins: string[];
  systemTimezone: string;
  scope: string | null;
  lastAttemptAt: number;
  refresh(serverUrl: string, jwt: string, reason?: 'start' | 'foreground'): Promise<void>;
  clear(): void;
};
const FOREGROUND_REFRESH_MS = 60_000;
const EMPTY_ORIGINS: string[] = [];
let revision = 0;
let inFlight: Promise<void> | null = null;
export const usePublishOriginsStore = create<State>((set, get) => ({
  origins: [], systemTimezone: 'UTC', scope: null, lastAttemptAt: 0,
  refresh(serverUrl, jwt, reason = 'start') {
    const scope = JSON.stringify([serverUrl, jwt]);
    if (get().scope !== scope) {
      revision++;
      inFlight = null;
      set({ scope, origins: [], systemTimezone: 'UTC', lastAttemptAt: 0 });
    }
    if (inFlight) return inFlight;
    if (reason === 'foreground' && Date.now() - get().lastAttemptAt < FOREGROUND_REFRESH_MS) return Promise.resolve();
    const turn = ++revision;
    set({ lastAttemptAt: Date.now() });
    const current = (async () => {
      try {
        const response = await fetch(`${serverUrl.replace(/\/$/, '')}/api/status`, { headers: { Authorization: `Bearer ${jwt}` } });
        if (!response.ok) return;
        const body = await response.json() as { publish_origins?: unknown; system_timezone?: unknown };
        if (turn === revision) set({ origins: validPublishOrigins(body.publish_origins), systemTimezone: typeof body.system_timezone === 'string' ? body.system_timezone : 'UTC' });
      } catch {}
    })();
    inFlight = current;
    void current.finally(() => { if (inFlight === current) inFlight = null; });
    return current;
  },
  clear() { revision++; inFlight = null; set({ origins: [], systemTimezone: 'UTC', scope: null, lastAttemptAt: 0 }); },
}));
export function usePublishOriginsSync(): void {
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  useEffect(() => {
    if (!serverUrl || !jwt) { usePublishOriginsStore.getState().clear(); return; }
    void usePublishOriginsStore.getState().refresh(serverUrl, jwt);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void usePublishOriginsStore.getState().refresh(serverUrl, jwt, 'foreground');
    });
    return () => { subscription.remove(); usePublishOriginsStore.getState().clear(); };
  }, [serverUrl, jwt]);
}
export function usePublishOrigins(): string[] {
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  const origins = usePublishOriginsStore(state => state.origins);
  const scope = usePublishOriginsStore(state => state.scope);
  return scope === JSON.stringify([serverUrl, jwt]) ? origins : EMPTY_ORIGINS;
}
