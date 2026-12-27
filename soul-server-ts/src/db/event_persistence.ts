/**
 * EventPersistence — SSE event → durable orch ingress + 부수효과 처리.
 *
 * Python `service/event_persistence.py`의 *구조* 참조 (정본 둘 안티패턴 회피).
 * TS 측은 Codex 흐름에 한정 — metadata_extractor·away_summary는 본 PR 범위 외.
 *
 * 책임:
 *   1. enqueueEvent: semantic/debug events를 worker JSONL outbox에 fsync append
 *   2. waitForSessionAck: turn/terminal 경계에서 orch commit ACK 대기
 *   3. handleSideEffects: worker runtime text state only. Durable session effects
 *      are attached before outbox append and committed by the orchestrator.
 */

import type { Logger } from "pino";
import { isSoulstreamMcpServerName, matchesSoulstreamMcpTool } from "@soulstream/mcp-contract";
import {
  isHiddenConversationInput,
  isPersistentInitialInstructionInput,
  isSilent,
} from "@soulstream/wire-schema/conversation-visibility";
import {
  EVENT_DURABILITY,
  type EventDurability,
} from "@soulstream/wire-schema";

import type { SSEEventPayload } from "../engine/protocol.js";
import type { Task } from "../task/task_models.js";
import type {
  EventOutboxAppendInput,
  EventOutbox,
  EventOutboxRecord,
  EventOutboxSessionEffect,
} from "../upstream/event_outbox.js";
import type {
  EventOutboxPump,
} from "../upstream/event_outbox_pump.js";

import {
  EventTransitionPublisher,
  type EventSessionTransitionApplication,
} from "./event_transition_publisher.js";
import {
  sanitizeJsonText,
  sanitizeJsonValue,
  truncateJsonText,
} from "./json_text.js";
import { extractToolSearchableText } from "./tool_search_projection.js";
import {
  buildEventArchive,
  truncateEventStrings,
  type EventArchiveContent,
} from "./event_payload_truncation.js";
import { omitInlineImageData } from "./omit_inline_image_data.js";

/**
 * State transitions wait far longer for their acknowledgement than ordinary
 * events do.
 *
 * A plain event ACK that times out only costs us the event id. A *transition*
 * ACK that times out is reported as a failed state change — so an orch restart
 * of more than half a minute would turn a runner that really did finish into a
 * session the cluster still believes is running. The outbox is durable and
 * replays on reconnect, so waiting is not a risk of losing the write; it is
 * simply the difference between learning the truth late and asserting
 * something false on time.
 */
export const TRANSITION_ACK_TIMEOUT_MS = 5 * 60_000;

const LAST_MESSAGE_PREVIEW_LIMIT = 200;
const INTERNAL_DEDUPE_KEY = "_dedupe_key";

export { sanitizeJsonText, sanitizeJsonValue, truncateJsonText };

export type { EventSessionTransitionApplication } from "./event_transition_publisher.js";

export interface EventSideEffectOptions {
  isCacheKeepaliveTurn?: boolean;
}

/**
 * 이벤트 타입별 last_message preview 텍스트 추출 필드.
 * text_start/text_delta/text_end는 live transport 전용이고, complete/result는 turn
 * metadata라 채팅 말풍선 preview의 정본으로 쓰지 않는다.
 */
const PREVIEW_FIELD_MAP: Record<string, string> = {
  thinking: "thinking",
  error: "message",
  away_summary: "content",
  assistant_message: "content",
  // B-5: 사용자 발화 영속 (Python `event_persistence.py:78-79` 정본 정합).
  // codex 노드는 systemPrompt를 SDK가 미지원이라 system_message 이벤트를 발행하지 않음 —
  // PREVIEW_FIELD_MAP에 키를 두지 않는다 (Python 정본 PREVIEW_FIELD_MAP도 system_message 없음).
  user_message: "text",
  intervention_sent: "text",
  session_notification: "text",
  realtime_transcript: "text",
};

export class EventPersistence extends EventTransitionPublisher {
  private readonly latestPendingAckBySession = new Map<
    string,
    EventOutboxRecord
  >();
  private readonly retiredRegistrationBySession = new Map<string, string>();
  private appendQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly logger: Logger,
    private readonly outbox: Pick<EventOutbox, "append">,
    private readonly outboxPump: Pick<
      EventOutboxPump,
      "waitForAcknowledgement" | "waitForAcknowledgementResult"
    >,
  ) {
    super();
  }

  /**
   * Persistent 이벤트를 worker의 durable JSONL outbox에 넣는다.
   * 반환은 로컬 transport 좌표이며 DB event ID가 아니다.
   */
  async enqueueEvent(
    sessionId: string,
    event: SSEEventPayload,
    explicitEffect?: EventOutboxSessionEffect,
    registrationId?: string | null,
  ): Promise<EventOutboxRecord> {
    if (!shouldPersistEvent(event)) {
      throw new Error("transient live events must not be persisted");
    }
    const append = this.appendQueue.then(async () => {
      const retiredRegistration = this.retiredRegistrationBySession.get(sessionId);
      let changedRetirement = false;

      if (
        explicitEffect?.kind === "terminal_transition"
        && registrationId !== undefined
        && registrationId !== null
      ) {
        this.retiredRegistrationBySession.set(sessionId, registrationId);
        changedRetirement = true;
      } else if (explicitEffect?.kind === "execution_registration") {
        changedRetirement = retiredRegistration !== undefined;
        this.retiredRegistrationBySession.delete(sessionId);
      }

      const isRetiredRegistration =
        explicitEffect?.kind !== "terminal_transition"
        && explicitEffect?.kind !== "execution_registration"
        && registrationId !== undefined
        && registrationId !== null
        && registrationId === retiredRegistration;
      const appendInput = buildEventOutboxAppendInput(
        sessionId,
        event,
        explicitEffect,
        isRetiredRegistration ? undefined : registrationId,
      ).appendInput;

      if (isRetiredRegistration) {
        this.logger.debug({
          sessionId,
          eventType: event.type,
          registrationId,
        }, "omitting retired execution registration from host outbox event");
      }

      try {
        const record = await this.outbox.append(appendInput);
        this.latestPendingAckBySession.set(sessionId, record);
        return record;
      } catch (error) {
        if (changedRetirement) {
          if (retiredRegistration === undefined) {
            this.retiredRegistrationBySession.delete(sessionId);
          } else {
            this.retiredRegistrationBySession.set(sessionId, retiredRegistration);
          }
        }
        throw error;
      }
    });
    this.appendQueue = append.then(() => undefined, () => undefined);
    return append;
  }

  async enqueueEventAndWaitForSessionAck(
    sessionId: string,
    event: SSEEventPayload,
    effect?: EventOutboxSessionEffect,
    registrationId?: string | null,
  ): Promise<{ record: EventOutboxRecord; eventId: number }> {
    const record = await this.enqueueEvent(sessionId, event, effect, registrationId);
    const eventId = await this.outboxPump.waitForAcknowledgement(record);
    this.clearPendingAckTarget(sessionId, record.source_seq);
    return { record, eventId };
  }

  async waitForSessionAck(sessionId: string): Promise<number | null> {
    const record = this.latestPendingAckBySession.get(sessionId);
    if (!record) return null;
    const eventId = await this.outboxPump.waitForAcknowledgement(record, { timeoutMs: TRANSITION_ACK_TIMEOUT_MS });
    this.clearPendingAckTarget(sessionId, record.source_seq);
    return eventId;
  }

  async enqueueMetadataEffect(
    sessionId: string,
    entry: Record<string, unknown>,
    options: {
      replaceExistingType?: string;
      ownerUserId?: string;
      waitForAck?: boolean;
      semanticDedupeKey?: string;
      registrationId?: string;
    } = {},
  ): Promise<number | null> {
    const timestamp = new Date().toISOString();
    const event = {
      type: "metadata",
      metadata_type: entry.type,
      value: entry.value,
      label: entry.label,
      timestamp,
      ...(options.semanticDedupeKey
        ? { [INTERNAL_DEDUPE_KEY]: options.semanticDedupeKey }
        : {}),
    } as unknown as SSEEventPayload;
    const effect: EventOutboxSessionEffect = {
      kind: "append_metadata",
      entry: sanitizeJsonValue(entry) as Record<string, unknown>,
      ...(options.ownerUserId === undefined ? {} : { owner_user_id: options.ownerUserId }),
      updated_at: timestamp,
      ...(options.replaceExistingType
        ? { replace_existing_type: options.replaceExistingType }
        : {}),
    };
    if (options.waitForAck) {
      if (entry.type === "persistent_session") {
        const record = await this.enqueueEvent(sessionId, event, effect, options.registrationId);
        const acknowledgement = await this.outboxPump.waitForAcknowledgementResult(record);
        this.clearPendingAckTarget(sessionId, record.source_seq);
        if (acknowledgement.effect_application?.applied === false) {
          throw new Error("Persistence change was not applied. Enabling persistence requires an active owner.");
        }
        return acknowledgement.event_id;
      }
      return (await this.enqueueEventAndWaitForSessionAck(
        sessionId,
        event,
        effect,
        options.registrationId,
      )).eventId;
    }
    await this.enqueueEvent(sessionId, event, effect, options.registrationId);
    return null;
  }

  protected async waitForTransitionApplication(
    sessionId: string,
    record: EventOutboxRecord,
    transition: string,
  ): Promise<EventSessionTransitionApplication> {
    const acknowledgement = await this.outboxPump.waitForAcknowledgementResult(
      record,
      { timeoutMs: TRANSITION_ACK_TIMEOUT_MS },
    );
    this.clearPendingAckTarget(sessionId, record.source_seq);
    const application = acknowledgement.effect_application;
    if (!application) {
      throw new Error(`${transition} transition ACK missing effect application`);
    }
    return {
      eventId: acknowledgement.event_id,
      applied: application.applied,
      ...(application.rejection_reason === undefined
        ? {}
        : { rejectionReason: application.rejection_reason }),
      canonicalSession: application.canonical_session,
      canonicalExecutionRegistration:
        application.canonical_execution_registration === null
          ? null
          : application.canonical_execution_registration
            ? {
                registrationId:
                  application.canonical_execution_registration.registration_id,
                executionCommandId:
                  application.canonical_execution_registration.execution_command_id,
              }
            : application.canonical_execution_ownership?.registration_id
                && application.canonical_execution_ownership.execution_command_id
              ? {
                  registrationId:
                    application.canonical_execution_ownership.registration_id,
                  executionCommandId:
                    application.canonical_execution_ownership.execution_command_id,
                }
              : null,
    };
  }

  private clearPendingAckTarget(sessionId: string, sourceSeq: number): void {
    if (this.latestPendingAckBySession.get(sessionId)?.source_seq === sourceSeq) {
      this.latestPendingAckBySession.delete(sessionId);
    }
  }

  /** Runtime-only state capture. Durable DB/wire effects are ingress-owned. */
  async handleSideEffects(
    sessionId: string,
    event: SSEEventPayload,
    task: Task,
    options: EventSideEffectOptions = {},
  ): Promise<void> {
    const eventType = (event as { type: string }).type;
    if (!options.isCacheKeepaliveTurn) {
      if (eventType === "text_start") {
        task.lastAssistantText = "";
      }
      if (eventType === "text_delta") {
        const text = (event as { text?: unknown }).text;
        if (typeof text === "string") {
          const rawEventType = (event as { raw_event_type?: unknown }).raw_event_type;
          const appendDelta = rawEventType === "item/agentMessage/delta"
            || (typeof rawEventType === "string"
              && (rawEventType.startsWith("claude/") || rawEventType.startsWith("antigravity/")));
          if (appendDelta) {
            task.lastAssistantText = `${task.lastAssistantText ?? ""}${text}`;
          } else {
            task.lastAssistantText = text;
          }
        }
      }
      if (eventType === "assistant_message") {
        const content = (event as { content?: unknown }).content;
        if (typeof content === "string") {
          task.lastAssistantText = content;
        }
      }
      // [SILENT] 답은 보일 답 글이 아니다. 앞 턴의 답도 남기지 않는다.
      if (typeof task.lastAssistantText === "string" && isSilent(task.lastAssistantText)) {
        task.lastAssistantText = "";
      }
    }
    if (eventType === "progress") {
      const text = (event as { text?: unknown }).text;
      if (typeof text === "string") {
        task.lastProgressText = text;
      }
    }

  }
}

function redactSearchTeamResult(event: SSEEventPayload): SSEEventPayload {
  if (event.type !== "tool_result" || typeof event.tool_name !== "string") return event;
  const [, server, tool] = event.tool_name.split("/");
  const isSearchTeam = event.tool_name === "search_team"
    || matchesSoulstreamMcpTool(event.tool_name, "search_team")
    || (event.tool_name.startsWith("mcp/") && !!server && isSoulstreamMcpServerName(server) && tool === "search_team");
  if (!isSearchTeam) return event;
  // Engines use several result envelopes. Do not archive any of them for this tool.
  return { ...event, result: "[Team search result omitted from session history]" };
}

export function buildEventOutboxAppendInput(
  sessionId: string,
  event: SSEEventPayload,
  explicitEffect?: EventOutboxSessionEffect,
  registrationId?: string | null,
): { appendInput: EventOutboxAppendInput; archive: EventArchiveContent | null } {
  if (!shouldPersistEvent(event)) {
    throw new Error("transient live events must not be persisted");
  }
  const dedupeKey = extractInternalDedupeKey(event);
  const safeEvent = stripInternalPersistenceFields(
    sanitizeJsonValue(event),
  ) as SSEEventPayload;
  const truncated = truncateEventStrings(omitInlineImageData(redactSearchTeamResult(safeEvent)));
  const archive = buildEventArchive(truncated.truncatedFields);
  const payload = truncated.payload as Record<string, unknown>;
  if (archive) {
    payload.truncation = {
      original_bytes: Buffer.byteLength(archive.body, "utf8"),
      attachment: null,
    };
  }
  const persistedEvent = payload as SSEEventPayload;
  const eventType = (persistedEvent as { type: string }).type;
  const createdAt = extractTimestamp(event) ?? new Date();
  return {
    appendInput: {
      session_id: sessionId,
      ...(registrationId === undefined
        ? {}
        : { registration_id: registrationId }),
      event_type: eventType,
      payload: persistedEvent,
      searchable_text: extractSearchableText(persistedEvent),
      created_at: createdAt.toISOString(),
      semantic_dedupe_key: dedupeKey,
      session_effect: explicitEffect ?? buildLastMessageEffect(persistedEvent, createdAt),
    },
    archive,
  };
}

function buildLastMessageEffect(
  event: SSEEventPayload,
  createdAt: Date,
): EventOutboxSessionEffect | null {
  const message = feedMessageSource(event);
  if (message === null) return null;
  // 대화에서 숨기는 글은 미리보기로 만들지 않는다. null이면 앞의 보이는 미리보기가 그대로 남는다.
  if (message.type === "assistant_message") {
    if (isSilent(message.text)) return null;
  } else {
    const payload = event as Record<string, unknown>;
    const eventType = String(payload.type);
    if (isHiddenConversationInput(eventType, payload)
      || isPersistentInitialInstructionInput(eventType, payload)) return null;
  }
  const preview = sanitizeJsonText(message.text).trim();
  if (preview.length === 0) return null;
  const updatedAt = createdAt.toISOString();
  return {
    kind: "last_message",
    last_message: {
      type: message.type,
      preview: truncateJsonText(preview, LAST_MESSAGE_PREVIEW_LIMIT),
      timestamp: updatedAt,
    },
    updated_at: updatedAt,
  };
}

function feedMessageSource(
  event: SSEEventPayload,
): { type: "user_message" | "assistant_message"; text: string } | null {
  const payload = event as Record<string, unknown>;
  if (payload.type === "user_message" && typeof payload.text === "string") {
    return { type: "user_message", text: payload.text };
  }
  if (payload.type === "intervention_sent" && typeof payload.text === "string") {
    return { type: "user_message", text: payload.text };
  }
  if (payload.type === "assistant_message" && typeof payload.content === "string") {
    return { type: "assistant_message", text: payload.content };
  }
  if (
    payload.type === "realtime_transcript" &&
    payload.final === true &&
    typeof payload.text === "string" &&
    (payload.role === "user" || payload.role === "assistant")
  ) {
    return {
      type: payload.role === "user" ? "user_message" : "assistant_message",
      text: payload.text,
    };
  }
  return null;
}

/**
 * 이벤트에서 preview 텍스트 추출. PREVIEW_FIELD_MAP 기준.
 *
 * 외부 export — task_executor 등 다른 모듈도 호출 가능 (Python `task_models.py` 정본 인용).
 */
export function extractPreviewText(event: SSEEventPayload): string {
  const eventType = (event as { type: string }).type;
  const field = PREVIEW_FIELD_MAP[eventType];
  if (!field) return "";
  const val = (event as Record<string, unknown>)[field];
  return typeof val === "string" ? sanitizeJsonText(val) : "";
}

export function isLiveOnlyEvent(event: SSEEventPayload): boolean {
  return (event as Record<string, unknown>)._live_only === true;
}

export function shouldPersistEvent(event: SSEEventPayload): boolean {
  return resolveEventDurability(event) === "durable";
}

function resolveEventDurability(event: SSEEventPayload): EventDurability {
  const eventType = (event as { type: string }).type;
  const durability = (
    EVENT_DURABILITY as Record<string, EventDurability | undefined>
  )[eventType];
  if (durability === undefined) {
    throw new Error(`unclassified event durability: ${eventType}`);
  }
  return isLiveOnlyEvent(event) ? "transient" : durability;
}

export function clearEventPersistenceInternals(event: SSEEventPayload): void {
  delete (event as Record<string, unknown>)[INTERNAL_DEDUPE_KEY];
}

function extractInternalDedupeKey(event: SSEEventPayload): string | null {
  const value = (event as Record<string, unknown>)[INTERNAL_DEDUPE_KEY];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stripInternalPersistenceFields(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (key === INTERNAL_DEDUPE_KEY) continue;
    result[key] = item;
  }
  return result;
}

/**
 * full-text 검색용 텍스트 추출. 기본은 preview 텍스트를 사용한다. live-only chunk는 DB 저장 대상이
 * 아니므로 검색 텍스트도 비운다.
 */
export function extractSearchableText(event: SSEEventPayload): string {
  if (!shouldPersistEvent(event)) return "";
  const preview = extractPreviewText(event);
  if (preview) return preview;
  const eventType = (event as { type: string }).type;
  const toolText = extractToolSearchableText(
    event as unknown as Record<string, unknown>,
  );
  if (toolText !== null) return toolText;
  if (eventType === "complete") {
    return contentToText((event as Record<string, unknown>).result);
  }
  if (eventType === "result") {
    return contentToText((event as Record<string, unknown>).output);
  }
  const messages = (event as Record<string, unknown>).messages;
  if (!Array.isArray(messages)) return "";
  return messages
    .map((message) => {
      if (!message || typeof message !== "object") return "";
      return contentToText((message as Record<string, unknown>).content);
    })
    .filter(Boolean)
    .join(" ");
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return sanitizeJsonText(content);
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      if (!item || typeof item !== "object") return "";
      const record = item as Record<string, unknown>;
      return typeof record.text === "string" ? sanitizeJsonText(record.text) : "";
    })
    .filter(Boolean)
    .join(" ");
}

/**
 * 이벤트의 timestamp 필드를 Date로 변환. 없으면 undefined.
 * 모든 SSE event payload는 wire-schema 기준 `timestamp: number` (Unix epoch sec)를 사용한다.
 */
export function extractTimestamp(event: SSEEventPayload): Date | undefined {
  const ts = (event as { timestamp?: unknown }).timestamp;
  if (typeof ts === "number" && Number.isFinite(ts)) {
    return new Date(ts * 1000);
  }
  if (typeof ts === "string") {
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  return undefined;
}
