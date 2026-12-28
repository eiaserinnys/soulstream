import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Dialog,
  DialogPopup,
  DialogTitle,
  FrameLoading,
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
  type ChatFocusTarget,
} from "@soulstream/search-contract";
import { useSessionSearch } from "../hooks/useSessionSearch";
import { useSearchSessionStore } from "../lib/search-session-store";
import { EdgeResizer } from "./EdgeResizer";
import { SearchDeskActiveFilters, SearchDeskFilterControl, cloneDefaultFilters } from "./search/SearchDeskFilters";
import { TeamSearch, type TeamNavigation } from "./search/TeamSearch";
import { SearchDeskPreview, type SourceState } from "./search/SearchDeskPreview";
import { SearchDeskRecents } from "./search/SearchDeskRecents";
import { SearchResultRow } from "./search/SearchDeskRows";
import { fetchSessionEventRecord, readSessionEventText } from "./search/search-event";
import { confirmSearchResult } from "./search/search-confirm";
import { visibleMatches } from "./search/search-desk-view";
import { useCompactSearchDesk } from "./search/use-compact-search-desk";
import "./search/search-desk.css";

export interface V3SearchModalProps extends TeamNavigation {
  open: boolean;
  onOpenChange(open: boolean): void;
  sessions: SessionSummary[];
  onOpenSession(
    sessionId: string,
    focusEventId: number | null,
    session?: SessionSummary,
    focusTarget?: ChatFocusTarget,
  ): boolean | void | Promise<boolean | void>;
  onOpened?(): void;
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
  open: visible,
  plannerFolders,
  onOpenTarget,
  onOpenChange,
  sessions,
  onOpenSession,
  onOpened,
  request = fetch,
}: V3SearchModalProps) {
  const { t } = useTranslation();
  const team = useSearchSessionStore(state => state.team);
  const setTeam = useSearchSessionStore(state => state.setTeam);
  const open = visible && !team;
  const catalog = useDashboardStore((state) => state.catalog);
  const selectedFolderId = useDashboardStore((state) => state.selectedFolderId);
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
  const removeRecentQuery = useSearchSessionStore((state) => state.removeRecentQuery);
  const rememberSession = useSearchSessionStore((state) => state.rememberSession);
  const setDeskScrollTop = useSearchSessionStore((state) => state.setDeskScrollTop);

  const {
    loading, searchedFor, expansionPending, expansionFailed, searchStatus, error,
    search, clear, invalidate, supplementSessions, currentSearchFlowId,
  } = useSessionSearch(request);
  const trackUiEvent = useUiEventTracker();
  const markEntry = useUiEventEntryMarker();
  const compact = useCompactSearchDesk();

  const [retentionDays, setRetentionDays] = useState<number | null>(null);
  const [expandedSessions, setExpandedSessions] = useState<readonly string[]>([]);
  const [source, setSource] = useState<SourceState>({ status: "idle" });
  const [split, setSplit] = useState(0);
  const [supplemented, setSupplemented] = useState<Record<string, SessionSummary | null | undefined>>({});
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
  const closedIndex = useRef<number | null>(null);
  const attachList = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    const { context, deskScrollTop } = useSearchSessionStore.getState();
    if (node === null) {
      closedIndex.current = context.rowIndex;
      return;
    }
    node.scrollTop = deskScrollTop;
    if (closedIndex.current !== null && closedIndex.current !== context.rowIndex) {
      requestAnimationFrame(() => node.querySelector(".search-desk-row[data-active] .v3-run-row")?.scrollIntoView?.({ block: "nearest" }));
    }
  }, []);

  const knownSessions = useMemo(() => {
    const map = new Map<string, SessionSummary>();
    for (const session of Object.values(supplemented)) if (session) map.set(session.agentSessionId, session);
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

  const cardTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of context.rows) {
      const title = row.session?.card_title?.trim();
      if (title) map.set(row.session_id, title);
    }
    for (const [sessionId, session] of Object.entries(supplemented)) {
      const title = session?.cardTitle?.trim();
      if (title && !map.has(sessionId)) map.set(sessionId, title);
    }
    return map;
  }, [context.rows, supplemented]);

  const queryChanged = searchedFor?.query !== query;
  const stale = !searchedFor || queryChanged || searchedFor.scope !== scope || searchedFor.filters !== filters;
  const waiting = stale || loading || (expansionPending && !context.rows.length);
  const selectedRow = waiting || error || !query.trim() ? undefined : context.rows[context.rowIndex];
  const focusSearchInput = () => {
    if (!compact) inputRef.current?.focus();
  };
  const retry = () => {
    focusSearchInput();
    void search(query, filters, 20, "typing", scope);
  };
  const selectedMatch = selectedRow === undefined
    ? undefined
    : visibleMatches(selectedRow, scope)[context.matchIndex];
  const searchIncomplete = expansionFailed
    || searchStatus?.search?.status === "partial"
    || searchStatus?.query_expansion?.status === "partial";

  const runSearch = useEffectEvent(() => {
    void search(query, filters, 20, queryChanged ? "typing" : "filter", scope);
  });

  useEffect(() => {
    if (!open || !stale) return;
    setExpandedSessions([]);
    if (listRef.current) listRef.current.scrollTop = 0;
    setDeskScrollTop(0);
    if (!query.trim()) return clear();
    invalidate();
    if (!queryChanged) return runSearch();
    const timer = setTimeout(() => runSearch(), 300);
    return () => clearTimeout(timer);
  }, [open, query, filters, scope, stale, queryChanged, clear, invalidate, setDeskScrollTop]);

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
  }, [selectedRow?.session_id, selectedMatch?.source, selectedMatch?.event_id, query]);

  const previousIndex = useRef(context.rowIndex);
  useEffect(() => {
    if (previousIndex.current !== context.rowIndex && selectedRow) {
      listRef.current?.querySelector(".search-desk-row[data-active] .v3-run-row")?.scrollIntoView?.({ block: "nearest" });
    }
    previousIndex.current = context.rowIndex;
  }, [context.rowIndex, selectedRow]);

  const selectRow = (rowIndex: number) => {
    selectTarget(rowIndex, 0);
    if (compact) confirmRow(rowIndex, 0);
    else inputRef.current?.focus();
  };

  const finishOpen = (opened: ReturnType<V3SearchModalProps["onOpenSession"]>) => {
    void Promise.resolve(opened).then(result => {
      if (result === false) return;
      onOpened?.();
      onOpenChange(false);
    });
  };
  const confirmRow = (rowIndex: number, matchIndex: number) => {
    const row = context.rows[rowIndex];
    const outcome = confirmSearchResult({
      rows: context.rows,
      rowIndex,
      matchIndex,
      scope,
      query,
      flowId: currentSearchFlowId() ?? "unknown",
      knownSession: row === undefined ? undefined : knownSessions.get(row.session_id),
      openSessionById: onOpenSession,
      trackUiEvent,
      markEntry,
    });
    if (outcome === null) return;
    selectTarget(rowIndex, outcome.matchIndex);
    void outcome.opened.then((opened) => {
      if (!opened) return;
      onOpened?.();
      onOpenChange(false);
    });
  };

  const openRecentSession = (session: SessionSummary) => {
    rememberSession(session.agentSessionId);
    const opened = onOpenSession(session.agentSessionId, null, session, "session");
    finishOpen(opened);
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

  const namePending = (id: string) => !knownSessions.has(id) && supplemented[id] === undefined;
  const recentSessions = recentSessionIds.slice(0, 5).map((sessionId) => (
    knownSessions.get(sessionId)
    ?? { agentSessionId: sessionId, status: "unknown", eventCount: 0 } satisfies SessionSummary
  ));

  const showRecents = query.trim().length === 0;
  const supplementRequested = useRef(new Set<string>());
  const requestMissing = useEffectEvent((candidates: readonly string[], includeKnown: boolean) => {
    const knownIds = new Set(knownSessions.keys());
    const missing = candidates.filter(id =>
      (includeKnown || !knownIds.has(id)) && !supplementRequested.current.has(id));
    if (missing.length === 0) return;
    for (const sessionId of missing) supplementRequested.current.add(sessionId);
    if (missing.some(id => supplemented[id] === null)) {
      setSupplemented(current => ({ ...current, ...Object.fromEntries(missing.map(id => [id, undefined])) }));
    }
    const next: Record<string, SessionSummary | null> = Object.fromEntries(missing.map(id => [id, null]));
    void supplementSessions(missing, includeKnown ? new Set<string>() : knownIds).then((records) => {
      for (const record of records) {
        const summary = toSessionSummary(record);
        if (typeof summary.agentSessionId !== "string" || summary.agentSessionId.length === 0) continue;
        next[summary.agentSessionId] = summary;
      }
    }).catch(() => {
      for (const id of missing) supplementRequested.current.delete(id);
    }).finally(() => setSupplemented(current => ({ ...current, ...next })));
  });
  useEffect(() => {
    if (!open) return;
    const candidates = showRecents
      ? recentSessionIds
      : context.rows.filter((row) => row.session === null).map((row) => row.session_id);
    requestMissing(candidates, showRecents);
  }, [open, showRecents, recentSessionIds, context.rows]);
  const folderNameOf = (session: SessionSummary | undefined): string | undefined =>
    catalog?.folders.find((folder) => folder.id === session?.folderId)?.name;
  const currentFolder = catalog?.folders.find((folder) => folder.id === selectedFolderId);
  const showRetention = retentionDays !== null
    && (filters.eventCategories.includes("thinking") || filters.eventCategories.includes("tools"));

  return (
    <Dialog open={visible} onOpenChange={onOpenChange}>
      <DialogPopup showCloseButton={false} className="v3-surface search-desk-dialog">
        <DialogTitle className="sr-only">{t(team ? "admin.search.team.knowledge" : "admin.search.title")}</DialogTitle>
        <div className="search-desk">
          <div className="search-desk-scopes" role="group" aria-label={t("admin.search.team.mode")}>
            <Button variant={team ? "ghost" : "secondary"} aria-pressed={!team} onClick={() => setTeam(false)}>
              {t("admin.search.team.sessions")}
            </Button>
            <Button variant={team ? "secondary" : "ghost"} aria-pressed={team} onClick={() => setTeam(true)}>
              {t("admin.search.team.knowledge")}
            </Button>
          </div>
          {team ? (
            <TeamSearch request={request} compact={compact} plannerFolders={plannerFolders} onOpenTarget={onOpenTarget}
              onOpenSession={onOpenSession} onOpened={onOpened} close={() => onOpenChange(false)} />
          ) : <>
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
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  if (waiting || showRecents) return;
                  if (event.key === "Enter" && error) {
                    event.preventDefault();
                    retry();
                  } else if (event.key === "Enter" && selectedRow !== undefined) {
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
              onChange={setFilters}
              onReset={() => setFilters(cloneDefaultFilters())}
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
            onChange={setFilters}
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
                <SearchDeskRecents
                  recentQueries={recentQueries}
                  recentSessions={recentSessions}
                  cardTitleOf={(sessionId) => cardTitles.get(sessionId)}
                  namePending={namePending}
                  currentFolder={currentFolder}
                  folderId={filters.folderId}
                  folderNameOf={folderNameOf}
                  onSelectQuery={(term) => {
                    setQuery(term);
                    focusSearchInput();
                  }}
                  onRemoveQuery={removeRecentQuery}
                  onOpenSession={openRecentSession}
                  onSelectFolder={(folderId) => setFilters({ folderId })}
                />
              ) : waiting ? (
                <FrameLoading label={t("admin.search.loading")} />
              ) : error !== null ? (
                <div className="search-desk-notice" role="alert">
                  {t("admin.search.retrySearch")}
                  <Button variant="outline" onClick={retry}>{t("admin.search.retry")}</Button>
                </div>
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
                    cardTitle={cardTitles.get(row.session_id)}
                    namePending={row.session === null && namePending(row.session_id)}
                    folderName={folderNameOf(knownSessions.get(row.session_id))}
                    showFolder={filters.folderId === null}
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
              {expansionPending && !showRecents && !waiting ? (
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
            {compact || !selectedRow ? null : (
              <>
                <EdgeResizer
                  testId="search-desk-resizer"
                  label={t("admin.search.listWidth")}
                  values={{ "aria-valuemin": SPLIT_MIN, "aria-valuemax": SPLIT_MAX, "aria-valuenow": split }}
                  onDrag={(percent) => {
                    const width = listRef.current!.parentElement!.clientWidth;
                    const delta = percent * document.documentElement.clientWidth / width;
                    setSplit(current => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, current + delta)));
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    const delta = event.key === "ArrowLeft" ? -2 : 2;
                    setSplit((current) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, current + delta)));
                  }}
                  onReset={() => setSplit(0)}
                />
                <SearchDeskPreview
                  row={selectedRow}
                  query={query}
                  scope={scope}
                  known={knownSessions.get(selectedRow.session_id)}
                  namePending={selectedRow.session === null && namePending(selectedRow.session_id)}
                  folderName={folderNameOf(knownSessions.get(selectedRow.session_id))}
                  matchIndex={context.matchIndex}
                  source={source}
                  onOpen={() => confirmRow(context.rowIndex, context.matchIndex)}
                  onViewSource={() => { void viewSource(); }}
                />
              </>
            )}
          </div>
          </>}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
