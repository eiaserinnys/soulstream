import { useTranslation } from "react-i18next";
import type { CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import { evidenceImageSource } from "./chronicle-item-evidence";
import type { ChronicleRevision } from "./chronicle-item-revisions";
import "../../v3-card-chronicle-items.css";

function pictureAt(revision: ChronicleRevision, ordinal: number) {
  const pictures = revision.evidence.flatMap(entry => {
    const src = evidenceImageSource(entry);
    return src ? [{ entry, src }] : [];
  });
  return pictures[ordinal] ?? null;
}

/** Two revisions side by side. The row keeps a compact tile summary; the viewer pairs the same picture turn large. */
export function ChronicleRevisionCompare({ older, newer, onOpenEvidence, variant = "row", ordinal = 0 }: {
  older: ChronicleRevision;
  newer: ChronicleRevision;
  onOpenEvidence?(rev: number, entry: CardItemEvidence): void;
  variant?: "row" | "viewer";
  ordinal?: number;
}) {
  const { t } = useTranslation();
  const revisionLabel = (rev: number) => t("cards.chronicleItemRevision", { rev });
  if (variant === "viewer") return <div className="v3-chronicle-compare v3-chronicle-compare-viewer" data-compare={`${older.rev}:${newer.rev}`}>
    {[older, newer].map(revision => {
      const shot = pictureAt(revision, ordinal);
      return <div className="v3-chronicle-compare-pane" data-rev={revision.rev} key={revision.rev}>
        {revision.result
          ? <p className="v3-chronicle-compare-result" data-v3-selectable-content="true">{revision.result}</p>
          : <p className="v3-chronicle-compare-empty">{t("cards.chronicleItemCompareEmpty")}</p>}
        <span className="v3-chronicle-compare-shot">
          {shot
            ? <span className="v3-chronicle-compare-frame"><img src={shot.src} alt={shot.entry.label} /></span>
            : <span className="v3-card-check-item-no-image">{t("cards.noScreenshot")}</span>}
        </span>
        <p className="v3-chronicle-compare-caption">
          <span>{revisionLabel(revision.rev)}</span>
          {shot ? <span className="v3-chronicle-compare-name">{shot.entry.label}</span> : null}
        </p>
      </div>;
    })}
  </div>;
  return <div className="v3-chronicle-compare" data-compare={`${older.rev}:${newer.rev}`}>
    {[older, newer].map(revision => <div className="v3-chronicle-compare-pane" data-rev={revision.rev} key={revision.rev}>
      <p className="v3-chronicle-compare-label">{revisionLabel(revision.rev)}</p>
      {revision.result
        ? <p className="v3-chronicle-compare-result" data-v3-selectable-content="true">{revision.result}</p>
        : <p className="v3-chronicle-compare-empty">{t("cards.chronicleItemCompareEmpty")}</p>}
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
