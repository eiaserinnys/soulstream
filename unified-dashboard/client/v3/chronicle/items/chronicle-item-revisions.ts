import type { CardCheckItem, CardItemRevision } from "@seosoyoung/soul-ui/cards/card-types";

export type ChronicleRevision = CardItemRevision & { current: boolean };

export function itemRevisions(item: CardCheckItem): ChronicleRevision[] {
  const previous = [...(item.revisions ?? [])].sort((left, right) => left.rev - right.rev);
  return [
    ...previous.map(revision => ({ ...revision, current: false })),
    {
      rev: item.rev,
      result: item.result,
      evidence: item.evidence,
      verdict: item.verdict,
      caveat: item.caveat,
      reportedAt: item.reportedAt,
      current: true,
    },
  ];
}

export function selectedRevision(item: CardCheckItem, rev: number | undefined): ChronicleRevision {
  const revisions = itemRevisions(item);
  return revisions.find(revision => revision.rev === rev) ?? revisions[revisions.length - 1]!;
}

export function comparisonPair(revisions: readonly ChronicleRevision[]): [ChronicleRevision, ChronicleRevision] | null {
  return revisions.length < 2 ? null : [revisions[revisions.length - 2]!, revisions[revisions.length - 1]!];
}

export function revisionAsItem(item: CardCheckItem, revision: ChronicleRevision): CardCheckItem {
  return {
    ...item,
    rev: revision.rev,
    result: revision.result,
    evidence: revision.evidence,
    verdict: revision.verdict,
    caveat: revision.caveat,
    reportedAt: revision.reportedAt,
  };
}
