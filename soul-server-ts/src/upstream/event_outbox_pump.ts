// The pump keeps delivery, ACK handling, and its watchdog in one lifecycle; splitting it would expose mutable in-flight state.
import { buildBatch, type EventOutboxBatch, type EventOutboxRecord } from "./event_outbox.js";
import type { EventOutboxQuarantineResult } from "./event_outbox_quarantine.js";
import {
  deadLetterError,
  EventAcknowledgementTimeoutError,
  EventOutboxQuarantinedError,
  isDeadLetterAcknowledgement,
  isValidEventAppendAck,
  type EventAppendAck,
  type EventAppendAcknowledgement,
  type EventAppendDeadLetterAcknowledgement,
  type EventIngressRejection,
  type EventOutboxPumpOptions,
  type EventOutboxPumpStore,
} from "./event_outbox_pump_protocol.js";

export {
  EventAcknowledgementTimeoutError,
  EventOutboxDeadLetterError,
  EventOutboxQuarantinedError,
  type EventAppendAck,
  type EventAppendAcknowledgement,
  type EventAppendDeadLetterAcknowledgement,
  type EventIngressRejection,
  type EventOutboxPumpOptions,
  type EventOutboxPumpStore,
  type EventOutboxPumpTransport,
} from "./event_outbox_pump_protocol.js";

// An ACK may arrive in the microtask between EventOutbox.append() returning and
// a DB-event-ID barrier registering its waiter. One batch has at most 64 rows;
// two batches retain enough exact results to bridge that scheduling race while
// the per-session cache below remains the long-lived turn-boundary source.
const RECENT_ACKNOWLEDGEMENT_LIMIT = 128;
const DEFAULT_REJECTION_THRESHOLD = 3;
const DEFAULT_RETRY_FLUSH_DELAY_MS = 1_000;
/**
 * Long enough to ride out an upstream reconnect (the outbox replays durably on
 * reconnect, so the same source_seq is acknowledged afterwards), short enough
 * that no caller can be parked for the life of the process.
 */
const DEFAULT_ACKNOWLEDGEMENT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_IN_FLIGHT_BATCHES = 4;

export class EventOutboxPump {
  private sender?: (batch: EventOutboxBatch) => Promise<void>;
  private inFlightQueue: Array<{ batch: EventOutboxBatch; sentAt: number }> = [];
  private replayBoundaries: number[] = [];
  private responseTail: Promise<unknown> = Promise.resolve();
  private watchdogTimer?: ReturnType<typeof setInterval>;
  private watchdogSince?: number;
  private lastWatchdogPollAt = 0;
  private generation = 0;
  private flushScheduled = false;
  private flushActive = false;
  private flushAgain = false;
  private readonly retryFlushTimers = new Set<ReturnType<typeof setTimeout>>();
  private singleEventProbe = false;
  private readiness?: { generation: number; resolve(value: boolean): void };
  private rejectionState?: {
    streamId: string;
    sourceSeq: number;
    code: string;
    attempts: number;
  };
  private readonly acknowledgementWaiters = new Map<
    number,
    Set<{
      resolve(acknowledgement: EventAppendAcknowledgement): void;
      reject(error: Error): void;
    }>
  >();
  private readonly recentAcknowledgements = new Map<number, EventAppendAcknowledgement>();
  private readonly recentDeadLetters = new Map<
    number,
    EventAppendDeadLetterAcknowledgement
  >();
  private readonly recentQuarantines = new Map<number, EventOutboxQuarantinedError>();
  private readonly latestAcknowledgementBySession = new Map<
    string,
    { sourceSeq: number; acknowledgement: EventAppendAcknowledgement }
  >();

  constructor(
    private readonly outbox: EventOutboxPumpStore,
    private readonly onError: (error: unknown) => void,
    private readonly options: EventOutboxPumpOptions & { maxInFlightBatches?: number } = {},
  ) {
    const threshold = options.rejectionThreshold ?? DEFAULT_REJECTION_THRESHOLD;
    if (!Number.isSafeInteger(threshold) || threshold <= 0) {
      throw new Error("event outbox rejection threshold must be a positive integer");
    }
    outbox.onAppend(() => this.notifyAvailable());
  }

  get streamId(): string {
    return this.outbox.streamId;
  }

  // Phase 3 uses this as the content-free IPC doorbell after the runner has
  // durably appended in another process. The pump still reads the canonical
  // record from its store; no event payload crosses this notification seam.
  notifyAvailable(): void {
    this.scheduleFlush();
  }

  connect(sender: (batch: EventOutboxBatch) => Promise<void>): Promise<boolean> {
    this.resolveReadiness(false);
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.generation += 1;
    this.sender = sender;
    this.releaseInFlight();
    this.watchdogSince = undefined;
    this.lastWatchdogPollAt = this.nowMs();
    if (this.options.watchdog) {
      this.watchdogTimer = setInterval(() => this.watchdogTick(), this.options.watchdog.intervalMs);
      this.watchdogTimer.unref?.();
    }
    const generation = this.generation;
    const ready = new Promise<boolean>((resolve) => {
      this.readiness = { generation, resolve };
    });
    this.scheduleFlush();
    return ready;
  }

  disconnect(): void {
    this.resolveReadiness(false);
    this.generation += 1;
    this.sender = undefined;
    this.releaseInFlight();
    this.watchdogSince = undefined;
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = undefined;
    for (const timer of this.retryFlushTimers) clearTimeout(timer);
    this.retryFlushTimers.clear();
  }

  isAck(value: unknown): value is EventAppendAck {
    return Boolean(value && typeof value === "object"
      && (value as Record<string, unknown>).type === "event_append_ack");
  }

  isRejection(value: unknown): value is EventIngressRejection {
    if (!value || typeof value !== "object") return false;
    const frame = value as Record<string, unknown>;
    return frame.type === "error"
      && frame.command_type === "event_append_batch"
      && typeof frame.code === "string"
      && typeof frame.retryable === "boolean"
      && typeof frame.stream_id === "string"
      && Number.isSafeInteger(frame.source_seq)
      && Number(frame.source_seq) > 0;
  }

  async handleRejection(
    rejection: EventIngressRejection,
  ): Promise<EventOutboxQuarantineResult | null> {
    return await this.respondInOrder(async () => await this.applyRejection(rejection));
  }

  private async applyRejection(
    rejection: EventIngressRejection,
  ): Promise<EventOutboxQuarantineResult | null> {
    if (!this.isRejection(rejection)) {
      throw new Error("invalid event ingress rejection frame");
    }
    if (rejection.stream_id !== this.outbox.streamId) {
      throw new Error("event ingress rejection stream mismatch");
    }
    if (rejection.source_seq <= this.outbox.ackedSeq) return null;
    const head = this.inFlightQueue[0];
    if (!head) {
      if (rejection.retryable) return null;
      throw new Error("event ingress rejection has no in-flight batch");
    }
    const covered = this.inFlightQueue.some(({ batch }) =>
      rejection.source_seq >= batch.events[0].source_seq
      && rejection.source_seq <= lastSourceSeq(batch));
    if (!covered) {
      throw new Error("event ingress rejection source_seq is outside the in-flight batch");
    }
    const first = head.batch.events[0];
    if (rejection.retryable) {
      // Nothing clears an in-flight batch except an ACK or a reconnect, so a
      // retryable rejection would otherwise stall this stream until the socket
      // happened to drop. We own the durable copy — reclaim the whole window and
      // send it again ourselves. orch must not retry its own copy; two owners of
      // one retry produce two ACKs for one batch.
      this.rejectionState = undefined;
      this.releaseInFlight();
      this.scheduleRetryFlush();
      return null;
    }
    if (rejection.source_seq !== first.source_seq) {
      this.singleEventProbe = true;
      this.rejectionState = undefined;
      return null;
    }

    const previous = this.rejectionState;
    const attempts = previous
      && previous.streamId === rejection.stream_id
      && previous.sourceSeq === rejection.source_seq
      && previous.code === rejection.code
      ? previous.attempts + 1
      : 1;
    this.rejectionState = {
      streamId: rejection.stream_id,
      sourceSeq: rejection.source_seq,
      code: rejection.code,
      attempts,
    };
    const threshold = this.options.rejectionThreshold ?? DEFAULT_REJECTION_THRESHOLD;
    if (attempts < threshold) return null;
    if (!this.outbox.quarantineHead) {
      throw new Error("event outbox store does not support automatic quarantine");
    }

    const quarantinedAt = (this.options.now ?? (() => new Date()))().toISOString();
    const result = await this.outbox.quarantineHead({
      record: first,
      rejection: {
        code: rejection.code,
        reason: rejection.message ?? rejection.code,
      },
      attempts,
      quarantinedAt,
    });
    const error = new EventOutboxQuarantinedError(
      first.source_seq,
      rejection.code,
      quarantinedAt,
      `event outbox source_seq ${first.source_seq} quarantined after ${attempts} rejections`,
    );
    this.rejectAcknowledgementWaiters(first.source_seq, error);
    this.options.onQuarantine?.(result);
    this.rejectionState = undefined;
    this.singleEventProbe = false;
    this.disconnect();
    return result;
  }

  async waitForAcknowledgement(
    record: Pick<EventOutboxRecord, "stream_id" | "source_seq" | "session_id">,
    options: { timeoutMs?: number } = {},
  ): Promise<number> {
    const immediate = this.takeImmediateAcknowledgement(record);
    if (immediate) return immediate.event_id;
    return (await this.waitForDeferredAcknowledgement(record, options)).event_id;
  }

  async waitForAcknowledgementResult(
    record: Pick<EventOutboxRecord, "stream_id" | "source_seq" | "session_id">,
    options: { timeoutMs?: number } = {},
  ): Promise<EventAppendAcknowledgement> {
    const immediate = this.takeImmediateAcknowledgement(record);
    if (immediate) return immediate;
    return await this.waitForDeferredAcknowledgement(record, options);
  }

  private takeImmediateAcknowledgement(
    record: Pick<EventOutboxRecord, "stream_id" | "source_seq" | "session_id">,
  ): EventAppendAcknowledgement | undefined {
    if (record.stream_id !== this.outbox.streamId) {
      throw new Error("event outbox acknowledgement target stream mismatch");
    }
    const deadLetter = this.recentDeadLetters.get(record.source_seq);
    if (deadLetter) {
      this.recentDeadLetters.delete(record.source_seq);
      throw deadLetterError(deadLetter);
    }
    const quarantined = this.recentQuarantines.get(record.source_seq);
    if (quarantined) {
      this.recentQuarantines.delete(record.source_seq);
      throw quarantined;
    }
    const exact = this.recentAcknowledgements.get(record.source_seq);
    if (exact !== undefined) {
      this.recentAcknowledgements.delete(record.source_seq);
      const latest = this.latestAcknowledgementBySession.get(record.session_id);
      if (latest?.sourceSeq === record.source_seq) {
        this.latestAcknowledgementBySession.delete(record.session_id);
      }
      return exact;
    }
    const completed = this.latestAcknowledgementBySession.get(record.session_id);
    if (completed?.sourceSeq === record.source_seq) {
      this.latestAcknowledgementBySession.delete(record.session_id);
      return completed.acknowledgement;
    }
    return undefined;
  }

  private async waitForDeferredAcknowledgement(
    record: Pick<EventOutboxRecord, "source_seq" | "session_id">,
    options: { timeoutMs?: number } = {},
  ): Promise<EventAppendAcknowledgement> {
    const timeoutMs = options.timeoutMs
      ?? this.options.acknowledgementTimeoutMs
      ?? DEFAULT_ACKNOWLEDGEMENT_TIMEOUT_MS;
    const acknowledgement = await new Promise<EventAppendAcknowledgement>((resolve, reject) => {
      const waiters = this.acknowledgementWaiters.get(record.source_seq) ?? new Set();
      const waiter = {
        resolve: (value: EventAppendAcknowledgement) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        // Drop only this waiter; siblings on the same seq keep their own
        // deadlines, and the durable outbox still replays the record.
        const pending = this.acknowledgementWaiters.get(record.source_seq);
        pending?.delete(waiter);
        if (pending && pending.size === 0) {
          this.acknowledgementWaiters.delete(record.source_seq);
        }
        reject(new EventAcknowledgementTimeoutError(record.source_seq, timeoutMs));
      }, timeoutMs);
      timer.unref?.();
      waiters.add(waiter);
      this.acknowledgementWaiters.set(record.source_seq, waiters);
    });
    const latest = this.latestAcknowledgementBySession.get(record.session_id);
    if (latest?.sourceSeq === record.source_seq) {
      this.latestAcknowledgementBySession.delete(record.session_id);
    }
    return acknowledgement;
  }

  async handleAck(ack: EventAppendAck): Promise<void> {
    await this.respondInOrder(async () => await this.applyAck(ack));
  }

  private respondInOrder<T>(apply: () => Promise<T>): Promise<T> {
    const applied = this.responseTail.then(apply);
    this.responseTail = applied.catch(() => undefined);
    return applied;
  }

  private async applyAck(ack: EventAppendAck): Promise<void> {
    if (!isValidEventAppendAck(ack)) throw new Error("invalid event_append_ack frame");
    if (ack.stream_id !== this.outbox.streamId) {
      throw new Error("event_append_ack stream mismatch");
    }
    const durableAckedThrough = this.outbox.ackedSeq;
    const [head, ...later] = this.inFlightQueue;
    if (!head) return;
    const { batch } = head;
    if (ack.acked_through < batch.events[0].source_seq) return;
    // Advancing the cursor to a later batch would drop the unanswered records before it.
    if (later.some((entry) => lastSourceSeq(entry.batch) === ack.acked_through)) return;
    if (ack.acked_through !== lastSourceSeq(batch) || ack.events.length !== batch.events.length) {
      throw new Error("event_append_ack does not cover the in-flight batch");
    }
    for (let index = 0; index < batch.events.length; index += 1) {
      if (ack.events[index]!.source_seq !== batch.events[index]!.source_seq) {
        throw new Error("event_append_ack source_seq mapping differs from in-flight batch");
      }
      if (("message_registration" in ack.events[index]!)
        !== (batch.events[index]!.event_type === "deferred_agent_message")) {
        throw new Error("event_append_ack response kind differs from in-flight batch");
      }
    }
    if (ack.acked_through > durableAckedThrough) {
      await this.outbox.acknowledge(ack.stream_id, ack.acked_through);
    }
    this.rejectionState = undefined;
    this.singleEventProbe = false;
    for (let index = 0; index < batch.events.length; index += 1) {
      const record = batch.events[index]!;
      const acknowledgement = ack.events[index]!;
      if ("message_registration" in acknowledgement) continue;
      const waiters = this.acknowledgementWaiters.get(record.source_seq);
      if (isDeadLetterAcknowledgement(acknowledgement)) {
        this.recentDeadLetters.set(record.source_seq, acknowledgement);
        if (!waiters) continue;
        this.acknowledgementWaiters.delete(record.source_seq);
        this.recentDeadLetters.delete(record.source_seq);
        const error = deadLetterError(acknowledgement);
        for (const waiter of waiters) waiter.reject(error);
        continue;
      }
      this.recentAcknowledgements.set(record.source_seq, acknowledgement);
      this.latestAcknowledgementBySession.set(record.session_id, {
        sourceSeq: record.source_seq,
        acknowledgement,
      });
      if (!waiters) continue;
      this.acknowledgementWaiters.delete(record.source_seq);
      this.recentAcknowledgements.delete(record.source_seq);
      if (
        this.latestAcknowledgementBySession.get(record.session_id)?.sourceSeq
        === record.source_seq
      ) {
        this.latestAcknowledgementBySession.delete(record.session_id);
      }
      for (const waiter of waiters) waiter.resolve(acknowledgement);
    }
    this.trimRecentAcknowledgements();
    this.inFlightQueue = this.inFlightQueue.filter(
      (entry) => lastSourceSeq(entry.batch) > ack.acked_through,
    );
    this.scheduleFlush();
  }

  async drainScheduled(): Promise<void> {
    while (this.flushScheduled) await Promise.resolve();
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      void this.flush().catch(this.onError);
    });
  }

  private nowMs(): number {
    return (this.options.now ?? (() => new Date()))().getTime();
  }

  private watchdogTick(): void {
    const watchdog = this.options.watchdog!;
    const now = this.nowMs();
    const oldest = this.inFlightQueue[0];
    if (oldest) {
      if (this.flushActive || now - oldest.sentAt < watchdog.retryAfterMs) return;
      this.watchdogSince = oldest.sentAt;
      this.releaseInFlight();
    } else {
      this.watchdogSince ??= this.lastWatchdogPollAt;
    }
    this.lastWatchdogPollAt = now;
    this.scheduleFlush();
  }

  /**
   * Resend after a delay. A retryable rejection usually means the far side is
   * briefly unable to commit; re-sending on the next microtask would spin a hot
   * loop against it for as long as the condition lasts.
   */
  private scheduleRetryFlush(): void {
    const generation = this.generation;
    const timer = setTimeout(() => {
      this.retryFlushTimers.delete(timer);
      if (generation !== this.generation) return;
      this.scheduleFlush();
    }, this.options.retryFlushDelayMs ?? DEFAULT_RETRY_FLUSH_DELAY_MS);
    timer.unref?.();
    this.retryFlushTimers.add(timer);
  }

  private trimRecentAcknowledgements(): void {
    while (this.recentAcknowledgements.size > RECENT_ACKNOWLEDGEMENT_LIMIT) {
      const oldest = this.recentAcknowledgements.keys().next().value;
      if (oldest === undefined) return;
      this.recentAcknowledgements.delete(oldest);
    }
    while (this.recentDeadLetters.size > RECENT_ACKNOWLEDGEMENT_LIMIT) {
      const oldest = this.recentDeadLetters.keys().next().value;
      if (oldest === undefined) return;
      this.recentDeadLetters.delete(oldest);
    }
    while (this.recentQuarantines.size > RECENT_ACKNOWLEDGEMENT_LIMIT) {
      const oldest = this.recentQuarantines.keys().next().value;
      if (oldest === undefined) return;
      this.recentQuarantines.delete(oldest);
    }
  }

  private async flush(): Promise<void> {
    if (this.flushActive) {
      this.flushAgain = true;
      return;
    }
    const sender = this.sender;
    const windowSize = this.singleEventProbe
      ? 1
      : this.options.maxInFlightBatches ?? DEFAULT_MAX_IN_FLIGHT_BATCHES;
    if (!sender || this.inFlightQueue.length >= windowSize) return;
    this.flushActive = true;
    try {
      const generation = this.generation;
      const fromCursor = await this.outbox.readBatch(this.singleEventProbe ? 1 : undefined);
      if (sender !== this.sender || generation !== this.generation) return;
      if (!fromCursor) {
        this.watchdogSince = undefined;
        this.resolveReadiness(true, generation);
        return;
      }
      // readBatch always starts at the durable cursor, so the window spans at most one such read.
      const sentThrough = this.sentThrough();
      const unsent = fromCursor.events.filter((record) => record.source_seq > sentThrough);
      const boundary = this.replayBoundaries.find((sourceSeq) => sourceSeq > sentThrough)
        ?? Number.POSITIVE_INFINITY;
      const [first, ...rest] = unsent.filter((record) => record.source_seq <= boundary);
      if (!first) {
        this.watchdogSince = undefined;
        return;
      }
      const batch = buildBatch(fromCursor.stream_id, [first, ...rest]);
      await this.options.beforePublish?.(batch);
      if (sender !== this.sender || generation !== this.generation) return;
      if (this.sentThrough() !== sentThrough) {
        this.flushAgain = true;
        return;
      }
      if (unsent.length > batch.events.length) this.flushAgain = true;
      const sentAt = this.nowMs();
      this.inFlightQueue.push({ batch, sentAt });
      const watchdogSince = this.watchdogSince;
      this.watchdogSince = undefined;
      try {
        await sender(batch);
        if (watchdogSince !== undefined) {
          this.options.watchdog?.onSend({
            streamId: batch.stream_id,
            sourceSeq: batch.events[0]!.source_seq,
            waitedMs: Math.max(0, sentAt - watchdogSince),
          });
        }
      } catch (error) {
        if (generation === this.generation) this.onError(error);
      }
    } finally {
      this.flushActive = false;
      if (this.flushAgain) {
        this.flushAgain = false;
        this.scheduleFlush();
      }
    }
  }

  private sentThrough(): number {
    const newest = this.inFlightQueue.at(-1);
    return newest ? lastSourceSeq(newest.batch) : this.outbox.ackedSeq;
  }

  private releaseInFlight(): void {
    const released = this.inFlightQueue.map(({ batch }) => lastSourceSeq(batch));
    const newest = released.at(-1);
    if (newest === undefined) return;
    this.replayBoundaries = [
      ...released,
      ...this.replayBoundaries.filter((sourceSeq) => sourceSeq > newest),
    ];
    this.inFlightQueue = [];
  }

  private resolveReadiness(value: boolean, generation = this.generation): void {
    if (!this.readiness || this.readiness.generation !== generation) return;
    const readiness = this.readiness;
    this.readiness = undefined;
    readiness.resolve(value);
  }

  private rejectAcknowledgementWaiters(sourceSeq: number, error: EventOutboxQuarantinedError): void {
    const waiters = this.acknowledgementWaiters.get(sourceSeq);
    if (!waiters) {
      this.recentQuarantines.set(sourceSeq, error);
      this.trimRecentAcknowledgements();
      return;
    }
    this.acknowledgementWaiters.delete(sourceSeq);
    for (const waiter of waiters) waiter.reject(error);
  }
}

function lastSourceSeq(batch: EventOutboxBatch): number {
  return batch.events.at(-1)!.source_seq;
}
