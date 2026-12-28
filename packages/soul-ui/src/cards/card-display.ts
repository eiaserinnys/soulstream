import { cardBoardStatusLabel } from "../lib/card-board-status-labels";
import type { CardRow } from "./card-types";
import type { Translate } from "@soulstream/i18n";

export function isCardWaitingForSignIn(card: Pick<CardRow, "status" | "blockedKind"> & { now?: { system?: { code: string } | null } | null }) {
  return card.status === "blocked" && card.blockedKind === "no_report" && card.now?.system?.code === "authWait";
}

export function cardStatusLabel(card: Pick<CardRow, "status" | "blockedKind"> & Partial<Pick<CardRow, "blockedDetail" | "now">>, t: Translate) {
  if (isCardWaitingForSignIn(card)) return t("cards.authWait");
  if (card.status === "blocked") return card.blockedKind === "question" ? t("cards.question") : card.blockedKind === "limit" ? t("cards.quotaWait") : t("cards.blocked");
  return cardBoardStatusLabel(card.status, t);
}

/** StatusChip tone for a card: a waiting question reads as its own tone. */
export function cardStatusTone(card: Pick<CardRow, "status" | "blockedKind">) {
  return card.status === "blocked" && card.blockedKind === "question" ? "question" : card.status;
}

export function cardElapsed(timestamp: string, t: Translate) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 60000));
  return minutes < 1 ? t("cards.justNow") : minutes < 60 ? t("cards.minutesAgo", { count: minutes }) : minutes < 1440 ? t("cards.hoursAgo", { count: Math.floor(minutes / 60) }) : t("cards.daysAgo", { count: Math.floor(minutes / 1440) });
}
