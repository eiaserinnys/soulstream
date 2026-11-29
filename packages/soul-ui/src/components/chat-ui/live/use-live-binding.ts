import { useCallback, useEffect, useRef, useState } from "react";
import { LIVE_TIMING, liveCardListQuery, liveFailure, type LiveListBinding } from "@soulstream/chat-ui";
import { CardApiError, cardRequest } from "../../../cards/card-api";
import { useCardStore } from "../../../cards/card-store";
import type { CardRow } from "../../../cards/card-types";
import { orchestratorFetch } from "../../../lib/orchestrator-connection";
import { buildFetchSessionsUrl } from "../../../providers/fetch-sessions-url";
import { toSessionSummary } from "../../../shared/mappers";
import type { SessionSummary } from "../../../shared/session-types";
import { liveSignals, type LiveCardEvent } from "./live-signals";

export type LiveRead<T> =
  | { phase: "loading" }
  | { phase: "forbidden" | "failed" }
  | { phase: "ready"; data: T; receivedAt: number; refreshFailed: boolean };
export type LiveSource<T> = { read: LiveRead<T>; online: boolean; retry(): void };

class LiveHttpError extends Error {
  constructor(readonly status: number) { super(`HTTP ${status}`); }
}
const statusOf = (error: unknown) => error instanceof CardApiError || error instanceof LiveHttpError ? error.status : undefined;

async function readJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await orchestratorFetch(fetch, path, { signal, credentials: "same-origin", headers: { Accept: "application/json" } });
  if (!response.ok) throw new LiveHttpError(response.status);
  return response.json() as Promise<T>;
}

/** One read at a time; a failed refresh keeps the last values and only marks them stale. */
function useLiveRead<T>(key: string, read: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<LiveRead<T>>({ phase: "loading" });
  const readRef = useRef(read);
  readRef.current = read;
  const controller = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    readRef.current(current.signal).then(
      data => { if (!current.signal.aborted) setState({ phase: "ready", data, receivedAt: Date.now(), refreshFailed: false }); },
      error => {
        if (current.signal.aborted) return;
        const failure = liveFailure(statusOf(error));
        setState(previous => previous.phase === "ready" && failure === "failed"
          ? { ...previous, refreshFailed: true }
          : { phase: failure === "forbidden" ? "forbidden" : "failed" });
      });
  }, []);
  const retry = useCallback(() => { setState({ phase: "loading" }); reload(); }, [reload]);
  useEffect(() => {
    setState({ phase: "loading" });
    reload();
    return () => controller.current?.abort();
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
    const unsubscribe = liveSignals.subscribe((state, previous) => {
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
  return liveSignals(state => state.online);
}

export function useLiveCardList(live: Extract<LiveListBinding, { source: "card_list" }>): LiveSource<CardRow[]> {
  const query = liveCardListQuery(live);
  const { state, reload, retry } = useLiveRead(query, signal =>
    cardRequest<{ cards: CardRow[] }>(`/api/cards?${query}`, "GET", undefined, signal).then(body => body.cards));
  const online = useStreamReload(reload, () => true);
  return { read: state, online, retry };
}

export type LiveCardEntry = { id: string; card: CardRow | undefined; deleted: boolean };

export function useLiveCards(ids: readonly string[]): LiveSource<LiveCardEntry[]> {
  const key = ids.join("\n");
  const { state, reload, retry } = useLiveRead(key, () => Promise.all(ids.map(id => useCardStore.getState().loadCard(id).then(
    (detail): LiveCardEntry => ({ id, card: detail.card, deleted: false }),
    (error): LiveCardEntry => {
      if (statusOf(error) !== 404) throw error;
      return { id, card: useCardStore.getState().byId[id], deleted: true };
    }))));
  const online = useStreamReload(reload, event => event.cardId !== null && ids.includes(event.cardId));
  const byId = useCardStore(store => store.byId);
  const read: LiveRead<LiveCardEntry[]> = state.phase === "ready"
    ? { ...state, data: state.data.map(entry => entry.deleted ? entry : { ...entry, card: byId[entry.id] ?? entry.card }) }
    : state;
  return { read, online, retry };
}

export function useLiveSessions(ids: readonly string[]): LiveSource<SessionSummary[]> {
  const key = ids.join("\n");
  const { state, reload, retry } = useLiveRead(key, signal =>
    readJson<{ sessions?: Array<Record<string, unknown>>; sessionList?: Array<Record<string, unknown>> }>(
      buildFetchSessionsUrl("/api/sessions", { sessionIds: [...ids], limit: ids.length }), signal,
    ).then(body => {
      const sessions = (body.sessions ?? body.sessionList ?? []).map(toSessionSummary);
      return ids.flatMap(id => sessions.filter(session => session.agentSessionId === id));
    }));
  const online = useStreamReload(reload, undefined, sessionId => ids.includes(sessionId));
  return { read: state, online, retry };
}

export type LiveNode = {
  nodeId: string; host?: string; connected?: boolean; sessionCount?: number;
  resources?: {
    collectedAt: string;
    cpu: { usagePercent: number; cores: number };
    memory: { usagePercent: number; usedBytes: number; totalBytes: number };
    disk: { availableBytes: number } | null;
  };
};

/** GET /api/nodes every poll interval while the page is visible; the node stream does not carry resource updates. */
export function useLiveNodes(): LiveSource<LiveNode[]> {
  const { state, reload, retry } = useLiveRead("nodes", signal => readJson<{ nodes: LiveNode[] }>("/api/nodes", signal).then(body => body.nodes));
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => {
      clearInterval(timer);
      timer = undefined;
      if (document.visibilityState !== "visible") return;
      timer = setInterval(reload, LIVE_TIMING.nodePollMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") reload();
      sync();
    };
    sync();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, [reload]);
  return { read: state, online: true, retry };
}
