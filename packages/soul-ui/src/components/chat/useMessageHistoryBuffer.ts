/**
 * ChatView 과거 메시지 buffer와 viewport fill controller.
 *
 * timeline page는 라이브 SSE와 같은 event processor를 거쳐 store.tree에 합쳐진다.
 * 초기 진입, Virtuoso startReached, viewport geometry 재평가, 수동 재시도는 모두
 * requestOlder 하나로 시작되는 controller run을 사용한다.
 * 자동 진행 여부는 공개 scroller DOM의 화면 분량으로만 결정한다.
 */

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { SoulSSEEvent } from "@shared/types";
import { useChatStore, useChatStoreApi } from "../../stores/chat-store-scope";
import { diag } from "../../lib/diag";
import { hasFilledHistoryViewport } from "./ChatView.viewport-geometry";
import {
  ARCHIVE_THAW_TIMEOUT_MS,
  fetchHistoryPage,
  waitForArchiveRetry,
  type HistoricalMessage,
  type HistoryPageQuery,
  type HistoryPageResult,
  type TimelineResponse,
} from "../../lib/message-history-archive";

export {
  ARCHIVE_THAW_TIMEOUT_MS,
  CHAT_HISTORY_EVENT_TYPES,
  HISTORY_PAGE_SIZE,
  archiveRetryDelayMs,
  buildHistoryPageUrl,
  waitForArchiveRetry,
  type HistoricalMessage,
} from "../../lib/message-history-archive";

/** 화면을 채운 뒤 reverse scroll을 바로 재개할 수 있게 남기는 여유. */
export const VIEWPORT_FILL_MARGIN_PX = 200;

export type HistoryLoadBlockReason = "error";
export type HistoryRequestSource = "automatic" | "manual";
export type HistoryPageOutcome =
  | "fetched"
  | "busy"
  | "reachedTop"
  | "failed"
  | "stale";

/** 검색 도착이 표적 주변 창을 한 번 받는 시도. ChatView가 요청 단위로 결과를 판정한다. */
export interface AnchorAttempt {
  sessionId: string;
  requestId: number;
  eventId: number;
  status: "loading" | "loaded" | "failed";
}

/** 합류에서 끝(최신)까지 남은 페이지를 한 번에 잇는 상한. */
const NEWEST_JOIN_MAX_PAGES = 50;

class StaleHistoryRequestError extends Error {}
class HistoryArchiveThawTimeoutError extends Error {}

function newestMessageCursor(messages: HistoricalMessage[]): string | null {
  const newest = messages[0];
  if (newest === undefined || newest.created_at === undefined) return null;
  return `${newest.created_at},${newest.id}`;
}

interface FillRun {
  generation: HistoryGeneration;
  pagesFetched: number;
  awaitingCommit: boolean;
  requestedScrollHeight: number | null;
  source: HistoryRequestSource | "initial";
}

interface HistoryActivationTarget {
  token: symbol;
  sessionId: string | null;
  historyResetVersion: number;
  enabled: boolean;
}

interface HistoryGeneration {
  token: symbol;
  sessionId: string;
  historyResetVersion: number;
  ready: true;
}

interface HistoryRequestOwner {
  generation: HistoryGeneration;
  run: FillRun;
  abortController: AbortController;
}

interface AnchorRequestOwner {
  generation: HistoryGeneration;
  controller: AbortController;
  requestId: number;
  eventId: number;
}

export interface UseMessageHistoryBufferResult {
  loading: boolean;
  reachedTop: boolean;
  canLoadOlder: boolean;
  blockedReason: HistoryLoadBlockReason | null;
  /** 보관 기록을 되살리는 중(202)이라 같은 요청을 기다렸다 다시 보내는 상태. */
  thawing: boolean;
  /** 저장소에 닿지 못해 보관된 도구 기록을 읽지 못한 상태(대화는 그대로 보인다). */
  archiveUnavailable: boolean;
  /** startReached/자동 채움/수동 재시도의 단일 controller 진입점. */
  requestOlder: (source?: HistoryRequestSource) => void;
  /** 보관 불가 뒤 timeline을 처음부터 다시 받는다. */
  retryFromStart: () => void;
  /** scroller bind/items commit/list height 변경이 공유하는 geometry 재평가 경로. */
  notifyViewportGeometry: () => void;
  /** 검색 도착: before 크롤 없이 표적 주변 창(around) 한 번으로 들어간다. */
  requestAnchor: (eventId: number, requestId: number) => void;
  /** 앵커 창의 아래 끝에 닿았을 때 after로 아래에 잇는다. */
  requestNewer: (source?: HistoryRequestSource) => void;
  /** 앵커 모드를 끝내고 최신 첫 쪽부터 다시 받는다. */
  returnToLatest: () => void;
  /** 현재 요청의 앵커 시도 상태(로딩/도착/실패). 다른 요청의 기록은 담지 않는다. */
  anchorAttempt: AnchorAttempt | null;
  /** 앵커 창 아래로 더 받을 수 있다. */
  canLoadNewer: boolean;
  newerLoading: boolean;
  newerBlockedReason: HistoryLoadBlockReason | null;
}

/** timeline DB row를 renderer-compatible SSE event로 정규화한다. */
export function toSSEEvent(m: HistoricalMessage): { event: SoulSSEEvent; eventId: number } {
  const payload = m.payload as Record<string, unknown>;
  const event = {
    ...payload,
    type: m.event_type,
    ...(payload.tool_use_id != null ? { tool_use_id: String(payload.tool_use_id) } : {}),
    ...(payload.request_id != null ? { request_id: String(payload.request_id) } : {}),
  } as SoulSSEEvent;
  return { event, eventId: m.id };
}

export function useMessageHistoryBuffer(
  sessionId: string | null,
  scrollerRef: RefObject<HTMLElement | null>,
  enabled = true,
  includeTurnUsage = false,
): UseMessageHistoryBufferResult {
  const chatStore = useChatStoreApi();
  const historyResetVersion = useChatStore((state) => state.historyResetVersion);
  const [loading, setLoading] = useState(false);
  const [reachedTop, setReachedTop] = useState(false);
  const [blockedReason, setBlockedReason] =
    useState<HistoryLoadBlockReason | null>(null);
  const [thawing, setThawing] = useState(false);
  const [archiveUnavailable, setArchiveUnavailable] = useState(false);
  const [anchorAttempt, setAnchorAttempt] = useState<AnchorAttempt | null>(null);
  const [canLoadNewer, setCanLoadNewer] = useState(false);
  const [newerLoading, setNewerLoading] = useState(false);
  const [newerBlockedReason, setNewerBlockedReason] =
    useState<HistoryLoadBlockReason | null>(null);

  // activeRequestRef가 in-flight의 유일한 동기 정본이다. state는 표시용 projection이다.
  const reachedTopRef = useRef(false);
  const blockedReasonRef = useRef<HistoryLoadBlockReason | null>(null);
  const nextCursorRef = useRef<string | null>(null);
  const initialPageLoadedRef = useRef(false);
  const activeGenerationRef = useRef<HistoryGeneration | null>(null);
  const configuredHistoryRef = useRef<{
    sessionId: string;
    historyResetVersion: number;
  } | null>(null);
  const fillRunRef = useRef<FillRun | null>(null);
  const activeRequestRef = useRef<HistoryRequestOwner | null>(null);
  const anchorAttemptRef = useRef<AnchorAttempt | null>(null);
  const anchorRequestRef = useRef<AnchorRequestOwner | null>(null);
  const newerRequestRef = useRef<AbortController | null>(null);
  const newerLoadingRef = useRef(false);
  const newerBlockedReasonRef = useRef<HistoryLoadBlockReason | null>(null);
  const newerCursorRef = useRef<string | null>(null);

  // render 중에는 candidate만 만든다. committed layout effect만 ready generation을 공개한다.
  const activationTarget = useMemo<HistoryActivationTarget>(() => ({
    token: Symbol("history activation"),
    sessionId,
    historyResetVersion,
    enabled,
  }), [enabled, historyResetVersion, sessionId]);

  const isActiveGeneration = useCallback((generation: HistoryGeneration): boolean => {
    const store = chatStore.getState();
    return generation.ready
      && activeGenerationRef.current === generation
      && store.activeSessionKey === generation.sessionId
      && store.historyResetVersion === generation.historyResetVersion;
  }, [chatStore]);

  const resolveCommittedGeneration = useCallback((
    target: HistoryActivationTarget,
  ): HistoryGeneration | null => {
    const generation = activeGenerationRef.current;
    if (
      !target.enabled
      || target.sessionId === null
      || generation === null
      || !generation.ready
      || generation.token !== target.token
      || generation.sessionId !== target.sessionId
      || generation.historyResetVersion !== target.historyResetVersion
      || !isActiveGeneration(generation)
    ) return null;
    return generation;
  }, [isActiveGeneration]);

  const updateReachedTop = useCallback((value: boolean) => {
    reachedTopRef.current = value;
    setReachedTop(value);
  }, []);

  const updateBlockedReason = useCallback((value: HistoryLoadBlockReason | null) => {
    blockedReasonRef.current = value;
    setBlockedReason(value);
  }, []);

  const updateNewerBlockedReason = useCallback((value: HistoryLoadBlockReason | null) => {
    newerBlockedReasonRef.current = value;
    setNewerBlockedReason(value);
  }, []);

  const updateAnchorAttempt = useCallback((value: AnchorAttempt | null) => {
    anchorAttemptRef.current = value;
    setAnchorAttempt(value);
  }, []);

  const requestHistoryPage = useCallback(async (
    run: FillRun,
  ): Promise<HistoryPageOutcome> => {
    const { generation } = run;
    if (!isActiveGeneration(generation)) return "stale";
    if (activeRequestRef.current !== null) return "busy";
    if (reachedTopRef.current) return "reachedTop";

    const before = initialPageLoadedRef.current ? nextCursorRef.current : null;
    if (initialPageLoadedRef.current && before === null) return "reachedTop";

    const abortController = new AbortController();
    const requestOwner: HistoryRequestOwner = {
      generation,
      run,
      abortController,
    };
    activeRequestRef.current = requestOwner;
    run.requestedScrollHeight = scrollerRef.current?.scrollHeight ?? null;
    setLoading(true);
    let thawStartedAt: number | null = null;
    try {
      let result: HistoryPageResult;
      for (;;) {
        result = await fetchHistoryPage(
          generation.sessionId,
          { direction: "older", before },
          abortController.signal,
          includeTurnUsage,
        );
        if (result.kind === "page") break;
        if (!isActiveGeneration(generation)) return "stale";
        thawStartedAt ??= Date.now();
        if (Date.now() - thawStartedAt >= ARCHIVE_THAW_TIMEOUT_MS) {
          fillRunRef.current = null;
          updateBlockedReason("error");
          diag("history", "viewport fill archive thaw timed out", {
            sessionId: generation.sessionId,
          });
          return "failed";
        }
        setThawing(true);
        await waitForArchiveRetry(result.retryAfterMs, abortController.signal);
        if (!isActiveGeneration(generation)) return "stale";
      }
      setThawing(false);
      const data = result.page;
      setArchiveUnavailable(result.archiveUnavailable);

      const messages = Array.isArray(data.messages) ? data.messages : [];
      const nextCursor = data.next_cursor ?? null;
      const cursorDidNotAdvance = before !== null && nextCursor === before;
      const emptyPageClaimsMore = messages.length === 0 && nextCursor !== null;
      if (cursorDidNotAdvance || emptyPageClaimsMore) {
        fillRunRef.current = null;
        updateBlockedReason("error");
        return "failed";
      }

      // fetch와 store 반영 사이에도 session이 바뀔 수 있으므로 경계 직전 재검증한다.
      if (!isActiveGeneration(generation)) return "stale";
      const events = [...messages].reverse().map(toSSEEvent);
      // store update가 만든 React commit부터 geometry 신호를 받을 준비를 끝낸다.
      run.awaitingCommit = true;
      const { addedCount } = chatStore.getState().processHistoryEvents(events);
      if (!isActiveGeneration(generation)) return "stale";

      initialPageLoadedRef.current = true;
      nextCursorRef.current = nextCursor;
      chatStore.getState().setHistoryCursor({
        sessionId: generation.sessionId,
        historyResetVersion: generation.historyResetVersion,
        nextCursor,
        initialPageLoaded: true,
        reachedTop: nextCursor === null,
      });
      run.pagesFetched += 1;
      if (run.source === "manual") updateBlockedReason(null);

      diag("history", "viewport fill page", {
        sessionId: generation.sessionId,
        before,
        received: messages.length,
        addedCount,
        pagesFetched: run.pagesFetched,
        nextCursor,
      });

      if (nextCursor === null) {
        fillRunRef.current = null;
        updateBlockedReason(null);
        updateReachedTop(true);
        return "reachedTop";
      }

      updateReachedTop(false);
      if (run.source === "initial") {
        run.awaitingCommit = false;
        fillRunRef.current = null;
      }
      return "fetched";
    } catch (error) {
      if (!isActiveGeneration(generation)) return "stale";
      if (error instanceof DOMException && error.name === "AbortError") return "stale";
      fillRunRef.current = null;
      updateBlockedReason("error");
      diag("history", "viewport fill failed", {
        sessionId: generation.sessionId,
        message: error instanceof Error ? error.message : String(error),
      });
      return "failed";
    } finally {
      // exact owner만 자기 loading projection을 내릴 수 있다. 이전 generation의
      // 늦은 finally는 새 generation/request의 owner와 일치하지 않는다.
      if (activeRequestRef.current === requestOwner) {
        activeRequestRef.current = null;
        if (isActiveGeneration(generation)) {
          setLoading(false);
          setThawing(false);
        }
      }
    }
  }, [chatStore, includeTurnUsage, isActiveGeneration, scrollerRef, updateBlockedReason, updateReachedTop]);

  const loadNextPage = useCallback(async (run: FillRun): Promise<HistoryPageOutcome> => {
    const outcome = await requestHistoryPage(run);
    if (outcome === "stale" && fillRunRef.current === run) {
      fillRunRef.current = null;
    }
    if (outcome === "busy" && fillRunRef.current === run) {
      fillRunRef.current = null;
      updateBlockedReason("error");
    }
    return outcome;
  }, [requestHistoryPage, updateBlockedReason]);

  const beginFillRun = useCallback((
    generation: HistoryGeneration,
    source: HistoryRequestSource | "initial",
  ): void => {
    if (!isActiveGeneration(generation)) return;
    if (activeRequestRef.current !== null || fillRunRef.current !== null) return;
    if (reachedTopRef.current) return;
    if (source === "automatic" && blockedReasonRef.current !== null) return;

    const run: FillRun = {
      generation,
      pagesFetched: 0,
      awaitingCommit: false,
      requestedScrollHeight: null,
      source,
    };
    fillRunRef.current = run;
    void loadNextPage(run);
  }, [isActiveGeneration, loadNextPage]);

  const requestOlder = useCallback((source: HistoryRequestSource = "automatic") => {
    const generation = resolveCommittedGeneration(activationTarget);
    if (generation !== null) beginFillRun(generation, source);
  }, [activationTarget, beginFillRun, resolveCommittedGeneration]);

  const retryFromStart = useCallback(() => {
    const generation = resolveCommittedGeneration(activationTarget);
    if (generation === null || activeRequestRef.current !== null) return;
    // 처음부터 다시 받는 길은 최신 쪽에서 시작하므로 앵커 모드를 함께 끝낸다.
    if (chatStore.getState().chatAnchorMode?.sessionId === generation.sessionId) {
      chatStore.getState().setChatAnchorMode(null);
      newerCursorRef.current = null;
      setCanLoadNewer(false);
      updateNewerBlockedReason(null);
    }
    initialPageLoadedRef.current = false;
    nextCursorRef.current = null;
    reachedTopRef.current = false;
    setReachedTop(false);
    updateBlockedReason(null);
    chatStore.getState().setHistoryCursor({
      sessionId: generation.sessionId,
      historyResetVersion: generation.historyResetVersion,
      nextCursor: null,
      initialPageLoaded: false,
      reachedTop: false,
    });
    beginFillRun(generation, "manual");
  }, [
    activationTarget,
    beginFillRun,
    chatStore,
    resolveCommittedGeneration,
    updateBlockedReason,
    updateNewerBlockedReason,
  ]);

  const notifyViewportGeometry = useCallback(() => {
    const generation = resolveCommittedGeneration(activationTarget);
    if (generation === null || activeRequestRef.current !== null) return;

    const run = fillRunRef.current;
    const scroller = scrollerRef.current;
    if (scroller === null) {
      if (run?.awaitingCommit) fillRunRef.current = null;
      return;
    }
    const filled = hasFilledHistoryViewport(scroller, VIEWPORT_FILL_MARGIN_PX);
    if (filled === null || run === null) return;
    if (run.generation !== generation || !run.awaitingCommit) return;
    const heightDidNotGrow = run.requestedScrollHeight !== null
      && scroller.scrollHeight <= run.requestedScrollHeight;
    if (filled && !heightDidNotGrow) {
      fillRunRef.current = null;
      return;
    }
    if (reachedTopRef.current || blockedReasonRef.current !== null) return;

    run.awaitingCommit = false;
    void loadNextPage(run);
  }, [
    activationTarget,
    loadNextPage,
    resolveCommittedGeneration,
    scrollerRef,
  ]);

  /** 202 보관 되살림을 기다리며 한 쪽을 받는다. 새 창(around/after) 요청이 함께 쓴다. */
  const fetchPageWaitingForArchive = useCallback(async (
    generation: HistoryGeneration,
    query: HistoryPageQuery,
    signal: AbortSignal,
  ): Promise<TimelineResponse> => {
    let thawStartedAt: number | null = null;
    for (;;) {
      const result = await fetchHistoryPage(
        generation.sessionId,
        query,
        signal,
        includeTurnUsage,
      );
      if (result.kind === "page") {
        setThawing(false);
        setArchiveUnavailable(result.archiveUnavailable);
        return result.page;
      }
      if (!isActiveGeneration(generation)) throw new StaleHistoryRequestError();
      thawStartedAt ??= Date.now();
      if (Date.now() - thawStartedAt >= ARCHIVE_THAW_TIMEOUT_MS) {
        throw new HistoryArchiveThawTimeoutError();
      }
      setThawing(true);
      await waitForArchiveRetry(result.retryAfterMs, signal);
      if (!isActiveGeneration(generation)) throw new StaleHistoryRequestError();
    }
  }, [includeTurnUsage, isActiveGeneration]);

  const requestAnchor = useCallback((eventId: number, requestId: number) => {
    const generation = resolveCommittedGeneration(activationTarget);
    if (generation === null) return;
    const existing = anchorAttemptRef.current;
    if (existing !== null && existing.sessionId === generation.sessionId && existing.requestId === requestId) {
      return;
    }

    const staleOlder = activeRequestRef.current;
    activeRequestRef.current = null;
    staleOlder?.abortController.abort();
    fillRunRef.current = null;
    anchorRequestRef.current?.controller.abort();
    newerRequestRef.current?.abort();
    newerRequestRef.current = null;
    newerLoadingRef.current = false;
    setNewerLoading(false);
    updateNewerBlockedReason(null);
    newerCursorRef.current = null;
    setCanLoadNewer(false);
    initialPageLoadedRef.current = false;
    nextCursorRef.current = null;
    updateReachedTop(false);
    updateBlockedReason(null);
    setArchiveUnavailable(false);
    setThawing(false);

    const attempt: AnchorAttempt = {
      sessionId: generation.sessionId,
      requestId,
      eventId,
      status: "loading",
    };
    updateAnchorAttempt(attempt);
    const controller = new AbortController();
    const owner: AnchorRequestOwner = { generation, controller, requestId, eventId };
    anchorRequestRef.current = owner;

    const store = chatStore.getState();
    // 먼저 모드를 켜 라이브 이벤트를 막고, 트리를 비워 around 창만 남긴다.
    store.setChatAnchorMode({ sessionId: generation.sessionId, eventId });
    store.setHistoryCursor(null);
    store.clearTree();
    setLoading(true);

    void (async () => {
      // around가 404거나 실패하면 비워 둔 대화를 최신 첫 쪽으로 곧바로 다시 채운다.
      // 원문 카드 대체는 실패한 시도(anchorAttempt)가 그대로 띄운다.
      let restoreLatest = false;
      try {
        const page = await fetchPageWaitingForArchive(
          generation,
          { direction: "around", eventId },
          controller.signal,
        );
        if (anchorRequestRef.current !== owner || !isActiveGeneration(generation)) return;
        const messages = Array.isArray(page.messages) ? page.messages : [];
        const nextCursor = page.next_cursor ?? null;
        const newerCursor = page.newer_cursor ?? null;
        const events = [...messages].reverse().map(toSSEEvent);
        chatStore.getState().processHistoryEvents(events, "around");
        if (anchorRequestRef.current !== owner || !isActiveGeneration(generation)) return;

        initialPageLoadedRef.current = true;
        nextCursorRef.current = nextCursor;
        newerCursorRef.current = newerCursor;
        updateReachedTop(nextCursor === null);
        chatStore.getState().setHistoryCursor({
          sessionId: generation.sessionId,
          historyResetVersion: generation.historyResetVersion,
          nextCursor,
          newerCursor,
          initialPageLoaded: true,
          reachedTop: nextCursor === null,
        });
        updateAnchorAttempt({ ...attempt, status: "loaded" });
        setCanLoadNewer(newerCursor !== null);
        // around를 모르는 서버는 newer_cursor 칸이 없다. null로 보고 평소 모드로 돌아간다.
        if (!("newer_cursor" in page)) {
          chatStore.getState().setChatAnchorMode(null);
        }
        diag("history", "search anchor window", {
          sessionId: generation.sessionId,
          eventId,
          received: messages.length,
          nextCursor,
          newerCursor,
        });
      } catch (error) {
        if (anchorRequestRef.current !== owner || !isActiveGeneration(generation)) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (error instanceof StaleHistoryRequestError) return;
        updateAnchorAttempt({ ...attempt, status: "failed" });
        newerCursorRef.current = null;
        setCanLoadNewer(false);
        chatStore.getState().setChatAnchorMode(null);
        restoreLatest = true;
        diag("history", "search anchor failed", {
          sessionId: generation.sessionId,
          eventId,
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (anchorRequestRef.current === owner) {
          anchorRequestRef.current = null;
          if (isActiveGeneration(generation)) {
            setLoading(false);
            setThawing(false);
            // 첫 쪽 요청이 동기로 loading을 다시 올리므로 빈 대화가 로딩 표시 없이 남지 않는다.
            if (restoreLatest) beginFillRun(generation, "initial");
          }
        }
      }
    })();
  }, [
    activationTarget,
    beginFillRun,
    chatStore,
    fetchPageWaitingForArchive,
    isActiveGeneration,
    resolveCommittedGeneration,
    updateAnchorAttempt,
    updateBlockedReason,
    updateNewerBlockedReason,
    updateReachedTop,
  ]);

  const requestNewer = useCallback((source: HistoryRequestSource = "automatic") => {
    const generation = resolveCommittedGeneration(activationTarget);
    if (generation === null) return;
    const mode = chatStore.getState().chatAnchorMode;
    if (mode === null || mode.sessionId !== generation.sessionId) return;
    if (newerRequestRef.current !== null || newerLoadingRef.current) return;
    if (newerBlockedReasonRef.current !== null && source === "automatic") return;
    const cursor = newerCursorRef.current;
    if (cursor === null) return;

    const controller = new AbortController();
    newerRequestRef.current = controller;
    newerLoadingRef.current = true;
    setNewerLoading(true);
    if (source === "manual") updateNewerBlockedReason(null);

    void (async () => {
      try {
        const page = await fetchPageWaitingForArchive(
          generation,
          { direction: "newer", after: cursor },
          controller.signal,
        );
        if (newerRequestRef.current !== controller || !isActiveGeneration(generation)) return;
        const messages = Array.isArray(page.messages) ? page.messages : [];
        const nextNewer = page.newer_cursor ?? null;
        chatStore.getState().processHistoryEvents([...messages].reverse().map(toSSEEvent), "newer");
        if (newerRequestRef.current !== controller || !isActiveGeneration(generation)) return;
        updateNewerBlockedReason(null);

        if (nextNewer !== null) {
          newerCursorRef.current = nextNewer;
          setCanLoadNewer(true);
          diag("history", "anchor newer page", {
            sessionId: generation.sessionId,
            received: messages.length,
            newerCursor: nextNewer,
          });
          return;
        }

        // 최신 끝에 닿았다. 라이브를 다시 붙이고 마지막 행 뒤를 한 번 더 받아
        // 앵커 동안 버린 사이의 행을 메운다. 목록은 비우지 않는다.
        newerCursorRef.current = null;
        setCanLoadNewer(false);
        chatStore.getState().setChatAnchorMode(null);
        chatStore.getState().setHistoryCursor({
          sessionId: generation.sessionId,
          historyResetVersion: generation.historyResetVersion,
          nextCursor: nextCursorRef.current,
          newerCursor: null,
          initialPageLoaded: true,
          reachedTop: reachedTopRef.current,
        });

        let joinCursor = newestMessageCursor(messages);
        let joinPages = 0;
        while (joinCursor !== null && joinPages < NEWEST_JOIN_MAX_PAGES) {
          const joinPage = await fetchPageWaitingForArchive(
            generation,
            { direction: "newer", after: joinCursor },
            controller.signal,
          );
          if (newerRequestRef.current !== controller || !isActiveGeneration(generation)) return;
          const joinMessages = Array.isArray(joinPage.messages) ? joinPage.messages : [];
          if (joinMessages.length > 0) {
            chatStore.getState().processHistoryEvents([...joinMessages].reverse().map(toSSEEvent), "newer");
          }
          const joinNext = joinPage.newer_cursor ?? null;
          if (joinNext === null || joinMessages.length === 0) break;
          joinCursor = newestMessageCursor(joinMessages);
          joinPages += 1;
        }
        diag("history", "anchor newest join", {
          sessionId: generation.sessionId,
          joinPages,
        });
      } catch (error) {
        if (newerRequestRef.current !== controller || !isActiveGeneration(generation)) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (error instanceof StaleHistoryRequestError) return;
        updateNewerBlockedReason("error");
        diag("history", "anchor newer failed", {
          sessionId: generation.sessionId,
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (newerRequestRef.current === controller) {
          newerRequestRef.current = null;
          newerLoadingRef.current = false;
          if (isActiveGeneration(generation)) {
            setNewerLoading(false);
            setThawing(false);
          }
        }
      }
    })();
  }, [
    activationTarget,
    chatStore,
    fetchPageWaitingForArchive,
    isActiveGeneration,
    resolveCommittedGeneration,
    updateNewerBlockedReason,
  ]);

  const returnToLatest = useCallback(() => {
    const generation = resolveCommittedGeneration(activationTarget);
    if (generation === null) return;

    const staleOlder = activeRequestRef.current;
    activeRequestRef.current = null;
    staleOlder?.abortController.abort();
    fillRunRef.current = null;
    anchorRequestRef.current?.controller.abort();
    anchorRequestRef.current = null;
    newerRequestRef.current?.abort();
    newerRequestRef.current = null;
    newerLoadingRef.current = false;

    setLoading(false);
    setThawing(false);
    setArchiveUnavailable(false);
    setNewerLoading(false);
    updateNewerBlockedReason(null);
    setCanLoadNewer(false);
    newerCursorRef.current = null;
    initialPageLoadedRef.current = false;
    nextCursorRef.current = null;
    updateReachedTop(false);
    updateBlockedReason(null);
    updateAnchorAttempt(null);

    chatStore.getState().setChatAnchorMode(null);
    chatStore.getState().setHistoryCursor(null);
    chatStore.getState().clearTree();
    beginFillRun(generation, "initial");
  }, [
    activationTarget,
    beginFillRun,
    chatStore,
    resolveCommittedGeneration,
    updateAnchorAttempt,
    updateBlockedReason,
    updateNewerBlockedReason,
    updateReachedTop,
  ]);

  useLayoutEffect(() => {
    // dependency 교체의 이전 cleanup과 이 setup 모두 ready gate를 먼저 닫는다.
    // 따라서 descendant callback-ref/layout effect가 이 effect보다 먼저 실행되어도
    // render candidate로 request를 시작할 수 없다.
    activeGenerationRef.current = null;
    const staleRequest = activeRequestRef.current;
    activeRequestRef.current = null;
    staleRequest?.abortController.abort();
    fillRunRef.current = null;
    const staleAnchor = anchorRequestRef.current;
    anchorRequestRef.current = null;
    staleAnchor?.controller.abort();
    const staleNewer = newerRequestRef.current;
    newerRequestRef.current = null;
    staleNewer?.abort();
    newerLoadingRef.current = false;
    setLoading(false);
    setThawing(false);
    setArchiveUnavailable(false);
    setNewerLoading(false);

    const configuredHistory = configuredHistoryRef.current;
    const configurationChanged = activationTarget.sessionId === null
      ? configuredHistory !== null
      : configuredHistory?.sessionId !== activationTarget.sessionId
        || configuredHistory?.historyResetVersion !== activationTarget.historyResetVersion;
    if (configurationChanged) {
      configuredHistoryRef.current = activationTarget.sessionId === null
        ? null
        : {
            sessionId: activationTarget.sessionId,
            historyResetVersion: activationTarget.historyResetVersion,
          };
      const cursorSnapshot = chatStore.getState().historyCursor;
      const resumableCursor = cursorSnapshot?.sessionId === activationTarget.sessionId
        && cursorSnapshot.historyResetVersion === activationTarget.historyResetVersion
        ? cursorSnapshot
        : null;
      reachedTopRef.current = resumableCursor?.reachedTop ?? false;
      blockedReasonRef.current = null;
      nextCursorRef.current = resumableCursor?.nextCursor ?? null;
      initialPageLoadedRef.current = resumableCursor?.initialPageLoaded ?? false;
      anchorAttemptRef.current = null;
      setAnchorAttempt(null);
      newerCursorRef.current = resumableCursor?.newerCursor ?? null;
      newerBlockedReasonRef.current = null;
      setNewerBlockedReason(null);
      setCanLoadNewer(false);
      setReachedTop(reachedTopRef.current);
      setBlockedReason(null);
      if (cursorSnapshot !== null && resumableCursor === null) {
        chatStore.getState().setHistoryCursor(null);
      }
    }

    if (!activationTarget.enabled || activationTarget.sessionId === null) return;

    const generation: HistoryGeneration = {
      token: activationTarget.token,
      sessionId: activationTarget.sessionId,
      historyResetVersion: activationTarget.historyResetVersion,
      ready: true,
    };
    activeGenerationRef.current = generation;
    if (!initialPageLoadedRef.current) beginFillRun(generation, "initial");

    return () => {
      if (activeGenerationRef.current === generation) {
        activeGenerationRef.current = null;
      }
      const request = activeRequestRef.current;
      if (request?.generation === generation) {
        activeRequestRef.current = null;
        request.abortController.abort();
      }
      if (fillRunRef.current?.generation === generation) {
        fillRunRef.current = null;
      }
      const anchor = anchorRequestRef.current;
      if (anchor?.generation === generation) {
        anchorRequestRef.current = null;
        anchor.controller.abort();
      }
      const newer = newerRequestRef.current;
      if (newer !== null) {
        newerRequestRef.current = null;
        newer.abort();
      }
    };
  }, [activationTarget, beginFillRun]);

  return {
    loading,
    reachedTop,
    canLoadOlder: initialPageLoadedRef.current && nextCursorRef.current !== null,
    blockedReason,
    thawing,
    archiveUnavailable,
    requestOlder,
    retryFromStart,
    notifyViewportGeometry,
    requestAnchor,
    requestNewer,
    returnToLatest,
    anchorAttempt,
    canLoadNewer,
    newerLoading,
    newerBlockedReason,
  };
}
