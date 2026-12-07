// Size exception: one Zustand store keeps its atomic state/action transitions together.
// splitting the remaining single-use transitions would create shallow pass-through modules.
import { create } from 'zustand';
import type { SessionEvent } from '../api/types';
import type {
  ClaudeRuntimeSchedulesResponse,
  ClaudeRuntimeTasksResponse,
} from '../../../packages/soul-ui/src/lib/claude-runtime-actions';
import type { PersistentTurnUsageMode } from '../../../packages/wire-schema/src/persistent_session_settings';
import {
  isAssistantUiPublication,
  mergeAppendOnlyStreamingDelta,
} from '../lib/streamingDeltaEvent';
import { subscribeAuthScope } from '../lib/auth-scope';
import type { ClaudeRuntimeView } from '../../../packages/soul-ui/src/lib/claude-runtime-projection';
import { applyClaudeRuntimePayload } from './claudeRuntimeEvent';
import {
  invalidateClaudeRuntimeLists,
  noteClaudeRuntimeListEvent,
} from './claudeRuntimeListLifecycleStore';
import {
  matchesAttachmentPending,
  removeGeneratedAttachmentPathNotes,
} from '../lib/attachment-message-match';
import { chatOutbox, getChatDraft, subscribeChatOutbox } from '../lib/optimistic/chat-outbox';
import type { ChatOutboxItem } from '../../../packages/soul-ui/src/shared/optimistic';
import { translate } from '../i18n/appI18n';

// optimistic 사용자 메시지의 id prefix. 진짜 서버 이벤트 id는 숫자(또는 SSE의 fallback
// `{type}-{ts}` — sseGate.ts L51 참조)이므로 충돌 없다.
export const OPTIMISTIC_USER_ID_PREFIX = 'optimistic-user-';
export const OPTIMISTIC_AFTER_EVENT_ID_KEY = '__optimisticAfterEventId';

export type PendingOptimisticStatus = 'sending' | 'failed';
export interface PendingOptimisticAttachment {
  path: string;
  name?: string;
}
export interface PendingOptimisticEvent extends SessionEvent {
  /** 일반 초기 프롬프트 낙관 이벤트는 이 값이 없다. */
  pendingStatus?: PendingOptimisticStatus;
  originalText?: string;
  attachmentItems?: PendingOptimisticAttachment[];
  failureReason?: string;
  /** 입력창을 비운 뒤에도 해당 전송의 사용 로그 결과를 연결한다. */
  usageFlowId?: string | null;
}

export type StreamingSlotKind = 'assistant' | 'thinking';
export type PersistentChatDisplaySettings = {
  show_generation_separator: boolean;
  show_jev_candidates: boolean;
  show_work_details?: boolean;
  show_character?: boolean;
  animate_character?: boolean;
  turn_usage_mode: PersistentTurnUsageMode;
};

type PersistentDisplaySettingsState = {
  sessionId: string;
  settings: PersistentChatDisplaySettings | null;
  requestId: number;
};

export interface StreamingSlots {
  /** Legacy/unidentified stream. New v2 events use assistantByStream. */
  assistant?: SessionEvent;
  thinking?: SessionEvent;
  assistantByStream?: Readonly<Record<string, SessionEvent>>;
  /** Active/capped snapshot identities whose raw durable text fragments stay hidden. */
  assistantSnapshotStreams?: Readonly<Record<string, true>>;
}
function isRealUserMessage(e: SessionEvent): boolean {
  return (
    (e.type === 'user_message' || e.type === 'intervention_sent') &&
    !e.id.startsWith(OPTIMISTIC_USER_ID_PREFIX)
  );
}

function extractText(e: SessionEvent): string | undefined {
  const d = e.data as any;
  return typeof d?.text === 'string' ? d.text : undefined;
}

export function createOptimisticUserEvent(
  text: string,
  variant: 'user_message' | 'intervention_sent',
): SessionEvent {
  const rand = Math.random().toString(36).slice(2, 9);
  return {
    id: `${OPTIMISTIC_USER_ID_PREFIX}${Date.now()}-${rand}`,
    type: variant,
    data: { text, user: 'soul-app' },
  };
}

export function getOptimisticAfterEventId(event: SessionEvent): string | null {
  const id = (event.data as any)?.[OPTIMISTIC_AFTER_EVENT_ID_KEY];
  return typeof id === 'string' ? id : null;
}

export function pickOptimisticVariant(
  status: string | undefined,
): 'user_message' | 'intervention_sent' {
  return status === 'running' ? 'intervention_sent' : 'user_message';
}

interface ChatStore {
  persistentDisplaySettingsBySession: Record<string, PersistentDisplaySettingsState>;
  persistentDisplaySettingsRequestId: number;
  beginPersistentDisplaySettingsLoad: (sessionId: string) => number;
  finishPersistentDisplaySettingsLoad: (
    sessionId: string,
    requestId: number,
    settings: PersistentChatDisplaySettings | null,
  ) => void;
  applyPersistentDisplaySettings: (
    sessionId: string,
    settings: PersistentChatDisplaySettings,
  ) => void;
  clearPersistentDisplaySettings: (sessionId?: string) => void;
  eventsBySession: Record<string, SessionEvent[]>;
  lastEventIdBySession: Record<string, string>;
  /**
   * 새 세션 생성 직후 ChatBody가 mount되기 전까지 사용자의 첫 prompt를 보관.
   * ChatBody mount effect에서 소비하여 optimistic insert.
   * 정본 위치: chatStore (NewSessionSheet → ChatBody 통신 채널, §3).
   *
   * clearSession은 의도적으로 이 영역을 비우지 않는다. 누수 방지:
   * consumePendingFirstMessage가 set한 sessionId 외에는 영향 없으며, 같은 sessionId가
   * 두 번 set되는 경우는 없다 (createSession이 매번 새 sid를 발급).
   */
  pendingFirstMessageBySession: Record<string, string>;
  /**
   * optimistic SessionEvent를 events 배열에서 분리하여 보관 (RN ScrollView Caveat 1 회피).
   * events 배열은 서버 정본만 담는다 (design-principles §3).
   *
   * 슬롯 항목은 전송 시점의 마지막 서버 이벤트 뒤에 표시되며, 진짜
   * user_message/intervention_sent가 도착하면 mergeEvents가 슬롯을 비운다.
   */
  pendingOptimisticBySession: Record<string, PendingOptimisticEvent>;
  outboxBySession: Record<string, PendingOptimisticEvent[]>;
  removeOutboxMessage: (sessionId: string, eventId: string) => void;
  /**
   * 전달 장부에서 dead_letter로 닫힌 사람 발신 메시지의 input_id -> 실패 사유.
   * 서버 조회로만 채우며, 말풍선 실패 표시의 정본이다 (카드 #1524).
   */
  deliveryFailuresBySession: Record<string, Record<string, string>>;
  /** 전역 스트림·상세 스트림 재연결이 그 세션의 실패 목록을 다시 읽으라고 알린 횟수. */
  deliveryFailureRefreshBySession: Record<string, number>;
  setDeliveryFailures: (sessionId: string, failures: Record<string, string>) => void;
  requestDeliveryFailureRefresh: (sessionId: string) => void;
  /**
   * 라이브 text_delta / thinking_delta 전용 임시 슬롯.
   *
   * 스트리밍 중 누적 텍스트는 events 배열에 매번 append하지 않는다. 세션별 슬롯에
   * 최신 누적 payload만 교체하여 RN list data churn을 제한하고, stream boundary에서만
   * 필요한 경우 최신 1건을 history에 finalize한다.
   */
  streamingSlotsBySession: Record<string, StreamingSlots>;
  claudeRuntimeBySession: Record<string, ClaudeRuntimeView>;
  /**
   * 이벤트를 정렬 키 기반으로 머지한다 (단일 정본, design-principles §5).
   *
   * 정렬 키: Number(event.id). DB events.id가 숫자 단조증가라 안전하다.
   * eid 누락 fallback id (`${type}-${Date.now()}`)는 NaN으로 매핑되어
   * 항상 끝(가장 최신)으로 정렬된다.
   *
   * dedup은 string id로 수행하므로 fallback id 포함 안전.
   *
   * 슬롯 비움(시나리오 A): incoming에 user-class real(user_message OR intervention_sent)이
   * 있고 슬롯의 텍스트와 일치하면 슬롯을 비운다 (type-agnostic — 같은 텍스트는 같은
   * 사용자 발화로 간주). 서버는 RUNNING 세션엔 intervention_sent를, 그 외엔 auto-resume
   * 후 user_message를 emit하므로 옵티미스틱 type과 진짜 이벤트 type이 다를 수 있다.
   *
   * 호출 경로:
   * - history REST 페이지(과거 이벤트, ASC 가정).
   * - 라이브 SSE 단건(가장 최신 → mergeSorted 끝에 정착).
   * 라이브 durable cursor가 주어지면 실제로 추가한 사건과 함께 갱신한다.
   */
  mergeEvents: (sessionId: string, events: SessionEvent[], lastEventId?: string) => void;
  /** streaming slot 최신값 교체 — events 배열에는 append하지 않는다. */
  setStreamingEvent: (
    sessionId: string,
    kind: StreamingSlotKind,
    event: SessionEvent,
  ) => void;
  /** text_snapshot commit: replace all identified assistant streams atomically. */
  replaceAssistantStreamingEvents: (
    sessionId: string,
    events: readonly SessionEvent[],
    snapshotStreamIdentities?: readonly string[],
  ) => void;
  /** streaming slot 최신값 1건을 events history에 넣고 slot을 비운다. */
  finalizeStreamingEvent: (
    sessionId: string,
    kind: StreamingSlotKind,
    streamIdentity?: string,
  ) => void;
  /** streaming slot을 history append 없이 비운다. final assistant_message가 대체할 때 사용. */
  clearStreamingEvent: (
    sessionId: string,
    kind: StreamingSlotKind,
    streamIdentity?: string,
  ) => void;
  /** 세션의 모든 streaming slot을 비운다. session switch/unmount cleanup용. */
  clearStreamingEvents: (sessionId: string) => void;
  applyClaudeRuntimeEvent: (sessionId: string, type: string, data: unknown) => void;
  setClaudeRuntimeTasks: (sessionId: string, response: ClaudeRuntimeTasksResponse) => void;
  setClaudeRuntimeSchedules: (
    sessionId: string,
    response: ClaudeRuntimeSchedulesResponse,
  ) => void;
  /**
   * optimistic SessionEvent를 슬롯에 set한다.
   *
   * 시나리오 B 가드: events에 같은 텍스트의 user-class real(user_message OR
   * intervention_sent)이 이미 있으면 슬롯에 넣지 않는다 (type-agnostic — SSE가 mount
   * 전에 먼저 도착한 초기 프롬프트를 처리). 명시적인 새 전송은 allowSameText로 기존 기록과
   * 같은 문장이어도 새 pending cell을 둔다.
   */
  setPendingOptimistic: (
    sessionId: string,
    event: PendingOptimisticEvent,
    allowSameText?: boolean,
  ) => void;
  /**
   * 사용자가 실패 문장을 입력창으로 옮기는 등 명시 폐기 때 슬롯을 비운다.
   * 서버 이벤트가 도착하는 경로에서는 mergeEvents가 자동 비운다.
   */
  clearPendingOptimistic: (sessionId: string, expectedId?: string) => void;
  setLastEventId: (sessionId: string, id: string) => void;
  setPendingFirstMessage: (sessionId: string, text: string) => void;
  consumePendingFirstMessage: (sessionId: string) => string | undefined;
  clearSession: (sessionId: string) => void;
}

function sortKey(e: SessionEvent): number {
  const n = Number(e.id);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

function latestNumericEventId(events: SessionEvent[]): string | null {
  let latest: SessionEvent | undefined;
  for (const event of events) {
    if (!Number.isFinite(Number(event.id))) continue;
    if (!latest || Number(event.id) > Number(latest.id)) {
      latest = event;
    }
  }
  return latest?.id ?? null;
}

function shouldAdvanceLastEventId(
  current: string | undefined,
  next: string,
): boolean {
  if (current === undefined) return true;
  if (current === next) return false;
  const currentNumber = Number(current);
  const nextNumber = Number(next);
  if (Number.isFinite(currentNumber) && Number.isFinite(nextNumber)) {
    return nextNumber > currentNumber;
  }
  return true;
}

function hasAssistantMessage(events: SessionEvent[]): boolean {
  return events.some((event) => (
    event.type === 'assistant_message'
    && !isAssistantUiPublication(event.type, event.data)
  ));
}

function streamingIdentity(event: SessionEvent): string | null {
  const value = event.data?.streamIdentity;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function shallowEqualRecord(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (left[key] !== right[key]) return false;
  }
  return true;
}

function sameStreamingEvent(
  left: SessionEvent | undefined,
  right: SessionEvent | undefined,
): boolean {
  return left === right || Boolean(
    left
    && right
    && left.id === right.id
    && left.type === right.type
    && shallowEqualRecord(left.data, right.data),
  );
}

function sameAssistantStreams(
  left: Readonly<Record<string, SessionEvent>> | undefined,
  right: Readonly<Record<string, SessionEvent>>,
): boolean {
  const leftKeys = Object.keys(left ?? {});
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length
    && rightKeys.every((identity) => (
      sameStreamingEvent(left?.[identity], right[identity])
    ));
}

function sameSnapshotStreams(
  left: Readonly<Record<string, true>> | undefined,
  right: Readonly<Record<string, true>>,
): boolean {
  const leftKeys = Object.keys(left ?? {});
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length
    && rightKeys.every((identity) => left?.[identity] === true);
}

function numericEventKey(event: SessionEvent): number | null {
  const key = Number(event.id);
  return /^\d+$/.test(event.id) && Number.isSafeInteger(key) ? key : null;
}

/**
 * existing이 ASC라 마지막 id가 숫자면 그 앞도 모두 그보다 작은 숫자다. 뒤따르는 묶음이
 * 엄격히 증가하는 숫자 id면 중복, 정렬, live 임시 항목 정리가 모두 해당 없다.
 */
function appendsToTail(existing: SessionEvent[], fresh: SessionEvent[]): boolean {
  if (existing.length === 0 || fresh.length === 0) return false;
  let previous = numericEventKey(existing[existing.length - 1]);
  for (const event of fresh) {
    const key = numericEventKey(event);
    if (previous === null || key === null || key <= previous) return false;
    previous = key;
  }
  return true;
}

function mergeSorted(
  existing: SessionEvent[],
  fresh: SessionEvent[],
): SessionEvent[] {
  if (appendsToTail(existing, fresh)) return existing.concat(fresh);
  const minExistingNumericKey = existing
    .map(sortKey)
    .filter((key) => Number.isFinite(key) && key < Number.MAX_SAFE_INTEGER)
    .reduce<number | null>((minimum, key) => (
      minimum === null ? key : Math.min(minimum, key)
    ), null);
  let cleanupFenceIndex = -1;
  let cleanupFenceLiveSeq: number | null = null;
  fresh.forEach((event, index) => {
    if (!isSyntheticLiveTextCleanupTrigger(event)) return;
    const eventSortKey = sortKey(event);
    if (
      minExistingNumericKey !== null
      && Number.isFinite(eventSortKey)
      && eventSortKey < minExistingNumericKey
    ) return;
    cleanupFenceIndex = index;
    cleanupFenceLiveSeq = eventLiveSequence(event);
  });
  const cleanExisting = cleanupFenceIndex >= 0 && existing.some(isSyntheticLiveTextEvent)
    ? existing.filter((event) => !isSyntheticLiveTextEvent(event))
    : existing;
  const cleanFresh = cleanupFenceIndex < 0
    ? fresh
    : fresh.filter((event, index) => {
      if (!isSyntheticLiveTextEvent(event)) return true;
      const liveSeq = eventLiveSequence(event);
      return liveSeq !== null && cleanupFenceLiveSeq !== null
        ? liveSeq > cleanupFenceLiveSeq
        : index > cleanupFenceIndex;
    });
  if (cleanFresh.length === 0) return cleanExisting;
  const seenIds = new Set(cleanExisting.map((e) => e.id));
  const dedup = cleanFresh.filter((event) => {
    if (seenIds.has(event.id)) return false;
    seenIds.add(event.id);
    return true;
  });
  if (dedup.length === 0) return cleanExisting;
  // existing은 mergeEvents가 유일한 갱신 경로이므로 ASC invariant 유지.
  // fresh는 호출자가 정렬을 보장하지 못할 수 있어 명시적으로 정렬한 뒤 머지.
  const dedupSorted = [...dedup].sort((a, b) => sortKey(a) - sortKey(b));
  const out: SessionEvent[] = [];
  let i = 0;
  let j = 0;
  while (i < cleanExisting.length && j < dedupSorted.length) {
    if (sortKey(cleanExisting[i]) <= sortKey(dedupSorted[j])) {
      out.push(cleanExisting[i++]);
    } else {
      out.push(dedupSorted[j++]);
    }
  }
  while (i < cleanExisting.length) out.push(cleanExisting[i++]);
  while (j < dedupSorted.length) out.push(dedupSorted[j++]);
  return out;
}

function isSyntheticLiveTextEvent(event: SessionEvent): boolean {
  if (
    event.type !== 'text_start'
    && event.type !== 'text_delta'
    && event.type !== 'text_end'
  ) return false;
  if (event.data?._live_only !== true || !event.id.startsWith('live:')) return false;
  const eventId = event.data?._event_id;
  return !(typeof eventId === 'number' && Number.isSafeInteger(eventId) && eventId > 0);
}

function isSyntheticLiveTextCleanupTrigger(event: SessionEvent): boolean {
  if (
    event.type === 'intervention_sent'
    || event.type === 'user_message'
    || event.type === 'complete'
    || event.type === 'session_ended'
  ) return true;
  return event.type === 'assistant_message'
    && event.data?._final_for_live_stream !== true;
}

function eventLiveSequence(event: SessionEvent): number | null {
  const value = event.data?.liveSeq;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function isAssistantLivePreview(event: SessionEvent): boolean {
  if (event.data?._live_only === true) return true;
  if (!event.id.startsWith('live:')) return false;
  const eventId = event.data?._event_id;
  return !(typeof eventId === 'number' && Number.isSafeInteger(eventId) && eventId > 0);
}

export function anchorPendingEvent(
  event: PendingOptimisticEvent,
  existing: SessionEvent[],
): PendingOptimisticEvent {
  return {
    ...event,
    data: { ...event.data, [OPTIMISTIC_AFTER_EVENT_ID_KEY]: latestNumericEventId(existing) },
  };
}

function projectOutboxItem(item: ChatOutboxItem): PendingOptimisticEvent {
  const draft = getChatDraft(item.deliveryId);
  const paths = [...(item.attachments ?? [])];
  const event: PendingOptimisticEvent = draft?.event ?? {
    id: `${OPTIMISTIC_USER_ID_PREFIX}${item.deliveryId}`,
    type: 'user_message',
    data: { text: item.text, user: 'soul-app', ...(paths.length > 0 ? { attachments: paths } : {}) },
    originalText: removeGeneratedAttachmentPathNotes(item.text, paths),
    attachmentItems: paths.map((path) => ({ path })),
  };
  if (item.status !== 'failed') return { ...event, pendingStatus: 'sending' };
  return {
    ...event,
    pendingStatus: 'failed',
    failureReason: draft?.failureText ?? translate('app-chat:message.deliveryUnconfirmed'),
  };
}

function followsAnchor(pending: PendingOptimisticEvent, event: SessionEvent): boolean {
  const anchor = pending.data?.[OPTIMISTIC_AFTER_EVENT_ID_KEY];
  if (anchor === undefined) return false;
  return anchor === null || !(Number(event.id) <= Number(anchor));
}

function reconcileOutboxEchoes(
  sessionId: string,
  incoming: SessionEvent[],
  existing: SessionEvent[],
): void {
  if (chatOutbox.getItems(sessionId).length === 0) return;
  const seen = new Set(existing.map((event) => event.id));
  for (const event of incoming) {
    if (!isRealUserMessage(event) || seen.has(event.id)) continue;
    seen.add(event.id);
    const deliveryId = event.data?.delivery_id;
    const match = chatOutbox.getItems(sessionId).find((item) => {
      if (typeof deliveryId === 'string') return item.deliveryId === deliveryId;
      const pending = projectOutboxItem(item);
      return followsAnchor(pending, event) && matchesAttachmentPending(pending, event);
    });
    if (match) chatOutbox.remove(sessionId, match.deliveryId);
  }
}

export const useChatStore = create<ChatStore>((set, get) => ({
  persistentDisplaySettingsBySession: {},
  persistentDisplaySettingsRequestId: 0,
  beginPersistentDisplaySettingsLoad: (sessionId) => {
    let requestId = 0;
    set((state) => {
      requestId = state.persistentDisplaySettingsRequestId + 1;
      const current = state.persistentDisplaySettingsBySession[sessionId];
      return {
        persistentDisplaySettingsRequestId: requestId,
        persistentDisplaySettingsBySession: {
          ...state.persistentDisplaySettingsBySession,
          [sessionId]: {
            sessionId,
            settings: current?.settings ?? null,
            requestId,
          },
        },
      };
    });
    return requestId;
  },
  finishPersistentDisplaySettingsLoad: (sessionId, requestId, settings) =>
    set((state) => {
      const current = state.persistentDisplaySettingsBySession[sessionId];
      if (!current || current.requestId !== requestId) return state;
      return {
        persistentDisplaySettingsBySession: {
          ...state.persistentDisplaySettingsBySession,
          [sessionId]: { sessionId, settings, requestId },
        },
      };
    }),
  applyPersistentDisplaySettings: (sessionId, settings) =>
    set((state) => {
      const current = state.persistentDisplaySettingsBySession[sessionId];
      if (!current) return state;
      const requestId = state.persistentDisplaySettingsRequestId + 1;
      return {
        persistentDisplaySettingsRequestId: requestId,
        persistentDisplaySettingsBySession: {
          ...state.persistentDisplaySettingsBySession,
          [sessionId]: { sessionId, settings, requestId },
        },
      };
    }),
  clearPersistentDisplaySettings: (sessionId) =>
    set((state) => {
      if (sessionId && !state.persistentDisplaySettingsBySession[sessionId]) return state;
      const persistentDisplaySettingsBySession = { ...state.persistentDisplaySettingsBySession };
      if (sessionId) delete persistentDisplaySettingsBySession[sessionId];
      else for (const key of Object.keys(persistentDisplaySettingsBySession)) delete persistentDisplaySettingsBySession[key];
      return {
        persistentDisplaySettingsBySession,
        persistentDisplaySettingsRequestId: state.persistentDisplaySettingsRequestId + 1,
      };
    }),
  eventsBySession: {},
  lastEventIdBySession: {},
  pendingFirstMessageBySession: {},
  pendingOptimisticBySession: {},
  outboxBySession: {},
  removeOutboxMessage: (sessionId, eventId) =>
    chatOutbox.remove(sessionId, eventId.slice(OPTIMISTIC_USER_ID_PREFIX.length)),
  deliveryFailuresBySession: {},
  deliveryFailureRefreshBySession: {},
  streamingSlotsBySession: {},
  claudeRuntimeBySession: {},
  mergeEvents: (sessionId, events, lastEventId) => {
    reconcileOutboxEchoes(sessionId, events, get().eventsBySession[sessionId] ?? []);
    set((state) => {
      const existing = state.eventsBySession[sessionId] ?? [];
      const slot = state.pendingOptimisticBySession[sessionId];

      let nextSlot: PendingOptimisticEvent | undefined = slot;
      if (slot) {
        for (const e of events) {
          if (
            isRealUserMessage(e) &&
            matchesAttachmentPending(slot, e)
          ) {
            nextSlot = undefined;
            break;
          }
        }
      }

      const merged = mergeSorted(existing, events);
      const eventsChanged = merged !== existing;
      // 길이가 늘었다면 단건이 추가됐다. 정리 울타리가 기존 항목을 지운 경우에는
      // 새 객체가 결과에 들어갔는지 확인해 중복 사건으로 커서가 전진하지 않게 한다.
      const eventApplied = Boolean(lastEventId) && events.length === 1 && eventsChanged && (
        merged.length > existing.length
        || (merged.includes(events[0]) && !existing.includes(events[0]))
      );
      const slotChanged = nextSlot !== slot;
      const streamingSlots = state.streamingSlotsBySession[sessionId];
      let nextStreamingSlots = streamingSlots;
      if (streamingSlots && hasAssistantMessage(events)) {
        const nextSlots = { ...streamingSlots };
        let changed = false;
        if (nextSlots.assistant) {
          delete nextSlots.assistant;
          changed = true;
        }
        if (nextSlots.assistantByStream || nextSlots.assistantSnapshotStreams) {
          const finalIdentities = new Set(
            events
              .filter((event) => (
                event.type === 'assistant_message'
                && event.data?._final_for_live_stream === true
              ))
              .map(streamingIdentity)
              .filter((identity): identity is string => identity !== null),
          );
          if (finalIdentities.size > 0) {
            if (nextSlots.assistantByStream) {
              const nextByStream = { ...nextSlots.assistantByStream };
              for (const identity of finalIdentities) {
                if (!(identity in nextByStream)) continue;
                delete nextByStream[identity];
                changed = true;
              }
              if (Object.keys(nextByStream).length === 0) {
                delete nextSlots.assistantByStream;
              } else {
                nextSlots.assistantByStream = nextByStream;
              }
            }
            if (nextSlots.assistantSnapshotStreams) {
              const nextSnapshotStreams = {
                ...nextSlots.assistantSnapshotStreams,
              };
              for (const identity of finalIdentities) {
                if (!(identity in nextSnapshotStreams)) continue;
                delete nextSnapshotStreams[identity];
                changed = true;
              }
              if (Object.keys(nextSnapshotStreams).length === 0) {
                delete nextSlots.assistantSnapshotStreams;
              } else {
                nextSlots.assistantSnapshotStreams = nextSnapshotStreams;
              }
            }
          }
        }
        if (changed) nextStreamingSlots = nextSlots;
      }
      const streamingSlotsChanged = nextStreamingSlots !== streamingSlots;

      const cursorChanged = Boolean(
        lastEventId
        && eventApplied
        && shouldAdvanceLastEventId(state.lastEventIdBySession[sessionId], lastEventId),
      );
      if (!eventsChanged && !slotChanged && !streamingSlotsChanged && !cursorChanged) {
        return state;
      }

      const patch: Partial<ChatStore> = {};
      if (cursorChanged && lastEventId) {
        patch.lastEventIdBySession = { ...state.lastEventIdBySession, [sessionId]: lastEventId };
      }
      if (eventsChanged) {
        patch.eventsBySession = { ...state.eventsBySession, [sessionId]: merged };
      }
      if (slotChanged) {
        const nextMap = { ...state.pendingOptimisticBySession };
        if (nextSlot === undefined) delete nextMap[sessionId];
        else nextMap[sessionId] = nextSlot;
        patch.pendingOptimisticBySession = nextMap;
      }
      if (streamingSlotsChanged && nextStreamingSlots) {
        const nextStreamingSlotsBySession = { ...state.streamingSlotsBySession };
        if (Object.keys(nextStreamingSlots).length === 0) {
          delete nextStreamingSlotsBySession[sessionId];
        } else {
          nextStreamingSlotsBySession[sessionId] = nextStreamingSlots;
        }
        patch.streamingSlotsBySession = nextStreamingSlotsBySession;
      }
      return patch;
    });
  },
  setStreamingEvent: (sessionId, kind, event) =>
    set((state) => {
      const slots = state.streamingSlotsBySession[sessionId] ?? {};
      const identity = kind === 'assistant' ? streamingIdentity(event) : null;
      if (identity) {
        const assistantByStream = slots.assistantByStream ?? {};
        return {
          streamingSlotsBySession: {
            ...state.streamingSlotsBySession,
            [sessionId]: {
              ...slots,
              assistantByStream: {
                ...assistantByStream,
                [identity]: mergeAppendOnlyStreamingDelta(
                  assistantByStream[identity],
                  event,
                ),
              },
            },
          },
        };
      }
      return {
        streamingSlotsBySession: {
          ...state.streamingSlotsBySession,
          [sessionId]: {
            ...slots,
            [kind]: mergeAppendOnlyStreamingDelta(slots[kind], event),
          },
        },
      };
    }),
  replaceAssistantStreamingEvents: (sessionId, events, snapshotIdentities) =>
    set((state) => {
      const slots = state.streamingSlotsBySession[sessionId] ?? {};
      const assistantByStream: Record<string, SessionEvent> = {};
      for (const event of events) {
        const identity = streamingIdentity(event);
        if (!identity) continue;
        assistantByStream[identity] = event;
      }
      const assistantSnapshotStreams: Record<string, true> = {};
      for (const identity of snapshotIdentities ?? Object.keys(assistantByStream)) {
        if (identity) assistantSnapshotStreams[identity] = true;
      }
      if (
        !slots.assistant
        && sameAssistantStreams(slots.assistantByStream, assistantByStream)
        && sameSnapshotStreams(
          slots.assistantSnapshotStreams,
          assistantSnapshotStreams,
        )
      ) {
        return state;
      }
      const nextSlots = { ...slots };
      delete nextSlots.assistant;
      delete nextSlots.assistantByStream;
      delete nextSlots.assistantSnapshotStreams;
      if (Object.keys(assistantByStream).length > 0) {
        nextSlots.assistantByStream = assistantByStream;
      }
      if (Object.keys(assistantSnapshotStreams).length > 0) {
        nextSlots.assistantSnapshotStreams = assistantSnapshotStreams;
      }
      const nextStreamingSlotsBySession = { ...state.streamingSlotsBySession };
      if (Object.keys(nextSlots).length === 0) {
        delete nextStreamingSlotsBySession[sessionId];
      } else {
        nextStreamingSlotsBySession[sessionId] = nextSlots;
      }
      return { streamingSlotsBySession: nextStreamingSlotsBySession };
    }),
  finalizeStreamingEvent: (sessionId, kind, streamIdentity) =>
    set((state) => {
      const slots = state.streamingSlotsBySession[sessionId];
      if (!slots) return state;
      // A recovered snapshot owns its row until the matching durable final.
      // text_end alone must not expose the raw replay fragments underneath it.
      if (
        kind === 'assistant'
        && streamIdentity
        && slots.assistantSnapshotStreams?.[streamIdentity]
      ) {
        return state;
      }
      const events: SessionEvent[] = [];
      const nextSlots = { ...slots };
      if (kind === 'assistant' && slots.assistantByStream) {
        const nextByStream = { ...slots.assistantByStream };
        if (streamIdentity) {
          const event = nextByStream[streamIdentity];
          if (event && !isAssistantLivePreview(event)) {
            events.push(event);
            delete nextByStream[streamIdentity];
          }
        } else {
          for (const [identity, event] of Object.entries(nextByStream)) {
            if (isAssistantLivePreview(event)) continue;
            events.push(event);
            delete nextByStream[identity];
          }
        }
        if (Object.keys(nextByStream).length === 0) {
          delete nextSlots.assistantByStream;
        } else {
          nextSlots.assistantByStream = nextByStream;
        }
      }
      const legacyEvent = slots[kind];
      if (
        !streamIdentity
        && legacyEvent
        && !(kind === 'assistant' && isAssistantLivePreview(legacyEvent))
      ) {
        events.push(legacyEvent);
        delete nextSlots[kind];
      }
      if (events.length === 0) return state;

      const existing = state.eventsBySession[sessionId] ?? [];
      const merged = mergeSorted(existing, events);
      const nextStreamingSlotsBySession = { ...state.streamingSlotsBySession };
      if (Object.keys(nextSlots).length === 0) {
        delete nextStreamingSlotsBySession[sessionId];
      } else {
        nextStreamingSlotsBySession[sessionId] = nextSlots;
      }

      return {
        eventsBySession:
          merged === existing
            ? state.eventsBySession
            : { ...state.eventsBySession, [sessionId]: merged },
        streamingSlotsBySession: nextStreamingSlotsBySession,
      };
    }),
  clearStreamingEvent: (sessionId, kind, streamIdentity) =>
    set((state) => {
      const slots = state.streamingSlotsBySession[sessionId];
      if (!slots) return state;
      const nextSlots = { ...slots };
      let changed = false;
      if (kind === 'assistant' && slots.assistantByStream) {
        if (streamIdentity && slots.assistantByStream[streamIdentity]) {
          const nextByStream = { ...slots.assistantByStream };
          delete nextByStream[streamIdentity];
          if (Object.keys(nextByStream).length === 0) {
            delete nextSlots.assistantByStream;
          } else {
            nextSlots.assistantByStream = nextByStream;
          }
          changed = true;
        } else if (!streamIdentity) {
          delete nextSlots.assistantByStream;
          changed = true;
        }
      }
      if (kind === 'assistant' && slots.assistantSnapshotStreams) {
        if (
          streamIdentity
          && slots.assistantSnapshotStreams[streamIdentity]
        ) {
          const nextSnapshotStreams = { ...slots.assistantSnapshotStreams };
          delete nextSnapshotStreams[streamIdentity];
          if (Object.keys(nextSnapshotStreams).length === 0) {
            delete nextSlots.assistantSnapshotStreams;
          } else {
            nextSlots.assistantSnapshotStreams = nextSnapshotStreams;
          }
          changed = true;
        } else if (!streamIdentity) {
          delete nextSlots.assistantSnapshotStreams;
          changed = true;
        }
      }
      if (!streamIdentity && slots[kind]) {
        delete nextSlots[kind];
        changed = true;
      }
      if (!changed) return state;
      const nextStreamingSlotsBySession = { ...state.streamingSlotsBySession };
      if (Object.keys(nextSlots).length === 0) {
        delete nextStreamingSlotsBySession[sessionId];
      } else {
        nextStreamingSlotsBySession[sessionId] = nextSlots;
      }
      return { streamingSlotsBySession: nextStreamingSlotsBySession };
    }),
  clearStreamingEvents: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.streamingSlotsBySession)) return state;
      const { [sessionId]: _omit, ...rest } = state.streamingSlotsBySession;
      return { streamingSlotsBySession: rest };
    }),
  applyClaudeRuntimeEvent: (sessionId, type, data) =>
    set((state) => {
      const nextRuntime = applyClaudeRuntimePayload(
        state.claudeRuntimeBySession[sessionId],
        type,
        data,
      );
      if (!nextRuntime || nextRuntime === state.claudeRuntimeBySession[sessionId]) {
        return state;
      }
      noteClaudeRuntimeListEvent(sessionId, type, data);
      return {
        claudeRuntimeBySession: {
          ...state.claudeRuntimeBySession,
          [sessionId]: nextRuntime,
        },
      };
    }),
  setClaudeRuntimeTasks: (sessionId, response) =>
    set((state) => {
      const current = state.claudeRuntimeBySession[sessionId];
      return {
        claudeRuntimeBySession: {
          ...state.claudeRuntimeBySession,
          [sessionId]: {
            ...(current ?? {}),
            sessionState: response.sessionState ?? undefined,
            runtimeSessionId: response.runtimeSessionId ?? undefined,
            updatedAt: response.updatedAt ?? Date.now(),
            tasks: Object.fromEntries(response.tasks.map((task) => [task.taskId, task])),
            schedules: current?.schedules ?? {},
            notifications: response.notifications
              ? Object.fromEntries(
                  response.notifications.map((notification) => [
                    notification.notificationId,
                    notification,
                  ]),
                )
              : current?.notifications ?? {},
            remoteTriggers: response.remoteTriggers
              ? Object.fromEntries(
                  response.remoteTriggers.map((trigger) => [trigger.triggerId, trigger]),
                )
              : current?.remoteTriggers ?? {},
            transcriptMirror:
              response.transcriptMirror !== undefined
                ? response.transcriptMirror
                : current?.transcriptMirror ?? null,
            planMode: response.planMode ?? current?.planMode ?? null,
            worktreeMode: response.worktreeMode ?? current?.worktreeMode ?? null,
            nextScheduleRunAt: current?.nextScheduleRunAt ?? null,
          },
        },
      };
    }),
  setClaudeRuntimeSchedules: (sessionId, response) =>
    set((state) => ({
      claudeRuntimeBySession: {
        ...state.claudeRuntimeBySession,
        [sessionId]: {
          ...(state.claudeRuntimeBySession[sessionId] ?? {
            tasks: {},
            notifications: {},
            remoteTriggers: {},
            updatedAt: Date.now(),
          }),
          updatedAt: Date.now(),
          schedules: Object.fromEntries(
            response.schedules.map((schedule) => [schedule.scheduleId, schedule]),
          ),
          nextScheduleRunAt: response.nextRunAt,
        },
      },
    })),
  setPendingOptimistic: (sessionId, event, allowSameText = false) =>
    set((state) => {
      // 시나리오 B 가드: events에 같은 텍스트의 user-class real이 이미 있으면 슬롯에
      // 넣지 않는다 (type-agnostic — slot type과 무관하게 사용자 발화 동치로 본다).
      const text = extractText(event);
      const existing = state.eventsBySession[sessionId] ?? [];
      if (text !== undefined && !allowSameText) {
        for (const e of existing) {
          if (
            isRealUserMessage(e) &&
            matchesAttachmentPending(event, e)
          ) {
            return state;
          }
        }
      }
      return {
        pendingOptimisticBySession: {
          ...state.pendingOptimisticBySession,
          [sessionId]: anchorPendingEvent(event, existing),
        },
      };
    }),
  setDeliveryFailures: (sessionId, failures) =>
    set((state) => {
      const current = state.deliveryFailuresBySession[sessionId];
      const currentKeys = current ? Object.keys(current) : [];
      const nextKeys = Object.keys(failures);
      if (
        current !== undefined
        && currentKeys.length === nextKeys.length
        && nextKeys.every((key) => current[key] === failures[key])
      ) return state;
      return {
        deliveryFailuresBySession: {
          ...state.deliveryFailuresBySession,
          [sessionId]: failures,
        },
      };
    }),
  requestDeliveryFailureRefresh: (sessionId) =>
    set((state) => ({
      deliveryFailureRefreshBySession: {
        ...state.deliveryFailureRefreshBySession,
        [sessionId]: (state.deliveryFailureRefreshBySession[sessionId] ?? 0) + 1,
      },
    })),
  clearPendingOptimistic: (sessionId, expectedId) =>
    set((state) => {
      const current = state.pendingOptimisticBySession[sessionId];
      if (!current || (expectedId !== undefined && current.id !== expectedId)) return state;
      const { [sessionId]: _omit, ...rest } = state.pendingOptimisticBySession;
      return { pendingOptimisticBySession: rest };
    }),
  setLastEventId: (sessionId, id) =>
    set((state) => {
      if (!shouldAdvanceLastEventId(state.lastEventIdBySession[sessionId], id)) {
        return state;
      }
      return {
        lastEventIdBySession: {
          ...state.lastEventIdBySession,
          [sessionId]: id,
        },
      };
    }),
  setPendingFirstMessage: (sessionId, text) =>
    set((state) => ({
      pendingFirstMessageBySession: {
        ...state.pendingFirstMessageBySession,
        [sessionId]: text,
      },
    })),
  consumePendingFirstMessage: (sessionId) => {
    // get()으로 store 자기 자신 참조 (zustand 표준 패턴)
    const text = get().pendingFirstMessageBySession[sessionId];
    if (text === undefined) return undefined;
    set((state) => {
      const { [sessionId]: _omit, ...rest } = state.pendingFirstMessageBySession;
      return { pendingFirstMessageBySession: rest };
    });
    return text;
  },
  clearSession: (sessionId) => {
    invalidateClaudeRuntimeLists(sessionId);
    set((state) => {
      // eventsBySession, lastEventIdBySession, pendingOptimisticBySession 모두 제거.
      // pendingFirstMessageBySession은 의도적으로 비우지 않는다 (인터페이스 docstring 참조).
      const { [sessionId]: _e, ...restEvents } = state.eventsBySession;
      const { [sessionId]: _l, ...restIds } = state.lastEventIdBySession;
      const { [sessionId]: _o, ...restOpt } = state.pendingOptimisticBySession;
      const { [sessionId]: _d, ...restDeliveryFailures } = state.deliveryFailuresBySession;
      const { [sessionId]: _s, ...restStreamingSlots } = state.streamingSlotsBySession;
      const { [sessionId]: _r, ...restRuntime } = state.claudeRuntimeBySession;
      return {
        eventsBySession: restEvents,
        lastEventIdBySession: restIds,
        pendingOptimisticBySession: restOpt,
        deliveryFailuresBySession: restDeliveryFailures,
        streamingSlotsBySession: restStreamingSlots,
        claudeRuntimeBySession: restRuntime,
      };
    });
  },
}));

subscribeChatOutbox((sessionId) => {
  const items = chatOutbox.getItems(sessionId).map(projectOutboxItem);
  useChatStore.setState((state) => {
    const { [sessionId]: previous, ...rest } = state.outboxBySession;
    if (items.length === 0) return previous ? { outboxBySession: rest } : state;
    return { outboxBySession: { ...rest, [sessionId]: items } };
  });
});

subscribeAuthScope(() => {
  useChatStore.setState({
    persistentDisplaySettingsBySession: {},
    persistentDisplaySettingsRequestId: useChatStore.getState().persistentDisplaySettingsRequestId + 1,
    eventsBySession: {},
    lastEventIdBySession: {},
    pendingFirstMessageBySession: {},
    pendingOptimisticBySession: {},
    outboxBySession: {},
    deliveryFailuresBySession: {},
    deliveryFailureRefreshBySession: {},
    streamingSlotsBySession: {},
    claudeRuntimeBySession: {},
  });
});
