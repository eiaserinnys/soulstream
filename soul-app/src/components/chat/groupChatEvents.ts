import type { SessionEvent, SessionEventType } from '../../api/types';
import type { HistoricalMessage } from '../../api/client';
import type { PersistentTurnUsageMode } from '../../../../packages/wire-schema/src/persistent_session_settings';
import {
  getOptimisticAfterEventId,
  type StreamingSlotKind,
  type StreamingSlots,
} from '../../store/chatStore';
import { placeJevCandidateCaptions, placeTurnSummaries } from './turnSummaryProjection';
import type { ManuscriptActivityRenderItem } from './manuscriptActivityProjection';
import { placePersistentInstructionRecordedCaptions } from './persistentInstructionRecordedProjection';
import { isHiddenConversationInput } from './hiddenConversationProjection';
import { RENDERED_EVENT_TYPES } from '../events/eventRowTypes';

/** FlatList items: events, paired tools, turn captions, manuscript activity, and typing. */
export type TurnSummaryRenderItem = {
  kind: 'turn-summary';
  event: SessionEvent;
  content: string;
  anchorEventId: number;
  key: string;
};

export type ChatEventRenderItem = {
  kind: 'event';
  event: SessionEvent;
  key: string;
  summaries?: TurnSummaryRenderItem[];
  turnUsageCaption?: TurnUsageCaption;
  turnUsageMode?: PersistentTurnUsageMode;
  manuscriptNarration?: boolean;
  streaming?: boolean;
};

export type ChatToolRenderItem = {
  kind: 'tool';
  start: SessionEvent;
  result?: SessionEvent;
  key: string;
  summaries?: TurnSummaryRenderItem[];
};

export type JevCandidatesRenderItem = {
  kind: 'jev-candidates';
  title: string;
  lines: string[];
  anchorEventId: number;
  key: string;
};

export type TurnUsageCaption = {
  title: string;
  expandedTitle?: string;
  lines: string[];
};

export type PersistentInstructionRecordedCaption = {
  instructions: Array<{ id: string; text: string; source_turns: string[] }>;
  capReached: boolean;
};

export type TurnUsageRenderItem = TurnUsageCaption & {
  kind: 'turn-usage';
  event: SessionEvent;
  key: string;
  summaries?: TurnSummaryRenderItem[];
};

export type TurnEndCaptionsRenderItem = {
  kind: 'turn-end-captions';
  event: SessionEvent;
  key: string;
  usage?: TurnUsageCaption;
  turnUsageMode?: PersistentTurnUsageMode;
  summaries?: TurnSummaryRenderItem[];
  persistentInstructionRecorded?: PersistentInstructionRecordedCaption;
};

export type EventRenderItem = ChatEventRenderItem;

export type AgentMessageGroupRenderItem = {
  kind: 'agent-message-group';
  events: EventRenderItem[];
  key: string;
};

export type ChatRenderItem =
  | ChatEventRenderItem
  | ChatToolRenderItem
  | TurnSummaryRenderItem
  | JevCandidatesRenderItem
  | TurnUsageRenderItem
  | TurnEndCaptionsRenderItem
  | AgentMessageGroupRenderItem
  | ManuscriptActivityRenderItem
  | { kind: 'typing'; key: string };

export interface PersistentDisplayProjectionSettings {
  showGenerationSeparator: boolean;
  showJevCandidates: boolean;
  showWorkDetails?: boolean;
}

function shouldHideManuscriptEvent(event: SessionEvent): boolean {
  const data = event.data as Record<string, unknown> | undefined;

  if (event.type === 'session_notification') {
    return data?.delivery_intent === 'completion_notification'
      || data?.delivery_intent === 'runtime_followup';
  }

  const callerInfo = data?.caller_info;
  const userUtterance = event.type === 'user_message'
    || event.type === 'intervention_sent'
    || (event.type === 'realtime_transcript' && data?.role === 'user');

  if (!userUtterance) return false;
  return callerInfo !== null && typeof callerInfo === 'object'
    && (callerInfo as Record<string, unknown>).source === 'agent';
}

const SILENT_MANUSCRIPT_TOKEN = '[SILENT]';

export function isManuscriptSilentTokenText(text: string, isStreaming = false): boolean {
  const trimmed = text.trim();
  return trimmed === SILENT_MANUSCRIPT_TOKEN
    || (isStreaming && trimmed.length > 0 && SILENT_MANUSCRIPT_TOKEN.startsWith(trimmed));
}

export function isStandaloneKoreanYesAck(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === '네.' || trimmed === '네'; // i18n-ignore: 에이전트 답글 원문 판별이며 화면 문구가 아니다
}

function isSuppressedManuscriptTurnEvent(event: SessionEvent): boolean {
  const data = event.data as Record<string, unknown> | undefined;
  const contextItems = [data?.context, data?.context_items, data?.contextItems]
    .filter(Array.isArray)
    .flat() as unknown[];
  const hasClosedReportContext = contextItems.some((item) => (
    typeof item === 'object'
    && item !== null
    && (item as Record<string, unknown>).key === 'persistent_report_closed'
  ));

  return shouldHideManuscriptEvent(event)
    || isHiddenConversationInput(event)
    || hasClosedReportContext;
}

function startsManuscriptTurn(event: SessionEvent): boolean {
  const data = event.data as Record<string, unknown> | undefined;
  return event.type === 'user_message'
    || event.type === 'intervention_sent'
    || (event.type === 'realtime_transcript' && data?.role === 'user')
    || event.type === 'session_notification';
}

function isAssistantTextEvent(event: SessionEvent): boolean {
  const data = event.data as Record<string, unknown> | undefined;
  return event.type === 'assistant_message'
    || event.type === 'text_delta'
    || (event.type === 'realtime_transcript' && data?.role !== 'user');
}

function hasAssistantAttachments(event: SessionEvent): boolean {
  const data = event.data as Record<string, unknown> | undefined;
  const hasAttachmentIds = [
    data?.attachment_ids,
    data?.attachments,
    data?.outputAttachments,
    data?.attachmentIds,
  ].some((attachments) => Array.isArray(attachments) && attachments.length > 0);
  return hasAttachmentIds
    || Number(data?.attachment_count) > 0
    || Number(data?.attachmentCount) > 0;
}

function isManuscriptTurnEndCaption(item: ChatRenderItem): boolean {
  return item.kind === 'turn-end-captions'
    || item.kind === 'turn-summary'
    || item.kind === 'jev-candidates'
    || (item.kind === 'event'
      && (item.event.type === 'complete' || item.event.type === 'context_usage'));
}

function isManuscriptTurnEnd(item: ChatRenderItem): boolean {
  return item.kind === 'turn-end-captions'
    || (item.kind === 'event'
      && (item.event.type === 'complete' || item.event.type === 'error'));
}

function hideOrphanedManuscriptTurnCaptions(items: ChatRenderItem[]): ChatRenderItem[] {
  const removedIndexes = new Set<number>();
  let turnStartIndex = -1;
  let allOpenersHidden = false;
  let hasSurvivingResponseOrError = false;
  let hasResponseOrEnd = false;

  const finishTurn = (endIndex: number) => {
    if (turnStartIndex < 0 || !allOpenersHidden || hasSurvivingResponseOrError) return;
    for (let index = turnStartIndex; index < endIndex; index += 1) {
      if (isManuscriptTurnEndCaption(items[index])) removedIndexes.add(index);
    }
  };

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.kind === 'event' && startsManuscriptTurn(item.event)) {
      const hidden = shouldHideManuscriptEvent(item.event);
      const joinsHiddenOpeners = turnStartIndex >= 0
        && allOpenersHidden
        && !hasResponseOrEnd
        && hidden;

      if (!joinsHiddenOpeners) {
        finishTurn(index);
        turnStartIndex = index;
        allOpenersHidden = hidden;
        hasSurvivingResponseOrError = false;
        hasResponseOrEnd = false;
      }
      continue;
    }

    if (turnStartIndex < 0) continue;
    if (item.kind === 'event' && (isAssistantTextEvent(item.event) || item.event.type === 'error')) {
      hasSurvivingResponseOrError = true;
      hasResponseOrEnd = true;
    } else if (isManuscriptTurnEnd(item)) {
      hasResponseOrEnd = true;
    }
  }

  finishTurn(items.length);
  return items.filter((_, index) => !removedIndexes.has(index));
}

/** Removes PAS-only delivery notices and delegated-agent input rows. */
export function projectManuscriptMessages(items: ChatRenderItem[]): ChatRenderItem[] {
  let inSuppressedTurn = false;

  const responsesFiltered = items.filter((item) => {
    if (item.kind !== 'event') return true;

    const event = item.event;
    const data = event.data as Record<string, unknown> | undefined;
    if (startsManuscriptTurn(event)) {
      inSuppressedTurn = isSuppressedManuscriptTurnEvent(event);
    }

    if (!isAssistantTextEvent(event) || hasAssistantAttachments(event)) return true;

    const text = textPayload(event);
    const isStreaming = item.streaming === true
      || event.type === 'text_delta'
      || Boolean(data?._live_only);
    if (isManuscriptSilentTokenText(text, isStreaming)) return false;
    return !(inSuppressedTurn && isStandaloneKoreanYesAck(text));
  });

  return hideOrphanedManuscriptTurnCaptions(responsesFiltered)
    .filter((item) => item.kind !== 'event' || !shouldHideManuscriptEvent(item.event));
}

function streamingIdentity(event: SessionEvent): string | null {
  const data = event.data as Record<string, unknown> | undefined;
  const identity =
    data?.streamIdentity ??
    data?.tool_use_id ??
    data?.item_id ??
    data?.parent_event_id;
  return identity === undefined || identity === null ? null : String(identity);
}

function streamingSlotRenderKey(
  kind: StreamingSlotKind,
  event: SessionEvent,
): string {
  const identity = streamingIdentity(event);
  return identity ? `stream-${kind}-${identity}` : `stream-${kind}`;
}

function finalAssistantRenderKey(baseId: string, event: SessionEvent): string {
  const identity = streamingIdentity(event);
  return identity ? `stream-assistant-${identity}` : `evt-${baseId}`;
}

export function streamingSlotRenderItems(
  streamingSlots: StreamingSlots | undefined,
): ChatRenderItem[] {
  const out: ChatRenderItem[] = [];
  if (streamingSlots?.thinking) {
    out.push({
      kind: 'event',
      event: streamingSlots.thinking,
      key: streamingSlotRenderKey('thinking', streamingSlots.thinking),
    });
  }
  if (streamingSlots?.assistant) {
    out.push({
      kind: 'event',
      event: streamingSlots.assistant,
      key: streamingSlotRenderKey('assistant', streamingSlots.assistant),
      streaming: true,
    });
  }
  for (const event of Object.values(streamingSlots?.assistantByStream ?? {})) {
    out.push({
      kind: 'event',
      event,
      key: streamingSlotRenderKey('assistant', event),
      streaming: true,
    });
  }
  return out;
}

function textPayload(e: SessionEvent): string {
  const d = e.data as any;
  if (typeof d?.content === 'string') return d.content;
  if (typeof d?.text === 'string') return d.text;
  if (typeof d?.delta === 'string') return d.delta;
  return '';
}

function mergeLiveText(current: string, event: SessionEvent): string {
  const next = textPayload(event);
  return (event.data as any)?.liveTextMode === 'replace'
    ? next
    : current + next;
}

function makeTextEvent(base: SessionEvent, text: string): SessionEvent {
  return {
    ...base,
    data: {
      ...base.data,
      text,
    },
  };
}

function makeFinalAssistantEvent(base: SessionEvent, text: string): SessionEvent {
  const data = { ...base.data };
  delete data._live_only;
  return {
    ...base,
    type: 'assistant_message',
    data: {
      ...data,
      type: 'assistant_message',
      text,
    },
  };
}

function isAppServerTextDelta(e: SessionEvent): boolean {
  return (
    (e.data as any)?.raw_event_type === 'item/agentMessage/delta'
    || typeof (e.data as any)?.streamIdentity === 'string'
  );
}

function appServerStreamKey(e: SessionEvent): string | null {
  // Durable replay predates hub decoration, so raw item identity must win when
  // comparing it with a later decorated final carrying both forms.
  const key = (e.data as any)?.tool_use_id
    ?? (e.data as any)?.item_id
    ?? (e.data as any)?.streamIdentity;
  return typeof key === 'string' && key ? key : null;
}

function isAppServerFinalAssistant(e: SessionEvent): boolean {
  return e.type === 'assistant_message' && (e.data as any)?._final_for_live_stream === true;
}

function isLiveOnlyTextLifecycle(e: SessionEvent): boolean {
  return (
    (
      (e.data as any)?._live_only === true
      || typeof (e.data as any)?.streamIdentity === 'string'
    ) &&
    (e.type === 'text_start' || e.type === 'text_delta' || e.type === 'text_end')
  );
}

function isCoveredBySnapshot(
  event: SessionEvent,
  snapshotStreams: Readonly<Record<string, true>> | undefined,
): boolean {
  if (!snapshotStreams || !isLiveOnlyTextLifecycle(event)) return false;
  const identity = (event.data as any)?.streamIdentity;
  if (typeof identity === 'string' && identity.length > 0) {
    return snapshotStreams[identity] === true;
  }
  // Production durable replay is persisted before hub decoration, so its raw
  // lifecycle has no opaque identity to compare. An active snapshot owns it.
  return Object.keys(snapshotStreams).length > 0;
}

function collectFinalizedStreamKeys(events: SessionEvent[]): Set<string> {
  const keys = new Set<string>();
  for (const event of events) {
    if (!isAppServerFinalAssistant(event)) continue;
    const key = appServerStreamKey(event);
    if (key) keys.add(key);
  }
  return keys;
}

function shouldSkipFinalizedLiveText(
  e: SessionEvent,
  finalizedStreamKeys: Set<string>,
): boolean {
  if (!isLiveOnlyTextLifecycle(e)) return false;
  const key = appServerStreamKey(e);
  return !!key && finalizedStreamKeys.has(key);
}

function collectFinalizedLiveText(
  events: SessionEvent[],
  finalizedStreamKeys: Set<string>,
): Map<string, { base: SessionEvent; text: string }> {
  const buffers = new Map<string, { base: SessionEvent | null; text: string }>();
  for (const event of events) {
    if (!shouldSkipFinalizedLiveText(event, finalizedStreamKeys)) continue;
    if (event.type !== 'text_delta') continue;
    const key = appServerStreamKey(event);
    if (!key) continue;
    const current = buffers.get(key) ?? { base: null, text: '' };
    buffers.set(key, {
      base: current.base ?? event,
      text: mergeLiveText(current.text, event),
    });
  }

  const out = new Map<string, { base: SessionEvent; text: string }>();
  for (const [key, value] of buffers) {
    if (value.base && value.text.trim().length > 0) {
      out.set(key, { base: value.base, text: value.text });
    }
  }
  return out;
}

export function hasActiveStreamingAssistantText(
  events: SessionEvent[],
  snapshotStreams?: Readonly<Record<string, true>>,
): boolean {
  const finalizedStreamKeys = collectFinalizedStreamKeys(events);
  let active = false;
  let text = '';
  let streamKey: string | null = null;
  for (const e of events) {
    if (isCoveredBySnapshot(e, snapshotStreams)) continue;
    if (shouldSkipFinalizedLiveText(e, finalizedStreamKeys)) continue;
    if (e.type === 'text_start') {
      active = true;
      text = '';
      streamKey = appServerStreamKey(e);
      continue;
    }
    if (e.type === 'text_delta') {
      if (active || isAppServerTextDelta(e)) {
        active = true;
        text = mergeLiveText(text, e);
        streamKey = streamKey ?? appServerStreamKey(e);
      }
      continue;
    }
    if (isAppServerFinalAssistant(e)) {
      const finalKey = appServerStreamKey(e);
      if (!streamKey || !finalKey || streamKey === finalKey) {
        active = false;
        text = '';
        streamKey = null;
      }
      continue;
    }
    if (e.type === 'text_end') {
      active = false;
      text = '';
      streamKey = null;
    }
  }
  return active && text.trim().length > 0;
}

/**
 * 이벤트 평면 배열을 RenderItem 배열로 변환한다.
 *
 * tool_start 발견 시, 같은 tool_use_id를 가진 다음 tool_result를 같은 그룹으로 묶는다.
 * 매칭되지 않은 tool_result(orphan)는 EventRenderer.tsx의 case 'tool_result' → null 분기로
 * 인해 zero-height invisible phantom cell이 되므로 (F-F), 출력에서 제외한다.
 * prepend로 매칭 tool_start가 도착하면 forward iterate가 매칭하여 자가 회복.
 */
export function groupChatEvents(
  events: SessionEvent[],
  snapshotStreams?: Readonly<Record<string, true>>,
  displaySettings?: PersistentDisplayProjectionSettings,
): ChatRenderItem[] {
  return placeCaptions(groupEventRows(events, snapshotStreams, displaySettings), events, displaySettings);
}

function placeCaptions(
  rows: ChatRenderItem[],
  events: SessionEvent[],
  displaySettings: PersistentDisplayProjectionSettings | undefined,
): ChatRenderItem[] {
  const withJevCandidateCaptions = displaySettings?.showJevCandidates === true
    ? placeJevCandidateCaptions(rows, events)
    : rows;
  const withTurnSummaries = placeTurnSummaries(withJevCandidateCaptions, events);
  return placePersistentInstructionRecordedCaptions(withTurnSummaries, events);
}

/** 서로 다른 구간에 놓이면 묶기 결과가 달라지는 이벤트의 공통 식별자(도구 짝, 스트림 확정본). */
function rowLink(event: SessionEvent): string | null {
  if (event.type === 'tool_start' || event.type === 'tool_result') {
    const data = event.data as any;
    const id = event.type === 'tool_start' ? data?.tool_use_id ?? data?.id : data?.tool_use_id;
    return id ? `tool:${id}` : null;
  }
  if (!isAppServerFinalAssistant(event) && !isLiveOnlyTextLifecycle(event)) return null;
  const key = appServerStreamKey(event);
  return key ? `stream:${key}` : null;
}

/** 처리 첫 단계에서 항상 텍스트 버퍼를 비우는 타입이라 그 앞에서 구간을 자를 수 있다. */
const ROW_BOUNDARY_TYPES: ReadonlySet<string> = new Set([
  'user_message', 'intervention_sent', 'tool_start', 'complete',
]);

/**
 * `from` 뒤에서 앞뒤가 독립인 마지막 경계. 짝을 기다리는 도구나 스트림은 턴이 끝나기 전까지
 * 앞 구간으로 굳히지 않는다.
 */
function lastIndependentBoundary(events: SessionEvent[], from: number): number {
  const lastByLink = new Map<string, number>();
  const answered = new Set<string>();
  for (let index = from; index < events.length; index += 1) {
    const link = rowLink(events[index]);
    if (link === null) continue;
    lastByLink.set(link, index);
    if (events[index].type === 'tool_result' || isAppServerFinalAssistant(events[index])) answered.add(link);
  }
  let boundary = from;
  let linkedUntil = from - 1;
  let waiting = false;
  for (let index = from; index < events.length; index += 1) {
    const event = events[index];
    if (!waiting && linkedUntil < index && ROW_BOUNDARY_TYPES.has(event.type)) boundary = index;
    if (event.type === 'complete' || event.type === 'error') waiting = false;
    const link = rowLink(event);
    if (link === null) continue;
    linkedUntil = Math.max(linkedUntil, lastByLink.get(link)!);
    waiting ||= !answered.has(link);
  }
  return boundary;
}

/**
 * `groupChatEvents`와 같은 결과를 내되, 이어 붙는 스트리밍에서는 굳은 앞 구간의 행 객체를
 * 다시 만들지 않는다. 앞 구간이 바뀌거나 뒤 이벤트가 앞 구간과 짝을 이루면 처음부터 묶는다.
 */
export function createChatEventGrouper(): typeof groupChatEvents {
  // 굳은 구간과 그 구간을 닫은 경계 이벤트. 경계가 빠지거나 밀리면 자른 자리가 무효다.
  let anchoredEvents: SessionEvent[] = [];
  let settledRows: ChatRenderItem[] = [];
  let settledLinks = new Set<string>();
  let settledSnapshot: Readonly<Record<string, true>> | undefined;
  let settledSeparator = false;

  return (events, snapshotStreams, displaySettings) => {
    const separator = displaySettings?.showGenerationSeparator === true;
    let settledCount = Math.max(anchoredEvents.length - 1, 0);
    const reusable = settledSnapshot === snapshotStreams
      && settledSeparator === separator
      && anchoredEvents.every((event, index) => events[index] === event)
      && events.slice(settledCount).every((event) => {
        const link = rowLink(event);
        return link === null || !settledLinks.has(link);
      });
    if (!reusable) {
      anchoredEvents = [];
      settledCount = 0;
      settledRows = [];
      settledLinks = new Set();
      settledSnapshot = snapshotStreams;
      settledSeparator = separator;
    }
    const boundary = lastIndependentBoundary(events, settledCount);
    if (boundary > settledCount) {
      const segment = events.slice(settledCount, boundary);
      settledRows = settledRows.concat(groupEventRows(segment, snapshotStreams, displaySettings));
      for (const event of segment) {
        const link = rowLink(event);
        if (link !== null) settledLinks.add(link);
      }
      anchoredEvents = events.slice(0, boundary + 1);
      settledCount = boundary;
    }
    const liveRows = groupEventRows(events.slice(settledCount), snapshotStreams, displaySettings);
    return placeCaptions(settledRows.concat(liveRows), events, displaySettings);
  };
}

function groupEventRows(
  events: SessionEvent[],
  snapshotStreams: Readonly<Record<string, true>> | undefined,
  displaySettings: PersistentDisplayProjectionSettings | undefined,
): ChatRenderItem[] {
  const out: ChatRenderItem[] = [];
  const consumed = new Set<number>();
  const finalizedStreamKeys = collectFinalizedStreamKeys(events);
  const finalizedLiveText = collectFinalizedLiveText(events, finalizedStreamKeys);
  let textBase: SessionEvent | null = null;
  let textBuffer = '';
  let textStreamActive = false;
  let textStreamKey: string | null = null;
  let textStreamLiveOnly = false;

  const flushText = ({ final = false }: { final?: boolean } = {}) => {
    if (textBase && textBuffer.trim().length > 0) {
      out.push({
        kind: 'event',
        event: final
          ? makeFinalAssistantEvent(textBase, textBuffer)
          : makeTextEvent(textBase, textBuffer),
        key: `evt-${textBase.id}`,
      });
    }
    textBase = null;
    textBuffer = '';
    textStreamActive = false;
    textStreamKey = null;
    textStreamLiveOnly = false;
  };

  events.forEach((e, i) => {
    if (consumed.has(i)) return;
    if (e.type === 'turn_summary' || e.type === 'debug' || e.type === 'result') return;
    if (e.type === 'report_timeline' || e.type === 'report_timeline_question_closed') {
      out.push({ kind: 'event', event: e, key: `evt-${e.id}` });
      return;
    }
    if (e.type === 'generation_started' && displaySettings?.showGenerationSeparator !== true) return;
    // Durable replay is stored before the hub decorates liveSeq/streamIdentity.
    // While a snapshot owns an active stream, its raw text lifecycle is already
    // represented by the recovered slot and must not become a second row.
    if (isCoveredBySnapshot(e, snapshotStreams)) return;
    if (shouldSkipFinalizedLiveText(e, finalizedStreamKeys)) return;

    // F-F: orphan tool_result 출력 제외. 정상 매칭된 tool_result는 위의 consumed.has(i)
    // 가드로 이미 skip되므로(아래 tool_start 분기에서 consumed.add(j) 처리), 본 가드는
    // *consumed에 들어가지 않은 orphan tool_result*에만 도달한다.
    if (e.type === 'tool_result') {
      return;
    }

    if (e.type === 'text_start') {
      flushText();
      textStreamActive = true;
      textStreamKey = appServerStreamKey(e);
      textStreamLiveOnly = isLiveOnlyTextLifecycle(e);
      return;
    }

    if (e.type === 'text_delta') {
      if (textStreamActive || isAppServerTextDelta(e)) {
        if (!textBase) textBase = e;
        textBuffer = mergeLiveText(textBuffer, e);
        textStreamActive = true;
        textStreamKey = textStreamKey ?? appServerStreamKey(e);
        textStreamLiveOnly ||= isLiveOnlyTextLifecycle(e);
      } else {
        out.push({ kind: 'event', event: e, key: `evt-${e.id}` });
      }
      return;
    }

    if (isAppServerFinalAssistant(e)) {
      const finalKey = appServerStreamKey(e);
      const live = finalKey ? finalizedLiveText.get(finalKey) : undefined;
      if (live) {
        flushText();
        out.push({
          kind: 'event',
          event: makeFinalAssistantEvent(e, textPayload(e) || live.text),
          key: finalAssistantRenderKey(live.base.id, e),
        });
        return;
      }
    }

    if (isAppServerFinalAssistant(e) && textBase) {
      const finalKey = appServerStreamKey(e);
      if (!textStreamKey || !finalKey || textStreamKey === finalKey) {
        textBuffer = textPayload(e) || textBuffer;
        const key = finalAssistantRenderKey(textBase.id, e);
        const text = textBuffer;
        textBase = null;
        textBuffer = '';
        textStreamActive = false;
        textStreamKey = null;
        textStreamLiveOnly = false;
        out.push({
          kind: 'event',
          event: makeFinalAssistantEvent(e, text),
          key,
        });
        return;
      }
    }

    if (e.type === 'text_end') {
      flushText({ final: !textStreamLiveOnly });
      return;
    }

    flushText();

    if (e.type === 'tool_start') {
      const startId =
        ((e.data as any)?.tool_use_id as string | undefined) ??
        ((e.data as any)?.id as string | undefined);
      let matched: SessionEvent | undefined;
      if (startId) {
        for (let j = i + 1; j < events.length; j++) {
          const r = events[j];
          if (
            r.type === 'tool_result' &&
            ((r.data as any)?.tool_use_id as string | undefined) === startId
          ) {
            matched = r;
            consumed.add(j);
            break;
          }
        }
      }
      out.push({ kind: 'tool', start: e, result: matched, key: `tool-${e.id}` });
      return;
    }

    if (!RENDERED_EVENT_TYPES.has(e.type)) return;
    out.push({
      kind: 'event',
      event: e,
      key: isAppServerFinalAssistant(e) ? finalAssistantRenderKey(e.id, e) : `evt-${e.id}`,
    });
  });

  flushText();
  return out;
}

export function placePendingOptimistic(
  items: ChatRenderItem[],
  pendingOptimistic: SessionEvent | undefined,
): ChatRenderItem[] {
  if (!pendingOptimistic) return items;
  const optimisticItem: ChatRenderItem = {
    kind: 'event',
    event: pendingOptimistic,
    key: `evt-${pendingOptimistic.id}`,
  };
  const afterEventId = getOptimisticAfterEventId(pendingOptimistic);
  if (afterEventId === null) {
    return [optimisticItem, ...items];
  }
  const anchor = Number(afterEventId);
  if (!Number.isFinite(anchor)) return [...items, optimisticItem];

  const insertionIndex = items.findIndex((item) => {
    const itemId = renderItemSortKey(item);
    return Number.isFinite(itemId) && itemId > anchor;
  });
  if (insertionIndex === -1) return [...items, optimisticItem];
  return [
    ...items.slice(0, insertionIndex),
    optimisticItem,
    ...items.slice(insertionIndex),
  ];
}

function renderItemSortKey(item: ChatRenderItem): number {
  if (item.kind === 'typing') return Number.MAX_SAFE_INTEGER;
  if (item.kind === 'activity') {
    return Math.max(...item.items.map(renderItemSortKey));
  }
  if (item.kind === 'turn-summary') return item.anchorEventId;
  if (item.kind === 'jev-candidates') return item.anchorEventId;
  if (item.kind === 'agent-message-group') {
    return Math.min(...item.events.map((event) => Number(event.event.id)));
  }
  if (item.kind === 'tool') {
    return Math.max(Number(item.start.id), Number(item.result?.id ?? item.start.id));
  }
  return Number(item.event.id);
}

/**
 * DB 메시지 한 건을 SessionEvent로 정규화한다.
 *
 * payload.type은 SDK 형식('tool_use'/'tool_result')이라 EventRenderer의
 * 서버 카테고리('tool_start'/'tool_result')와 정합이 어긋나므로 event_type 컬럼만 사용.
 */
export function toSessionEvent(m: HistoricalMessage): SessionEvent {
  return {
    id: String(m.id),
    type: m.event_type as SessionEventType,
    data: m.payload,
  };
}
