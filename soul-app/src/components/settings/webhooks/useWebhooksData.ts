import { useCallback, useEffect, useRef, useState } from 'react';

import { createApiClient, type ApiClient } from '../../../api/client';
import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import type { InboundWebhookDto, OutboundSubscriptionDto } from '../../../api/webhooksEndpoints';
import { useAuthStore } from '../../../store/authStore';

interface Read<T> { items: T | null; failed: boolean }
const EMPTY = { items: null, failed: false };

/** 한 목록의 읽기. 읽기마다 순번을 붙여 늦게 온 응답은 버리고, 실패는 이 목록에만 남긴다. */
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

/** 들어오는 구역, 나가는 구역, 영구 세션 목록을 따로 읽는다. 하나가 실패해도 나머지는 그대로다. 항목에 들어올 때 셋을 함께 읽는다. */
export function useWebhooksData(serverUrl: string, active: boolean) {
  const inbound = useListRead<InboundWebhookDto[]>(serverUrl, api => api.listInboundWebhooks());
  const outbound = useListRead<OutboundSubscriptionDto[]>(serverUrl, api => api.listOutboundWebhooks());
  const sessions = useListRead<PersistentSessionResource[]>(serverUrl, api => api.listPersistentSessions().then(result => result.sessions));
  const loadInbound = inbound.load;
  const loadOutbound = outbound.load;
  const loadSessions = sessions.load;
  useEffect(() => { if (active) void Promise.all([loadInbound(), loadOutbound(), loadSessions()]); }, [active, loadInbound, loadOutbound, loadSessions]);

  const setOutbound = outbound.set;
  /** 서버가 돌려준 구독으로 목록의 그 행을 맞춘다. 목록에만 있는 24시간 실패 수는 그대로 둔다. */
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
