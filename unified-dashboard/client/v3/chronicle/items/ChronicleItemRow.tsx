import { useTranslation } from "react-i18next";
import { useState, type MouseEventHandler } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { Checkbox } from "@seosoyoung/soul-ui";
import type { CardCheckItem, CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import { verdictChipState } from "../../../../../packages/wire-schema/src/card_item_check";
import { CardItemGrade, CardItemVerdict } from "../../CardItemVerdict";
import { evidenceImageSource } from "./chronicle-item-evidence";
import { comparisonPair, itemRevisions, revisionAsItem, selectedRevision } from "./chronicle-item-revisions";
import { ChronicleEvidenceGallery } from "./ChronicleEvidenceGallery";
import { ChronicleRevisionCompare } from "./ChronicleRevisionCompare";
import { formatTime } from "./format-time";
import "../../v3-card-check-items.css";
import "../../v3-card-chronicle-items.css";

export function ChronicleItemRow({ item, checked, pending, expanded, readOnly = false, selectedRev, compareOpen = false,
  onConfirmChange, onToggleExpanded, onTargetItem, onSelectRevision, onToggleCompare, onOpenEvidence, onInternalLinkClick }: {
  item: CardCheckItem; checked: boolean; pending: boolean; expanded: boolean; readOnly?: boolean;
  selectedRev?: number; compareOpen?: boolean;
  onConfirmChange(confirmed: boolean): void; onToggleExpanded(): void; onTargetItem(): void;
  onSelectRevision(rev: number): void; onToggleCompare(): void;
  onOpenEvidence(rev: number, entry: CardItemEvidence): void;
  onInternalLinkClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  const { t, i18n } = useTranslation();
  const [failedStackImages, setFailedStackImages] = useState<ReadonlySet<string>>(() => new Set());
  const revisions = itemRevisions(item);
  const revision = selectedRevision(item, selectedRev);
  const pair = comparisonPair(revisions);
  const dropped = item.display === "dropped";
  const display = checked && pending ? "confirmed" : item.display;
  const label = `${item.id} ${item.title}, ${item.check ? `${t(`cards.check.${item.check}`)}, ` : ""}${t(`cards.itemStatus.${display}`, { defaultValue: display })}${display === "fix" ? ` ${item.fixOpen}` : ""}`;
  const machineConfirmed = item.machinePassed === true;
  const showBody = readOnly || expanded || dropped;
  const pictureEntries = revision.evidence.filter(entry => entry.type === "image" && evidenceImageSource(entry));
  const stackPictures = pictureEntries.flatMap(entry => {
    const src = evidenceImageSource(entry)!;
    return failedStackImages.has(src) ? [] : [{ entry, src }];
  });
  const stackOverflow = pictureEntries.length > 3 ? pictureEntries.length - 3 : 0;
  const when = [item.reportedAt ? formatTime(item.reportedAt, i18n.language) : null,
    item.from ? `${formatTime(item.createdAt, i18n.language)} ${item.from.kind === "spoken" ? t("cards.addedFromChat") : t("cards.addedFromComment")}` : item.reportedAt ? null : formatTime(item.createdAt, i18n.language)].filter(Boolean).join(", ");
  const revisionLabel = (rev: number) => t("cards.chronicleItemRevision", { rev });
  const selectedItem = revisionAsItem(item, revision);
  return <div className={`v3-card-check-item-shell v3-chronicle-item-shell${display === "doing" ? " card-running-base" : ""}`}>
    <article className={`v3-card-check-item-row v3-chronicle-item-row${display === "doing" ? " card-running" : ""}`} data-item-id={item.id} data-item-display={display}>
      <span className="v3-chronicle-item-grade" aria-hidden={item.check ? undefined : true}>{item.check ? <CardItemGrade check={item.check} /> : null}</span>
      <div className="v3-chronicle-item-main">
        {readOnly ? <span className="v3-chronicle-item-title">{dropped ? <del>{item.title}</del> : item.title}</span>
          : <button type="button" className="v3-chronicle-item-title" aria-expanded={showBody}
            aria-label={t("cards.toggleItem", { number: item.id, action: showBody ? t("cards.collapse") : t("cards.expand") })}
            disabled={dropped} onClick={onToggleExpanded}>{dropped ? <del>{item.title}</del> : item.title}</button>}
        <div className="v3-chronicle-item-sub">
          {verdictChipState(item) ? <CardItemVerdict item={item} /> : null}
          {revisions.length > 1 ? <span className="v3-chronicle-item-rev">{revisionLabel(revision.rev)}</span> : null}
          {item.evidence.length === 0 ? <span className="v3-chronicle-item-noev">{t("cards.chronicleItemNoEvidence")}</span> : null}
        </div>
        {item.caveat ? <span className="v3-chronicle-item-caveat" title={item.caveat}>{item.caveat}</span> : null}
      </div>
      <span className="v3-chronicle-item-stack-cell">
        {stackPictures.length ? <button type="button" className="v3-chronicle-item-stack"
          aria-label={t("cards.chronicleItemEvidenceStack", { number: item.id, count: pictureEntries.length })}
          onClick={() => onOpenEvidence(revision.rev, stackPictures[0]!.entry)}>
          <span className="v3-chronicle-item-stack-tiles">
            {stackPictures.slice(0, 3).map(({ entry, src }, index) => <span className="v3-chronicle-item-stack-tile" key={entry.attachment_id ? `${entry.attachment_id}:${index}` : `${src}:${index}`}>
              <img src={src} alt="" loading="lazy" onError={() => setFailedStackImages(current => current.has(src) ? current : new Set(current).add(src))} />
            </span>)}
          </span>
          {stackOverflow ? <span className="v3-chronicle-item-stack-more">+{stackOverflow}</span> : null}
        </button> : null}
      </span>
      <span className="v3-chronicle-item-check">
        {readOnly || machineConfirmed
          ? <span className="v3-chronicle-item-readonly" data-checked={checked || undefined} role="img" aria-label={label}>{checked ? <Check className="h-4 w-4" aria-hidden="true" /> : null}</span>
          : <Checkbox variant="card-item" aria-label={label} checked={checked} disabled={dropped || pending}
            onCheckedChange={value => onConfirmChange(Boolean(value))} />}
      </span>
      {showBody ? <div className="v3-chronicle-item-body">
        {display === "changed" && item.reopened ? <p className="v3-card-check-item-reopened" data-v3-selectable-content="true"><strong>{t("cards.changedAfterConfirmation")}</strong><span>{item.reopened}</span></p> : null}
        {revision.rev !== item.rev && verdictChipState(selectedItem) ? <CardItemVerdict item={selectedItem} /> : null}
        {revision.result ? <p className="v3-chronicle-item-result" data-v3-selectable-content="true">{revision.result}</p> : null}
        {revision.caveat ? <p className="v3-chronicle-item-caveat-full" data-v3-selectable-content="true"><TriangleAlert className="h-3 w-3" aria-hidden="true" /><span>{revision.caveat}</span></p> : null}
        {pair ? <div className="v3-chronicle-item-revision-tools">
          <div className="v3-chronicle-item-revisions" role="group" aria-label={t("cards.chronicleItemRevisions")}>
            {revisions.map(value => <button type="button" key={value.rev} className="v3-chronicle-item-revision" aria-pressed={value.rev === revision.rev}
              onClick={() => onSelectRevision(value.rev)}>{revisionLabel(value.rev)}</button>)}
          </div>
          <button type="button" className="v3-chronicle-item-compare" aria-pressed={compareOpen} onClick={onToggleCompare}>
            {t("cards.chronicleItemCompare", { older: revisionLabel(pair[0].rev), newer: revisionLabel(pair[1].rev) })}
          </button>
        </div> : null}
        {pair && compareOpen ? <ChronicleRevisionCompare older={pair[0]} newer={pair[1]} onOpenEvidence={onOpenEvidence} /> : null}
        <ChronicleEvidenceGallery evidence={revision.evidence} onOpenEvidence={entry => onOpenEvidence(revision.rev, entry)} onInternalLinkClick={onInternalLinkClick} />
        {!readOnly ? <div className="v3-card-check-item-foot">
          <span className="v3-card-check-item-meta">{when}</span>
          {!dropped ? <button type="button" className="v3-card-check-item-target" onClick={onTargetItem}>{t("cards.requestFix")}</button> : null}
        </div> : null}
      </div> : null}
    </article>
  </div>;
}
