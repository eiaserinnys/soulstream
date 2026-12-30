import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ApiClient,
  SessionMessageSearchResponse,
  SessionMessageSearchStatus,
} from '../api/client';
import type { Session } from '../api/types';
import { useSearchStore } from '../store/searchStore';
import {
  searchUpdatedAfter,
  type SearchFilters,
} from '../../../packages/search-contract/src/search_model';
import type { SearchResultItem } from '../../../packages/search-contract/src/session_search';
import type { SessionSearchResult } from '../../../packages/search-contract/src/session_search_result';
import {
  buildSessionSearchRows,
  type SessionSearchRow,
} from '../../../packages/search-contract/src/session_search_rows';
import { useSessionStore } from '../store/sessionStore';
import {
  createUiUsageFlowId,
  recordUiUsageEvent,
} from '../lib/ui-usage-events';

const INITIAL_TOP_K = 20;
const MAX_TOP_K = 100;

export interface SessionSearchState {
  rows: SessionSearchRow[];
  sessionResults: Session[];
  searchStatus: SessionMessageSearchStatus | null;
  titlePendingSessionIds: string[];
  loading: boolean;
  expansionPending: boolean;
  expansionFailed: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore(): void;
  retry(): void;
  searchFlowId: string | null;
}

export function useSessionSearch(api: ApiClient | null): SessionSearchState {
  const query = useSearchStore((state) => state.query);
  const scope = useSearchStore((state) => state.scope);
  const filters = useSearchStore((state) => state.filters);
  const [sessionResults, setSessionResults] = useState<Session[]>([]);
  const [sessionMatches, setSessionMatches] =
    useState<SessionSearchResult[]>([]);
  const [messageResults, setMessageResults] = useState<SearchResultItem[]>([]);
  const [searchStatus, setSearchStatus] =
    useState<SessionMessageSearchStatus | null>(null);
  const [titlePendingSessionIds, setTitlePendingSessionIds] =
    useState<string[]>([]);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [messageLoading, setMessageLoading] = useState(false);
  const [expansionPending, setExpansionPending] = useState(false);
  const [expansionFailed, setExpansionFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [topK, setTopK] = useState(INITIAL_TOP_K);
  const [sessionHasMore, setSessionHasMore] = useState(false);
  const [messageHasMore, setMessageHasMore] = useState(false);
  const [searchFlowId, setSearchFlowId] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const sequenceRef = useRef(0);
  const contextKeyRef = useRef<string | null>(null);

  const contextKey = useMemo(
    () => searchContextKey(query, scope, filters),
    [filters, query, scope],
  );

  useEffect(() => useSearchStore.subscribe((state, previousState) => {
    if (
      state.query !== previousState.query ||
      state.scope !== previousState.scope ||
      state.filters !== previousState.filters
    ) {
      abortRef.current?.abort();
    }
  }), []);

  useEffect(() => {
    abortRef.current?.abort();
    const sequence = ++sequenceRef.current;
    const normalizedQuery = query.trim();
    const contextChanged = contextKeyRef.current !== contextKey;
    contextKeyRef.current = contextKey;
    const requestTopK = contextChanged ? INITIAL_TOP_K : topK;
    if (contextChanged) setTopK(INITIAL_TOP_K);
    if (!api || !normalizedQuery || scope === 'cards') {
      setSessionResults([]);
      setSessionMatches([]);
      setMessageResults([]);
      setSearchStatus(null);
      setTitlePendingSessionIds([]);
      setSessionHasMore(false);
      setMessageHasMore(false);
      setSessionLoading(false);
      setMessageLoading(false);
      setExpansionPending(false);
      setExpansionFailed(false);
      setError(null);
      setSearchFlowId(null);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    const isCurrent = () => sequence === sequenceRef.current && !controller.signal.aborted;
    setSessionLoading(scope === 'sessions');
    setMessageLoading(scope !== 'sessions');
    setExpansionPending(false);
    setExpansionFailed(false);
    if (contextChanged) {
      setSessionResults([]);
      setSessionMatches([]);
      setMessageResults([]);
      setSearchStatus(null);
      setTitlePendingSessionIds([]);
      setSessionHasMore(false);
      setMessageHasMore(false);
    }
    setError(null);
    let started = false;
    let finished = false;
    let flowId: string | null = null;
    let startedAt = 0;
    const timer = setTimeout(() => {
      started = true;
      startedAt = Date.now();
      flowId = createUiUsageFlowId();
      setSearchFlowId(flowId);
      if (flowId) {
        recordUiUsageEvent({
          type: 'search_submit',
          flowId,
          attrs: {
            queryText: query,
            trigger: 'typing',
            scope,
          },
        });
      }
      let resultCount = 0;
      let flowStatus: 'ok' | 'error' | 'aborted' = 'ok';
      const requests: Array<Promise<'ok' | 'error' | 'aborted'>> = [];
      const sessionFilters = buildSessionSearchFilters(filters);
      if (scope === 'sessions') {
        requests.push(api.searchSessions({
          query: normalizedQuery,
          folderId: filters.folderId,
          nodeId: filters.nodeId,
          statuses: filters.statuses,
          backends: filters.backends,
          updatedAfter: sessionFilters.updatedAfter,
          limit: requestTopK,
        }, controller.signal).then((page) => {
          if (!isCurrent()) return 'aborted';
          useSessionStore.getState().mergeSessions(page.sessions);
          resultCount += page.sessions.length;
          setSessionResults(page.sessions);
          setSessionHasMore(page.hasMore && requestTopK < MAX_TOP_K);
          return 'ok';
        }).catch((cause) => {
          if (isAbortError(cause)) return 'aborted';
          setError(errorMessage(cause));
          return 'error';
        }).finally(() => {
          if (isCurrent()) setSessionLoading(false);
        }));
      } else {
        setSessionResults([]);
        setSessionHasMore(false);
      }

      if (scope !== 'sessions') {
        const searchParams = {
          query: normalizedQuery,
          topK: requestTopK,
          eventCategories: filters.eventCategories,
          searchSessionId: true,
          includeSessionResults: true,
          includeTurnSummaries: filters.includeTurnSummaries,
          includeHighlight: filters.includeHighlight,
          includeStory: filters.includeStory,
          sessionFilters,
        };
        requests.push(api.searchSessionMessages({
          ...searchParams,
          sessionSearchMode: 'lexical',
        }, controller.signal).then(async (lexical) => {
          if (!isCurrent()) return 'aborted' as const;
          const shouldSkipExpansionWithoutHydration = hasExactNormalizedSessionTitle(
            normalizedQuery,
            lexical.session_results,
          );
          const expansionAbort = createChildAbortController(controller.signal);
          const expandedPromise = shouldSkipExpansionWithoutHydration
            ? null
            : api.searchSessionMessages({
              ...searchParams,
              sessionSearchMode: 'expanded',
            }, expansionAbort.controller.signal);
          if (expandedPromise) {
            void expandedPromise.catch(() => undefined);
            setExpansionPending(true);
            setMessageLoading(false);
          }
          const visible = resolveVisibleSearchPayload(
            lexical,
            api,
            isCurrent,
            controller.signal,
            setTitlePendingSessionIds,
          );
          if (!visible || !isCurrent()) {
            expansionAbort.controller.abort();
            expansionAbort.dispose();
            return 'aborted' as const;
          }
          setSessionMatches(visible.sessionResults);
          setMessageResults(visible.results);
          setSearchStatus(lexical.search_status);
          setMessageHasMore(
            (lexical.results.length >= requestTopK
              || lexical.session_results.length >= requestTopK)
              && requestTopK < MAX_TOP_K,
          );
          resultCount = visible.results.length + visible.sessionResults.length;
          setMessageLoading(false);

          if (hasExactNormalizedSessionTitle(normalizedQuery, visible.sessionResults)) {
            expansionAbort.controller.abort();
            expansionAbort.dispose();
            setExpansionPending(false);
            return 'ok' as const;
          }
          if (!expandedPromise) {
            expansionAbort.dispose();
            return 'ok' as const;
          }
          try {
            const expanded = await expandedPromise;
            if (!isCurrent()) return 'aborted' as const;
            if (
              expanded.search_status?.queryExpansion.status === 'partial'
              || expanded.search_status?.search?.status === 'partial'
            ) {
              flowStatus = 'error';
              setExpansionFailed(true);
              return 'error' as const;
            }
            const expandedVisible = resolveVisibleSearchPayload(
              expanded,
              api,
              isCurrent,
              controller.signal,
              setTitlePendingSessionIds,
            );
            if (!expandedVisible || !isCurrent()) return 'aborted' as const;
            setSessionMatches(preserveSessionAnchors(
              visible.sessionResults,
              expandedVisible.sessionResults,
            ));
            setMessageResults(expandedVisible.results);
            setSearchStatus(expanded.search_status);
            setMessageHasMore(
              (expanded.results.length >= requestTopK
                || expanded.session_results.length >= requestTopK)
                && requestTopK < MAX_TOP_K,
            );
            resultCount = expandedVisible.results.length + expandedVisible.sessionResults.length;
          } catch (cause) {
            if (isAbortError(cause)) return 'aborted' as const;
            if (isCurrent()) {
              flowStatus = 'error';
              setExpansionFailed(true);
            }
          } finally {
            expansionAbort.dispose();
            if (isCurrent()) setExpansionPending(false);
          }
          return flowStatus === 'error' ? 'error' as const : 'ok' as const;
        }).catch((cause) => {
          if (isAbortError(cause) || !isCurrent()) return 'aborted';
          flowStatus = 'error';
          setExpansionPending(false);
          setError(errorMessage(cause));
          return 'error';
        }).finally(() => {
          if (isCurrent()) setMessageLoading(false);
        }));
      } else {
        setMessageResults([]);
        setSessionMatches([]);
        setSearchStatus(null);
        setTitlePendingSessionIds([]);
        setMessageHasMore(false);
      }
      void Promise.all(requests).then((results) => {
        if (finished) return;
        finished = true;
        if (!flowId) return;
        const status = controller.signal.aborted || results.includes('aborted')
          ? 'aborted'
          : flowStatus;
        recordUiUsageEvent({
          type: 'search_result',
          flowId,
          attrs: {
            status,
            durationMs: Date.now() - startedAt,
            ...(status === 'ok' ? { resultCount } : {}),
            ...(status === 'error' ? { errorCode: 'search_request' } : {}),
          },
        });
      });
    }, 300);

    return () => {
      clearTimeout(timer);
      controller.abort();
      if (started && !finished && flowId) {
        finished = true;
        recordUiUsageEvent({
          type: 'search_result',
          flowId,
          attrs: {
            status: 'aborted',
            durationMs: Date.now() - startedAt,
          },
        });
      }
    };
  }, [api, contextKey, filters, query, retryNonce, scope, topK]);

  const loading = sessionLoading || messageLoading ||
    (!!api && !!query.trim() && contextKeyRef.current !== contextKey);
  const hasMore = !loading && !expansionPending && (sessionHasMore || messageHasMore);
  const loadMore = useCallback(() => {
    if (!hasMore) return;
    setTopK((value) => Math.min(MAX_TOP_K, value + INITIAL_TOP_K));
  }, [hasMore]);

  const retry = useCallback(() => setRetryNonce((value) => value + 1), []);

  const rows = useMemo<SessionSearchRow[]>(() => {
    if (scope === 'sessions') {
      return sessionResults.map((session) => ({
        session_id: session.agentSessionId,
        session: null,
        matches: [],
      }));
    }
    if (scope === 'cards' || query.trim().length === 0) return [];
    return buildSessionSearchRows({
      scope: scope === 'messages' ? 'messages' : 'all',
      sessionResults: sessionMatches,
      results: messageResults,
    });
  }, [messageResults, query, scope, sessionMatches, sessionResults]);

  return {
    rows,
    sessionResults,
    searchStatus,
    titlePendingSessionIds,
    loading,
    expansionPending,
    expansionFailed,
    error,
    hasMore,
    loadMore,
    retry,
    searchFlowId,
  };
}

function searchContextKey(
  query: string,
  scope: string,
  filters: SearchFilters,
): string {
  return `${query}\u0000${scope}\u0000${JSON.stringify(filters)}`;
}

function resolveVisibleSearchPayload(
  payload: SessionMessageSearchResponse,
  api: ApiClient,
  isCurrent: () => boolean,
  signal: AbortSignal,
  setPendingTitleSessionIds: React.Dispatch<React.SetStateAction<string[]>>,
): { sessionResults: SessionSearchResult[]; results: SearchResultItem[] } | null {
  const projections = payload.session_results;
  const results = payload.results;
  const sessionIds = [...new Set([
    ...projections.map((result) => result.session_id),
    ...results.map((result) => result.session_id),
  ])];
  const pending = sessionIds.filter((sessionId) => {
    const title = projections.find((result) => result.session_id === sessionId)?.title.trim();
    return !title && !useSessionStore.getState().sessions[sessionId]?.displayName;
  });
  setPendingTitleSessionIds(pending);
  if (sessionIds.length > 0) {
    const finishNames = () => setPendingTitleSessionIds((previous) =>
      previous.filter((sessionId) => !pending.includes(sessionId)),
    );
    void api.getSessionsByIds(sessionIds, signal).then((hydrated) => {
      if (!isCurrent()) return;
      useSessionStore.getState().mergeSessions(hydrated);
      finishNames();
    }).catch(() => {
      if (isCurrent()) finishNames();
    });
  }
  if (!isCurrent()) return null;
  return { sessionResults: projections, results };
}

function createChildAbortController(parentSignal: AbortSignal): {
  controller: AbortController;
  dispose(): void;
} {
  const controller = new AbortController();
  const abortChild = () => controller.abort(parentSignal.reason);
  if (parentSignal.aborted) abortChild();
  else parentSignal.addEventListener('abort', abortChild, { once: true });
  return {
    controller,
    dispose: () => parentSignal.removeEventListener('abort', abortChild),
  };
}

function hasExactNormalizedSessionTitle(
  query: string,
  results: readonly SessionSearchResult[],
): boolean {
  const normalizedQuery = normalizeExactTitle(query);
  return normalizedQuery.length > 0 && results.some(
    (result) => normalizeExactTitle(result.title) === normalizedQuery,
  );
}

function normalizeExactTitle(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '');
}

function preserveSessionAnchors(
  lexical: readonly SessionSearchResult[],
  expanded: readonly SessionSearchResult[],
): SessionSearchResult[] {
  const lexicalById = new Map(lexical.map((session) => [session.session_id, session]));
  return expanded.map((session) => {
    const initial = lexicalById.get(session.session_id);
    return initial === undefined
      ? session
      : {
          ...session,
          best_match: initial.best_match,
          session_url: initial.session_url,
        };
  });
}

function buildSessionSearchFilters(filters: SearchFilters) {
  const updatedAfter = searchUpdatedAfter(filters.period, new Date());
  return {
    folderId: filters.folderId,
    nodeId: filters.nodeId,
    statuses: filters.statuses,
    backends: filters.backends,
    ...(updatedAfter === null ? {} : { updatedAfter }),
  };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
