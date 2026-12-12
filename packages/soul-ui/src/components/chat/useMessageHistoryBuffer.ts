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
  type HistoryPageResult,
} from "./messageHistoryArchive";

export {
  ARCHIVE_THAW_TIMEOUT_MS,
  CHAT_HISTORY_EVENT_TYPES,
  HISTORY_PAGE_SIZE,
  archiveRetryDelayMs,
  buildHistoryPageUrl,
  waitForArchiveRetry,
  type HistoricalMessage,
} from "./messageHistoryArchive";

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
          before,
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
      if (result.archiveUnavailable) setArchiveUnavailable(true);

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
    initialPageLoadedRef.current = false;
    nextCursorRef.current = null;
    reachedTopRef.current = false;
    setReachedTop(false);
    updateBlockedReason(null);
    setArchiveUnavailable(false);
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

  useLayoutEffect(() => {
    // dependency 교체의 이전 cleanup과 이 setup 모두 ready gate를 먼저 닫는다.
    // 따라서 descendant callback-ref/layout effect가 이 effect보다 먼저 실행되어도
    // render candidate로 request를 시작할 수 없다.
    activeGenerationRef.current = null;
    const staleRequest = activeRequestRef.current;
    activeRequestRef.current = null;
    staleRequest?.abortController.abort();
    fillRunRef.current = null;
    setLoading(false);
    setThawing(false);
    setArchiveUnavailable(false);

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
  };
}
