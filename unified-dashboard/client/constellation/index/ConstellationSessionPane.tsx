import { forwardRef, memo, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CheckCheck, ChevronLeft, ChevronRight } from "lucide-react";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import { CardRail, focusCardRail, type CardListControl } from "../../v3/CardRail";
import { PersistentSessionWeeklyUsage } from "../../v3/PersistentSessionWeeklyUsage";
import type { useUsageSummary } from "../../hooks/useUsageSummary";
import { mergeRefs, useObstacleRef } from "./constellation-obstacles";

export interface ConstellationSessionPaneProps {
  cardList: CardListControl;
  loading?: boolean;
  collapsed: boolean;
  onToggleCollapsed(): void;
  usage: ReturnType<typeof useUsageSummary>;
  showUsage: boolean;
  onRetryUsage(): void;
  onNextUsageNode(): void;
}

export const ConstellationSessionPane = memo(forwardRef<HTMLElement, ConstellationSessionPaneProps>(function ConstellationSessionPane({
  cardList,
  loading = false,
  collapsed,
  onToggleCollapsed,
  usage,
  showUsage,
  onRetryUsage,
  onNextUsageNode,
}, ref) {
  const { t, i18n } = useTranslation();
  const obstacleRef = useObstacleRef<HTMLElement>();
  const attach = useMemo(() => mergeRefs(ref, obstacleRef), [obstacleRef, ref]);
  const listRef = useRef<HTMLDivElement>(null);
  const count = cardList.cards.length;
  const showList = count > 0 || Boolean(cardList.error);
  const toggleLabel = collapsed ? t("ui.constellationIndex.showSessions") : t("ui.constellationIndex.hideSessions");
  const numbers = new Intl.NumberFormat(i18n.language);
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
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
        >
          {collapsed ? <ChevronRight size={16} aria-hidden="true" /> : (
            <>
              <ChevronLeft size={16} aria-hidden="true" />
              <span className="ci-left-toggle-label">{t("ui.constellationIndex.hideSessions")}</span>
            </>
          )}
        </button>
        {!collapsed && (
          <h2>
            <span className="ci-left-title">{t("ui.constellationIndex.ledgerTitle")}</span>
            <span className="ci-left-count">{numbers.format(count)}</span>
          </h2>
        )}
        {!collapsed && cardList.unreadIds.size > 0 && (
          <DashboardIconCap
            appearance="bare"
            label={t("persistent.rail.markAllRead")}
            onClick={() => {
              cardList.onMarkAllSeen();
              focusCardRail(listRef.current);
            }}
          >
            <CheckCheck className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
          </DashboardIconCap>
        )}
      </div>
      {!collapsed && (
        <>
          <div ref={listRef} className="ci-left-list" data-testid="ci-card-list-wrap">
            {showList
              ? <CardRail {...cardList} headless />
              : <p className="ci-left-state" role="status">{loading ? t("ui.constellationIndex.loading") : t("persistent.tasks.empty")}</p>}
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
