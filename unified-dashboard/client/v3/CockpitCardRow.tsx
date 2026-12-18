import { useTranslation } from "react-i18next";
import { DashboardIconCap, type CatalogFolder } from "@seosoyoung/soul-ui";
import { cardElapsed, cardStatusLabel, cardStatusTone } from "@seosoyoung/soul-ui/cards/card-display";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { KeyboardEvent, MouseEvent } from "react";
import { Hash } from "lucide-react";
import { cardRailSituation } from "./CardRail";

export interface CockpitCardRowProps {
  card: CardRow;
  folders?: readonly CatalogFolder[];
  showFolderChip?: boolean;
  onInsertRef?(cardNumber: number): void;
  onOpen(event?: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>): void;
  compact?: boolean;
}

function cockpitTone(card: CardRow): string {
  if (card.status === "blocked") {
    if (card.blockedKind === "question") return "question";
    if (card.blockedKind === "no_report") return "incident";
    return "blocked";
  }
  return cardStatusTone(card);
}

export function CockpitCardRow({ card, folders, showFolderChip = false, onInsertRef, onOpen, compact = false }: CockpitCardRowProps) {
  const { t, i18n } = useTranslation();
  const situation = cardRailSituation(card, t, i18n.language);
  const folder = showFolderChip && card.folderId ? folders?.find(item => item.id === card.folderId)?.name.trim() || null : null;
  const timestamp = card.statusChangedAt ?? card.updatedAt;
  const elapsed = cardElapsed(timestamp, t);
  const statusLabel = cardStatusLabel(card, t);
  const tone = cockpitTone(card);
  const refButton = onInsertRef && card.number != null
    ? <DashboardIconCap appearance="bare" size="small" className="v3-cockpit-row-ref"
        label={t("cards.insertRef", { number: card.number })}
        onClick={() => onInsertRef(card.number!)}>
        <Hash className="h-4 w-4" aria-hidden="true" />
      </DashboardIconCap>
    : null;
  const row = <div role="button" tabIndex={0} className="v3-cockpit-row" data-card-id={card.id} data-card-status={card.status} data-tone={tone} data-compact={compact ? "true" : undefined} data-chip={folder ? "true" : undefined} aria-label={t("cards.openNamedCard", { title: card.title })}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onOpen(event);
    }}
    onClick={event => onOpen(event)}>
    <span className="v3-cockpit-row-shape" role="img" aria-label={statusLabel} title={statusLabel}><i aria-hidden="true" /></span>
    <span className="v3-cockpit-row-l1">
      {card.number == null ? null : <span className="v3-cockpit-row-no">#{card.number}</span>}
      <span className="v3-cockpit-row-title">{card.title}</span>
    </span>
    <span className="v3-cockpit-row-meta">
      {folder ? <span className="v3-cockpit-row-chip" title={folder}>{folder}</span> : null}
      <span className="v3-cockpit-row-time"><time dateTime={timestamp}>{elapsed}</time></span>
    </span>
    {!compact && situation ? <span className="v3-cockpit-row-l2">{situation}</span> : null}
  </div>;
  return <div className="v3-cockpit-row-wrap">{row}{refButton}</div>;
}
