import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";
import { Button, type SessionSummary } from "@seosoyoung/soul-ui";
import type { SearchScope, SessionSearchRow } from "@soulstream/search-contract";
import { MarkedText, MatchSourceLabel } from "./SearchDeskRows";
import { rowTitle, visibleMatches } from "./search-desk-view";
import "./search-desk.css";

function revealSource(node: HTMLParagraphElement | null) {
  node?.parentElement?.scrollIntoView?.({ block: "start" });
}

export type SourceState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; text: string }
  | { status: "error" };

export function SearchDeskPreview({
  row,
  query,
  scope,
  known,
  namePending,
  folderName,
  matchIndex,
  source,
  onOpen,
  onViewSource,
}: {
  row: SessionSearchRow;
  query: string;
  scope: SearchScope;
  known: SessionSummary | undefined;
  namePending: boolean;
  folderName: string | undefined;
  matchIndex: number;
  source: SourceState;
  onOpen(): void;
  onViewSource(): void;
}) {
  const { t } = useTranslation();
  const title = rowTitle(row, known, t(namePending ? "admin.search.loadingName" : "admin.search.untitled"));
  const matches = visibleMatches(row, scope);
  const selected = matches[matchIndex] ?? matches[0];
  const meta = [row.session?.folder_name ?? folderName, row.session?.agent_name ?? known?.agentName]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" / ");
  const body = matches.length > 0
    ? matches
    : scope !== "sessions" && row.session?.excerpt.trim()
      ? [{ event_id: null, event_type: null, excerpt: row.session.excerpt, source: "session" }]
      : [];

  return (
    <section className="search-desk-preview" aria-label={t("admin.search.preview")}>
      <div>
        {meta ? <p className="search-desk-preview-meta">{meta}</p> : null}
        <h2 data-search-preview-title="">{title}</h2>
        {row.session?.card_title ? (
          <p className="search-desk-preview-card" data-search-preview-card="">{row.session.card_title}</p>
        ) : null}
      </div>
      <div className="search-desk-preview-body" data-v3-selectable-content="true">
        <div className="search-desk-preview-matches">
          {body.map((match, index) => (
            <p key={`${match.event_id ?? "session"}-${index}`} data-search-preview-match="">
              <MatchSourceLabel match={match} />
              <span><MarkedText text={match.excerpt} query={query} /></span>
            </p>
          ))}
        </div>
        <div className="search-desk-preview-source" data-search-source="">
          {selected && source.status !== "idle" ? <MatchSourceLabel match={selected} /> : null}
          {source.status === "loading" ? <p>{t("admin.search.sourceLoading")}</p> : null}
          {source.status === "error" ? <p role="alert">{t("admin.search.sourceError")}</p> : null}
          {source.status === "ready" ? (
            source.text.length > 0
              ? <p ref={revealSource} className="search-desk-source-text"><MarkedText text={source.text} query={query} /></p>
              : <p>{t("admin.search.sourceEmpty")}</p>
          ) : null}
        </div>
      </div>
      <div className="search-desk-preview-actions">
        <Button onClick={onOpen}>
          {t("admin.search.openConversation")}
          <ArrowRight aria-hidden="true" />
        </Button>
        {scope !== "sessions" && <Button variant="outline" disabled={selected?.event_id == null} onClick={onViewSource}>
          {t("admin.search.viewSource")}
        </Button>}
      </div>
    </section>
  );
}
