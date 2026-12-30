import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FrameLoading, type CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import { cardElapsed } from "@seosoyoung/soul-ui/cards/card-display";
import type { OrchestratorNode } from "../store/orchestrator-store";
import { CockpitCardRow } from "./CockpitCardRow";
import { classifyCockpit } from "./cockpit-classification";
import { useCockpitFloor } from "./useCockpitFloor";
import { V3ErrorNotice } from "./V3ErrorNotice";

export interface ManagerCockpitProps {
  cards: readonly CardRow[];
  folders: readonly CatalogFolder[];
  nodes: ReadonlyMap<string, OrchestratorNode>;
  nodeConnectivity: SessionNodeConnectivity;
  aiStatus?: ReactNode;
  loading?: boolean;
  error?: string | null;
  onRetry?(): void;
  expanded?: boolean;
  onOpenCard(cardId: string): void;
  onOpenFolder?(folderId: string): void;
  onInsertRef?(cardNumber: number): void;
}

export function ManagerCockpit({
  cards,
  folders,
  nodes,
  nodeConnectivity,
  aiStatus,
  loading = false,
  error = null,
  onRetry,
  expanded = false,
  onOpenCard,
  onOpenFolder,
  onInsertRef,
}: ManagerCockpitProps) {
  const { t } = useTranslation();
  const [incidentsOpen, setIncidentsOpen] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const retryFocus = useRef(false);
  useEffect(() => {
    if (!retryFocus.current || loading || error) return;
    retryFocus.current = false;
    const target = scrollRef.current?.querySelector<HTMLElement>(".v3-cockpit-row") ?? scrollRef.current;
    target?.focus();
  }, [cards, error, loading]);
  const result = classifyCockpit(cards, folders, nodeConnectivity);
  const activeCards = cards.filter(card => !card.archived && !["done", "cancelled", "on_hold"].includes(card.status));
  const doneCards = cards.filter(card => !card.archived && card.status === "done");
  const nodeIds = new Set<string>(nodes.keys());
  for (const card of activeCards) {
    const id = card.assigneeAgent?.nodeId ?? card.nodeId;
    if (id) nodeIds.add(id);
  }
  const connectedCount = nodeConnectivity.ready
    ? [...nodeIds].filter(id => nodeConnectivity.connectedNodeIds.has(id)).length
    : [...nodes.values()].filter(node => node.status === "connected" && nodeIds.has(node.nodeId)).length;
  const totalCount = nodeIds.size;
  const disconnectedVisible = totalCount - connectedCount;

  const shownIncidents = incidentsOpen ? result.incidents : result.incidents.slice(0, 1);
  const restIncidents = result.incidents.length - 1;
  const zones = [
    { key: "ask", title: t("cards.cockpit.ask"), cards: result.ask },
    { key: "accept", title: t("cards.cockpit.accept"), cards: result.accept },
    { key: "blocked", title: t("cards.cockpit.blocked"), cards: result.blocked },
  ];
  const hasAny = result.incidents.length > 0
    || result.ask.length > 0
    || result.accept.length > 0
    || result.blocked.length > 0;

  const showIncident = !error && !loading && result.incidents.length > 0;
  useCockpitFloor(rootRef, `${showIncident}:${incidentsOpen}:${error ? "e" : loading ? "l" : expanded ? "x" : "s"}:${hasAny}:${result.incidents[0]?.id ?? ""}`);

  return <section ref={rootRef} className="v3-cockpit" aria-label={t("cards.cockpit.title")} data-expanded={expanded ? "true" : undefined}>
    <div
      className="v3-cockpit-status"
      data-testid="cockpit-status-bar"
      data-connected={String(connectedCount)}
      data-total={String(totalCount)}
      data-active-cards={String(activeCards.length)}
      data-done-cards={String(doneCards.length)}
    >
      <span className="v3-cockpit-status-nodes">
        <span className="v3-cockpit-node-dots" aria-hidden="true">
          {Array.from({ length: Math.min(totalCount, 12) }, (_, index) => <i key={index} data-down={index >= connectedCount ? "true" : undefined} />)}
        </span>
        {t("cards.cockpit.nodeStatus", { connected: connectedCount, total: totalCount })}
      </span>
      {aiStatus}
      {disconnectedVisible > 0 ? <span className="v3-cockpit-status-down">{t("cards.cockpit.nodeDisconnected", { count: disconnectedVisible })}</span> : null}
      {!loading && !error ? <span className="v3-cockpit-status-cards">{t("cards.cockpit.cardSummary", { active: activeCards.length, done: doneCards.length })}</span> : null}
    </div>
    {showIncident ? <section className="v3-cockpit-incident" aria-label={t("cards.cockpit.incident")}>
      <div className="v3-cockpit-incident-head">
        <span className="v3-cockpit-incident-mark" aria-hidden="true" />
        <span>{t("cards.cockpit.incident")}</span>
        {restIncidents > 0 ? <button type="button" className="v3-cockpit-more" aria-expanded={incidentsOpen}
          onClick={() => setIncidentsOpen(value => !value)}>
          {incidentsOpen ? t("cards.cockpit.collapse") : t("cards.cockpit.more", { count: restIncidents })}
        </button> : null}
      </div>
      <div className="v3-cockpit-rows">
        {shownIncidents.map(card => <CockpitCardRow key={card.id} card={card} folders={folders} showFolderChip onInsertRef={onInsertRef} onOpen={() => onOpenCard(card.id)} compact={expanded} />)}
      </div>
    </section> : null}
    {error ? <div className="v3-cockpit-error">
        <V3ErrorNotice message={t("cards.cockpit.loadError")} detail={error} onRetry={onRetry ? () => { retryFocus.current = true; onRetry(); } : undefined} retryLabel={t("cards.reload")} />
      </div>
      : loading ? <div className="v3-cockpit-loading"><FrameLoading label={t("cards.loadingCards")} /></div>
      : expanded ? null
      : <div className="v3-cockpit-scroll" ref={scrollRef} tabIndex={-1} data-testid="cockpit-scroll">
        {zones.map(zone => zone.cards.length === 0 ? null : <section key={zone.key} className="v3-cockpit-section" data-section={zone.key} aria-label={zone.title}>
          <div className="v3-cockpit-section-head"><h2>{zone.title}</h2><span className="v3-cockpit-section-count">{zone.cards.length}</span></div>
          <div className="v3-cockpit-rows">
            {zone.cards.map(card => <CockpitCardRow key={card.id} card={card} folders={folders} showFolderChip onInsertRef={onInsertRef} onOpen={() => onOpenCard(card.id)} />)}
          </div>
        </section>)}
        {result.folders.length > 0 ? <section className="v3-cockpit-section" data-section="folders" aria-label={t("cards.cockpit.folders")}>
          <div className="v3-cockpit-section-head"><h2>{t("cards.cockpit.folders")}</h2></div>
          <div className="v3-cockpit-folders">
            {result.folders.map(folder => {
              const done = folder.latestDone;
              return <button key={folder.folderId} type="button" className="v3-cockpit-folder-row" data-testid="cockpit-folder-row"
                data-folder-id={folder.folderId}
                data-progress-count={String(folder.inProgress.length)}
                data-waiting-count={String(folder.waiting.length)}
                onClick={() => onOpenFolder?.(folder.folderId)}>
                <span className="v3-cockpit-folder-name">{folder.folderName}</span>
                <span className="v3-cockpit-folder-counts">
                  <span>{t("cards.cockpit.inProgress", { count: folder.inProgress.length })}</span>
                  <span>{t("cards.cockpit.waiting", { count: folder.waiting.length })}</span>
                </span>
                {done ? <span className="v3-cockpit-folder-last">
                  {done.number == null ? null : <span className="v3-cockpit-folder-last-no">#{done.number}</span>}
                  <span className="v3-cockpit-folder-last-title">{done.title}</span>
                  <time className="v3-cockpit-folder-last-time" dateTime={done.completedAt ?? done.statusChangedAt ?? done.updatedAt}>{cardElapsed(done.completedAt ?? done.statusChangedAt ?? done.updatedAt, t)}</time>
                </span> : null}
              </button>;
            })}
          </div>
        </section> : null}
        {!hasAny ? <p className="v3-cockpit-empty" data-testid="cockpit-empty">{t("cards.cockpit.empty")}</p> : null}
      </div>}
  </section>;
}
