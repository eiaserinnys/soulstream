import { useTranslation } from "react-i18next";
import { Fragment, useEffect, useRef, useState, type ComponentPropsWithRef, type CSSProperties, type MouseEvent, type ReactNode, type Ref } from "react";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import { CardSessionVirtualList } from "@seosoyoung/soul-ui/cards/CardSessionVirtualList";
import type { RunTreeNode } from "./folder-workspace-run-model";
import { RichSessionRow } from "./RichSessionRow";
import "./v3-run-history.css";

const VIRTUALIZE_ABOVE = 30;
const FIRST_RENDER_ROWS = 20;
const OVERSCAN_PX = 600;
export const isLongList = (count: number) => count > VIRTUALIZE_ABOVE;

type VirtualHandle = { scrollIntoView(location: { index: number; done?(): void }): void };
type ListLook = { className?: string; style?: CSSProperties };
interface VirtualRowsProps<T> {
  items: readonly T[];
  itemKey(item: T): string;
  children(item: T): ReactNode;
  className?: string;
  virtualClassName?: string;
  virtualStyle?: CSSProperties;
  revealIndex?: number;
  onRendered?(): void;
  onRangeChange?(range: string): void;
}

/** 목록이 길면 바깥 스크롤 칸을 그대로 쓰는 가상 목록으로, 짧으면 감싸던 칸 그대로 그린다. */
export function VirtualRows<T>(props: VirtualRowsProps<T>) {
  const { items, itemKey, children, className } = props;
  if (isLongList(items.length)) return <LongRows {...props}/>;
  const rows = items.map(item => <Fragment key={itemKey(item)}>{children(item)}</Fragment>);
  return className ? <div className={className}>{rows}</div> : <>{rows}</>;
}

function LongRows<T>({ items, itemKey, children, className, virtualClassName = className, virtualStyle, revealIndex = -1, onRendered, onRangeChange }: VirtualRowsProps<T>) {
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const list = useRef<VirtualHandle>(null);
  const rendered = useRef(onRendered);
  rendered.current = onRendered;
  const settling = useRef(false);
  const scroller = anchor ? scrollingAncestor(anchor) : null;
  const revealKey = revealIndex < 0 ? null : itemKey(items[revealIndex]!);
  useEffect(() => {
    if (!anchor) return;
    if (revealIndex < 0) rendered.current?.();
    else list.current?.scrollIntoView({ index: revealIndex, done: () => { settling.current = true; rendered.current?.(); } });
  }, [anchor, revealKey]);
  return <div ref={setAnchor} style={{ flex: "none", minWidth: 0 }}>
    {anchor ? <CardSessionVirtualList
      ref={list as Ref<never>}
      data={items as T[]}
      {...(scroller ? { customScrollParent: scroller } : { useWindowScroll: true })}
      initialItemCount={Math.min(items.length, Math.max(FIRST_RENDER_ROWS, revealIndex + 1))}
      increaseViewportBy={OVERSCAN_PX}
      computeItemKey={(_, item) => itemKey(item as T)}
      components={{ List: VirtualList, Item: VirtualItem }}
      context={{ className: virtualClassName, style: virtualStyle }}
      itemContent={(_, item) => children(item as T)}
      itemsRendered={(rows) => {
        onRangeChange?.(`${rows[0]?.index}:${rows.at(-1)?.index}`);
        // 보일 자리로 옮긴 뒤 가상 목록이 행을 다시 만들 수 있어, 그 행이 돌아온 때를 한 번 더 알린다.
        if (!settling.current || !rows.some((row) => row.index === revealIndex)) return;
        settling.current = false;
        requestAnimationFrame(() => rendered.current?.());
      }}
    /> : null}
  </div>;
}

function VirtualList({ context, style, ...props }: ComponentPropsWithRef<"div"> & { context?: ListLook }) {
  return <div {...props} className={context?.className} style={{ ...context?.style, ...style }}/>;
}

/** 행이 원래 목록에서처럼 칸 너비를 채우도록 감싸는 칸도 세로 flex로 둔다. */
function VirtualItem({ context: _context, item: _item, style, ...props }: ComponentPropsWithRef<"div"> & { context?: ListLook; item?: unknown }) {
  return <div {...props} style={{ ...style, display: "flex", flexDirection: "column" }}/>;
}

function scrollingAncestor(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

export function SessionRunList({ tree, activeSessionId, onOpenSession, onContextMenu, size="default" }: {
  size?: "default"|"small";
  tree: readonly RunTreeNode[];
  activeSessionId: string | null;
  onOpenSession(session: SessionSummary): void;
  onContextMenu?(session: SessionSummary, event: MouseEvent<HTMLDivElement>): void;
}) {
  return <VirtualRows items={tree} itemKey={node => node.session.agentSessionId} className="v3-run-list">
    {node => <RunNode node={node} depth={0}
      activeSessionId={activeSessionId} onOpenSession={onOpenSession} onContextMenu={onContextMenu} size={size} />}
  </VirtualRows>;
}

function RunNode({
  node,
  size,
  depth,
  activeSessionId,
  onOpenSession,
  onContextMenu,
}: {
  size: "default"|"small";
  node: RunTreeNode;
  depth: number;
  activeSessionId: string | null;
  onOpenSession(session: SessionSummary): void;
  onContextMenu?(session: SessionSummary, event: MouseEvent<HTMLDivElement>): void;
}) {
  const { t } = useTranslation();
  const { session } = node;
  if (node.loadState === "loading") {
    return (
      <div className={depth > 0 ? "v3-run-children" : undefined}>
        <div className="v3-run-row v3-run-row--loading" data-depth={depth} aria-label={t("sessions.loadingSession")} aria-busy="true">
          <span className="v3-run-skeleton v3-run-skeleton--avatar" />
          <span className="v3-run-skeleton-copy">
            <span className="v3-run-skeleton v3-run-skeleton--title" />
            <span className="v3-run-skeleton v3-run-skeleton--preview" />
          </span>
          <span className="v3-run-skeleton v3-run-skeleton--badge" />
        </div>
      </div>
    );
  }
  const failed = node.loadState === "failed";
  return (
    <div className={depth > 0 ? "v3-run-children" : undefined}>
      <RichSessionRow
        session={session}
        size={size}
        runNumber={node.runNumber}
        failed={failed}
        active={!failed && session.agentSessionId === activeSessionId}
        onOpen={onOpenSession}
        onContextMenu={onContextMenu}
      />
      {node.children.map((child) => (
        <RunNode
          key={child.session.agentSessionId}
          node={child}
          size={size}
          depth={depth + 1}
          activeSessionId={activeSessionId}
          onOpenSession={onOpenSession}
          onContextMenu={onContextMenu}
        />
      ))}
    </div>
  );
}
