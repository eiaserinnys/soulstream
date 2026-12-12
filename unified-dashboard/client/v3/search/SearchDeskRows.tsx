import { useTranslation } from "react-i18next";
import { Badge, ProfileAvatar, type SessionSummary } from "@seosoyoung/soul-ui";
import { splitSearchHighlight, type SearchScope, type SessionSearchMatch, type SessionSearchRow } from "@soulstream/search-contract";
import { RunRowFrame } from "../RunRowFrame";
import { rowExcerpt, rowMeta, rowTitle, visibleMatches } from "./search-desk-view";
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

export function SearchResultRow({
  row,
  index,
  query,
  scope,
  known,
  folderName,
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
  folderName: string | undefined;
  active: boolean;
  selectedMatchIndex: number;
  expanded: boolean;
  onSelect(index: number): void;
  onConfirm(index: number, matchIndex: number): void;
  onConfirmMatch(index: number, matchIndex: number, match: SessionSearchMatch): void;
  onToggleExpanded(sessionId: string): void;
}) {
  const { t } = useTranslation();
  const matches = visibleMatches(row, scope);
  const title = rowTitle(row, known, t("admin.search.untitled"));
  const meta = rowMeta(row, known, folderName);
  const excerpt = rowExcerpt(row, scope);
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
          fallbackEmoji={avatarName.slice(0, 1) || "S"}
        />}
        title={<>
          <strong>{title}</strong>
          {row.session?.review_required ? <Badge variant="outline" size="sm">{t("admin.search.reviewRequired")}</Badge> : null}
        </>}
        agentLine={meta || null}
        cardTurn={excerpt
          ? <span className="search-desk-excerpt"><MarkedText text={excerpt} query={query} /></span>
          : null}
        status={{ label: "", tone: row.session?.status ?? "completed" }}
        showStatus={false}
        actions={matches.length > 1 && scope !== "sessions" ? [{
          kind: "disclosure" as const,
          expanded,
          label: t("admin.search.moreMatches", { count: matches.length - 1 }),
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
              <MarkedText text={match.excerpt} query={query} />
              {match.event_type ? <span className="search-desk-match-type">{match.event_type}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function RecentSessionRow({
  session,
  index,
  onOpen,
}: {
  session: SessionSummary;
  index: number;
  onOpen(session: SessionSummary): void;
}) {
  const { t } = useTranslation();
  const title = session.displayName?.trim() || t("admin.search.untitled");
  const meta = [session.agentName, session.nodeId].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  ).join(" / ");
  return (
    <div data-search-row-index={index} data-search-recent-session="">
      <RunRowFrame
        avatar={<ProfileAvatar
          role="assistant"
          hasPortrait={Boolean(session.agentPortraitUrl)}
          portraitUrl={session.agentPortraitUrl}
          fallbackEmoji={(session.agentName ?? title).slice(0, 1) || "S"}
        />}
        title={<strong>{title}</strong>}
        agentLine={meta || null}
        status={{ label: "", tone: session.status }}
        showStatus={false}
        openLabel={title}
        onOpen={() => onOpen(session)}
      />
    </div>
  );
}
