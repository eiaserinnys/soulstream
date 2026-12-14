import { useTranslation } from "react-i18next";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEventHandler } from "react";
import { Check } from "lucide-react";
import { useInternalLinkClick } from "@seosoyoung/soul-ui";
import type { CardCheckItem, CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { CardImageViewer, type CardImageCompare } from "../../CardImageViewer";
import { useCardEvidenceViewer } from "../../CardEvidence";
import { FoldedGroupToggle } from "../../FoldedGroupToggle";
import { summarizeCardItems } from "../../card-item-summary";
import { CardCheckItemRow } from "./CardCheckItemRow";
import { ChronicleRevisionCompare } from "./ChronicleRevisionCompare";
import { evidenceSelection, orderedEvidenceSelections } from "./chronicle-item-evidence";
import { comparisonPair, itemRevisions, selectedRevision } from "./chronicle-item-revisions";
import "../../v3-card-check-items.css";
import "../../v3-card-chronicle-items.css";

export function CardCheckItems({ items, pendingConfirmations = {}, onConfirmChange, onTargetItem, onOpenImage, readOnly = false, revealRequest }: {
  items?: readonly CardCheckItem[] | null; pendingConfirmations?: Readonly<Record<number, boolean>>;
  onConfirmChange(itemId: number, confirmed: boolean): void | Promise<void>; onTargetItem(itemId: number): void;
  onOpenImage?(src: string, alt: string, attachment?: ChatAttachmentItem): void; readOnly?: boolean;
  revealRequest?: { id: number; token: number } | null;
}) {
  const { t } = useTranslation();
  const internalLinkClick = useInternalLinkClick();
  const current = items ?? [];
  const initialized = useRef(current.length > 0);
  const [initialConfirmedIds, setInitialConfirmedIds] = useState<ReadonlySet<number>>(() => new Set(current.filter(item => item.display === "confirmed").map(item => item.id)));
  const [excludedFromGroup, setExcludedFromGroup] = useState<ReadonlySet<number>>(() => new Set());
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number>>(() => new Set(current.filter(isInitiallyExpanded).map(item => item.id)));
  const [selectedRevById, setSelectedRevById] = useState<Readonly<Record<number, number>>>({});
  const [compareOpenIds, setCompareOpenIds] = useState<ReadonlySet<number>>(() => new Set());
  const [groupExpanded, setGroupExpanded] = useState(false);
  const [lightbox, setLightbox] = useState<{ itemId: number; rev: number } | null>(null);
  const [lightboxCompare, setLightboxCompare] = useState(false);
  const [revealTick, setRevealTick] = useState(0);
  const pendingReveal = useRef<number | null>(null);
  const { openSelections, close, image, attachments } = useCardEvidenceViewer();
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef({ items: current, onConfirmChange, onTargetItem, onOpenImage, expandedIds, internalLinkClick });
  latest.current = { items: current, onConfirmChange, onTargetItem, onOpenImage, expandedIds, internalLinkClick };
  const summary = summarizeCardItems(current, pendingConfirmations);
  useEffect(() => {
    if (initialized.current || current.length === 0) return;
    initialized.current = true;
    setInitialConfirmedIds(new Set(current.filter(item => item.display === "confirmed").map(item => item.id)));
    setExpandedIds(new Set(current.filter(isInitiallyExpanded).map(item => item.id)));
  }, [current]);
  useEffect(() => {
    if (!revealRequest) return;
    const { id } = revealRequest;
    setExcludedFromGroup(existing => existing.has(id) ? new Set([...existing].filter(value => value !== id)) : existing);
    setGroupExpanded(true);
    setExpandedIds(existing => existing.has(id) ? existing : new Set(existing).add(id));
    pendingReveal.current = id;
    setRevealTick(current => current + 1);
  }, [revealRequest]);
  useLayoutEffect(() => {
    const id = pendingReveal.current;
    if (id === null) return;
    pendingReveal.current = null;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = root.current?.querySelector<HTMLElement>(`[data-item-id="${id}"]`);
      if (!row) return;
      row.querySelector<HTMLElement>(".v3-chronicle-item-title")?.focus({ preventScroll: true });
      const scroller = row.closest<HTMLElement>("[data-chronicle-scroll]");
      if (!scroller) { row.scrollIntoView?.({ block: "center" }); return; }
      const hostRect = scroller.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      scroller.scrollTop += rect.top - hostRect.top - (scroller.clientHeight - rect.height) / 2;
    }));
    return () => cancelAnimationFrame(frame);
  }, [revealTick]);
  useEffect(() => {
    const reopened = current.filter(item => initialConfirmedIds.has(item.id) && item.display !== "confirmed" && !excludedFromGroup.has(item.id));
    if (!reopened.length) return;
    setExcludedFromGroup(existing => new Set([...existing, ...reopened.map(item => item.id)]));
    setExpandedIds(existing => new Set([...existing, ...reopened.filter(isInitiallyExpanded).map(item => item.id)]));
  }, [current, initialConfirmedIds, excludedFromGroup]);
  const groupOnOpen = initialConfirmedIds.size >= 3;
  const grouped = readOnly ? [] : current.filter(item => groupOnOpen && initialConfirmedIds.has(item.id) && item.display === "confirmed"
    && pendingConfirmations[item.id] !== false && !excludedFromGroup.has(item.id));
  const groupedIds = new Set(grouped.map(item => item.id));
  const revisionLabel = (rev: number) => t("cards.chronicleItemRevision", { rev });
  const changeExpanded = useCallback((id: number) => setExpandedIds(existing => {
    const next = new Set(existing);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const targetItem = useCallback((id: number) => latest.current.onTargetItem(id), []);
  const selectRevision = useCallback((id: number, rev: number) => setSelectedRevById(existing => ({ ...existing, [id]: rev })), []);
  const toggleCompare = useCallback((id: number) => setCompareOpenIds(existing => {
    const next = new Set(existing);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const openEvidence = useCallback((itemId: number, rev: number, entry: CardItemEvidence) => {
    const item = latest.current.items.find(value => value.id === itemId);
    if (!item) return;
    const revision = selectedRevision(item, rev);
    const selection = evidenceSelection(entry);
    if (!selection) return;
    const src = selection.previewUrl ?? selection.originalUrl ?? entry.url;
    if (latest.current.onOpenImage) {
      latest.current.onOpenImage(src, entry.label, selection);
      return;
    }
    const selections = orderedEvidenceSelections(revision.evidence);
    openSelections({ src, alt: entry.label, attachment: selection }, selections);
    setLightboxCompare(false);
    setLightbox({ itemId, rev: revision.rev });
  }, [openSelections]);
  const closeViewer = useCallback((restoreFocus: boolean) => {
    close(restoreFocus);
    setLightbox(null);
    setLightboxCompare(false);
  }, [close]);
  const onInternalLinkClick = useCallback<MouseEventHandler<HTMLAnchorElement>>(event => latest.current.internalLinkClick(event), []);
  const confirmItem = useCallback((id: number, confirmed: boolean) => {
    const wasExpanded = latest.current.expandedIds.has(id);
    setExcludedFromGroup(existing => new Set(existing).add(id));
    setExpandedIds(existing => { const next = new Set(existing); if (confirmed) next.delete(id); else next.add(id); return next; });
    if (!confirmed) latest.current.onTargetItem(id);
    void Promise.resolve(latest.current.onConfirmChange(id, confirmed)).catch(() => {
      setExpandedIds(existing => { const next = new Set(existing); if (wasExpanded) next.add(id); else next.delete(id); return next; });
    });
  }, []);
  const renderItem = (item: CardCheckItem) => <MemoItemRow key={item.id} item={item}
    checked={pendingConfirmations[item.id] ?? item.display === "confirmed"} pending={Object.prototype.hasOwnProperty.call(pendingConfirmations, item.id)}
    expanded={readOnly || expandedIds.has(item.id)} readOnly={readOnly} selectedRev={selectedRevById[item.id]} compareOpen={compareOpenIds.has(item.id)}
    onToggleExpanded={changeExpanded} onConfirmChange={confirmItem} onTargetItem={targetItem} onSelectRevision={selectRevision}
    onToggleCompare={toggleCompare} onOpenEvidence={openEvidence} onInternalLinkClick={onInternalLinkClick} />;
  const viewerItem = lightbox ? current.find(item => item.id === lightbox.itemId) : undefined;
  const viewerPair = viewerItem ? comparisonPair(itemRevisions(viewerItem)) : null;
  const compare: CardImageCompare | undefined = viewerItem && viewerPair ? {
    label: t("cards.chronicleItemCompare", { older: revisionLabel(viewerPair[0].rev), newer: revisionLabel(viewerPair[1].rev) }),
    active: lightboxCompare,
    onToggle: () => setLightboxCompare(value => !value),
    content: ({ index }) => <ChronicleRevisionCompare variant="viewer" ordinal={index} older={viewerPair[0]} newer={viewerPair[1]}
      onOpenEvidence={(rev, entry) => openEvidence(viewerItem.id, rev, entry)} />,
  } : undefined;
  return <>
    <div ref={root} className="v3-card-check-items" data-testid="card-check-items" data-active-count={summary.activeCount} data-confirmed-count={summary.confirmedCount}>
      {current.length === 0 ? <p className="v3-detail-empty">{t("cards.noCheckItems")}</p> : <>
        {current.filter(item => !groupedIds.has(item.id)).map(renderItem)}
        {grouped.length ? <section className="v3-card-confirmed-group" data-testid="confirmed-items-group">
          <FoldedGroupToggle icon={<Check className="h-4 w-4" aria-hidden="true" />} label={`${t("cards.confirmed")} ${t("cards.count", { count: grouped.length })}`}
            actionLabel={t("cards.toggleConfirmed", { count: grouped.length, action: groupExpanded ? t("cards.collapse") : t("cards.expand") })} expanded={groupExpanded} onToggle={() => setGroupExpanded(value => !value)} />
          {groupExpanded ? <div>{grouped.map(renderItem)}</div> : null}
        </section> : null}
      </>}
    </div>
    <CardImageViewer image={image} attachments={attachments} onClose={() => closeViewer(true)} compare={compare}
      targetAction={lightbox && !readOnly ? {
        label: t("cards.chronicleItemTargetEvidence"),
        onSelect: () => { const target = lightbox; closeViewer(false); requestAnimationFrame(() => latest.current.onTargetItem(target.itemId)); },
      } : undefined} />
  </>;
}

function isInitiallyExpanded(item: CardCheckItem) {
  return item.display === "doing" || item.display === "reported" || item.display === "changed" || item.display === "fix" || item.display === "dropped"
    || (item.display === "todo" && Boolean(item.result || item.caveat || item.evidence.length));
}

const MemoItemRow = memo(function MemoItemRow({ item, checked, pending, expanded, readOnly, selectedRev, compareOpen,
  onToggleExpanded, onConfirmChange, onTargetItem, onSelectRevision, onToggleCompare, onOpenEvidence, onInternalLinkClick }: {
  item: CardCheckItem; checked: boolean; pending: boolean; expanded: boolean; readOnly: boolean;
  selectedRev?: number; compareOpen: boolean;
  onToggleExpanded(id: number): void; onConfirmChange(id: number, confirmed: boolean): void; onTargetItem(id: number): void;
  onSelectRevision(id: number, rev: number): void; onToggleCompare(id: number): void;
  onOpenEvidence(id: number, rev: number, entry: CardItemEvidence): void;
  onInternalLinkClick: MouseEventHandler<HTMLAnchorElement>;
}) {
  return <CardCheckItemRow item={item} checked={checked} pending={pending} expanded={expanded} readOnly={readOnly}
    selectedRev={selectedRev} compareOpen={compareOpen} onInternalLinkClick={onInternalLinkClick}
    onToggleExpanded={() => onToggleExpanded(item.id)} onConfirmChange={confirmed => onConfirmChange(item.id, confirmed)}
    onTargetItem={() => onTargetItem(item.id)} onSelectRevision={rev => onSelectRevision(item.id, rev)}
    onToggleCompare={() => onToggleCompare(item.id)} onOpenEvidence={(rev, entry) => onOpenEvidence(item.id, rev, entry)} />;
});
