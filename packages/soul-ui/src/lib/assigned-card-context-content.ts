import type { AssignedCardContextSnapshotEvent } from "@soulstream/wire-schema/assigned-card-context-snapshot";
import type { Language, Translate } from "@soulstream/i18n";
import { formatWorkspaceTime } from "./format-workspace-time";

type Snapshot = AssignedCardContextSnapshotEvent["capture"]["snapshot"];

export function formatAssignedCardContextSnapshot(snapshot: Snapshot, t: Translate, language: Language): string {
  if (!snapshot.cards.length) return t("shared.assignedCards.none");
  return snapshot.cards.map(card => [
    card.title.replace(/\s+/g," ").trim(),
    t(`cards.status.${card.status}`, { defaultValue: card.status }),
    reportLabel(card, t, language),
    hasLaterComment(card) ? t("shared.assignedCards.commentAfterReport") : null,
  ].filter(Boolean).join(" · ")).join("\n");
}

function reportLabel(card: Snapshot["cards"][number], t: Translate, language: Language): string {
  if (!Object.prototype.hasOwnProperty.call(card,"latestReportAt")) return t("shared.assignedCards.reportTimeUnknown");
  if (card.latestReportAt === null) return t("shared.assignedCards.noReport");
  const formatted = formatWorkspaceTime(card.latestReportAt, language);
  return formatted === "..." ? t("shared.assignedCards.reportTimeUnknown") : t("shared.assignedCards.lastReport", { time: formatted });
}

function hasLaterComment(card: Snapshot["cards"][number]): boolean {
  if (typeof card.latestCommentAt !== "string" || typeof card.latestReportAt !== "string") return false;
  return Date.parse(card.latestCommentAt) > Date.parse(card.latestReportAt);
}
