import { useTranslation } from "react-i18next";
import type { CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import { evidenceImageSource } from "./chronicle-item-evidence";
import type { ChronicleRevision } from "./chronicle-item-revisions";
import "../../v3-card-chronicle-items.css";

/** Two revisions side by side: result first, then the evidence in the same order. */
export function ChronicleRevisionCompare({ older, newer, onOpenEvidence }: {
  older: ChronicleRevision;
  newer: ChronicleRevision;
  onOpenEvidence?(rev: number, entry: CardItemEvidence): void;
}) {
  const { t } = useTranslation();
  return <div className="v3-chronicle-compare" data-compare={`${older.rev}:${newer.rev}`}>
    {[older, newer].map(revision => <div className="v3-chronicle-compare-pane" data-rev={revision.rev} key={revision.rev}>
      <p className="v3-chronicle-compare-label">{t("cards.chronicleItemCompareResult", { rev: t("cards.chronicleItemRevision", { rev: revision.rev }) })}</p>
      {revision.result
        ? <p className="v3-chronicle-compare-result" data-v3-selectable-content="true">{revision.result}</p>
        : <p className="v3-chronicle-compare-empty">{t("cards.chronicleItemCompareEmpty")}</p>}
      <p className="v3-chronicle-compare-label">{t("cards.chronicleItemCompareEvidence", { rev: t("cards.chronicleItemRevision", { rev: revision.rev }) })}</p>
      <div className="v3-chronicle-compare-evidence">
        {revision.evidence.flatMap((entry, index) => {
          const src = entry.type === "image" ? evidenceImageSource(entry) : null;
          if (!src) return [];
          const tile = <span className="v3-chronicle-compare-frame"><img src={src} alt={entry.label} loading="lazy" /></span>;
          return [<button type="button" key={entry.attachment_id ? `${entry.attachment_id}:${index}` : `${entry.url}:${index}`}
            className="v3-chronicle-compare-tile" title={entry.label} onClick={() => onOpenEvidence?.(revision.rev, entry)}>{tile}</button>];
        })}
        {revision.evidence.every(entry => entry.type !== "image") ? <span className="v3-card-check-item-no-image">{t("cards.noScreenshot")}</span> : null}
      </div>
    </div>)}
  </div>;
}
