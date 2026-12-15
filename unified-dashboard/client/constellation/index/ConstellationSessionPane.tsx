import { forwardRef, memo, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CheckCheck, ChevronLeft, ChevronRight } from "lucide-react";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import { CardRail, focusCardRail, type CardListControl } from "../../v3/CardRail";
import { mapCardState } from "./adapter";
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
  unread?: boolean;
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
  unread = false,
}, ref) {
  const { t, i18n } = useTranslation();
  const obstacleRef = useObstacleRef<HTMLElement>();
  const attach = useMemo(() => mergeRefs(ref, obstacleRef), [obstacleRef, ref]);
  const listRef = useRef<HTMLDivElement>(null);
  const count = cardList.cards.length;
  const hideCount = loading || Boolean(cardList.error);
  const showList = !cardList.error && count > 0;
  const showSkeleton = loading && count === 0 && !cardList.error;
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
          {collapsed && unread && <span className="v3-card-unread-dot" data-testid="ci-unread-dot" role="img" aria-label={t("persistent.rail.unread")} />}
        </button>
        {!collapsed && (
          <h2>
            <span className="ci-left-title">{t("ui.constellationIndex.ledgerTitle")}</span>
            {!hideCount && <span className="ci-left-count">{numbers.format(count)}</span>}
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
            {showSkeleton ? (
              <div className="ci-left-skeleton" aria-hidden="true">
                {[0, 1, 2, 3].map((index) => (
                  <div key={index} className="ci-left-skeleton-row">
                    <span className="ci-left-skeleton-avatar" />
                    <span className="ci-left-skeleton-lines">
                      <span className="ci-left-skeleton-title" />
                      <span className="ci-left-skeleton-now" />
                    </span>
                  </div>
                ))}
              </div>
            ) : showList
              ? <CardRail {...cardList} headless statusMark={(card) => mapCardState(card.status, card.blockedKind)} />
              : null}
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
