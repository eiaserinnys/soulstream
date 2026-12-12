import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  DialogPopup,
  DialogTitle,
  Input,
  applyCatalogSessionDisplayName,
  toSessionSummary,
  useDashboardStore,
  useUiEventEntryMarker,
  useUiEventTracker,
  type SessionSummary,
} from "@seosoyoung/soul-ui";
import { Search, X } from "lucide-react";
import {
  resolveSearchChatFocus,
  type ChatFocusTarget,
  type SearchFilters,
} from "@soulstream/search-contract";
import { useSessionSearch } from "../hooks/useSessionSearch";
import { useSearchSessionStore } from "../lib/search-session-store";
import { EdgeResizer } from "./EdgeResizer";
import { SearchDeskActiveFilters, SearchDeskFilterControl, cloneDefaultFilters } from "./search/SearchDeskFilters";
import { SearchDeskPreview, type SourceState } from "./search/SearchDeskPreview";
import { RecentSessionRow, SearchResultRow } from "./search/SearchDeskRows";
import { fetchSessionEventRecord, readSessionEventText } from "./search/search-event";
import { visibleMatches } from "./search/search-desk-view";
import { useCompactSearchDesk } from "./search/use-compact-search-desk";
import "./search/search-desk.css";

export interface V3SearchModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  sessions: SessionSummary[];
  onOpenSession(
    sessionId: string,
    focusEventId: number | null,
    session?: SessionSummary,
    focusTarget?: ChatFocusTarget,
  ): boolean | void | Promise<boolean | void>;
  request?: typeof fetch;
}

const SPLIT_MIN = -10;
const SPLIT_MAX = 20;

function readRetentionDays(payload: unknown): number | null {
  if (payload === null || typeof payload !== "object") return null;
  const body = payload as { toolIndexRetentionDays?: unknown; value?: { toolIndexRetentionDays?: unknown } | null };
  if (typeof body.toolIndexRetentionDays === "number" && Number.isFinite(body.toolIndexRetentionDays)) {
    return body.toolIndexRetentionDays;
  }
  const nested = body.value?.toolIndexRetentionDays;
  return typeof nested === "number" && Number.isFinite(nested) ? nested : null;
}

export function V3SearchModal({
  open,
  onOpenChange,
  sessions,
  onOpenSession,
  request = fetch,
}: V3SearchModalProps) {
  const { t } = useTranslation();
  const catalog = useDashboardStore((state) => state.catalog);
  const scope = useSearchSessionStore((state) => state.scope);
  const filters = useSearchSessionStore((state) => state.filters);
  const query = useSearchSessionStore((state) => state.query);
  const context = useSearchSessionStore((state) => state.context);
  const recentQueries = useSearchSessionStore((state) => state.recentQueries);
  const recentSessionIds = useSearchSessionStore((state) => state.recentSessionIds);
  const setQuery = useSearchSessionStore((state) => state.setQuery);
  const setScope = useSearchSessionStore((state) => state.setScope);
  const setFilters = useSearchSessionStore((state) => state.setFilters);
  const selectTarget = useSearchSessionStore((state) => state.selectTarget);
  const rememberQuery = useSearchSessionStore((state) => state.rememberQuery);
  const removeRecentQuery = useSearchSessionStore((state) => state.removeRecentQuery);
  const rememberSession = useSearchSessionStore((state) => state.rememberSession);
  const setDeskScrollTop = useSearchSessionStore((state) => state.setDeskScrollTop);

  const {
    loading,
    expansionPending,
    expansionFailed,
    searchStatus,
    error,
    search,
    clear,
    supplementSessions,
    currentSearchFlowId,
  } = useSessionSearch(request);
  const trackUiEvent = useUiEventTracker();
  const markEntry = useUiEventEntryMarker();
  const compact = useCompactSearchDesk();

  const [retentionDays, setRetentionDays] = useState<number | null>(null);
  const [expandedSessions, setExpandedSessions] = useState<readonly string[]>([]);
  const [source, setSource] = useState<SourceState>({ status: "idle" });
  const [split, setSplit] = useState(0);
  const [supplemented, setSupplemented] = useState<Record<string, SessionSummary>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const sourceSequence = useRef(0);
  const selectOnMount = useRef(false);
  if (open) selectOnMount.current = true;
  const attachInput = useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node;
    if (node === null || !selectOnMount.current) return;
    selectOnMount.current = false;
    setTimeout(() => {
      if (!node.isConnected) return;
      node.focus();
      node.select();
    }, 0);
  }, []);
  const attachList = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    if (node !== null) node.scrollTop = useSearchSessionStore.getState().deskScrollTop;
  }, []);

  const knownSessions = useMemo(() => {
    const map = new Map<string, SessionSummary>();
    for (const session of Object.values(supplemented)) map.set(session.agentSessionId, session);
    for (const session of catalog?.sessionList ?? []) map.set(session.agentSessionId, session);
    for (const session of sessions) map.set(session.agentSessionId, session);
    for (const [sessionId, assignment] of Object.entries(catalog?.sessions ?? {})) {
      const base = map.get(sessionId);
      if (base === undefined || assignment === undefined) continue;
      map.set(sessionId, applyCatalogSessionDisplayName(
        { ...base, folderId: assignment.folderId ?? base.folderId },
        assignment,
      ));
    }
    return map;
  }, [catalog, sessions, supplemented]);

  const selectedRow = context.rows[context.rowIndex];
  const selectedMatch = selectedRow === undefined
    ? undefined
    : visibleMatches(selectedRow, scope)[context.matchIndex];
  const searchIncomplete = expansionFailed
    || searchStatus?.search?.status === "partial"
    || searchStatus?.query_expansion?.status === "partial";

  const searchedState = useRef({ query, filters, scope });
  const latestSearch = useRef(search);
  latestSearch.current = search;
  const latestClear = useRef(clear);
  latestClear.current = clear;

  useEffect(() => {
    const previous = searchedState.current;
    const queryChanged = previous.query !== query;
    const filtersChanged = previous.filters !== filters;
    const scopeChanged = previous.scope !== scope;
    searchedState.current = { query, filters, scope };
    if (!open || (!queryChanged && !filtersChanged && !scopeChanged)) return;
    const run = () => {
      if (query.trim()) {
        void latestSearch.current(query, filters, 20, queryChanged ? "typing" : "filter", scope);
      } else {
        latestClear.current();
      }
    };
    if (!queryChanged) {
      run();
      return;
    }
    const timer = setTimeout(run, 300);
    return () => clearTimeout(timer);
  }, [open, query, filters, scope]);

  useEffect(() => {
    if (!open) {
      setRetentionDays(null);
      return;
    }
    const controller = new AbortController();
    void request("/api/admin/settings/search-index-retention", {
      credentials: "include",
      signal: controller.signal,
    })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        if (!controller.signal.aborted) setRetentionDays(readRetentionDays(payload));
      })
      .catch(() => {
        if (!controller.signal.aborted) setRetentionDays(null);
      });
    return () => controller.abort();
  }, [open, request]);

  useEffect(() => {
    sourceSequence.current += 1;
    setSource({ status: "idle" });
  }, [context.rowIndex, context.matchIndex, query]);

  const selectRow = (rowIndex: number) => {
    selectTarget(rowIndex, 0);
    if (compact) confirmRow(rowIndex, 0);
  };

  const confirmRow = (rowIndex: number, matchIndex: number) => {
    const row = context.rows[rowIndex];
    if (row === undefined) return;
    const rowMatches = visibleMatches(row, scope);
    const match = rowMatches[matchIndex] ?? rowMatches[0];
    selectTarget(rowIndex, match === undefined ? 0 : matchIndex);
    rememberQuery(query);
    rememberSession(row.session_id);
    const focus = resolveSearchChatFocus(match?.event_id ?? null, match?.event_type ?? "");
    trackUiEvent("search_result_open", {
      flowId: currentSearchFlowId() ?? "unknown",
      target: { kind: "session", id: row.session_id },
      attrs: {
        rank: rowIndex + 1,
        resultKind: "session",
        matchSource: match?.source ?? "session",
      },
    });
    markEntry("search");
    const opened = onOpenSession(
      row.session_id,
      focus.eventId,
      knownSessions.get(row.session_id),
      focus.target,
    );
    void Promise.resolve(opened).then((result) => {
      if (result !== false) onOpenChange(false);
    });
  };

  const openRecentSession = (session: SessionSummary) => {
    rememberSession(session.agentSessionId);
    const opened = onOpenSession(session.agentSessionId, null, session, "session");
    void Promise.resolve(opened).then((result) => {
      if (result !== false) onOpenChange(false);
    });
  };

  const viewSource = async () => {
    if (selectedRow === undefined || selectedMatch?.event_id == null) return;
    const sequence = ++sourceSequence.current;
    setSource({ status: "loading" });
    try {
      const record = await fetchSessionEventRecord(
        request,
        selectedRow.session_id,
        selectedMatch.event_id,
      );
      if (sequence !== sourceSequence.current) return;
      setSource({ status: "ready", text: readSessionEventText(record.event) });
    } catch {
      if (sequence !== sourceSequence.current) return;
      setSource({ status: "error" });
    }
  };

  const changeFilters = (update: Partial<SearchFilters>) => setFilters(update);

  const recentSessions = recentSessionIds.slice(0, 5).map((sessionId) => (
    knownSessions.get(sessionId)
    ?? { agentSessionId: sessionId, status: "unknown", eventCount: 0 } satisfies SessionSummary
  ));

  const showRecents = query.trim().length === 0;
  const supplementRequested = useRef(new Set<string>());
  useEffect(() => {
    if (!open) return;
    const knownIds = new Set(knownSessions.keys());
    const candidates = showRecents
      ? recentSessionIds
      : context.rows.filter((row) => row.session === null).map((row) => row.session_id);
    const missing = candidates.filter(
      (sessionId) => !knownIds.has(sessionId) && !supplementRequested.current.has(sessionId),
    );
    if (missing.length === 0) return;
    for (const sessionId of missing) supplementRequested.current.add(sessionId);
    let cancelled = false;
    void supplementSessions(missing, knownIds).then((records) => {
      if (cancelled) return;
      const next: Record<string, SessionSummary> = {};
      for (const record of records) {
        const summary = toSessionSummary(record);
        if (typeof summary.agentSessionId !== "string" || summary.agentSessionId.length === 0) continue;
        next[summary.agentSessionId] = summary;
      }
      if (Object.keys(next).length > 0) setSupplemented((current) => ({ ...current, ...next }));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [open, showRecents, recentSessionIds, context.rows, knownSessions, supplementSessions]);
  const folderNameOf = (session: SessionSummary | undefined): string | undefined =>
    catalog?.folders.find((folder) => folder.id === session?.folderId)?.name;
  const showRetention = retentionDays !== null
    && (filters.eventCategories.includes("thinking") || filters.eventCategories.includes("tools"));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup showCloseButton={false} className="v3-surface search-desk-dialog">
        <DialogTitle className="sr-only">{t("admin.search.title")}</DialogTitle>
        <div className="search-desk">
          <div className="search-desk-controls">
            <div className="search-desk-input">
              <Search aria-hidden="true" />
              <Input
                unstyled
                ref={attachInput}
                value={query}
                placeholder={t("admin.search.placeholder")}
                aria-label={t("admin.search.placeholder")}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter" && selectedRow !== undefined) {
                    event.preventDefault();
                    confirmRow(context.rowIndex, context.matchIndex);
                  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    if (context.rows.length === 0) return;
                    event.preventDefault();
                    const delta = event.key === "ArrowDown" ? 1 : -1;
                    const next = Math.min(Math.max(context.rowIndex + delta, 0), context.rows.length - 1);
                    selectTarget(next, 0);
                  }
                }}
              />
              {query.length > 0 ? (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("admin.search.clearQuery")}
                  onClick={() => {
                    setQuery("");
                    inputRef.current?.focus();
                  }}
                >
                  <X aria-hidden="true" />
                </Button>
              ) : null}
            </div>
            <SearchDeskFilterControl
              scope={scope}
              filters={filters}
              catalog={catalog}
              onChange={changeFilters}
              onReset={() => changeFilters(cloneDefaultFilters())}
            />
          </div>
          <div className="search-desk-scopes" role="group" aria-label={t("admin.search.scopeLabel")}>
            {([
              ["all", "admin.search.scopeAll"],
              ["sessions", "admin.search.scopeNames"],
              ["messages", "admin.search.scopeMessages"],
            ] as const).map(([value, labelKey]) => (
              <Button
                key={value}
                variant={scope === value ? "secondary" : "ghost"}
                aria-pressed={scope === value}
                onClick={() => setScope(value)}
              >
                {t(labelKey)}
              </Button>
            ))}
          </div>
          <SearchDeskActiveFilters
            scope={scope}
            filters={filters}
            catalog={catalog}
            onChange={changeFilters}
          />
          <div
            className="search-desk-body"
            data-compact={compact || undefined}
            style={{ "--search-desk-split": `${split}%` } as CSSProperties}
          >
            <div
              className="search-desk-list"
              ref={attachList}
              onScroll={(event) => setDeskScrollTop(event.currentTarget.scrollTop)}
            >
              {showRecents ? (
                <>
                  {recentQueries.length > 0 ? (
                    <section className="search-desk-recents">
                      <h3>{t("admin.search.recents")}</h3>
                      <div className="search-desk-recent-queries">
                        {recentQueries.slice(0, 8).map((term) => (
                          <span key={term} className="search-desk-recent-query" data-search-recent-query="">
                            <button type="button" onClick={() => setQuery(term)}>{term}</button>
                            <button
                              type="button"
                              aria-label={t("admin.search.recentQueryRemove", { query: term })}
                              onClick={() => removeRecentQuery(term)}
                            >
                              <X aria-hidden="true" />
                            </button>
                          </span>
                        ))}
                      </div>
                    </section>
                  ) : null}
                  {recentSessions.length > 0 ? (
                    <section className="search-desk-recents" data-search-recent-sessions="">
                      <h3>{t("admin.search.recentSessions")}</h3>
                      {recentSessions.map((session, index) => (
                        <RecentSessionRow
                          key={session.agentSessionId}
                          session={session}
                          index={index}
                          onOpen={openRecentSession}
                        />
                      ))}
                    </section>
                  ) : null}
                  {recentQueries.length === 0 && recentSessions.length === 0 ? (
                    <p className="search-desk-notice">{t("admin.search.hint")}</p>
                  ) : null}
                </>
              ) : error !== null ? (
                <p className="search-desk-notice" role="alert">{t("admin.search.retrySearch")}</p>
              ) : loading && context.rows.length === 0 ? (
                <p className="search-desk-notice">{t("admin.search.loading")}</p>
              ) : context.rows.length === 0 ? (
                <p className="search-desk-notice">{t("admin.search.empty")}</p>
              ) : (
                context.rows.map((row, index) => (
                  <SearchResultRow
                    key={row.session_id}
                    row={row}
                    index={index}
                    query={query}
                    scope={scope}
                    known={knownSessions.get(row.session_id)}
                    folderName={folderNameOf(knownSessions.get(row.session_id))}
                    active={index === context.rowIndex}
                    selectedMatchIndex={index === context.rowIndex ? context.matchIndex : 0}
                    expanded={expandedSessions.includes(row.session_id)}
                    onSelect={selectRow}
                    onConfirm={(rowIndex, matchIndex) => {
                      if (!compact) confirmRow(rowIndex, matchIndex);
                    }}
                    onConfirmMatch={(rowIndex, matchIndex) => confirmRow(rowIndex, matchIndex)}
                    onToggleExpanded={(sessionId) => setExpandedSessions((current) => current.includes(sessionId)
                      ? current.filter((item) => item !== sessionId)
                      : [...current, sessionId])}
                  />
                ))
              )}
              {searchIncomplete && !showRecents ? (
                <p className="search-desk-notice">{t("admin.search.lexicalTimeout")}</p>
              ) : null}
              {expansionPending && !showRecents ? (
                <p className="search-desk-notice">{t("admin.search.expanding")}</p>
              ) : null}
              {showRetention ? (
                <p className="search-desk-notice" data-search-retention-notice="">
                  {filters.eventCategories.includes("thinking")
                    ? t("admin.search.toolRetentionNotice", { days: retentionDays })
                    : t("admin.search.toolRetentionNoticeTools", { days: retentionDays })}
                </p>
              ) : null}
            </div>
            {compact ? null : (
              <>
                <EdgeResizer
                  testId="search-desk-resizer"
                  label={t("admin.search.listWidth")}
                  values={{ "aria-valuemin": SPLIT_MIN, "aria-valuemax": SPLIT_MAX, "aria-valuenow": split }}
                  onDrag={(deltaPercent) => setSplit((current) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, current + deltaPercent)))}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    const delta = event.key === "ArrowLeft" ? -2 : 2;
                    setSplit((current) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, current + delta)));
                  }}
                  onReset={() => setSplit(0)}
                />
                {selectedRow !== undefined ? (
                  <SearchDeskPreview
                    row={selectedRow}
                    query={query}
                    scope={scope}
                    known={knownSessions.get(selectedRow.session_id)}
                    folderName={folderNameOf(knownSessions.get(selectedRow.session_id))}
                    matchIndex={context.matchIndex}
                    source={source}
                    onOpen={() => confirmRow(context.rowIndex, context.matchIndex)}
                    onViewSource={() => { void viewSource(); }}
                  />
                ) : null}
              </>
            )}
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
