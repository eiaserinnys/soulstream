import { memo } from "react";
import type { LlmContext } from "./hooks";
import { ToolCallGroup } from "./ToolCallGroup";
import { ChatMessageItem } from "./ChatMessageItem";
import { ChatThinkingIndicator } from "./ChatThinkingIndicator";
import { PendingMessageBubble } from "./PendingMessageBubble";
import type { PendingChatSend } from "../../stores/dashboard-store-types";
import type { ChatTimelineItem } from "./ChatView.thinking-indicator";

/**
 * ChatView의 리스트 항목 렌더러.
 *
 * Phase 4에서 `@tanstack/react-virtual` → `react-virtuoso`로 교체하면서
 * 외부에서 주입하던 `vi`(VirtualItem) 및 `measureElement` 바인딩이 제거되었다.
 * virtuoso는 내부 `ResizeObserver`로 항목을 측정하므로 외부 ref 바인딩이 필요 없다.
 *
 * `data-tree-node-id` 등 하위 컴포넌트가 노출하는 DOM 속성은 그대로 유지된다.
 * ChatView는 Virtuoso 행 key로 행을 찾고 이 속성으로 하이라이트 요소를 찾는다.
 */

export type VirtualizedItemProps = {
  item: ChatTimelineItem;
  presentation?: "default" | "manuscript";
  narration?: boolean;
  llmContext?: LlmContext;
  sessionId?: string;
  toolGroupKey?: string;
  toolGroupExpanded?: boolean;
  toolFocusEventId?: number;
  toolFocusRequestId?: number;
  onToolGroupExpandedChange?: (key: string, expanded: boolean) => void;
  onRetryPending?: (pending: PendingChatSend) => void;
  onRestorePending?: (pending: PendingChatSend) => void;
  onDismissPending?: (pending: PendingChatSend) => void;
  onDismissDelivery?: (inputId: string) => void;
  deliveryFailures?: Readonly<Record<string, string>>;
  onRetryDelivery?: (message: { text: string; attachmentPaths: readonly string[] }) => void;
  onRestoreDelivery?: (text: string) => void;
};

function VirtualizedItemImpl({
  item,
  presentation = "default",
  narration = false,
  llmContext,
  sessionId,
  toolGroupKey,
  toolGroupExpanded,
  toolFocusEventId,
  toolFocusRequestId,
  onToolGroupExpandedChange,
  onRetryPending,
  onRestorePending,
  onDismissPending,
  onDismissDelivery,
  deliveryFailures,
  onRetryDelivery,
  onRestoreDelivery,
}: VirtualizedItemProps) {
  if (item.type === "thinking-indicator") {
    return <ChatThinkingIndicator presentation={presentation} />;
  }
  if (item.type === "pending-message") {
    if (!sessionId) return null;
    return (
      <PendingMessageBubble
        sessionId={sessionId}
        pending={item.pending}
        presentation={presentation}
        onRetry={(_sessionId, pending) => onRetryPending?.(pending)}
        onRestore={(_sessionId, pending) => onRestorePending?.(pending)}
        onDismiss={onDismissPending && ((_sessionId, pending) => onDismissPending(pending))}
      />
    );
  }
  if (item.type === "summary-group") {
    return (
      <>
        <VirtualizedItemImpl
          item={item.anchor}
          presentation={presentation}
          narration={narration}
          llmContext={llmContext}
          sessionId={sessionId}
          toolGroupKey={toolGroupKey}
          toolGroupExpanded={toolGroupExpanded}
          toolFocusEventId={toolFocusEventId}
          toolFocusRequestId={toolFocusRequestId}
          onToolGroupExpandedChange={onToolGroupExpandedChange}
          onRetryPending={onRetryPending}
          onRestorePending={onRestorePending}
          onDismissPending={onDismissPending}
          onDismissDelivery={onDismissDelivery}
          deliveryFailures={deliveryFailures}
          onRetryDelivery={onRetryDelivery}
          onRestoreDelivery={onRestoreDelivery}
        />
        {item.summaries.map((summary) => (
          <ChatMessageItem
            key={summary.treeNodeId}
            msg={summary}
            llmContext={llmContext}
            sessionId={sessionId}
            presentation={presentation}
            narration={false}
            deliveryFailures={deliveryFailures}
            onRetryDelivery={onRetryDelivery}
            onRestoreDelivery={onRestoreDelivery}
            onDismissDelivery={onDismissDelivery}
          />
        ))}
      </>
    );
  }
  if (item.type === "tool-group") {
    return (
      <ToolCallGroup
        messages={item.messages}
        sessionId={sessionId}
        expanded={toolGroupExpanded}
        toolFocusEventId={toolFocusEventId}
        toolFocusRequestId={toolFocusRequestId}
        onExpandedChange={toolGroupKey && onToolGroupExpandedChange
          ? (expanded) => onToolGroupExpandedChange(toolGroupKey, expanded)
          : undefined}
      />
    );
  }
  if (item.type === "activity-group") {
    return (
      <ToolCallGroup
        messages={item.messages}
        sessionId={sessionId}
        presentation="manuscript"
        expanded={toolGroupExpanded}
        toolFocusEventId={toolFocusEventId}
        toolFocusRequestId={toolFocusRequestId}
        onExpandedChange={toolGroupKey && onToolGroupExpandedChange
          ? (expanded) => onToolGroupExpandedChange(toolGroupKey, expanded)
          : undefined}
      />
    );
  }
  return (
    <ChatMessageItem
      msg={item.msg}
      llmContext={llmContext}
      sessionId={sessionId}
      presentation={presentation}
      narration={narration}
      toolFocusEventId={toolFocusEventId}
      toolFocusRequestId={toolFocusRequestId}
      deliveryFailures={deliveryFailures}
      onRetryDelivery={onRetryDelivery}
      onRestoreDelivery={onRestoreDelivery}
      onDismissDelivery={onDismissDelivery}
    />
  );
}

/**
 * memo 기본 shallow 비교는 wrapper 객체({type, msg|messages})가 매번 새 reference로
 * 생성되어 항상 fail한다 (lib/grouping.ts groupMessages가 매 호출마다 새 wrapper를
 * push하기 때문). arePropsEqual로 wrapper 안쪽의 ChatMessage reference 동일성을
 * 비교하여 flatten-tree identity 캐시의 효과를 VirtualizedItem까지 전달한다.
 *
 * ChatMessageItem 시그니처({msg, llmContext?, sessionId?})는 닫혀 있어 onClick 등
 * 새 reference로 재생성되는 추가 props 위험이 없다. ChatMessageItem 자체도 memo로
 * 별도 보호되어 이중 안전망.
 */
export function arePropsEqual(prev: VirtualizedItemProps, next: VirtualizedItemProps): boolean {
  if (prev.presentation !== next.presentation) return false;
  if (prev.narration !== next.narration) return false;
  if (prev.llmContext !== next.llmContext) return false;
  if (prev.sessionId !== next.sessionId) return false;
  if (prev.toolGroupKey !== next.toolGroupKey) return false;
  if (prev.toolGroupExpanded !== next.toolGroupExpanded) return false;
  if (prev.toolFocusEventId !== next.toolFocusEventId) return false;
  if (prev.toolFocusRequestId !== next.toolFocusRequestId) return false;
  if (prev.onToolGroupExpandedChange !== next.onToolGroupExpandedChange) return false;
  if (prev.onRetryPending !== next.onRetryPending) return false;
  if (prev.onRestorePending !== next.onRestorePending) return false;
  if (prev.onDismissPending !== next.onDismissPending) return false;
  if (prev.onDismissDelivery !== next.onDismissDelivery) return false;
  if (prev.deliveryFailures !== next.deliveryFailures) return false;
  if (prev.onRetryDelivery !== next.onRetryDelivery) return false;
  if (prev.onRestoreDelivery !== next.onRestoreDelivery) return false;
  if (prev.item.type !== next.item.type) return false;
  if (
    prev.item.type === "thinking-indicator" &&
    next.item.type === "thinking-indicator"
  ) return true;
  if (prev.item.type === "pending-message" && next.item.type === "pending-message") {
    return prev.item.pending === next.item.pending;
  }
  if (prev.item.type === "single" && next.item.type === "single") {
    return prev.item.msg === next.item.msg;
  }
  if (prev.item.type === "tool-group" && next.item.type === "tool-group") {
    const a = prev.item.messages;
    const b = next.item.messages;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  if (prev.item.type === "activity-group" && next.item.type === "activity-group") {
    const a = prev.item.messages;
    const b = next.item.messages;
    return a.length === b.length && a.every((message, index) => message === b[index]);
  }
  if (prev.item.type === "summary-group" && next.item.type === "summary-group") {
    if (!arePropsEqual(
      { ...prev, item: prev.item.anchor },
      { ...next, item: next.item.anchor },
    )) return false;
    const a = prev.item.summaries;
    const b = next.item.summaries;
    return a.length === b.length && a.every((summary, index) => summary === b[index]);
  }
  return false;
}

export const VirtualizedItem = memo(VirtualizedItemImpl, arePropsEqual);
