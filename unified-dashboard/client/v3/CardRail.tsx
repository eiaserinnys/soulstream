import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Button, DashboardIconCap, DisclosureActionIcon, FrameLoading, ProfileAvatar, StatusChip, useAgentPortraitUrlResolver, useGlassSurface, type CatalogFolder } from "@seosoyoung/soul-ui";
import { ScrollArea } from "@seosoyoung/soul-ui/components/ui/scroll-area";
import { cardElapsed, cardStatusLabel, cardStatusTone } from "@seosoyoung/soul-ui/cards/card-display";
import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CheckCheck, Hash, ListTodo } from "lucide-react";
import { formatSnoozeTime } from "./CardDecideSnooze";
import { CardProgressSummary } from "./CardProgressSummary";
import { V3ErrorNotice } from "./V3ErrorNotice";
import { summarizeCardItems } from "./card-item-summary";
import { groupCardRail, TASK_STATUSES, type CardRailGroupKey } from "@seosoyoung/soul-ui/cards/card-rail-groups";
import "./v3-persistent-task-list.css";
import "./v3-card-rail.css";
import { VirtualRows } from "./SessionRunList";

export interface CardListControl {
  cards: readonly CardRow[];
  unreadIds: ReadonlySet<string>;
  selectedCardId: string;
  folders?: readonly CatalogFolder[];
  loading?: boolean;
  error?: string | null;
  onRetry?(): void;
  onHoverCard?(id: string | null): void;
  onOpenCard(cardId: string): void;
  onMarkSeen(cardId: string): void;
  onMarkAllSeen(): void;
  onInsertCardRef?(cardNumber: number): void;
}

const COLUMN_QUERY = "(min-width: 820px)";
const COLLAPSED_STORAGE_KEY = "soulstream:card-rail-groups:v2";
const CURRENT_ROW = '[aria-current="true"]';

export function useCardRailColumnFits() {
  const [fits, setFits] = useState(() => window.matchMedia?.(COLUMN_QUERY).matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.(COLUMN_QUERY);
    if (!media) return;
    const update = () => setFits(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return fits;
}

export function focusCardRail(container: HTMLElement | null) {
  (container?.querySelector<HTMLElement>(CURRENT_ROW) ?? container?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
}

export function readCollapsed(): CardRailGroupKey[] {
  try {
    const stored = JSON.parse(window.localStorage.getItem(COLLAPSED_STORAGE_KEY) ?? "null") as { collapsed?: unknown } | null;
    if (Array.isArray(stored?.collapsed)) return stored.collapsed.filter((key): key is CardRailGroupKey => key === "archived" || TASK_STATUSES.some(status => status === key));
  } catch {
    return ["todo", "archived"];
  }
  return ["todo", "archived"];
}

export function CardRail({
  cards,
  unreadIds,
  selectedCardId,
  folders,
  loading = false,
  error,
  onRetry,
  onHoverCard,
  onOpenCard,
  onMarkAllSeen,
  onInsertCardRef,
  surface = "column",
  inert,
  headless = false,
  statusMark,
}: CardListControl & {
  surface?: "column" | "drawer" | "panel";
  inert?: boolean;
  headless?: boolean;
  statusMark?: (card: CardRow) => string;
}) {
  const { t, i18n } = useTranslation();
  const root = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const revealed = useRef<string | null>(null);
  const previousSelection = useRef(selectedCardId);
  const previousGroup = useRef<CardRailGroupKey | null>(null);
  const column = surface === "column";
  const drawer = surface === "drawer";
  const panel = surface === "panel";
  const webglActive = useGlassSurface(root, { enabled: column });
  const [collapsed, setCollapsed] = useState(readCollapsed);
  useEffect(() => {
    try { window.localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify({ collapsed })); }
    catch { return; }
  }, [collapsed]);
  const retried = useRef(false);
  const rowPending = useRef(false);
  const [, setRenderedRows] = useState(0);
  const onRowsRendered = () => {
    if (drawer && document.activeElement === document.body) viewport.current?.querySelector<HTMLElement>(CURRENT_ROW)?.focus({ preventScroll: true });
    setRenderedRows(count => count + 1);
  };
  useLayoutEffect(() => {
    if (previousSelection.current !== selectedCardId) {
      previousSelection.current = selectedCardId;
      revealed.current = null;
      previousGroup.current = null;
    }
    const key = groupCardRail(cards).find(group => group.cards.some(card => card.id === selectedCardId))?.key;
    if (!key) return;
    if (previousGroup.current !== key) {
      previousGroup.current = key;
      if (retried.current) revealed.current = null;
      if (collapsed.includes(key)) {
        setCollapsed(current => current.filter(item => item !== key));
        return;
      }
    }
    if (revealed.current === selectedCardId) return;
    if (collapsed.includes(key)) {
      setCollapsed(current => current.filter(item => item !== key));
      return;
    }
    const area = viewport.current;
    const row = area?.querySelector<HTMLElement>(CURRENT_ROW);
    if (!area || !row) {
      rowPending.current = true;
      return;
    }
    const frame = requestAnimationFrame(() => {
      const listEnd = parseFloat(getComputedStyle(area.querySelector(".v3-card-rail-groups")!).paddingBlockEnd);
      const topInset = listEnd + (parseFloat(getComputedStyle(row).scrollMarginTop) || 0);
      const view = area.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      if (bounds.top < view.top + topInset) area.scrollTop += bounds.top - view.top - topInset;
      else if (bounds.bottom > view.bottom - listEnd) area.scrollTop += bounds.bottom - view.bottom + listEnd;
      revealed.current = selectedCardId;
      if (drawer && rowPending.current && root.current?.contains(document.activeElement)) row.focus({ preventScroll: true });
      rowPending.current = false;
    });
    return () => cancelAnimationFrame(frame);
  });
  useLayoutEffect(() => {
    if (error || !retried.current) return;
    const groups = root.current?.querySelector<HTMLElement>(".v3-card-rail-groups") ?? null;
    if (groupCardRail(cards).some(group => group.cards.some(card => card.id === selectedCardId)) && !groups?.querySelector(CURRENT_ROW)) return;
    retried.current = false;
    if (document.activeElement === document.body) focusCardRail(groups);
  });
  const numbers = new Intl.NumberFormat(i18n.language);
  return <section ref={root} inert={inert || undefined}
    className={column
      ? "v3-card-rail border border-glass-border glass-strong glass-chrome lg-rim"
      : panel
        ? "v3-card-rail v3-card-rail--panel"
        : "v3-card-rail v3-card-rail--drawer border border-glass-border"}
    data-liquid-glass-webgl={webglActive ? "true" : undefined} data-testid="v3-card-rail" aria-label={t("cards.rail.title")}>
    {!headless && <div className="v3-card-rail-head">
      <h2>{t("cards.rail.title")}</h2>
      {unreadIds.size > 0 ? <DashboardIconCap appearance="bare" label={t("persistent.rail.markAllRead")} onClick={() => { onMarkAllSeen(); focusCardRail(root.current?.querySelector<HTMLElement>(".v3-card-rail-groups") ?? null); }}>
        <CheckCheck className="size-5" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
      </DashboardIconCap> : null}
    </div>}
    <ScrollArea className="v3-card-rail-scroll" viewportRef={viewport}>
      <div className="v3-card-rail-groups">
        {error ? <div className="v3-card-rail-loading">
          <V3ErrorNotice
            message={t("cards.loadCardsError")}
            detail={error}
            onRetry={onRetry ? () => { retried.current = true; revealed.current = null; onRetry(); } : undefined}
            retryLabel={t("cards.reload")}
          />
        </div> : loading ? <div className="v3-card-rail-loading">
          <FrameLoading inline label={t("cards.loadingCards")} />
        </div> : groupCardRail(cards).map(group => {
          const expanded = !collapsed.includes(group.key);
          const label = group.key === "archived" ? t("cards.rail.archived") : t(`persistent.thread.status.${group.key}`);
          const heading = <><span>{label}</span><span className="v3-card-rail-group-count">{t("persistent.tasks.count", { count: group.cards.length, number: numbers.format(group.cards.length) })}</span></>;
          return <section key={group.key} className="v3-card-rail-group" data-rail-group={group.key} aria-label={label}>
            <h3><Button variant="ghost" className="v3-card-rail-group-head" aria-expanded={expanded} onClick={() => setCollapsed(current => expanded ? [...current, group.key] : current.filter(key => key !== group.key))}>
                {heading}{!expanded && group.cards.some(card => unreadIds.has(card.id)) ? <span className="v3-card-unread-dot" role="img" aria-label={t("persistent.rail.unread")} /> : null}<DisclosureActionIcon expanded={expanded} className="h-4 w-4" />
              </Button></h3>
            {expanded ? <VirtualRows items={group.cards} itemKey={card => card.id} virtualClassName="v3-card-rail-group"
              revealIndex={group.cards.findIndex(card => card.id === selectedCardId)} onRendered={onRowsRendered}>
              {card => <CardRailRow card={card} selected={card.id === selectedCardId} unread={unreadIds.has(card.id)}
                folders={folders} onInsertCardRef={onInsertCardRef} onHoverCard={onHoverCard} dimmed={group.key === "archived"}
                onOpen={() => onOpenCard(card.id)} markState={statusMark?.(card)} />}
            </VirtualRows> : null}
          </section>;
        })}
      </div>
    </ScrollArea>
  </section>;
}

export function cardRailSituation(card: CardRow, t: ReturnType<typeof useTranslation>["t"], language: string) {
  const now = Date.now();
  const snoozedUntil = card.snoozedUntil ? Date.parse(card.snoozedUntil) : 0;
  if (snoozedUntil > now) return t("cards.snoozedUntil", { time: formatSnoozeTime(snoozedUntil, now, t, language) });
  return !card.now ? "" : card.now.turn === "user" && card.now.ask?.trim() ? card.now.ask : cardNowText(card.now, t);
}

function CardRailRow({
  card,
  selected,
  unread,
  dimmed,
  folders,
  onOpen,
  onInsertCardRef,
  markState,
  onHoverCard,
}: {
  onHoverCard?: CardListControl["onHoverCard"];
  card: CardRow;
  selected: boolean;
  unread: boolean;
  dimmed: boolean;
  folders?: readonly CatalogFolder[];
  onOpen(): void;
  onInsertCardRef?: CardListControl["onInsertCardRef"];
  markState?: string;
}) {
  const { t, i18n } = useTranslation();
  const unreadId = useId();
  const resolvePortrait = useAgentPortraitUrlResolver();
  const portrait = card.assigneeAgent?.portraitUrl || resolvePortrait(card.assigneeAgent?.agentId ?? card.assigneeAgentId) || null;
  const node = card.assigneeAgent?.nodeId ?? card.nodeId;
  const model = card.assigneeAgent?.modelLabel ?? card.modelPreset;
  const situation = cardRailSituation(card, t, i18n.language);
  const folder = card.folderId ? folders?.find(item => item.id === card.folderId)?.name.trim() || null : null;
  const timestamp = card.statusChangedAt ?? card.updatedAt;
  const elapsed = cardElapsed(timestamp, t);
  const summary = summarizeCardItems(card.items);
  const itemCount = summary.activeCount + summary.confirmedCount;
  const blocked = card.status === "blocked";
  const statusLabel = cardStatusLabel(card, t);
  const refButton = onInsertCardRef && card.number != null
    ? <DashboardIconCap appearance="bare" size="small" className="v3-card-rail-ref" label={t("cards.insertRef", { number: card.number })} onClick={event => { event.stopPropagation(); onInsertCardRef(card.number!); }}>
      <Hash className="h-4 w-4" aria-hidden="true" />
    </DashboardIconCap>
    : null;
  const row = <div role="button" tabIndex={0} style={{ userSelect: "none" }} className="v3-card-rail-row outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onOpen();
    }}
    onMouseEnter={() => onHoverCard?.(card.id)} onMouseLeave={() => onHoverCard?.(null)}
    data-card-id={card.id} data-dimmed={dimmed ? "true" : undefined} aria-current={selected ? "true" : undefined} aria-label={t("cards.openNamedCard", { title: card.title })} aria-describedby={unread ? unreadId : undefined} onClick={onOpen}>
    <span className="v3-card-rail-avatar">
      <ProfileAvatar role="assistant" shape="circle" hasPortrait={Boolean(portrait)} portraitUrl={portrait} fallbackEmoji={card.assigneeKind === "human" ? "👤" : "🤖"} />
      {unread ? <span id={unreadId} className="v3-card-unread-dot" role="img" aria-label={t("persistent.rail.unread")} /> : null}
    </span>
    <span className="v3-card-rail-text">
      {markState ? <>
        <span className="v3-card-rail-heading">
          {card.number == null ? null : <span className="v3-card-rail-number">#{card.number}</span>}
          <span className={`mark is-${markState}`} role="img" aria-label={statusLabel} title={statusLabel} />
          <span className="v3-card-rail-title">{card.title}</span>
        </span>
        <span className="v3-card-rail-now">
          {situation ? <span className="v3-card-rail-now-text">{situation}</span> : null}
        </span>
        <span className="v3-card-rail-meta">
          {folder ? <span className="v3-card-rail-folder" title={folder}>{folder}</span> : null}
          <span className="v3-card-rail-time"><time dateTime={timestamp}>{elapsed}</time></span>
          {itemCount > 0 ? <span className="v3-card-rail-progress"><CardProgressSummary summary={summary} /></span> : null}
        </span>
      </> : <>
        <span className="v3-card-rail-heading">
          {card.number == null ? null : <span className="v3-card-rail-number">#{card.number}</span>}
          <span className="v3-card-rail-title">{card.title}</span>
          <span className="v3-card-rail-time"><time dateTime={timestamp}>{elapsed}</time></span>
        </span>
        <span className="v3-card-rail-now">
          <StatusChip label={statusLabel} tone={cardStatusTone(card)} data-blocked-reason={blocked ? card.blockedKind ?? "blocked" : undefined} />
          {situation ? <span className="v3-card-rail-now-text">{situation}</span> : null}
        </span>
        {folder || node || model || itemCount > 0 ? <span className="v3-card-rail-meta">
          {folder || node || model ? <span className="v3-card-rail-meta-text">
            {folder ? <span className="v3-card-rail-folder" title={folder}>{folder}</span> : null}
            {node ? <span className="v3-card-rail-node">{node}</span> : null}
            {model ? <span className="v3-card-rail-model">{model}</span> : null}
          </span> : null}
          {itemCount > 0 ? <span className="v3-card-rail-progress"><CardProgressSummary summary={summary} /></span> : null}
        </span> : null}
      </>}
    </span>
    {refButton}
  </div>;
  if (!refButton) return row;
  return <div className="v3-card-rail-row-wrap">{row}</div>;
}

export function CardRailToggle({ unread, expanded, onOpen }: { unread: boolean; expanded: boolean; onOpen(): void }) {
  const { t } = useTranslation();
  const unreadId = useId();
  return <DashboardIconCap data-card-list-toggle className="v3-card-rail-toggle" label={t("cards.rail.title")} aria-haspopup="dialog" aria-expanded={expanded} aria-describedby={unread ? unreadId : undefined} onClick={onOpen}>
    <ListTodo className="h-4 w-4" aria-hidden="true" />
    {unread ? <span id={unreadId} className="v3-card-unread-dot" role="img" aria-label={t("persistent.rail.unread")} /> : null}
  </DashboardIconCap>;
}

export function CardRailDrawer({ drawerRef, onDismiss, ...list }: CardListControl & { drawerRef?: RefObject<HTMLDivElement | null>; onDismiss(): void }) {
  const { t } = useTranslation();
  const ownRef = useRef<HTMLDivElement>(null);
  const panel = drawerRef ?? ownRef;
  useLayoutEffect(() => { focusCardRail(panel.current?.querySelector<HTMLElement>(".v3-card-rail-groups") ?? null); }, [panel]);
  return <div className="v3-card-rail-drawer-layer" onMouseDown={event => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    event.stopPropagation();
    onDismiss();
  }}>
    <div ref={panel} className="v3-card-rail-drawer" role="dialog" aria-label={t("cards.rail.title")}>
      <CardRail {...list} surface="drawer" />
    </div>
  </div>;
}
