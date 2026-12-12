import type { CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { cardAttachmentSelectionFromEvidence } from "../../card-attachment-selection";

export function evidenceSelection(entry: CardItemEvidence): ChatAttachmentItem | null {
  const asset = cardAttachmentSelectionFromEvidence(entry);
  if (asset) return asset;
  if (entry.type !== "image" || entry.availability) return null;
  const src = entry.previewUrl ?? entry.url;
  if (!src) return null;
  return {
    key: `image:${src}:${entry.label}`,
    name: entry.label,
    mimeType: null,
    byteSize: null,
    previewKind: "image",
    availability: "ready",
    previewUrl: src,
    originalUrl: src,
    legacySources: [],
    source: { kind: "markdown-image", src, alt: entry.label },
  };
}

/** Pictures first, then other files, matching the evidence order the lightbox steps through. */
export function orderedEvidenceSelections(evidence: readonly CardItemEvidence[]): ChatAttachmentItem[] {
  return [
    ...evidence.filter(entry => entry.type === "image"),
    ...evidence.filter(entry => entry.type !== "image"),
  ].flatMap(entry => {
    const selection = evidenceSelection(entry);
    return selection ? [selection] : [];
  });
}

export function evidenceImageSource(entry: CardItemEvidence): string | null {
  return entry.availability ? null : (entry.previewUrl ?? entry.url) || null;
}
