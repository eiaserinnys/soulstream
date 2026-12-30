import { randomUUID } from "node:crypto";

export type SnapshotRefetchReason = "ring_gap" | "instance_mismatch" | "catchup_overflow";

export const SNAPSHOT_REFETCH_REASONS = [
  "ring_gap",
  "instance_mismatch",
] as const satisfies readonly SnapshotRefetchReason[];

export type SseStreamMeta = {
  type: "stream_meta";
  instance_id: string;
  latest_id: number;
};

export type SseResumeCursor = {
  lastEventId: number | null;
  instanceId: string | null;
};

export type SseResumeInput = {
  lastEventIdHeader?: string | number | null;
  lastEventIdQuery?: string | number | null;
  instanceIdQuery?: string | null;
};

export type SseReplayEvent<TPayload extends object = Record<string, unknown>> = {
  id: number;
  payload: TPayload;
};

export type SseReplayResult<TPayload extends object = Record<string, unknown>> = {
  events: Array<SseReplayEvent<TPayload>>;
  gap: boolean;
  gapReason: SnapshotRefetchReason | null;
  snapshotRefetch: boolean;
  latestId: number;
  instanceId: string;
  streamMeta: SseStreamMeta;
};

export type SseReplayBroadcasterOptions = {
  instanceId?: string;
  ringMaxlen?: number;
};

export type SessionStreamEvent = {
  type: "session_created" | "session_updated" | "session_deleted" | string;
  agent_session_id?: string;
  [key: string]: unknown;
};

type SseEventListener<TPayload extends object> = (event: SseReplayEvent<TPayload>) => void | Promise<void>;

const DEFAULT_RING_MAXLEN = 1000;

export function parseLastEventId(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`invalid Last-Event-ID: ${String(value)}`);
  }
  return parsed;
}

export function resolveSseResumeCursor(input: SseResumeInput): SseResumeCursor {
  return {
    lastEventId: parseLastEventId(input.lastEventIdHeader ?? input.lastEventIdQuery),
    instanceId: input.instanceIdQuery ?? null,
  };
}

export class InMemorySseReplayBroadcaster<
  TPayload extends object = Record<string, unknown>,
> {
  readonly instanceId: string;
  readonly ringMaxlen: number;

  private head = 0;
  private readonly sizes: number[] = [];
  private bytes = 0;
  private latestId = 0;
  private readonly ring: Array<SseReplayEvent<TPayload>> = [];
  private readonly listeners = new Set<SseEventListener<TPayload>>();
  private readonly pendingWrites = new Set<Promise<void>>();

  constructor(options: SseReplayBroadcasterOptions = {}) {
    const ringMaxlen = options.ringMaxlen ?? DEFAULT_RING_MAXLEN;
    if (!Number.isInteger(ringMaxlen) || ringMaxlen <= 0) {
      throw new Error(`ringMaxlen must be a positive integer: ${ringMaxlen}`);
    }

    this.instanceId = options.instanceId ?? randomUUID().replaceAll("-", "");
    this.ringMaxlen = ringMaxlen;
  }

  get latestEventId(): number {
    return this.latestId;
  }

  get oldestBufferedEventId(): number | null {
    return this.ring[this.head]?.id ?? null;
  }

  get streamMeta(): SseStreamMeta {
    return {
      type: "stream_meta",
      instance_id: this.instanceId,
      latest_id: this.latestId,
    };
  }

  get bufferedEvents(): Array<SseReplayEvent<TPayload>> {
    return this.eventsFrom(0);
  }

  getStats(): { bufferedEvents: number; listeners: number } {
    return {
      bufferedEvents: this.ring.length,
      listeners: this.listeners.size,
    };
  }

  getTypeCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const event of this.ring) {
      const type = typeof (event.payload as { type?: unknown }).type === "string"
        ? String((event.payload as { type: string }).type)
        : "unknown";
      counts[type] = (counts[type] ?? 0) + 1;
    }
    return counts;
  }

  approxBytes(): number {
    return 2 + this.bytes + Math.max(0, this.ring.length - 1);
  }

  subscribe(listener: SseEventListener<TPayload>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  append(payload: TPayload): SseReplayEvent<TPayload> {
    const event: SseReplayEvent<TPayload> = {
      id: this.latestId + 1,
      payload,
    };

    const size = Buffer.byteLength(JSON.stringify(event));
    this.latestId = event.id;
    const full = this.ring.length === this.ringMaxlen;
    const slot = full ? this.head : this.ring.length;
    this.bytes += size - (this.sizes[slot] ?? 0);
    this.sizes[slot] = size;
    this.ring[slot] = event;
    if (full) this.head = (this.head + 1) % this.ringMaxlen;

    for (const listener of this.listeners) {
      const result = listener(event);
      if (result) {
        this.pendingWrites.add(result);
        void result.finally(() => this.pendingWrites.delete(result)).catch(() => undefined);
      }
    }

    return event;
  }

  async flush(): Promise<void> {
    await Promise.all([...this.pendingWrites]);
  }

  replaySince(
    lastEventId: number | null,
    clientInstanceId: string | null,
  ): SseReplayResult<TPayload> {
    if (clientInstanceId !== null && clientInstanceId !== this.instanceId) {
      return this.gapResult("instance_mismatch");
    }

    if (lastEventId === null) {
      return this.replayResult([], null);
    }

    if (this.ring.length === 0) {
      if (lastEventId <= this.latestId) {
        return this.replayResult([], null);
      }
      return this.gapResult("ring_gap");
    }

    const oldestId = this.ring[this.head]?.id;
    if (oldestId === undefined) {
      return this.replayResult([], null);
    }

    if (lastEventId < oldestId - 1) {
      return this.gapResult("ring_gap");
    }

    return this.replayResult(
      this.eventsFrom(lastEventId + 1 - oldestId),
      null,
    );
  }

  replayFromCursor(cursor: SseResumeCursor): SseReplayResult<TPayload> {
    return this.replaySince(cursor.lastEventId, cursor.instanceId);
  }

  private replayResult(
    events: Array<SseReplayEvent<TPayload>>,
    gapReason: SnapshotRefetchReason | null,
  ): SseReplayResult<TPayload> {
    return {
      events,
      gap: gapReason !== null,
      gapReason,
      snapshotRefetch: gapReason !== null,
      latestId: this.latestId,
      instanceId: this.instanceId,
      streamMeta: this.streamMeta,
    };
  }

  private gapResult(gapReason: SnapshotRefetchReason): SseReplayResult<TPayload> {
    return this.replayResult([], gapReason);
  }

  private eventsFrom(offset: number): Array<SseReplayEvent<TPayload>> {
    const events: Array<SseReplayEvent<TPayload>> = [];
    for (let i = offset; i < this.ring.length; i++) {
      events.push(this.ring[(this.head + i) % this.ringMaxlen]!);
    }
    return events;
  }
}
