import { useState, useCallback, useEffect, useRef } from "react";
import { useUiEventTracker } from "@seosoyoung/soul-ui";
import {
  DEFAULT_SEARCH_FILTERS,
  buildCogitoSearchQuery,
  buildSessionListSearchQuery,
  buildSessionSearchRows,
  buildSessionSearchUrl,
  searchUpdatedAfter,
  type SearchFilters,
  type SearchResultItem,
  type SearchScope,
  type SessionSearchFilters,
  type SessionSearchResult,
  type SessionSearchRow,
} from "@soulstream/search-contract";
import { fetchMissingSessions } from "../lib/search-session-supplement";
import { useSearchSessionStore } from "../lib/search-session-store";

export interface SearchStatus {
  search?: {
    status: "partial";
    stage: "lexical" | "semantic" | "navigation";
    reason: "timeout" | "cancelled";
  };
  query_expansion?: {
    status: "expanded" | "skipped" | "partial";
    reason?: "configuration" | "timeout" | "cancelled" | "model_error";
    latency_ms: number;
  };
  search_latency_ms?: number;
  db_cancel?: "failed";
}

export type SessionSearchMode = "lexical" | "expanded";

export type SearchNavigationResult = {
    kind: "folder";
    id: string;
    title: string;
    folder_id: string;
    project_page_id: string;
  };

export function buildSessionSearchRequestUrl(
  query: string,
  filters: SearchFilters,
  topK: number,
  mode: SessionSearchMode = "expanded",
): string {
  const params = buildCogitoSearchQuery({
    query,
    topK,
    sessionSearchMode: mode,
    sessionFilters: buildSessionFilters(filters),
    eventCategories: filters.eventCategories,
    includeTurnSummaries: filters.includeTurnSummaries,
    includeHighlight: filters.includeHighlight,
    includeStory: filters.includeStory,
  });
  return `/cogito/search?${params}`;
}

export function hasExactNormalizedSessionTitle(
  query: string,
  results: readonly Pick<SessionSearchResult, "title">[],
): boolean {
  const normalizedQuery = normalizeExactTitle(query);
  return normalizedQuery.length > 0 && results.some(
    (result) => normalizeExactTitle(result.title) === normalizedQuery,
  );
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

function normalizeExactTitle(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
}

/** 검색이 나간 계기. 디바운스된 타건인지, 필터 변경인지, 명시적 제출인지. */
export type SearchTrigger = "typing" | "filter" | "submit";

export function useSessionSearch(request: typeof fetch = fetch) {
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [navigationResults, setNavigationResults] =
    useState<SearchNavigationResult[]>([]);
  const [sessionResults, setSessionResults] = useState<SessionSearchResult[]>([]);
  const [rows, setRows] = useState<SessionSearchRow[]>([]);
  const [searchStatus, setSearchStatus] = useState<SearchStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [expansionPending, setExpansionPending] = useState(false);
  const [expansionFailed, setExpansionFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const searchSequence = useRef(0);
  const trackUiEvent = useUiEventTracker();
  const searchFlowIdRef = useRef<string | null>(null);

  const [searchedFor, setSearchedFor] = useState(() => {
    const { query, filters, scope } = useSearchSessionStore.getState();
    return { query, filters, scope };
  });
  const publishRows = useCallback((nextRows: SessionSearchRow[], expanded = false) => {
    setRows(nextRows);
    useSearchSessionStore.getState().setRows(nextRows, expanded);
  }, []);

  useEffect(() => () => {
    abortRef.current?.abort();
    searchSequence.current += 1;
  }, []);

  const search = useCallback(
    async (
      query: string,
      filters: SearchFilters = DEFAULT_SEARCH_FILTERS,
      topK = 20,
      trigger: SearchTrigger = "typing",
      scope: SearchScope = "all",
    ) => {
      if (!query.trim()) {
        abortRef.current?.abort();
        searchSequence.current += 1;
        setResults([]);
        setNavigationResults([]);
        setSessionResults([]);
        publishRows([]);
        setSearchStatus(null);
        setLoading(false);
        setExpansionPending(false);
        setExpansionFailed(false);
        setError(null);
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const sequence = ++searchSequence.current;

      const flowId = globalThis.crypto.randomUUID();
      searchFlowIdRef.current = flowId;
      const startedAt = Date.now();
      trackUiEvent("search_submit", {
        flowId,
        attrs: {
          queryText: query,
          trigger,
          scope,
        },
      });

      setSearchedFor({ query, filters, scope });
      setLoading(true);
      setExpansionPending(false);
      setExpansionFailed(false);
      setError(null);
      let lexicalPublished = false;
      try {
        if (scope === "sessions") {
          const page = await requestSessionRows(
            request,
            query,
            filters,
            topK,
            controller.signal,
          );
          if (sequence !== searchSequence.current) return;
          setResults([]);
          setNavigationResults([]);
          setSessionResults(page.sessions);
          publishRows(page.rows);
          setSearchStatus(null);
          setLoading(false);
          trackUiEvent("search_result", {
            flowId,
            attrs: {
              status: "ok",
              durationMs: Date.now() - startedAt,
              resultCount: page.sessions.length,
            },
          });
          return;
        }
        const res = await request(buildSessionSearchRequestUrl(query, filters, topK, "lexical"), {
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.detail ?? `Search failed: ${res.status}`);
        }
        const data = await res.json();
        if (sequence !== searchSequence.current) return;
        const lexicalResults: SearchResultItem[] = data.results ?? [];
        const lexicalSessions: SessionSearchResult[] = data.session_results ?? [];
        setResults(lexicalResults);
        setNavigationResults(data.navigation_results ?? []);
        lexicalPublished = true;
        setSessionResults(lexicalSessions);
        publishRows(buildSessionSearchRows({
          scope,
          sessionResults: lexicalSessions,
          results: lexicalResults,
        }));
        setSearchStatus(data.search_status ?? null);
        setLoading(false);
        if (hasExactNormalizedSessionTitle(query, lexicalSessions)) {
          trackUiEvent("search_result", {
            flowId,
            attrs: {
              status: "ok",
              durationMs: Date.now() - startedAt,
              resultCount: (data.results?.length ?? 0)
                + (data.navigation_results?.length ?? 0)
                + lexicalSessions.length,
            },
          });
          return;
        }
        setExpansionPending(true);
        const expandedRes = await request(buildSessionSearchRequestUrl(query, filters, topK, "expanded"), {
          signal: controller.signal,
        });
        if (!expandedRes.ok) throw new Error(`Expanded search failed: ${expandedRes.status}`);
        const expanded = await expandedRes.json();
        if (sequence !== searchSequence.current) return;
        if (
          expanded.search_status?.query_expansion?.status === "partial"
          || expanded.search_status?.search?.status === "partial"
        ) {
          setExpansionFailed(true);
          trackUiEvent("search_result", {
            flowId,
            attrs: {
              status: "partial",
              durationMs: Date.now() - startedAt,
              resultCount: (data.results?.length ?? 0)
                + (data.navigation_results?.length ?? 0)
                + lexicalSessions.length,
            },
          });
          return;
        }
        const expandedResults: SearchResultItem[] = expanded.results ?? [];
        const expandedSessions = preserveSessionAnchors(
          lexicalSessions,
          expanded.session_results ?? [],
        );
        setResults(expandedResults);
        setNavigationResults(expanded.navigation_results ?? []);
        setSessionResults(expandedSessions);
        publishRows(buildSessionSearchRows({
          scope,
          sessionResults: expandedSessions,
          results: expandedResults,
        }), true);
        setSearchStatus(expanded.search_status ?? null);
        trackUiEvent("search_result", {
          flowId,
          attrs: {
            status: "ok",
            durationMs: Date.now() - startedAt,
              resultCount: (expanded.results?.length ?? 0)
                + (expanded.navigation_results?.length ?? 0)
                + (expanded.session_results?.length ?? 0),
          },
        });
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") {
          trackUiEvent("search_result", {
            flowId,
            attrs: { status: "aborted", durationMs: Date.now() - startedAt },
          });
          return;
        }
        if (sequence !== searchSequence.current) return;
        if (lexicalPublished) {
          setExpansionFailed(true);
        } else {
          trackUiEvent("search_result", {
            flowId,
            attrs: { status: "error", durationMs: Date.now() - startedAt },
          });
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (sequence === searchSequence.current) {
          setLoading(false);
          setExpansionPending(false);
        }
      }
    },
    [trackUiEvent, request, publishRows],
  );

  const invalidate = useCallback(() => {
    abortRef.current?.abort();
    searchSequence.current += 1;
    setLoading(false);
    setExpansionPending(false);
  }, []);

  const clear = useCallback(() => {
    setResults([]);
    setNavigationResults([]);
    setSessionResults([]);
    publishRows([]);
    setSearchStatus(null);
    setError(null);
    setExpansionFailed(false);
    invalidate();
  }, [invalidate, publishRows]);

  return {
    results,
    navigationResults,
    sessionResults,
    rows,
    searchStatus,
    loading,
    expansionPending,
    expansionFailed,
    error,
    search,
    invalidate,
    clear,
    searchedFor,
    supplementSessions: useCallback((
      sessionIds: readonly string[],
      knownSessionIds: ReadonlySet<string>,
    ) => fetchMissingSessions(sessionIds, knownSessionIds, request), [request]),
    currentSearchFlowId: () => searchFlowIdRef.current,
  };
}

function buildSessionFilters(filters: SearchFilters): SessionSearchFilters {
  const updatedAfter = searchUpdatedAfter(filters.period, new Date());
  return {
    folderId: filters.folderId,
    nodeId: filters.nodeId,
    statuses: filters.statuses,
    backends: filters.backends,
    ...(updatedAfter === null ? {} : { updatedAfter }),
  };
}

async function requestSessionRows(
  request: typeof fetch,
  query: string,
  filters: SearchFilters,
  topK: number,
  signal: AbortSignal,
): Promise<{ sessions: SessionSearchResult[]; rows: SessionSearchRow[] }> {
  const params = buildSessionListSearchQuery({
    query,
    folderId: filters.folderId,
    nodeId: filters.nodeId,
    statuses: filters.statuses,
    backends: filters.backends,
    updatedAfter: searchUpdatedAfter(filters.period, new Date()),
    limit: topK,
  });
  const res = await request(`/api/sessions?${params.toString()}`, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail ?? `Search failed: ${res.status}`);
  }
  const data = await res.json();
  const sessionRows: unknown[] = Array.isArray(data.sessions) ? data.sessions : [];
  const sessions = sessionRows
    .map(toSessionSearchResult)
    .filter((session): session is SessionSearchResult => session !== null);
  return {
    sessions,
    rows: sessions.map((session) => ({
      session_id: session.session_id,
      session,
      matches: [],
    })),
  };
}

function toSessionSearchResult(value: unknown): SessionSearchResult | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const sessionId = stringValue(
    row.session_id ?? row.agent_session_id ?? row.agentSessionId,
  );
  if (sessionId === null) return null;
  const displayName = stringValue(row.display_name ?? row.displayName);
  const title = displayName && displayName.length > 0
    ? displayName
    : stringValue(row.title) ?? "";
  return {
    session_id: sessionId,
    card_id: stringValue(row.card_id ?? row.cardId),
    card_number: numberValue(row.card_number ?? row.cardNumber),
    card_title: stringValue(row.card_title ?? row.cardTitle),
    card_status: stringValue(row.card_status ?? row.cardStatus),
    folder_id: stringValue(row.folder_id ?? row.folderId),
    node_id: stringValue(row.node_id ?? row.nodeId),
    status: stringValue(row.status),
    created_at: stringValue(row.created_at ?? row.createdAt),
    backend: stringValue(row.backend),
    agent_name: stringValue(row.agent_name ?? row.agentName),
    review_required: (row.review_required ?? row.reviewRequired) === true,
    title,
    excerpt: stringValue(row.excerpt) ?? stringValue(row.prompt) ?? "",
    updated_at: stringValue(row.updated_at ?? row.updatedAt),
    folder_name: stringValue(row.folder_name ?? row.folderName),
    parent_session_id: stringValue(row.parent_session_id ?? row.parentSessionId),
    best_match: {
      event_id: null,
      match_source: "session_metadata",
      excerpt: "",
      event_type: null,
    },
    evidence: [],
    session_url: buildSessionSearchUrl({ sessionId }),
  };
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
