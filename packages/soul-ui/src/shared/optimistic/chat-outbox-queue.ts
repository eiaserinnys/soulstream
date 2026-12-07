import { DEFAULT_BACKOFF_MS, defaultTimerScheduler, type TimerScheduler } from "./timer-scheduler";
import type {
  ChatIncomingEvent,
  ChatOutboxInput,
  ChatOutboxItem,
  ChatTransportResult,
} from "./types";

const AUTO_RESUME_WINDOW_MS = 10 * 60_000;
const TEXT_MATCH_WINDOW_MS = 30_000;
const SERIALIZED_VERSION = 1;
const NO_ITEMS: readonly ChatOutboxItem[] = [];

export interface ChatOutboxQueueOptions {
  transport: (item: ChatOutboxItem) => Promise<ChatTransportResult>;
  backoffMs?: readonly number[];
  timer?: TimerScheduler;
  now?: () => number;
}

interface Lane {
  deliveryId: string;
  cancelRetry?: () => void;
}

export class ChatOutboxQueue {
  private readonly itemsBySession = new Map<string, readonly ChatOutboxItem[]>();
  private readonly lanes = new Map<string, Lane>();
  private readonly listeners = new Set<(sessionId: string) => void>();
  private disposed = false;

  constructor(private readonly options: ChatOutboxQueueOptions) {}

  getItems(sessionId: string): readonly ChatOutboxItem[] {
    return this.itemsBySession.get(sessionId) ?? NO_ITEMS;
  }

  subscribe(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  enqueue(sessionId: string, input: ChatOutboxInput): void {
    this.setItems(sessionId, [
      ...this.getItems(sessionId),
      {
        sessionId,
        deliveryId: input.deliveryId,
        text: input.text,
        attachments: input.attachments,
        createdAtMs: input.createdAtMs ?? this.now(),
        status: "queued",
        attemptCount: 0,
      },
    ]);
    this.pump(sessionId);
  }

  reconcileIncomingEvent(sessionId: string, event: ChatIncomingEvent): boolean {
    const items = this.getItems(sessionId);
    let match = items.find(
      (item) => item.deliveryId === event.deliveryId || item.deliveryId === event.dedupeKey,
    );
    if (!match && event.deliveryId === undefined) {
      const eventMs = event.timestampMs ?? this.now();
      match = items.find(
        (item) =>
          item.attemptCount > 0
          && item.text === event.text
          && Math.abs(eventMs - item.createdAtMs) <= TEXT_MATCH_WINDOW_MS,
      );
    }
    if (!match) return false;
    this.remove(sessionId, match.deliveryId);
    return true;
  }

  handleDeliveryFailed(sessionId: string, deliveryId: string, reason: string): void {
    this.patch(sessionId, deliveryId, { status: "failed", failureReason: reason });
    this.releaseCancelledRetry(sessionId);
  }

  retryFailed(sessionId: string, deliveryId: string): void {
    if (this.find(sessionId, deliveryId)?.status !== "failed") return;
    this.patch(sessionId, deliveryId, {
      status: "queued",
      attemptCount: 0,
      failureReason: undefined,
    });
    this.pump(sessionId);
  }

  remove(sessionId: string, deliveryId: string): void {
    this.setItems(
      sessionId,
      this.getItems(sessionId).filter((item) => item.deliveryId !== deliveryId),
    );
    this.releaseCancelledRetry(sessionId);
  }

  serialize(): string {
    const items = [...this.itemsBySession.values()].flat();
    return JSON.stringify({ version: SERIALIZED_VERSION, items });
  }

  hydrate(raw: string | null, nowMs: number): void {
    const restored = parseItems(raw).filter(
      (item) => !this.find(item.sessionId, item.deliveryId),
    );
    const sessionIds = [...new Set(restored.map((item) => item.sessionId))];
    for (const sessionId of sessionIds) {
      const older = restored
        .filter((item) => item.sessionId === sessionId)
        .map((item): ChatOutboxItem => {
          if (item.status === "failed") return item;
          return nowMs - item.createdAtMs <= AUTO_RESUME_WINDOW_MS
            ? { ...item, status: "queued", attemptCount: 0 }
            : { ...item, status: "failed", failureReason: "restore_expired" };
        });
      this.setItems(sessionId, [...older, ...this.getItems(sessionId)]);
      this.pump(sessionId);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const lane of this.lanes.values()) lane.cancelRetry?.();
    this.lanes.clear();
    this.listeners.clear();
  }

  private pump(sessionId: string): void {
    if (this.disposed || this.lanes.has(sessionId)) return;
    const next = this.getItems(sessionId).find((item) => item.status === "queued");
    if (next) void this.send(sessionId, next.deliveryId);
  }

  private async send(sessionId: string, deliveryId: string): Promise<void> {
    const queued = this.find(sessionId, deliveryId);
    if (!queued) return this.release(sessionId);
    this.lanes.set(sessionId, { deliveryId });
    const sent: ChatOutboxItem = {
      ...queued,
      status: "in_flight",
      attemptCount: queued.attemptCount + 1,
    };
    this.patch(sessionId, deliveryId, sent);
    let result: ChatTransportResult;
    try {
      result = await this.options.transport(sent);
    } catch (error) {
      result = { kind: "transient", message: String(error) };
    }
    if (!this.disposed) this.handle(sessionId, deliveryId, result);
  }

  private handle(sessionId: string, deliveryId: string, result: ChatTransportResult): void {
    const current = this.find(sessionId, deliveryId);
    if (!current || current.status === "failed") return this.release(sessionId);

    if (result.kind === "success") {
      const nextTurn = result.consumeWhen === "next_turn" || result.outcome === "queued";
      this.patch(sessionId, deliveryId, { status: nextTurn ? "queued_next_turn" : "sent" });
      return this.release(sessionId);
    }
    if (result.kind === "transient") {
      const delayMs = (this.options.backoffMs ?? DEFAULT_BACKOFF_MS)[current.attemptCount - 1];
      if (delayMs !== undefined) {
        this.patch(sessionId, deliveryId, { status: "retrying" });
        const timer = this.options.timer ?? defaultTimerScheduler;
        this.lanes.set(sessionId, {
          deliveryId,
          cancelRetry: timer.schedule(() => void this.send(sessionId, deliveryId), delayMs),
        });
        return;
      }
    }
    this.patch(sessionId, deliveryId, { status: "failed", failureReason: result.message });
    this.release(sessionId);
  }

  private releaseCancelledRetry(sessionId: string): void {
    const lane = this.lanes.get(sessionId);
    if (!lane?.cancelRetry) return;
    if (this.find(sessionId, lane.deliveryId)?.status === "retrying") return;
    lane.cancelRetry();
    this.release(sessionId);
  }

  private release(sessionId: string): void {
    this.lanes.delete(sessionId);
    this.pump(sessionId);
  }

  private find(sessionId: string, deliveryId: string): ChatOutboxItem | undefined {
    return this.getItems(sessionId).find((item) => item.deliveryId === deliveryId);
  }

  private patch(sessionId: string, deliveryId: string, patch: Partial<ChatOutboxItem>): void {
    if (!this.find(sessionId, deliveryId)) return;
    this.setItems(
      sessionId,
      this.getItems(sessionId).map((item) =>
        item.deliveryId === deliveryId ? { ...item, ...patch } : item,
      ),
    );
  }

  private setItems(sessionId: string, items: readonly ChatOutboxItem[]): void {
    if (items.length === 0) this.itemsBySession.delete(sessionId);
    else this.itemsBySession.set(sessionId, items);
    for (const listener of this.listeners) listener(sessionId);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

function parseItems(raw: string | null): ChatOutboxItem[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const stored = parsed as { version?: unknown; items?: unknown } | null;
  if (stored?.version !== SERIALIZED_VERSION || !Array.isArray(stored.items)) return [];
  return stored.items.filter(isStoredItem);
}

function isStoredItem(value: unknown): value is ChatOutboxItem {
  const item = value as Partial<ChatOutboxItem> | null;
  return typeof item?.sessionId === "string"
    && typeof item.deliveryId === "string"
    && typeof item.text === "string"
    && typeof item.createdAtMs === "number";
}
