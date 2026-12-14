import { useTranslation } from "react-i18next";
import type { MouseEvent } from "react";
import { useSessionMenu, type SessionSummary } from "@seosoyoung/soul-ui";
import type { RunTreeNode } from "./folder-workspace-run-model";
import { SessionRunList } from "./SessionRunList";
import { RunHistoryAutoLoader } from "./RunHistoryAutoLoader";
import "./v3-run-history.css";

function countRuns(tree: readonly RunTreeNode[]): number {
  return tree.reduce((count, node) => count + 1 + countRuns(node.children), 0);
}

export function FolderSessionHistory({
  tree,
  runHistoryTotal,
  runHistoryHasMore,
  runHistoryLoading,
  runHistoryFailed = false,
  activeSessionId,
  onLoadMoreRuns,
  onOpenSession,
}: {
  tree: readonly RunTreeNode[];
  runHistoryTotal: number;
  runHistoryHasMore: boolean;
  runHistoryLoading: boolean;
  runHistoryFailed?: boolean;
  activeSessionId: string | null;
  onLoadMoreRuns(): Promise<void>;
  onOpenSession(session: SessionSummary): void;
}) {
  const shown = countRuns(tree);
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const openSessionMenu = useSessionMenu();
  const openRunContextMenu = (session: SessionSummary, event: MouseEvent<HTMLDivElement>) => {
    openSessionMenu(session.agentSessionId,event);
  };

  return (
    <section className="v3-detail-section v3-runs">
      <div className="v3-detail-section-head">
        <h3>{t("folders.session.history")}</h3><span>{runHistoryTotal > shown ? t("folders.session.partialRuns", { shown: number.format(shown), total: number.format(runHistoryTotal) }) : t("folders.session.runs", { count: shown })}</span>
      </div>
      {shown === 0 ? <p className="v3-detail-empty">{t("folders.session.noRuns")}</p> : null}
      <SessionRunList tree={tree} activeSessionId={activeSessionId}
        onOpenSession={onOpenSession} onContextMenu={openRunContextMenu} />
      <RunHistoryAutoLoader hasMore={runHistoryHasMore} loading={runHistoryLoading}
        failed={runHistoryFailed} onLoadMore={onLoadMoreRuns} testId="v3-run-history-auto-loader" />
    </section>
  );
}

export function getRunSessionRenamePrefill(
  sessions: readonly SessionSummary[],
  sessionId: string,
): string {
  return sessions.find((session) => session.agentSessionId === sessionId)?.displayName ?? "";
}
