import type { ChatRenderItem } from './groupChatEvents';
import type { ChatFocusTarget } from '../../../../packages/search-contract/src/search_focus';
import type { SessionEvent } from '../../api/types';

/**
 * 이미 불러온 대화 안에 표적의 보이는 행이 있는지 본다. 채팅을 처음 열 때
 * 최신 쪽만 불러온 store에는 아주 오래된 표적이 없으므로 앵커 창을 받아야 한다.
 */
export function isChatFocusPresent(
  events: readonly SessionEvent[],
  eventId: number,
  target: ChatFocusTarget,
): boolean {
  if (target === 'session') return true;
  if (events.some((event) => Number(event.id) === eventId)) return true;
  if (target !== 'assistant_turn') return false;
  return events.some(
    (event) => event.type === 'assistant_message' && Number(event.id) < eventId,
  );
}

export function findChatRenderItemKeyForEvent(
  items: ChatRenderItem[],
  eventId: number,
): string | null {
  return items.find((item) => renderItemContainsEventId(item, eventId))?.key ?? null;
}

export interface ChatFocusAnchor {
  itemKey: string;
  /** 포커스가 도구 행이면 그 행의 tool_start id. 아니면 null. */
  toolStartEventId: number | null;
}

export function findChatFocusAnchor(
  items: ChatRenderItem[],
  eventId: number,
): ChatFocusAnchor | null {
  for (const item of items) {
    if (!renderItemContainsEventId(item, eventId)) continue;
    return {
      itemKey: item.key,
      toolStartEventId: focusedToolStartEventId(item, eventId),
    };
  }
  return null;
}

function focusedToolStartEventId(
  item: ChatRenderItem,
  eventId: number,
): number | null {
  if (item.kind === 'tool') {
    return Number(item.start.id) === eventId || Number(item.result?.id) === eventId
      ? Number(item.start.id)
      : null;
  }
  if (item.kind === 'activity') {
    const entry = item.items.find((candidate) => candidate.kind === 'tool' && (
      Number(candidate.start.id) === eventId
      || Number(candidate.result?.id) === eventId
    ));
    return entry?.kind === 'tool' ? Number(entry.start.id) : null;
  }
  return null;
}

/**
 * assistant_turn(result/complete) 결과는 화면에 행이 없으므로 그 턴의 마지막
 * assistant_message 행으로 옮긴다. 옮길 행이 없으면 원래 id를 그대로 쓴다.
 */
export function resolveChatFocusEventId(
  items: ChatRenderItem[],
  eventId: number,
  target: ChatFocusTarget,
): number {
  if (target !== 'assistant_turn') return eventId;
  let resolved = eventId;
  let resolvedId = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    for (const candidate of assistantMessageEventIds(item)) {
      if (candidate < eventId && candidate > resolvedId) {
        resolved = candidate;
        resolvedId = candidate;
      }
    }
  }
  return resolved;
}

function assistantMessageEventIds(item: ChatRenderItem): number[] {
  if (item.kind === 'event') {
    return item.event.type === 'assistant_message' ? [Number(item.event.id)] : [];
  }
  if (item.kind === 'agent-message-group') {
    return item.events
      .filter((row) => row.event.type === 'assistant_message')
      .map((row) => Number(row.event.id));
  }
  return [];
}

export function renderItemContainsEventId(
  item: ChatRenderItem,
  eventId: number,
): boolean {
  if (item.kind === 'typing') return false;
  if (item.kind === 'jev-candidates') return false;
  if (item.kind === 'turn-usage') {
    return Number(item.event.id) === eventId
      || item.summaries?.some((summary) => Number(summary.event.id) === eventId) === true;
  }
  if (item.kind === 'turn-summary') {
    return Number(item.event.id) === eventId;
  }
  if (item.kind === 'tool') {
    return (
      Number(item.start.id) === eventId ||
      Number(item.result?.id) === eventId ||
      item.summaries?.some((summary) => Number(summary.event.id) === eventId) === true
    );
  }
  if (item.kind === 'agent-message-group') {
    return item.events.some((row) => Number(row.event.id) === eventId
      || row.summaries?.some((summary) => Number(summary.event.id) === eventId) === true);
  }
  if (item.kind === 'activity') {
    return item.items.some((entry) => {
      if (entry.kind === 'tool') {
        return (
          Number(entry.start.id) === eventId ||
          Number(entry.result?.id) === eventId ||
          entry.summaries?.some((summary) => Number(summary.event.id) === eventId) === true
        );
      }
      return (
        Number(entry.event.id) === eventId ||
        entry.summaries?.some((summary) => Number(summary.event.id) === eventId) === true
      );
    });
  }
  return (
    Number(item.event.id) === eventId ||
    item.summaries?.some((summary) => Number(summary.event.id) === eventId) === true
  );
}
