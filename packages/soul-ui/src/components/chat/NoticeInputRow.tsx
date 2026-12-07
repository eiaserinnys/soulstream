import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { NoticeInput } from "@soulstream/wire-schema/conversation-visibility";
import { StatusChip } from "../ui/status-chip";
import { ChatScrollAnchorContext } from "./ChatScrollAnchor";
import { CollapsibleCaptionBody, CollapsibleCaptionHeader } from "./CollapsibleCaption";

const NoticeInputLinesContext = createContext(false);

export function NoticeInputLinesProvider({ enabled = true, children }: { enabled?: boolean; children: ReactNode }) {
  return <NoticeInputLinesContext.Provider value={enabled}>{children}</NoticeInputLinesContext.Provider>;
}

export function useNoticeInputLines(): boolean {
  return useContext(NoticeInputLinesContext);
}

export function NoticeInputRow({ notice, treeNodeId, children }: { notice: NoticeInput; treeNodeId: string; children: ReactNode }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const holdRowPosition = useContext(ChatScrollAnchorContext);
  const rowRef = useRef<HTMLDivElement>(null);
  const restorePosition = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    restorePosition.current?.();
    restorePosition.current = null;
  }, [expanded]);
  const toggle = () => {
    restorePosition.current = rowRef.current && holdRowPosition ? holdRowPosition(rowRef.current) : null;
    setExpanded(value => !value);
  };
  const pressStartedOnLine = useRef(false);
  const isOnLine = (target: EventTarget) => (target as Element).closest(`[aria-controls="${bodyId}"]`) !== null;
  const isMovedSecondPress = (event: MouseEvent) => event.detail > 1 && pressStartedOnLine.current && !isOnLine(event.target);

  return <div
    ref={rowRef}
    className="flex min-w-0 flex-col py-1"
    data-slot="notice-input-row"
    data-tree-node-id={treeNodeId}
    onMouseDown={event => {
      if (event.detail === 1) pressStartedOnLine.current = isOnLine(event.target);
      else if (isMovedSecondPress(event)) event.preventDefault();
    }}
    onClick={event => {
      if (event.detail === 2 && isMovedSecondPress(event)) toggle();
    }}
  >
    <CollapsibleCaptionHeader
      id={bodyId}
      expanded={expanded}
      align="start"
      alignmentInset="content"
      className="w-full !h-auto !font-normal"
      onToggle={toggle}
      title={<span className="flex min-w-0 items-center gap-2">
        <StatusChip className="!max-w-1/2 shrink-0" label={notice.label ?? t("ui.chat.notice")} />
        <span className="min-w-0 truncate" data-slot="notice-input-summary">{notice.summary}</span>
      </span>}
    />
    <CollapsibleCaptionBody
      id={bodyId}
      expanded={expanded}
      align="start"
      className="[&_[data-chat-manuscript-user-row]]:!pt-1 [&_[data-chat-manuscript-user-row]]:!pb-2"
    >
      {expanded ? children : null}
    </CollapsibleCaptionBody>
  </div>;
}
