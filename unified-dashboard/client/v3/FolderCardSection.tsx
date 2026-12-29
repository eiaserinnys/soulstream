import { folderRights, useFolderLevels } from "./folder-rights";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DashboardIconCap, FrameLoading, type CatalogFolder } from "@seosoyoung/soul-ui";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { cardElapsed, cardStatusLabel } from "@seosoyoung/soul-ui/cards/card-display";
import { completedBounds, completedPeriodLabel, completedPeriods } from "@seosoyoung/soul-ui/cards/completed-cards";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { CardCreateDialog } from "./CardCreateDialog";
import { CockpitCardRow } from "./CockpitCardRow";
import { classifyFolderCards } from "./cockpit-classification";
import { useCardMembership, type MembershipLoader } from "./use-card-membership";
import { useCompletedCards, type CompletedPageLoader } from "./use-completed-cards";
import { useCardNavigation } from "./card-navigation";
import { V3ErrorNotice } from "./V3ErrorNotice";

const EMPTY_CONNECTIVITY: SessionNodeConnectivity = { ready: false, connectedNodeIds: new Set() };
const DISPLAY_PERIODS = completedPeriods.filter(option => option.value !== "custom");

function completedTime(card: CardRow): number {
  const parsed = Date.parse(card.completedAt ?? card.statusChangedAt ?? card.updatedAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

function completedTimestamp(card: CardRow): string {
  return card.completedAt ?? card.statusChangedAt ?? card.updatedAt;
}

function combineCompleted(doneCards: readonly CardRow[], cancelledCards: readonly CardRow[]): CardRow[] {
  const byId = new Map<string, CardRow>();
  for (const card of doneCards) {
    if (!card.archived) byId.set(card.id, card);
  }
  for (const card of cancelledCards) {
    if (!card.archived && !byId.has(card.id)) byId.set(card.id, card);
  }
  return [...byId.values()].sort((left, right) => completedTime(right) - completedTime(left));
}

export function FolderCardSection({
  folderId,
  folders = [],
  nodeConnectivity = EMPTY_CONNECTIVITY,
  loaders,
}: {
  folderId: string;
  folders?: readonly CatalogFolder[];
  nodeConnectivity?: SessionNodeConnectivity;
  loaders?: { membership?: MembershipLoader; completed?: CompletedPageLoader };
}) {
  const { t, i18n } = useTranslation();
  const sectionId = useId();
  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const [adding, setAdding] = useState(false);
  const canCreate = folderRights(useFolderLevels(), folderId).use;
  const [createdIds, setCreatedIds] = useState<string[]>([]);
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [completedOpen, setCompletedOpen] = useState(true);
  const openedCard = useRef<{ cardId: string; row: HTMLElement | null } | null>(null);
  const activeCardId = useCardNavigation(state => state.cardId);

  const membership = useCardMembership(folderId, createdIds, true, false, loaders?.membership);
  const completed = useCompletedCards(folderId, includeCompleted, loaders?.completed);
  const classification = classifyFolderCards(membership.cards, nodeConnectivity);
  const activeCount = classification.incidents.length
    + classification.ask.length
    + classification.accept.length
    + classification.blocked.length
    + classification.work.length;
  const hasActiveCards = activeCount > 0;

  const bounds = completedBounds(completed.period, completed.start, completed.end, Date.now());
  const cancelledCards = membership.cards.filter(card => {
    if (card.archived || card.status !== "cancelled") return false;
    if (!bounds) return false;
    if (bounds.completedFrom && completedTime(card) < Date.parse(bounds.completedFrom)) return false;
    if (bounds.completedBefore && completedTime(card) > Date.parse(bounds.completedBefore)) return false;
    return true;
  });
  const completedRows = completed.loaded ? combineCompleted(completed.cards, cancelledCards) : [];

  const activeGroups = [
    { key: "ask", title: t("cards.cockpit.ask"), cards: classification.ask },
    { key: "accept", title: t("cards.cockpit.accept"), cards: classification.accept },
    { key: "blocked", title: t("cards.cockpit.blocked"), cards: classification.blocked },
    { key: "work", title: t("folders.cards.workGroup"), cards: classification.work },
  ];

  const openCard = (cardId: string, row: HTMLElement | null) => {
    openedCard.current = { cardId, row };
    useCardNavigation.getState().open(cardId);
  };

  useEffect(() => {
    if (activeCardId !== null) return;
    const opened = openedCard.current;
    if (!opened) return;
    openedCard.current = null;
    if (opened.row?.isConnected) opened.row.focus({ preventScroll: true });
  }, [activeCardId]);

  const toggleIncludeCompleted = () => {
    if (includeCompleted) {
      setIncludeCompleted(false);
      return;
    }
    setCompletedOpen(true);
    setIncludeCompleted(true);
  };

  return <div className="v3-folder-cards" data-testid="folder-card-section">
    <div className="v3-detail-section-head v3-folder-cards-head">
      <h3>{t("folders.sections.cards")}</h3>
      {!membership.loading ? <span className="v3-folder-cards-count" data-testid="folder-card-active-count">
        {t("folders.cards.activeCount", { total: number.format(activeCount) })}
      </span> : null}
      <span className="v3-spacer" />
      <button
        type="button"
        role="switch"
        aria-checked={includeCompleted}
        className="v3-folder-completed-switch"
        onClick={toggleIncludeCompleted}
      >
        <span className="v3-folder-completed-track" aria-hidden="true"><i /></span>
        {t("folders.cards.includeCompleted")}
      </button>
      {canCreate && <DashboardIconCap size="small" label={t("folders.cards.new")} onClick={() => setAdding(true)}>
        <Plus className="h-4 w-4" aria-hidden="true" />
      </DashboardIconCap>}
    </div>
    {canCreate && adding ? <CardCreateDialog
      folders={folders}
      initialFolderId={folderId}
      onCreated={id => setCreatedIds(ids => [...ids, id])}
      onClose={() => setAdding(false)}
    /> : null}

    {membership.error ? <V3ErrorNotice
      message={t("folders.cards.loadError")}
      detail={membership.error}
      onRetry={membership.retry}
    /> : null}

    {membership.loading ? (membership.error ? null : <div className="v3-folder-cards-loading">
      <FrameLoading inline label={t("folders.cards.loading")} />
    </div>) : <>
      {classification.incidents.length > 0 ? <section className="v3-cockpit-incident" data-group="incidents" aria-label={t("cards.cockpit.incident")}>
        <div className="v3-cockpit-incident-head">
          <span className="v3-cockpit-incident-mark" aria-hidden="true" />
          <span>{t("cards.cockpit.incident")}</span>
        </div>
        <div className="v3-cockpit-rows">
          {classification.incidents.map(card => <CockpitCardRow
            key={card.id}
            card={card}
            folders={folders}
            showFolderChip={false}
            onOpen={event => openCard(card.id, event?.currentTarget ?? null)}
          />)}
        </div>
      </section> : null}
      {activeGroups.map(group => group.cards.length === 0 ? null : <section
        key={group.key}
        className="v3-folder-card-group"
        data-group={group.key}
        aria-labelledby={`${sectionId}-group-${group.key}`}
      >
        <div className="v3-folder-card-group-head">
          <h4 id={`${sectionId}-group-${group.key}`}>{group.title}</h4>
          <span className="v3-folder-card-group-count">{number.format(group.cards.length)}</span>
        </div>
        <div className="v3-cockpit-rows">
          {group.cards.map(card => <CockpitCardRow
            key={card.id}
            card={card}
            folders={folders}
            showFolderChip={false}
            onOpen={event => openCard(card.id, event?.currentTarget ?? null)}
          />)}
        </div>
      </section>)}
      {!membership.error && !hasActiveCards && !includeCompleted ? <p className="v3-folder-cards-empty">
        {t("folders.cards.emptyActive")}
      </p> : null}
    </>}

    {includeCompleted ? <section className="v3-folder-completed" data-group="completed" aria-labelledby={`${sectionId}-completed-title`}>
      <div className="v3-folder-completed-head">
        <h4 id={`${sectionId}-completed-title`}>
          <button
            type="button"
            className="v3-folder-completed-toggle"
            aria-expanded={completedOpen}
            onClick={() => setCompletedOpen(value => !value)}
          >
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
            {t("folders.cards.completedAndCancelled")}
            <span className="v3-folder-completed-count" aria-hidden={completed.loaded ? undefined : "true"}>
              {completed.loaded ? number.format(completedRows.length) : ""}
            </span>
          </button>
        </h4>
        {completedOpen ? <div className="v3-folder-completed-periods" role="group" aria-label={t("cards.completedPeriod")}>
          {DISPLAY_PERIODS.map(option => <button
            key={option.value}
            type="button"
            className="v3-folder-done-period"
            data-period={option.value}
            aria-pressed={completed.period === option.value}
            onClick={() => completed.setPeriod(option.value)}
          >
            {completedPeriodLabel(option, t)}
          </button>)}
        </div> : null}
      </div>
      {completedOpen ? <div className="v3-folder-completed-body">
        {completed.error ? <V3ErrorNotice
          message={t("cards.loadCompletedError")}
          detail={completed.error}
          onRetry={completed.retry}
          retryLabel={t("cards.reload")}
        /> : null}
        {!completed.loaded
          ? completed.error ? null : <div className="v3-folder-cards-completed-loading">
            <FrameLoading inline label={t("cards.loadingCompleted")} />
          </div>
          : completedRows.length === 0
            ? completed.error ? null : <p className="v3-folder-cards-completed-empty">
              {t("folders.cards.emptyCompleted")}
            </p>
            : <>
              <div className="v3-folder-done-rows">
                {completedRows.map(card => {
                  const statusLabel = cardStatusLabel(card, t);
                  const timestamp = completedTimestamp(card);
                  return <button
                    key={card.id}
                    type="button"
                    className="v3-folder-done-row"
                    data-card-id={card.id}
                    data-status={card.status}
                    aria-label={t("cards.openNamedCard", { title: card.title })}
                    onClick={event => openCard(card.id, event.currentTarget)}
                  >
                    <span
                      className="v3-folder-done-shape"
                      data-status-icon
                      data-status={card.status}
                      role="img"
                      aria-label={statusLabel}
                      title={statusLabel}
                    >
                      {card.status === "cancelled"
                        ? <X className="h-4 w-4" aria-hidden="true" />
                        : <Check className="h-4 w-4" aria-hidden="true" />}
                    </span>
                    {card.number == null ? null : <span className="v3-folder-done-no">#{card.number}</span>}
                    <span className="v3-folder-done-title">{card.title}</span>
                    <time className="v3-folder-done-time" dateTime={timestamp}>{cardElapsed(timestamp, t)}</time>
                  </button>;
                })}
              </div>
              {completed.hasMore ? <button
                type="button"
                className="v3-folder-completed-more"
                disabled={completed.loading}
                aria-busy={completed.loading ? "true" : undefined}
                onClick={() => completed.loadMore()}
              >
                {t("folders.cards.loadMore")}
              </button> : null}
            </>}
      </div> : null}
    </section> : null}
  </div>;
}
