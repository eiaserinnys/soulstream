export const TRANSIENT_RETRY_WARN_INTERVAL_MS = 30_000;

export type EventIngressTransientRetryInput = {
  readonly nodeId: string;
  readonly streamId: string;
  readonly sessionId: string;
  readonly sourceSeq: number;
  readonly attempts: number;
  readonly error: unknown;
};

export type EventIngressTransientRetryWarn = (
  fields: Record<string, unknown>,
  message: string,
) => void;

export class EventIngressTransientRetryTrace {
  private readonly startedAt = new Map<number, number>();
  private readonly lastWarnAt = new Map<number, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  start(index: number): void {
    this.startedAt.set(index, this.now());
  }

  record(index: number, input: EventIngressTransientRetryInput, warn: EventIngressTransientRetryWarn): void {
    const now = this.now();
    const started = this.startedAt.get(index);
    if (started === undefined) this.startedAt.set(index, now);
    if (input.attempts <= 1) this.lastWarnAt.delete(index);
    const lastWarn = this.lastWarnAt.get(index);
    if (lastWarn !== undefined && now - lastWarn < TRANSIENT_RETRY_WARN_INTERVAL_MS) return;
    this.lastWarnAt.set(index, now);
    warn({
      cause_code: "EVENT_INGRESS_TRANSIENT_RETRY",
      node_id: input.nodeId,
      stream_id: input.streamId,
      session_id: input.sessionId,
      source_seq: input.sourceSeq,
      attempts: input.attempts,
      elapsed_ms: now - (started ?? now),
      error_code: errorCodeOf(input.error),
    }, "event ingress retrying after transient failure");
  }
}

function errorCodeOf(error: unknown): string | null {
  const code = error && typeof error === "object"
    ? (error as { code?: unknown }).code
    : undefined;
  return typeof code === "string" || typeof code === "number" ? String(code) : null;
}
