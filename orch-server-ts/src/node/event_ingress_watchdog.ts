import { isRecord } from "@soulstream/wire-schema/json-record";

export const EVENT_INGRESS_FRAME_TIMEOUT_MS = 180_000;

export type EventIngressFrameTimeout = {
  readonly nodeId: string;
  readonly connectionId: string;
  readonly streamId: string | null;
  readonly firstSeq: number | null;
  readonly lastSeq: number | null;
  readonly elapsedMs: number;
};

type EventIngressFrameTarget = Omit<EventIngressFrameTimeout, "elapsedMs">;

export type EventIngressFrameWatchdogOptions = {
  onTimeout(timeout: EventIngressFrameTimeout): void;
  now?: () => number;
};

export class EventIngressFrameWatchdog {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private target: EventIngressFrameTarget | undefined;
  private startedAt = 0;
  private readonly now: () => number;

  constructor(private readonly options: EventIngressFrameWatchdogOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  begin(nodeId: string, connectionId: string, frame: Record<string, unknown>): void {
    this.end();
    this.target = { nodeId, connectionId, ...frameCoordinates(frame) };
    this.startedAt = this.now();
    const timer = setTimeout(() => this.timeout(), EVENT_INGRESS_FRAME_TIMEOUT_MS);
    timer.unref?.();
    this.timer = timer;
  }

  end(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.target = undefined;
  }

  private timeout(): void {
    this.timer = undefined;
    const target = this.target;
    if (target === undefined) return;
    this.target = undefined;
    this.options.onTimeout({ ...target, elapsedMs: this.now() - this.startedAt });
  }
}

function frameCoordinates(frame: Record<string, unknown>): {
  streamId: string | null;
  firstSeq: number | null;
  lastSeq: number | null;
} {
  const streamId = typeof frame.stream_id === "string" ? frame.stream_id : null;
  const firstSeq = Number.isSafeInteger(frame.first_seq) ? frame.first_seq as number : null;
  const events = Array.isArray(frame.events) ? frame.events : [];
  const last = events.at(-1);
  const lastSeq = isRecord(last) && Number.isSafeInteger(last.source_seq)
    ? last.source_seq as number
    : null;
  return { streamId, firstSeq, lastSeq };
}
