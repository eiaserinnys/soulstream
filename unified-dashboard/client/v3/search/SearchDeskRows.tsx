import { useTranslation } from "react-i18next";
import { Badge, ProfileAvatar, type SessionSummary } from "@seosoyoung/soul-ui";
import { leadSearchExcerpt, splitSearchHighlight, type SearchScope, type SessionSearchMatch, type SessionSearchRow } from "@soulstream/search-contract";
import {
  BookOpen,
  Brain,
  Highlighter,
  ListChecks,
  MessageSquare,
  MessageSquareText,
  UserRound,
  Wrench,
} from "lucide-react";
import { formatTime } from "../CardCheckItemRow";
import { RunRowFrame } from "../RunRowFrame";
import { matchSourceLabelKey, rowExcerpt, rowMeta, rowTitle, visibleMatches } from "./search-desk-view";
import "./search-desk.css";

export function MarkedText({ text, query }: { text: string; query: string }) {
  const fragments = splitSearchHighlight(text, query);
  return (
    <>
      {fragments.map((fragment, index) => fragment.match
        ? <mark key={index}>{fragment.text}</mark>
        : <span key={index}>{fragment.text}</span>)}
    </>
  );
}

function MatchSourceGlyph({ labelKey }: { labelKey: string }) {
  switch (labelKey) {
    case "admin.search.filterCategoryMessages": return <UserRound aria-hidden="true" />;
    case "admin.search.filterCategoryResponses": return <MessageSquare aria-hidden="true" />;
    case "admin.search.filterCategoryThinking": return <Brain aria-hidden="true" />;
    case "admin.search.filterCategoryTools": return <Wrench aria-hidden="true" />;
    case "admin.search.turnSummary": return <ListChecks aria-hidden="true" />;
    case "admin.search.highlight": return <Highlighter aria-hidden="true" />;
    case "admin.search.story": return <BookOpen aria-hidden="true" />;
    case "admin.search.sessionName": return <MessageSquareText aria-hidden="true" />;
    default: return null;
  }
}

export function MatchSourceLabel({ match }: { match: SessionSearchMatch }) {
  const { t } = useTranslation();
  const labelKey = matchSourceLabelKey(match);
  if (labelKey === null) return null;
  return (
    <span className="search-desk-match-type">
      <MatchSourceGlyph labelKey={labelKey} />
      {t(labelKey)}
    </span>
  );
}

export function MatchSourceIcon({ match }: { match: SessionSearchMatch }) {
  const { t } = useTranslation();
  const labelKey = matchSourceLabelKey(match);
  if (labelKey === null) return null;
  return (
    <span
      className="search-desk-source-icon"
      role="img"
      aria-label={t(labelKey)}
      title={t(labelKey)}
    >
      <MatchSourceGlyph labelKey={labelKey} />
    </span>
  );
}

export function SearchResultRow({
  row,
  index,
  query,
  scope,
  known,
  cardTitle,
  namePending,
  folderName,
  showFolder,
  active,
  selectedMatchIndex,
  expanded,
  onSelect,
  onConfirm,
  onConfirmMatch,
  onToggleExpanded,
}: {
  row: SessionSearchRow;
  index: number;
  query: string;
  scope: SearchScope;
  known: SessionSummary | undefined;
  cardTitle: string | null | undefined;
  namePending: boolean;
  folderName: string | undefined;
  showFolder: boolean;
  active: boolean;
  selectedMatchIndex: number;
  expanded: boolean;
  onSelect(index: number): void;
  onConfirm(index: number, matchIndex: number): void;
  onConfirmMatch(index: number, matchIndex: number, match: SessionSearchMatch): void;
  onToggleExpanded(sessionId: string): void;
}) {
  const { t, i18n } = useTranslation();
  const matches = visibleMatches(row, scope);
  const title = rowTitle(row, known, t(namePending ? "admin.search.loadingName" : "admin.search.untitled"));
  const meta = rowMeta(row, known, folderName, showFolder, cardTitle);
  const excerpt = rowExcerpt(row, scope);
  const sourceMatch = matches[0];
  const updatedAt = row.session?.updated_at ?? known?.updatedAt;
  const displayTime = updatedAt ? formatTime(updatedAt, i18n.language) : "";
  const avatarName = row.session?.agent_name ?? known?.agentName ?? title;

  return (
    <div
      className="search-desk-row"
      data-search-row-index={index}
      data-active={active || undefined}
      onDoubleClick={() => onConfirm(index, 0)}
    >
      <RunRowFrame
        active={active}
        avatar={<ProfileAvatar
          role="assistant"
          hasPortrait={Boolean(known?.agentPortraitUrl)}
          portraitUrl={known?.agentPortraitUrl}
          fallbackEmoji={namePending ? "…" : avatarName.slice(0, 1) || "S"}
        />}
        title={<>
          <strong>{title}</strong>
          {row.session?.review_required ? <Badge variant="outline" size="sm">{t("admin.search.reviewRequired")}</Badge> : null}
          {known?.historyArchived ? <Badge variant="outline" size="sm">{t("admin.search.archived")}</Badge> : null}
        </>}
        agentLine={meta || namePending ? <span>{meta || <>&nbsp;</>}</span> : null}
        cardTurn={excerpt
          ? <span className="search-desk-excerpt-line">
            {sourceMatch ? <MatchSourceIcon match={sourceMatch} /> : null}
            <span className="search-desk-excerpt"><MarkedText text={leadSearchExcerpt(excerpt, query)} query={query} /></span>
          </span>
          : null}
        timestamp={displayTime ? { display: displayTime, raw: updatedAt ?? undefined } : undefined}
        status={{ label: "", tone: row.session?.status ?? "completed" }}
        showStatus={false}
        actions={matches.length > 1 && scope !== "sessions" ? [{
          kind: "disclosure" as const,
          expanded,
          label: expanded ? t("admin.search.collapseMatches") : t("admin.search.moreMatches", { count: matches.length - 1 }),
          onAction: () => onToggleExpanded(row.session_id),
        }] : undefined}
        openLabel={title}
        onOpen={() => onSelect(index)}
      />
      {expanded && matches.length > 1 ? (
        <div className="search-desk-matches">
          {matches.slice(1).map((match, offset) => (
            <button
              key={`${match.event_id ?? "none"}-${offset}`}
              type="button"
              data-search-match=""
              data-selected={selectedMatchIndex === offset + 1 || undefined}
              className="search-desk-match"
              onClick={() => onConfirmMatch(index, offset + 1, match)}
            >
              <span><MarkedText text={match.excerpt} query={query} /></span>
              <MatchSourceLabel match={match} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function RecentSessionRow({
  session,
  cardTitle,
  namePending,
  index,
  folderName,
  onOpen,
}: {
  session: SessionSummary;
  cardTitle: string | null | undefined;
  namePending: boolean;
  index: number;
  folderName: string | undefined;
  onOpen(session: SessionSummary): void;
}) {
  const { t } = useTranslation();
  const title = session.displayName?.trim() || t(namePending ? "admin.search.loadingName" : "admin.search.untitled");
  const meta = [cardTitle, session.agentName, folderName].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  ).join(" / ");
  return (
    <div data-search-row-index={index} data-search-recent-session="">
      <RunRowFrame
        avatar={<ProfileAvatar
          role="assistant"
          hasPortrait={Boolean(session.agentPortraitUrl)}
          portraitUrl={session.agentPortraitUrl}
          fallbackEmoji={namePending ? "…" : (session.agentName ?? title).slice(0, 1) || "S"}
        />}
        title={<strong>{title}</strong>}
        agentLine={meta || namePending ? <span>{meta || <>&nbsp;</>}</span> : null}
        status={{ label: "", tone: session.status }}
        showStatus={false}
        openLabel={title}
        onOpen={() => onOpen(session)}
      />
    </div>
  );
}
