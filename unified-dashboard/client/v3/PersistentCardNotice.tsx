import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { cardElapsed, cardStatusLabel } from "@seosoyoung/soul-ui/cards/card-display";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { PersistentSessionRect, PersistentSessionReportBubbleLayout } from "@seosoyoung/soul-ui/lib/persistent-session-layout";
import { cardRailSituation } from "./CardRail";
import { cardRailNotice } from "@seosoyoung/soul-ui/cards/card-rail-groups";
import "./persistent-card-notice.css";

export function PersistentCardNotice({ target, body, layout, cards, unreadIds, disabled, onOpenCard }: {
  target: HTMLElement | null; body: PersistentSessionRect | null; layout: PersistentSessionReportBubbleLayout | null;
  cards: readonly CardRow[]; unreadIds: ReadonlySet<string>; disabled: boolean; onOpenCard(cardId: string): void;
}) {
  const { t, i18n } = useTranslation();
  if (!target || !body || !layout) return null;
  const { count, latest, openId } = cardRailNotice(cards, unreadIds);
  const style = { left: layout.left - body.left, top: layout.bottom - body.top, width: layout.width, maxHeight: layout.maxHeight, "--persistent-card-notice-tail-left": `${layout.tailLeft}px` } as CSSProperties;
  return createPortal(<button type="button" className="persistent-card-notice outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="persistent-card-notice" style={style}
    disabled={disabled || !openId} onClick={() => { if (openId) onOpenCard(openId); }}>
    <span className="persistent-card-notice-content">
      {!openId ? <span className="persistent-card-notice-text">{t("persistent.notice.empty")}</span> : <>
        <span className="persistent-card-notice-head">
          <span className="persistent-card-notice-heading">{count ? t("persistent.notice.count", { count, number: new Intl.NumberFormat(i18n.language).format(count) }) : t("persistent.notice.none")}</span>
          <span className="persistent-card-notice-meta">{latest ? cardElapsed(latest.statusChangedAt ?? latest.updatedAt, t) : t("persistent.notice.allSeen")}</span>
        </span>
        {latest ? <>
          <span className="persistent-card-notice-title">{latest.number == null ? latest.title : `#${latest.number} ${latest.title}`}</span>
          <span className="persistent-card-notice-change">{[t("persistent.notice.changed", { status: cardStatusLabel(latest, t) }), cardRailSituation(latest, t, i18n.language)].filter(Boolean).join(" ")}</span>
          <span className="persistent-card-notice-hint">{t("persistent.notice.hint")}</span>
        </> : <span className="persistent-card-notice-text">{t("persistent.notice.noneDetail")}</span>}
      </>}
    </span>
    <i aria-hidden="true" className="persistent-card-notice-tail" data-direction={layout.tailDirection} />
  </button>, target);
}
