import { useTranslation } from "react-i18next";
import { useState, type MouseEventHandler } from "react";
import { MarkdownImage } from "@seosoyoung/soul-ui/components/MarkdownImage";
import type { CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { CardEvidence } from "../../CardEvidence";
import { evidenceImageSource, evidenceSelection } from "./chronicle-item-evidence";
import "../../v3-card-chronicle-items.css";

/** The expanded revision's evidence: picture tiles with two-line captions, then the existing link and video rows. */
export function ChronicleEvidenceGallery({ evidence, onOpenEvidence, onInternalLinkClick, maxPictures, badgeOf }: {
  evidence: readonly CardItemEvidence[];
  onOpenEvidence(entry: CardItemEvidence): void;
  onInternalLinkClick?: MouseEventHandler<HTMLAnchorElement>;
  maxPictures?: number;
  badgeOf?(entry: CardItemEvidence): string | null;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const images = evidence.filter(entry => entry.type === "image");
  const links = evidence.filter(entry => entry.type !== "image");
  const pictures = images.flatMap(entry => {
    const src = evidenceImageSource(entry);
    return src ? [{ entry, src }] : [];
  });
  const failures = images.filter(entry => {
    const src = evidenceImageSource(entry);
    return !src || failed.has(src);
  }).length;
  const strip = maxPictures !== undefined;
  const visible = maxPictures === undefined ? pictures : pictures.slice(0, maxPictures);
  const overflow = maxPictures !== undefined && pictures.length > maxPictures ? pictures[maxPictures]! : null;
  const rest = overflow && maxPictures !== undefined ? pictures.length - maxPictures : 0;
  const cells = strip ? Math.min(4, Math.max(1, pictures.length)) : undefined;
  const markFailed = (src: string) => setFailed(current => current.has(src) ? current : new Set(current).add(src));
  const openLink = (_src: string, _alt: string, attachment?: ChatAttachmentItem) => {
    const entry = links.find(value => {
      const selection = evidenceSelection(value);
      return Boolean(selection && attachment && selection.key === attachment.key);
    });
    if (entry) onOpenEvidence(entry);
  };
  return <>
    {images.length ? <div className="v3-chronicle-item-gallery" data-evidence-type="image" data-strip={strip || undefined} data-cells={cells}>
      {visible.map(({ entry, src }, index) => failed.has(src) ? null : <button type="button" key={entry.attachment_id ? `${entry.attachment_id}:${index}` : `${entry.url}:${index}`}
        className="v3-chronicle-evidence-tile" title={entry.label} aria-label={t("cards.chronicleItemOpenEvidence", { label: entry.label })}
        onClick={() => onOpenEvidence(entry)}>
        <span className="v3-chronicle-evidence-frame">
          <MarkdownImage variant="card-evidence" src={src} alt={entry.label} className="v3-chronicle-evidence-image" onError={() => markFailed(src)} />
          {badgeOf?.(entry) ? <span className="v3-chronicle-evidence-badge">{badgeOf(entry)}</span> : null}
        </span>
        <span className="v3-chronicle-evidence-caption">{entry.label}</span>
      </button>)}
      {overflow ? <button type="button" className="v3-chronicle-evidence-tile v3-chronicle-evidence-more"
        title={overflow.entry.label} aria-label={t("cards.chronicleItemEvidenceMore", { count: rest })}
        onClick={() => onOpenEvidence(overflow.entry)}>
        <span className="v3-chronicle-evidence-frame">
          <MarkdownImage variant="card-evidence" src={overflow.src} alt={overflow.entry.label} className="v3-chronicle-evidence-image" onError={() => markFailed(overflow.src)} />
          <span className="v3-chronicle-evidence-more-count">+{rest}</span>
        </span>
        <span className="v3-chronicle-evidence-caption">{t("cards.chronicleItemEvidenceMore", { count: rest })}</span>
      </button> : null}
      {failures > 0 ? <span className="v3-card-check-item-no-image">{t("cards.fileLoadError")}</span> : null}
    </div> : null}
    {links.length ? <CardEvidence evidence={links} onOpenImage={openLink} onInternalLinkClick={onInternalLinkClick} /> : null}
  </>;
}
