import { CARD_BOARD_STATUS_LABELS } from "../lib/card-board-status-labels";
import type { CardRow } from "./card-types";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export function cardStatusLabel(card: Pick<CardRow, "status" | "blockedKind"> & Partial<Pick<CardRow, "blockedDetail">>, t: Translate) {
  if (card.status === "blocked") return card.blockedKind === "question" ? t("cards.question") : card.blockedKind === "limit" ? t("cards.quotaWait") : t("cards.blocked");
  return card.status === "todo" ? t("cards.draft") : t(`cards.status.${card.status}`, { defaultValue: CARD_BOARD_STATUS_LABELS[card.status] });
}

/** StatusChip tone for a card: a waiting question reads as its own tone. */
export function cardStatusTone(card: Pick<CardRow, "status" | "blockedKind">) {
  return card.status === "blocked" && card.blockedKind === "question" ? "question" : card.status;
}

export function cardElapsed(timestamp: string, t: Translate) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 60000));
  return minutes < 1 ? t("cards.justNow") : minutes < 60 ? t("cards.minutesAgo", { count: minutes }) : minutes < 1440 ? t("cards.hoursAgo", { count: Math.floor(minutes / 60) }) : t("cards.daysAgo", { count: Math.floor(minutes / 1440) });
}
