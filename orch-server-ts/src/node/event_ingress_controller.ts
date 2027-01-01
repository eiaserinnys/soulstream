import { isDeepStrictEqual } from "node:util";
import type {
  EventIngressRejectionCode,
  EventCanonicalSessionProjection,
} from "@soulstream/wire-schema";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { NodeRegistryEvent } from "./registry.js";
import { shouldPublishSessionEventSemantically } from
  "../session/session_event_semantic_publication.js";
import type { EventIngressRepository } from "./event_ingress_repository.js";
import type { EventFeedProjectionApplication } from
  "./event_feed_projection_applier.js";
import {
  EventIngressValidationError,
  parseEventAppendBatch,
  type EventAppendAck,
  type EventAppendBatch,
  type EventIngressEnvelope,
  type EventSessionEffectResult,
} from "./event_ingress_types.js";
import {
  EventIngressFrameWatchdog,
  type EventIngressFrameTimeout,
} from "./event_ingress_watchdog.js";

const TRANSIENT_FAILURE_REJECTION_CODE: EventIngressRejectionCode =
  "EVENT_INGRESS_TRANSIENT_FAILURE";
const INVALID_EVENT_REJECTION_CODE: EventIngressRejectionCode = "EVENT_INGRESS_INVALID";

export type NodeEventIngressCommitter = Pick<EventIngressRepository, "commitBatch"> & {
  registerDeferredMessage?(envelope: EventIngressEnvelope, nodeId: string): Promise<"registered" | "rejected">;
};

export type NodeEventIngressControllerOptions = {
  nodeId: string;
  connectionId: string;
  committer: NodeEventIngressCommitter;
  isCurrentConnection(): boolean;
  publish(events: NodeRegistryEvent[]): void;
  receiveCommittedEvent(message: Record<string, unknown>): NodeRegistryEvent[];
  send(frame: Record<string, unknown>): void;
  close(code: number, reason: string): void;
  logError(error: unknown, message: string): void;
  logWarn(context: Record<string, unknown>, message: string): void;
  logFrameTimeout?(context: EventIngressFrameTimeout, message: string): void;
  /**
   * 정보 등급 로그. 조립 지점(ws_route)만 연결하면 되도록 두고, 연결이 빠진
   * 생성자는 경고로 남겨 줄이 사라지지 않게 한다.
   */
  logInfo?(context: Record<string, unknown>, message: string): void;
  onCommittedProviderEvent?: (input: {
    nodeId: string;
    eventType: string;
    payload: unknown;
    createdAt: string;
  }) => void;
};

export class NodeEventIngressController {
  private tail: Promise<void> = Promise.resolve();
  private readonly coalescible = new Map<string, Set<{
    firstSeq: number;
    frame: Record<string, unknown>;
  }>>();
  private accepting = true;
  private readonly watchdog: EventIngressFrameWatchdog;

  constructor(private readonly options: NodeEventIngressControllerOptions) {
    this.watchdog = new EventIngressFrameWatchdog({
      onTimeout: (timeout) => this.handleFrameTimeout(timeout),
    });
  }

  /**
   * Coalesce identical pending frames while their response can still follow
   * the worker's window order. A retryable rejection rewinds that window.
   * The worker ignores tail ACKs before the retried head, so a newly queued
   * head makes older tail copies ineligible to absorb resends.
   */
  enqueue(frame: Record<string, unknown>): void {
    if (!this.accepting) return;
    const streamId = frame.stream_id;
    const firstSeq = frame.first_seq;
    const entry = typeof firstSeq === "number" && Number.isSafeInteger(firstSeq)
      ? { firstSeq, frame }
      : undefined;
    if (typeof streamId === "string" && entry) {
      const candidates = this.coalescible.get(streamId) ?? new Set();
      // Matching coordinates alone do not prove a resend. Let validation and
      // durable receipt handling see any frame whose content differs.
      for (const candidate of candidates) {
        if (candidate.firstSeq === entry.firstSeq && isDeepStrictEqual(candidate.frame, frame)) return;
      }
      for (const candidate of candidates) {
        if (candidate.firstSeq > entry.firstSeq) candidates.delete(candidate);
      }
      candidates.add(entry);
      this.coalescible.set(streamId, candidates);
    }
    this.tail = this.tail.then(async () => await this.process(frame)).catch((error) => {
      this.options.logError(error, "Event ingress controller failed");
      try {
        this.options.send({
          type: "error",
          command_type: "event_append_batch",
          status: 503,
          code: TRANSIENT_FAILURE_REJECTION_CODE,
          retryable: true,
          message: "event ingress temporarily unavailable",
          ...ingressCoordinate(frame),
        });
      } catch (sendError) {
        this.options.logError(sendError, "Event ingress transient failure report failed");
      }
    }).finally(() => {
      if (typeof streamId !== "string" || !entry) return;
      const candidates = this.coalescible.get(streamId);
      candidates?.delete(entry);
      if (candidates?.size === 0) this.coalescible.delete(streamId);
    });
  }

  stop(): void {
    this.accepting = false;
    this.watchdog.end();
  }

  async drain(): Promise<void> {
    await this.tail;
  }

  private async process(frame: Record<string, unknown>): Promise<void> {
    if (!this.accepting || !this.options.isCurrentConnection()) return;
    this.watchdog.begin(this.options.nodeId, this.options.connectionId, frame);
    try {
      await this.processFrame(frame);
    } finally {
      this.watchdog.end();
    }
  }

  private handleFrameTimeout(timeout: EventIngressFrameTimeout): void {
    const message = "Event ingress frame processing timed out";
    if (this.options.logFrameTimeout) {
      this.options.logFrameTimeout(timeout, message);
    } else {
      this.options.logError(Object.assign(new Error(message), timeout), message);
    }
    this.stop();
    this.options.close(1011, "event_ingress:FRAME_TIMEOUT");
  }

  private async processFrame(frame: Record<string, unknown>): Promise<void> {
    let batch;
    try {
      batch = parseEventAppendBatch(frame);
    } catch (error) {
      if (error instanceof EventIngressValidationError) {
        this.accepting = false;
        this.options.send({
          type: "error",
          command_type: "event_append_batch",
          status: 400,
          code: INVALID_EVENT_REJECTION_CODE,
          retryable: false,
          message: error.message,
          ...ingressCoordinate(frame),
        });
        this.options.close(1008, "event_ingress:INVALID_BATCH");
        return;
      }
      throw error;
    }

    const registrations: EventAppendAck["events"][number][] = [];
    const regularEvents = batch.events.filter(event => event.event_type !== "deferred_agent_message");
    for (const event of batch.events) {
      if (event.event_type !== "deferred_agent_message") continue;
      const register = this.options.committer.registerDeferredMessage;
      if (!register) throw new Error("Deferred message registration is unavailable");
      registrations.push({
        source_seq: event.source_seq,
        message_registration: await register(event, this.options.nodeId),
      });
    }
    const results = regularEvents.length === 0 ? [] : await this.options.committer.commitBatch(
      this.options.nodeId,
      { ...batch, first_seq: regularEvents[0]!.source_seq, events: regularEvents },
    );
    for (const item of results) {
      if (item.outcome === "dead_lettered") {
        const staleRegistration = item.deadLetter.code === "STALE_REGISTRATION";
        this.options.logWarn({
          code: item.deadLetter.code,
          nodeId: this.options.nodeId,
          streamId: item.envelope.stream_id,
          sourceSeq: item.envelope.source_seq,
          sessionId: item.envelope.session_id,
          path: item.deadLetter.path,
          ...(staleRegistration
            ? {
                eventType: item.envelope.event_type,
                registrationId: item.envelope.registration_id ?? null,
                sessionExecutionRegistrationId:
                  item.registrationMismatch?.sessionExecutionRegistrationId ?? null,
                sessionEffectKind: item.envelope.session_effect?.kind ?? null,
              }
            : {}),
        }, staleRegistration
          ? "Event ingress rejected stale-registration state event (not recorded)"
          : "Event ingress dead-lettered permanent failure");
        continue;
      }
      if (item.registrationMismatch && !item.duplicateReceipt) {
        (this.options.logInfo ?? this.options.logWarn)({
          nodeId: this.options.nodeId,
          streamId: item.envelope.stream_id,
          sourceSeq: item.envelope.source_seq,
          sessionId: item.envelope.session_id,
          eventId: item.eventId,
          eventType: item.envelope.event_type,
          registrationId: item.envelope.registration_id ?? null,
          sessionExecutionRegistrationId:
            item.registrationMismatch.sessionExecutionRegistrationId,
          sessionEffectKind: item.envelope.session_effect?.kind ?? null,
        }, "Event ingress recorded late event from previous registration");
      }
      if (!item.duplicateReceipt && this.options.onCommittedProviderEvent) {
        try {
          this.options.onCommittedProviderEvent({
            nodeId: this.options.nodeId,
            eventType: item.envelope.event_type,
            payload: item.envelope.payload,
            createdAt: item.envelope.created_at,
          });
        } catch (error) {
          this.options.logError(error, "Committed provider execution observation failed");
        }
      }
      const payload = isRecord(item.envelope.payload)
        ? { ...item.envelope.payload, id: item.eventId, _event_id: item.eventId }
        : {
            id: item.eventId,
            type: item.envelope.event_type,
            value: item.envelope.payload,
            _event_id: item.eventId,
          };
      const registryEvents = shouldPublishSessionEventSemantically({
        eventType: item.envelope.event_type,
        sessionEffectApplied: item.sessionEffectApplication?.applied,
      })
        ? this.options.receiveCommittedEvent({
            type: "event",
            agentSessionId: item.envelope.session_id,
            event: payload,
          })
        : [];
      const sessionUpdate = item.duplicateReceipt
        && !item.sessionEffectApplication?.canonicalSession
        ? null
        : committedEffectSessionUpdate(item.envelope.session_effect, {
            sessionId: item.envelope.session_id,
            eventId: item.eventId,
          }, item.sessionEffectApplication, item.feedProjectionApplication, item.feedLastEventId);
      // receiveCommittedEvent updates the session cache as a side effect. Apply the
      // effect before publishing so downstream observers see the committed session state.
      const effectEvents = sessionUpdate
        ? this.options.receiveCommittedEvent(sessionUpdate)
        : undefined;
      if (!item.duplicateReceipt) {
        try {
          this.options.publish(registryEvents);
        } catch (error) {
          this.options.logError(error, "Committed event broadcast failed");
        }
      }
      if (effectEvents) {
        if (!item.duplicateReceipt) {
          const notice = item.feedProjectionApplication?.notices?.[0];
          const kind = item.envelope.event_type;
          const raw = isRecord(item.envelope.payload) ? item.envelope.payload : {};
          const caller = isRecord(raw.caller_info) ? raw.caller_info : null;
          for (const event of effectEvents) {
            if (event.type !== "node_session_session_updated") continue;
            if (item.sessionEffectApplication?.applied) event.appliedEventId = item.eventId;
            if (kind === "session_ended" && raw.waiting_for_webhook_retry === true) {
              event.waitingForWebhookRetry = true;
            }
            if (kind === "session_ended" && Array.isArray(raw.refused_webhook_ids)) {
              event.refusedWebhookIds = raw.refused_webhook_ids.filter((id): id is string => typeof id === "string");
            }
            if (notice && (kind === "session_notification" || kind === "intervention_sent" ||
                (kind === "claude_runtime_notification" && notice.kind === "runtime_notification"))) {
              event.activity = { eventId: item.eventId, body: notice.body,
                actorEmail: kind === "intervention_sent" && typeof caller?.email === "string" ? caller.email : undefined };
            }
          }
        }
        try {
          this.options.publish(effectEvents);
        } catch (error) {
          this.options.logError(error, "Committed session effect broadcast failed");
        }
      }
    }
    const ack: EventAppendAck = {
      type: "event_append_ack",
      stream_id: batch.stream_id,
      acked_through: batch.events.at(-1)!.source_seq,
      events: [...registrations, ...results.map((item): EventAppendAck["events"][number] => item.outcome === "dead_lettered"
        ? {
            source_seq: item.envelope.source_seq,
            dead_letter: {
              code: item.deadLetter.code,
              reason: item.deadLetter.reason,
              rejected_at: item.deadLetter.rejectedAt,
            },
          }
        : {
            source_seq: item.envelope.source_seq,
            event_id: item.eventId,
            ...(item.sessionEffectApplication?.canonicalSession
              ? {
                  effect_application: {
                    applied: item.sessionEffectApplication.applied,
                    canonical_session: item.sessionEffectApplication.canonicalSession,
                    ...(item.sessionEffectApplication.canonicalExecutionRegistration === undefined
                      ? {}
                      : {
                          canonical_execution_registration:
                            item.sessionEffectApplication.canonicalExecutionRegistration,
                        }),
                    ...(item.sessionEffectApplication.canonicalExecutionOwnership === undefined
                      ? {}
                      : {
                          canonical_execution_ownership:
                            item.sessionEffectApplication.canonicalExecutionOwnership,
                        }),
                    ...(item.sessionEffectApplication.rejectionReason === undefined
                      ? {}
                      : {
                          rejection_reason:
                            item.sessionEffectApplication.rejectionReason,
                        }),
                  },
                }
              : {}),
          })].sort((left, right) => left.source_seq - right.source_seq),
    };
    this.options.send(ack);
  }
}

function ingressCoordinate(frame: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(typeof frame.stream_id === "string" ? { stream_id: frame.stream_id } : {}),
    ...(Number.isSafeInteger(frame.first_seq) ? { source_seq: frame.first_seq } : {}),
  };
}

function committedEffectSessionUpdate(
  effect: EventAppendBatch["events"][number]["session_effect"],
  input: { sessionId: string; eventId: number },
  application?: EventSessionEffectResult,
  feedApplication?: EventFeedProjectionApplication,
  feedLastEventId?: number,
): Record<string, unknown> | null {
  let update: Record<string, unknown> | null = null;
  if (application?.canonicalSession && effect?.kind !== "append_metadata") {
    update = canonicalSessionUpdate(input.sessionId, application.canonicalSession);
  } else if (
    effect?.kind === "last_message" &&
    application?.applied === true &&
    application.canonicalLastMessage
  ) {
    update = {
      type: "session_updated",
      agentSessionId: input.sessionId,
      last_message: application.canonicalLastMessage,
      updated_at: application.canonicalLastMessage.timestamp,
      last_event_id: input.eventId,
    };
  } else if (effect?.kind === "running_transition") {
    update = {
      type: "session_updated",
      agentSessionId: input.sessionId,
      status: "running",
      termination_reason: null,
      termination_detail: null,
      review_state: effect.review_state,
      updated_at: effect.updated_at,
      last_event_id: input.eventId,
    };
  } else if (effect?.kind === "terminal_transition") {
    update = {
      type: "session_updated",
      agentSessionId: input.sessionId,
      status: effect.status,
      termination_reason: effect.termination_reason,
      termination_detail: effect.termination_detail,
      review_state: effect.review_state,
      last_assistant_text: effect.last_assistant_text ?? null,
      updated_at: effect.updated_at,
      last_event_id: input.eventId,
    };
  }
  if (feedApplication !== undefined) {
    update = {
      ...feedApplication,
      ...(update ?? {
        type: "session_updated",
        agentSessionId: input.sessionId,
        last_event_id: input.eventId,
      }),
    };
  }
  if (feedLastEventId !== undefined) {
    update = {
      ...(update ?? {
        type: "session_updated",
        agentSessionId: input.sessionId,
        last_event_id: input.eventId,
      }),
      feed_last_event_id: feedLastEventId,
    };
  }
  return update;
}

function canonicalSessionUpdate(
  sessionId: string,
  session: EventCanonicalSessionProjection,
): Record<string, unknown> {
  return {
    type: "session_updated",
    agentSessionId: sessionId,
    status: session.status,
    termination_reason: session.termination_reason,
    termination_detail: session.termination_detail,
    review_state: session.review_state,
    last_assistant_text: session.last_assistant_text,
    termination_event_id: session.termination_event_id,
    updated_at: session.updated_at,
    last_event_id: session.last_event_id,
  };
}
