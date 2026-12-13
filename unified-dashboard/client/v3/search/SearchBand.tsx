import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  useDashboardStore,
  useUiEventEntryMarker,
  useUiEventTracker,
  type SessionSummary,
} from "@seosoyoung/soul-ui";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  canMoveSearchSession,
  moveSearchMatch,
  moveSearchSession,
  type ChatFocusTarget,
  type SearchResultContext,
} from "@soulstream/search-contract";
import { useSearchSessionStore } from "../../lib/search-session-store";
import { confirmSearchResult } from "./search-confirm";
import { visibleMatches } from "./search-desk-view";
import { MarkedText, MatchSourceLabel } from "./SearchDeskRows";
import "./search-desk.css";

export interface SearchBandActions {
  openSessionById(
    sessionId: string,
    focusEventId: number | null,
    session?: SessionSummary,
    focusTarget?: ChatFocusTarget,
  ): boolean | void | Promise<boolean | void>;
  openSearchList(): void;
  trackUiEvent: ReturnType<typeof useUiEventTracker>;
  markEntry: ReturnType<typeof useUiEventEntryMarker>;
}

const SearchBandContext = createContext<SearchBandActions | null>(null);

export const SearchBandProvider = SearchBandContext.Provider;

export function SearchBand() {
  const { t } = useTranslation();
  const actions = useContext(SearchBandContext);
  const exploration = useSearchSessionStore((state) => state.exploration);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const evidenceTrigger = useRef<HTMLButtonElement>(null);
  const opening = useRef(false);

  const openContext = useCallback(async (context: SearchResultContext) => {
    if (actions === null || exploration === null || opening.current) return;
    opening.current = true;
    try {
      const outcome = confirmSearchResult({
        rows: context.rows,
        rowIndex: context.rowIndex,
        matchIndex: context.matchIndex,
        scope: exploration.scope,
        query: exploration.query,
        flowId: null,
        openSessionById: actions.openSessionById,
        trackUiEvent: actions.trackUiEvent,
        markEntry: actions.markEntry,
      });
      if (outcome === null || !(await outcome.opened)) return;
      useSearchSessionStore.getState().setExploration(exploration.query, exploration.scope, {
        ...context,
        matchIndex: outcome.matchIndex,
      });
    } finally {
      opening.current = false;
    }
  }, [actions, exploration]);

  const row = exploration === null ? undefined : exploration.context.rows[exploration.context.rowIndex];
  const matches = row === undefined || exploration === null ? [] : visibleMatches(row, exploration.scope);
  const matchIndex = Math.min(exploration?.context.matchIndex ?? 0, Math.max(matches.length - 1, 0));
  const currentMatch = matches[matchIndex];

  useEffect(() => {
    if (exploration === null || actions === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[role="dialog"]:not([data-closed]), [role="alertdialog"]:not([data-closed])') !== null) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing = target !== null && target.matches("input, textarea, select, [contenteditable='true']");
      const context = useSearchSessionStore.getState().exploration?.context;
      if (context === undefined) return;
      if (event.altKey && !event.ctrlKey && !event.metaKey
        && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        const typed = typing && target !== null && "value" in target
          && String((target as HTMLInputElement).value).length > 0;
        if (typed) return;
        const direction = event.key === "ArrowUp" ? "previous" : "next";
        if (!canMoveSearchSession(context, direction)) return;
        event.preventDefault();
        void openContext(moveSearchSession(context, direction));
        return;
      }
      if (matches.length <= 1) return;
      const nextMatchKey = event.key === "F3"
        || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g");
      if (!nextMatchKey) return;
      event.preventDefault();
      void openContext(moveSearchMatch(context, event.shiftKey ? "previous" : "next"));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions, exploration, matches.length, openContext]);

  useEffect(() => {
    if (!evidenceOpen) return;
    const close = () => setEvidenceOpen(false);
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [evidenceOpen]);

  if (actions === null || exploration === null || row === undefined) return null;

  const total = exploration.context.rows.length;
  const position = exploration.context.rowIndex + 1;
  const sessionLabel = t("admin.search.bandSessionPosition", { current: position, total });
  const canPrev = canMoveSearchSession(exploration.context, "previous");
  const canNext = canMoveSearchSession(exploration.context, "next");

  const close = () => {
    useSearchSessionStore.getState().endExploration();
    useDashboardStore.getState().clearFocusHighlight();
    const searchButton = document.querySelector<HTMLElement>("[data-v3-global-search]");
    if (searchButton !== null && searchButton.getClientRects().length > 0) searchButton.focus();
  };

  return (
    <div className="search-band-host">
    <div
      className="search-band"
      data-slot="search-band"
      role="region"
      aria-label={t("admin.search.bandLabel")}
    >
      <span className="search-band-query" data-search-band-query="" title={exploration.query}>
        {exploration.query}
      </span>
      <Button
        variant="outline"
        size="sm"
        data-search-band-list=""
        onClick={() => actions.openSearchList()}
      >
        {t("admin.search.bandList")}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        data-search-band-prev=""
        aria-label={t("admin.search.bandPreviousSession")}
        title={t("admin.search.bandPreviousSession")}
        disabled={!canPrev}
        onClick={() => { void openContext(moveSearchSession(exploration.context, "previous")); }}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      {currentMatch?.event_id != null ? (
        <Button
          variant="ghost"
          size="sm"
          className="search-band-position"
          data-search-band-position=""
          onClick={() => { void openContext(exploration.context); }}
        >
          {sessionLabel}
        </Button>
      ) : (
        <span className="search-band-position" data-search-band-position="">{sessionLabel}</span>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        data-search-band-next=""
        aria-label={t("admin.search.bandNextSession")}
        title={t("admin.search.bandNextSession")}
        disabled={!canNext}
        onClick={() => { void openContext(moveSearchSession(exploration.context, "next")); }}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
      {matches.length > 1 ? (
        <Popover open={evidenceOpen} onOpenChange={setEvidenceOpen}>
          <PopoverTrigger
            ref={evidenceTrigger}
            render={<Button
              variant="ghost"
              size="sm"
              className="search-band-position"
              data-search-band-evidence=""
              title={t("admin.search.bandMatchesHeading")}
            />}
          >
            {t("admin.search.bandMatchPosition", { current: matchIndex + 1, total: matches.length })}
          </PopoverTrigger>
          <PopoverPopup
            className="v3-surface search-band-popover"
            align="end"
            finalFocus={evidenceTrigger}
          >
            <h2>{t("admin.search.bandMatchesHeading")}</h2>
            <div className="search-band-matches">
              {matches.map((match, index) => (
                <button
                  key={`${match.event_id ?? "none"}-${index}`}
                  type="button"
                  className="search-band-match"
                  data-search-band-evidence-item=""
                  data-selected={index === matchIndex || undefined}
                  onClick={() => {
                    setEvidenceOpen(false);
                    void openContext({ ...exploration.context, matchIndex: index });
                  }}
                >
                  <MatchSourceLabel match={match} />
                  <span><MarkedText text={match.excerpt} query={exploration.query} /></span>
                </button>
              ))}
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
      <Button
        variant="ghost"
        size="icon-sm"
        data-search-band-close=""
        aria-label={t("admin.search.bandClose")}
        title={t("admin.search.bandClose")}
        onClick={close}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
    </div>
  );
}
