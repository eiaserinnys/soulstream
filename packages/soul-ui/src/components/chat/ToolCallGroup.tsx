import { useTranslation } from "react-i18next";
import { memo, useEffect, useId, useState } from "react";
import { Check, ChevronDown, ChevronRight, Clock, Wrench, X } from "lucide-react";
import type { ChatMessage } from "../../lib/flatten-tree";
import { cn } from "../../lib/cn";
import { useLazyLoadContent, useLazyLoadToolTrace } from "./hooks";
import { ShowFullContentButton } from "./ShowFullContentButton";
import { ThinkingMessage } from "./ThinkingMessage";
import { CollapsibleCaptionHeader } from "./CollapsibleCaption";
import { EventTruncationMetadata } from "./EventTruncationMetadata";
import { stripEventTruncationSuffix } from "../../lib/event-truncation-display";

/** 그룹 내 개별 tool call 항목 (truncation lazy load 포함) */
export const ToolCallItem = memo(function ToolCallItem({
  msg,
  presentation = "default",
  sessionId,
  focused = false,
  focusRequestId,
}: {
  msg: ChatMessage;
  presentation?: "default" | "manuscript";
  sessionId?: string;
  focused?: boolean;
  focusRequestId?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [dismissedFocusRequest, setDismissedFocusRequest] = useState<number | null>(null);
  const legacyContent = useLazyLoadContent(msg);
  const traceContent = useLazyLoadToolTrace(msg);
  const forcedOpen = focused
    && focusRequestId !== undefined
    && dismissedFocusRequest !== focusRequestId;
  const isExpanded = expanded || forcedOpen;
  useEffect(() => {
    if (forcedOpen) traceContent.loadTrace();
  }, [forcedOpen, traceContent.loadTrace]);
  const isDone = msg.toolResult !== undefined || msg.toolDurationMs !== undefined;
  const statusIcon = msg.isError ? "\u274C" : isDone ? "\u2705" : "\u{1F528}";
  const hasTrace = !!msg.toolTraceId;
  const inputContent = traceContent.inputContent;
  const resultContent = hasTrace ? traceContent.resultContent : legacyContent.displayContent;
  const displayInputContent = inputContent === undefined
    ? inputContent
    : stripEventTruncationSuffix(inputContent, msg.toolInputTruncation);
  const displayResultContent = resultContent === undefined
    ? resultContent
    : stripEventTruncationSuffix(resultContent, msg.toolResultTruncation);
  const shortName = (msg.toolName ?? msg.content).replace(/^mcp__.*?__/, "");
  const duration = msg.toolDurationMs
    ? `(${(msg.toolDurationMs / 1000).toFixed(1)}s)`
    : "";

  const toggleExpanded = () => {
    if (forcedOpen) {
      setDismissedFocusRequest(focusRequestId);
      return;
    }
    const next = !isExpanded;
    setExpanded(next);
    if (next) traceContent.loadTrace();
  };

  const details = (
    <>
      {isExpanded && (inputContent || msg.toolInputTruncation) && (
        <div className="ml-5 mt-0.5">
          <pre data-slot="chat-tool-body" className="text-xs text-muted-foreground bg-input rounded-floor px-2 py-1.5 whitespace-pre-wrap break-words overflow-auto max-h-40 font-mono">
            {displayInputContent}
          </pre>
          {msg.toolInputTruncation && (
            <EventTruncationMetadata
              truncation={msg.toolInputTruncation}
              sessionId={sessionId}
              eventId={msg.eventId}
            />
          )}
        </div>
      )}
      {isExpanded && (resultContent || msg.toolResultTruncation) && (
        <div className={cn("ml-5", msg.toolInputTruncation ? "mt-2" : "mt-0.5")}>
          <pre data-slot="chat-tool-body" className={cn(
            "text-xs bg-input rounded-floor px-2 py-1.5 whitespace-pre-wrap break-words overflow-auto max-h-40 font-mono",
            msg.isError ? "chat-tone-danger-text" : "text-muted-foreground",
          )}>
            {displayResultContent}
          </pre>
          {!hasTrace && legacyContent.isTruncated && !msg.toolResultTruncation && (
            <ShowFullContentButton
              loading={legacyContent.loading}
              error={legacyContent.error}
              onClick={legacyContent.loadFullContent}
            />
          )}
          {msg.toolResultTruncation && (
            <EventTruncationMetadata
              truncation={msg.toolResultTruncation}
              sessionId={sessionId}
              eventId={msg.fullContentEventId ?? msg.eventId}
            />
          )}
        </div>
      )}
      {isExpanded && traceContent.progressContent && (
        <pre data-slot="chat-tool-body" className="text-xs text-muted-foreground bg-input rounded-floor px-2 py-1.5 ml-5 mt-0.5 whitespace-pre-wrap break-words overflow-auto max-h-40 font-mono">
          {traceContent.progressContent}
        </pre>
      )}
      {isExpanded && hasTrace && (traceContent.loading || traceContent.error) && (
        <div className="ml-5">
          <ShowFullContentButton
            loading={traceContent.loading}
            error={traceContent.error}
            onClick={traceContent.loadTrace}
          />
        </div>
      )}
    </>
  );

  if (presentation === "manuscript") {
    const StatusIcon = msg.isError ? X : isDone ? Check : Clock;
    return (
      <div
        data-slot="manuscript-tool-call-item"
        data-tree-node-id={msg.treeNodeId}
        data-chat-tool-item={msg.treeNodeId}
      >
        <button
          type="button"
          aria-expanded={isExpanded}
          data-slot="tool-call-item-toggle"
          onClick={toggleExpanded}
          className={cn(
            "flex h-6 w-full min-w-0 items-center gap-1.5 overflow-hidden hover:text-foreground",
            msg.isError ? "chat-tone-danger-text" : "text-muted-foreground",
          )}
        >
          {isExpanded
            ? <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            : <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />}
          <StatusIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate text-left">{shortName}</span>
          {duration && <span className="shrink-0 text-muted-foreground">{duration}</span>}
        </button>
        {details}
      </div>
    );
  }

  return (
    <div data-tree-node-id={msg.treeNodeId} data-chat-tool-item={msg.treeNodeId}>
      <button
        type="button"
        aria-expanded={isExpanded}
        data-slot="tool-call-item-toggle"
        onClick={toggleExpanded}
        className={cn(
          "text-xs font-mono flex items-center gap-1",
          msg.isError ? "chat-tone-danger-text" : "text-muted-foreground",
          "hover:text-foreground",
        )}
      >
        <span className="text-xs">{isExpanded ? "\u25BC" : "\u25B6"}</span>
        <span>{statusIcon}</span>
        <span className="truncate">{msg.content}</span>
      </button>
      {details}
    </div>
  );
});

export function isToolFocusTarget(msg: ChatMessage, focusEventId?: number): boolean {
  if (focusEventId === undefined) return false;
  return msg.eventId === focusEventId
    || (msg.treeNodeId?.endsWith(`-${focusEventId}`) ?? false);
}

/** 연속된 tool 메시지를 하나로 묶어 표시하는 그룹 컴포넌트 */
export const ToolCallGroup = memo(function ToolCallGroup({
  messages,
  presentation = "default",
  sessionId,
  expanded: controlledExpanded,
  onExpandedChange,
  toolFocusEventId,
  toolFocusRequestId,
}: {
  messages: ChatMessage[];
  presentation?: "default" | "manuscript";
  sessionId?: string;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** 검색 도착이 가리키는 도구 이벤트 id. 그 항목을 펼치고 고리를 받게 한다. */
  toolFocusEventId?: number;
  toolFocusRequestId?: number;
}) {
  const { t } = useTranslation();
  const activityBodyId = useId();
  const [internalExpanded, setInternalExpanded] = useState(false);
  const expanded = controlledExpanded ?? internalExpanded;
  const toggleExpanded = () => {
    const next = !expanded;
    if (onExpandedChange) onExpandedChange(next);
    else setInternalExpanded(next);
  };
  const hasError = messages.some((m) => m.isError);
  const failureCount = messages.filter((m) => m.role === "tool" && m.isError).length;
  const toolMessages = messages.filter((message) => message.role === "tool");
  const allDone = messages.length > 0 && messages.every(
    (m) => m.toolResult !== undefined || m.toolDurationMs !== undefined,
  );
  const statusLabel = hasError ? t("ui.chat.failed") : allDone ? t("ui.chat.done") : t("ui.chat.running");
  const statusClassName = hasError
    ? "chat-tone-danger-text"
    : allDone
      ? "chat-tone-success-text"
      : undefined;
  const hasRunningTool = toolMessages.some(
    (message) => !message.isError && message.toolResult === undefined && message.toolDurationMs === undefined,
  );

  if (presentation === "manuscript") {
    return (
      <div className="flex py-1" data-slot="chat-activity-row" data-tree-node-id={toolMessages[0]?.treeNodeId}>
        <div className="w-full min-w-0">
          <CollapsibleCaptionHeader
            id={activityBodyId}
            expanded={expanded}
            title={
              <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                <Wrench className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate font-medium">{t("ui.chat.toolCount", { total: toolMessages.length })}</span>
                {hasRunningTool && <span className="shrink-0">{t("ui.chat.running")}</span>}
                {failureCount > 0 && <span className="shrink-0 chat-tone-danger-text">{t("ui.chat.toolFailureCount", { total: failureCount })}</span>}
              </span>
            }
            align="end"
            alignmentInset="content"
            onToggle={toggleExpanded}
            className="w-full motion-safe:active:scale-100"
            data-slot="manuscript-activity-toggle"
          />
          {expanded && (
            <div id={activityBodyId} data-slot="manuscript-activity-items" className="ml-5 mt-1 space-y-0.5">
              {messages.map((msg) => msg.role === "tool"
                ? (
                  <ToolCallItem
                    key={msg.id}
                    msg={msg}
                    presentation="manuscript"
                    sessionId={sessionId}
                    focused={isToolFocusTarget(msg, toolFocusEventId)}
                    focusRequestId={toolFocusRequestId}
                  />
                )
                : <ThinkingMessage key={msg.id} msg={msg} presentation="manuscript" sessionId={sessionId} />)}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-2 px-3 py-1" data-slot="chat-tool-row" data-tree-node-id={messages[0]?.treeNodeId}>
      <span className="w-8 shrink-0" />
      <div className="flex-1 min-w-0">
        <button
          type="button"
          aria-expanded={expanded}
          data-slot="tool-call-group-toggle"
          onClick={toggleExpanded}
          className="flex h-6 w-full min-w-0 items-center gap-1.5 overflow-hidden text-xs leading-[18px] text-muted-foreground hover:text-foreground"
        >
          {expanded
            ? <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            : <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />}
          <Wrench className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate font-medium">
            {t("ui.chat.toolCalls")} {messages.length} · <span className={statusClassName}>{statusLabel}</span>
          </span>
        </button>
        {expanded && (
          <div data-slot="tool-call-group-items" className="ml-4 mt-1 space-y-0.5">
            {messages.map((msg) => (
              <ToolCallItem
                key={msg.id}
                msg={msg}
                sessionId={sessionId}
                focused={isToolFocusTarget(msg, toolFocusEventId)}
                focusRequestId={toolFocusRequestId}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
