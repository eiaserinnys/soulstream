import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { LIVE_TIMING, liveCardListParams, liveFailure, type LiveCardEvent, type LiveListBinding, type LiveNode, type LiveRead, type LiveSource } from '@soulstream/chat-ui';
import { createApiClient, type ApiClient } from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import type { CardDto } from '../../api/cardTypes';
import type { Session } from '../../api/types';
import { useCardStore } from '../../store/cardStore';
import { useLiveSignalStore } from '../../store/liveSignalStore';
import { useSettingsStore } from '../../store/settingsStore';
import { replaceEqualDeep } from '../../lib/structural-sharing';


function useApi(): ApiClient | null {
  const serverUrl = useSettingsStore(state => state.serverUrl);
  return useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
}

/** One read at a time; a failed refresh keeps the last values and only marks them stale. */
function useLiveRead<T>(key: string, api: ApiClient | null, read: (api: ApiClient) => Promise<T>) {
  const [state, setState] = useState<LiveRead<T>>({ phase: 'loading' });
  const readRef = useRef(read);
  readRef.current = read;
  const generation = useRef(0);
  const reload = useCallback(() => {
    if (!api) return;
    const current = ++generation.current;
    readRef.current(api).then(
      data => { if (generation.current === current) setState(previous => {
        const shared = previous.phase === 'ready' ? replaceEqualDeep(previous.data, data) : data;
        if (previous.phase === 'ready' && shared === previous.data && !previous.refreshFailed) return previous;
        return { phase: 'ready', data: shared, receivedAt: Date.now(), refreshFailed: false };
      }); },
      error => {
        if (generation.current !== current) return;
        const failure = liveFailure(error instanceof ApiHttpError ? error.status : undefined);
        setState(previous => previous.phase === 'ready' && failure === 'failed'
          ? { ...previous, refreshFailed: true }
          : { phase: failure === 'forbidden' ? 'forbidden' : 'failed' });
      });
  }, [api]);
  const retry = useCallback(() => { setState({ phase: 'loading' }); reload(); }, [reload]);
  useEffect(() => {
    setState({ phase: 'loading' });
    reload();
    return () => { generation.current += 1; };
  }, [key, reload]);
  return { state, reload, retry };
}

/** Re-reads after the catalog stream re-attaches, and (coalesced) after card or session changes the part cares about. */
function useStreamReload(reload: () => void, wantsCard?: (event: LiveCardEvent) => boolean, wantsSession?: (sessionId: string) => boolean) {
  const filters = useRef({ wantsCard, wantsSession });
  filters.current = { wantsCard, wantsSession };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      if (timer === undefined) timer = setTimeout(() => { timer = undefined; reload(); }, LIVE_TIMING.cardListCoalesceMs);
    };
    const unsubscribe = useLiveSignalStore.subscribe((state, previous) => {
      if (state.resets !== previous.resets) {
        clearTimeout(timer);
        timer = undefined;
        reload();
        return;
      }
      if (state.card !== previous.card && filters.current.wantsCard?.(state.card)) later();
      if (state.session !== previous.session && filters.current.wantsSession?.(state.session.sessionId)) later();
    });
    return () => { unsubscribe(); clearTimeout(timer); };
  }, [reload]);
  return useLiveSignalStore(state => state.online);
}

export function useLiveCardList(live: Extract<LiveListBinding, { source: 'card_list' }>): LiveSource<CardDto[]> {
  const api = useApi();
  const params = liveCardListParams(live);
  const key = JSON.stringify(params);
  const { state, reload, retry } = useLiveRead(key, api, client =>
    client.listCards(params.folderId, { includeCompleted: params.includeCompleted, status: params.status, limit: params.limit }).then(body => body.cards));
  const online = useStreamReload(reload, () => true);
  return { read: state, online, retry };
}

export type LiveCardEntry = { id: string; card: CardDto | undefined; deleted: boolean };

export function useLiveCards(ids: readonly string[]): LiveSource<LiveCardEntry[]> {
  const api = useApi();
  const { state, reload, retry } = useLiveRead(ids.join('\n'), api, client => Promise.all(ids.map(id => client.getCard(id).then(
    (detail): LiveCardEntry => { useCardStore.getState().putDetail(detail); return { id, card: detail.card, deleted: false }; },
    (error): LiveCardEntry => {
      if (!(error instanceof ApiHttpError) || error.status !== 404) throw error;
      return { id, card: useCardStore.getState().rows[id], deleted: true };
    }))));
  const online = useStreamReload(reload, event => event.cardId !== null && ids.includes(event.cardId));
  const rows = useCardStore(store => store.rows);
  const previousRead = useRef<LiveRead<LiveCardEntry[]> | undefined>(undefined);
  const read = useMemo(() => {
    const next: LiveRead<LiveCardEntry[]> = state.phase === 'ready'
      ? { ...state, data: state.data.map(entry => entry.deleted ? entry : { ...entry, card: rows[entry.id] ?? entry.card }) }
      : state;
    return previousRead.current = replaceEqualDeep(previousRead.current, next)!;
  }, [state, rows]);
  return { read, online, retry };
}

export function useLiveSessions(ids: readonly string[]): LiveSource<Session[]> {
  const api = useApi();
  const { state, reload, retry } = useLiveRead(ids.join('\n'), api, client => client.getSessionsByIds(ids)
    .then(sessions => ids.flatMap(id => sessions.filter(session => session.agentSessionId === id))));
  const online = useStreamReload(reload, undefined, sessionId => ids.includes(sessionId));
  return { read: state, online, retry };
}


/** GET /api/nodes every poll interval while the app is active; the node stream does not carry resource updates. */
export function useLiveNodes(): LiveSource<LiveNode[]> {
  const api = useApi();
  const { state, reload, retry } = useLiveRead('nodes', api, client => client.listNodes().then(body => body.nodes as LiveNode[]));
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = (active: boolean) => {
      clearInterval(timer);
      timer = active ? setInterval(reload, LIVE_TIMING.nodePollMs) : undefined;
    };
    sync(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') reload();
      sync(next === 'active');
    });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [reload]);
  return { read: state, online: true, retry };
}
