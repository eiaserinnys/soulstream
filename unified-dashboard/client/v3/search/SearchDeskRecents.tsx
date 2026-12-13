import { useTranslation } from "react-i18next";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import { Folder, X } from "lucide-react";
import { RecentSessionRow } from "./SearchDeskRows";
import "./search-desk.css";

export function SearchDeskRecents({
  recentQueries,
  recentSessions,
  cardTitleOf,
  namePending,
  currentFolder,
  folderId,
  folderNameOf,
  onSelectQuery,
  onRemoveQuery,
  onOpenSession,
  onSelectFolder,
}: {
  recentQueries: readonly string[];
  recentSessions: readonly SessionSummary[];
  cardTitleOf(id: string): string | null | undefined;
  namePending(id: string): boolean;
  currentFolder: { id: string; name: string } | undefined;
  folderId: string | null;
  folderNameOf(session: SessionSummary): string | undefined;
  onSelectQuery(query: string): void;
  onRemoveQuery(query: string): void;
  onOpenSession(session: SessionSummary): void;
  onSelectFolder(folderId: string): void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {recentQueries.length > 0 ? (
        <section className="search-desk-recents">
          <h3>{t("admin.search.recents")}</h3>
          <div className="search-desk-recent-queries">
            {recentQueries.slice(0, 8).map((term) => (
              <span key={term} className="search-desk-recent-query" data-search-recent-query="">
                <button type="button" onClick={() => onSelectQuery(term)}>{term}</button>
                <button
                  type="button"
                  aria-label={t("admin.search.recentQueryRemove", { query: term })}
                  onClick={() => onRemoveQuery(term)}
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
              cardTitle={cardTitleOf(session.agentSessionId)}
              namePending={namePending(session.agentSessionId)}
              index={index}
              folderName={folderNameOf(session)}
              onOpen={onOpenSession}
            />
          ))}
        </section>
      ) : null}
      {currentFolder !== undefined && folderId !== currentFolder.id ? (
        <div className="search-desk-current-folder">
          <button
            type="button"
            className="search-desk-chip"
            data-search-current-folder=""
            onClick={() => onSelectFolder(currentFolder.id)}
          >
            <Folder aria-hidden="true" />
            {t("admin.search.currentFolderChip", { name: currentFolder.name })}
          </button>
        </div>
      ) : null}
      {recentQueries.length === 0 && recentSessions.length === 0 ? (
        <p className="search-desk-notice">{t("admin.search.hint")}</p>
      ) : null}
    </>
  );
}
