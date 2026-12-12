import { useCallback, useEffect, useRef, useState } from 'react';

import { createApiClient, type ApiClient } from '../../../api/client';
import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import type { InboundWebhookDto, OutboundSubscriptionDto } from '../../../api/webhooksEndpoints';
import { useAuthStore } from '../../../store/authStore';

interface Read<T> { items: T | null; failed: boolean }
const EMPTY = { items: null, failed: false };

function useListRead<T>(serverUrl: string, read: (api: ApiClient) => Promise<T>) {
  const jwt = useAuthStore(state => state.jwt);
  const [state, setState] = useState<Read<T>>(EMPTY);
  const revision = useRef(0);
  const latest = useRef(read);
  latest.current = read;
  const load = useCallback(async () => {
    const request = ++revision.current;
    try {
      const items = await latest.current(createApiClient(serverUrl));
      if (request === revision.current) setState({ items, failed: false });
    } catch {
      if (request === revision.current) setState({ items: null, failed: true });
    }
  }, [serverUrl, jwt]);
  useEffect(() => { setState(EMPTY); return () => { ++revision.current; }; }, [load]);
  return { ...state, load, set: setState };
}

export function useWebhooksData(serverUrl: string, active: boolean) {
  const inbound = useListRead<InboundWebhookDto[]>(serverUrl, api => api.listInboundWebhooks());
  const outbound = useListRead<OutboundSubscriptionDto[]>(serverUrl, api => api.listOutboundWebhooks());
  const sessions = useListRead<PersistentSessionResource[]>(serverUrl, api => api.listPersistentSessions().then(result => result.sessions));
  const loadInbound = inbound.load;
  const loadOutbound = outbound.load;
  const loadSessions = sessions.load;
  useEffect(() => { if (active) void Promise.all([loadInbound(), loadOutbound(), loadSessions()]); }, [active, loadInbound, loadOutbound, loadSessions]);

  const setOutbound = outbound.set;
  const patchOutbound = useCallback((subscription: OutboundSubscriptionDto) => setOutbound(current => ({
    ...current, items: current.items?.map(item => item.id === subscription.id ? { ...item, ...subscription } : item) ?? null,
  })), [setOutbound]);

  return {
    inbound: { items: inbound.items, failed: inbound.failed, reload: loadInbound },
    outbound: { items: outbound.items, failed: outbound.failed, reload: loadOutbound, patch: patchOutbound },
    sessions: sessions.failed ? null : sessions.items ?? [],
  };
}
export type WebhooksData = ReturnType<typeof useWebhooksData>;
