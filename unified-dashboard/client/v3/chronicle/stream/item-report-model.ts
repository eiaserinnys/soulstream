import type { CardCheckItem, CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import { itemRevisions } from "../items/chronicle-item-revisions";

export type ItemReportRow = {
  key: string;
  itemId: number;
  title: string;
  rev: number;
  result: string;
  evidence: readonly CardItemEvidence[];
  at: string;
};

/** 확인 항목의 지금 판과 남아 있는 지난 판을, 보고 시각과 증거가 있는 것만 시간순으로 모은다. */
export function collectItemReports(items: readonly CardCheckItem[] | null | undefined): ItemReportRow[] {
  return (items ?? []).flatMap(item => item.state === "dropped" || item.display === "dropped" ? [] :
    itemRevisions(item).flatMap(revision => revision.reportedAt ? [{
      key: `${item.id}:${revision.rev}`,
      itemId: item.id,
      title: item.title,
      rev: revision.rev,
      result: revision.result ?? "",
      evidence: revision.evidence,
      at: revision.reportedAt,
    }] : []))
    .sort((left, right) => (Date.parse(left.at) || 0) - (Date.parse(right.at) || 0) || left.itemId - right.itemId || left.rev - right.rev);
}
