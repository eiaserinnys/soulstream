import { forwardRef, memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { V3SessionPanel } from "../../v3/V3SessionPanel";
import { PersistentSessionWeeklyUsage } from "../../v3/PersistentSessionWeeklyUsage";
import type { CatalogFolder, SessionReviewAcknowledgeResult, SessionSummary } from "@seosoyoung/soul-ui";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import type { useUsageSummary } from "../../hooks/useUsageSummary";
import { mergeRefs, useObstacleRef } from "./constellation-obstacles";

export interface ConstellationSessionPaneProps {
  sessions: readonly SessionSummary[];
  folders: readonly CatalogFolder[];
  nodeConnectivity: SessionNodeConnectivity;
  activeSessionId: string | null;
  acknowledgedReviewIds: ReadonlySet<string>;
  onAcknowledged(result: SessionReviewAcknowledgeResult): void;
  onOpenSession(session: SessionSummary): void;
  collapsed: boolean;
  onToggleCollapsed(): void;
  usage: ReturnType<typeof useUsageSummary>;
  showUsage: boolean;
  onRetryUsage(): void;
  onNextUsageNode(): void;
}

export const ConstellationSessionPane = memo(forwardRef<HTMLElement, ConstellationSessionPaneProps>(function ConstellationSessionPane({
  sessions,
  folders,
  nodeConnectivity,
  activeSessionId,
  acknowledgedReviewIds,
  onAcknowledged,
  onOpenSession,
  collapsed,
  onToggleCollapsed,
  usage,
  showUsage,
  onRetryUsage,
  onNextUsageNode,
}, ref) {
  const { t } = useTranslation();
  const obstacleRef = useObstacleRef<HTMLElement>();
  const attach = useMemo(() => mergeRefs(ref, obstacleRef), [obstacleRef, ref]);
  return (
    <aside
      ref={attach}
      className={`ci-left${collapsed ? " is-collapsed" : ""}`}
      data-camera-guard
      data-obstacle
      data-testid="ci-ledger"
      aria-label={t("ui.constellationIndex.ledgerTitle")}
    >
      <div className="ci-left-head">
        <button
          type="button"
          className="ci-left-toggle"
          aria-label={collapsed ? t("ui.constellationIndex.showSessions") : t("ui.constellationIndex.hideSessions")}
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
        >
          {collapsed ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronLeft size={16} aria-hidden="true" />}
        </button>
        {!collapsed && <h2>{t("ui.constellationIndex.ledgerTitle")}<span>{sessions.length}</span></h2>}
      </div>
      {!collapsed && (
        <>
          <div className="ci-left-list" data-testid="ci-session-panel-wrap">
            <V3SessionPanel
              sessions={sessions}
              folders={folders}
              nodeConnectivity={nodeConnectivity}
              activeSessionId={activeSessionId}
              acknowledgedReviewIds={acknowledgedReviewIds}
              onOpenSession={onOpenSession}
              onAcknowledged={onAcknowledged}
            />
          </div>
          {showUsage && (
            <div className="ci-left-usage">
              <PersistentSessionWeeklyUsage {...usage} onRetry={onRetryUsage} onNextNode={onNextUsageNode} />
            </div>
          )}
        </>
      )}
    </aside>
  );
}));
