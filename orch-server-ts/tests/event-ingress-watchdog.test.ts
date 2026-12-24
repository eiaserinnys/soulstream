import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeEventIngressController } from "../src/node/event_ingress_controller.js";
import type { EventAppendBatch } from "../src/node/event_ingress_types.js";

const STREAM_ID = "018f47b7-c6de-7d64-9c8d-0b62cbbb2e10";
const FRAME_TIMEOUT_MS = 180_000;

afterEach(() => {
  vi.useRealTimers();
});

describe("NodeEventIngressController frame watchdog", () => {
  it("logs and closes the connection when a frame does not finish within the timeout", async () => {
    vi.useFakeTimers();
    const logFrameTimeout = vi.fn();
    const close = vi.fn();
    const controller = createController({
      committer: { commitBatch: vi.fn(() => new Promise(() => {})) },
      logFrameTimeout,
      close,
    });

    controller.enqueue(batch(1, 2) as unknown as Record<string, unknown>);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(FRAME_TIMEOUT_MS - 1);
    expect(logFrameTimeout).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(logFrameTimeout).toHaveBeenCalledWith({
      nodeId: "node-a",
      connectionId: "connection-a",
      streamId: STREAM_ID,
      firstSeq: 1,
      lastSeq: 2,
      elapsedMs: FRAME_TIMEOUT_MS,
    }, expect.any(String));
    expect(close).toHaveBeenCalledWith(1011, "event_ingress:FRAME_TIMEOUT");
  });

  it("does not close when the frame finishes within the timeout", async () => {
    vi.useFakeTimers();
    const logFrameTimeout = vi.fn();
    const close = vi.fn();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const value = batch(1);
    const commitBatch = vi.fn(async () => {
      await gate;
      return value.events.map((envelope) => ({
        envelope,
        eventId: 101,
        duplicateReceipt: false,
      }));
    });
    const controller = createController({ committer: { commitBatch }, logFrameTimeout, close });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(FRAME_TIMEOUT_MS - 1);
    release();
    await controller.drain();
    await vi.advanceTimersByTimeAsync(FRAME_TIMEOUT_MS * 2);
    expect(logFrameTimeout).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});

function createController(overrides: Record<string, unknown>) {
  return new NodeEventIngressController({
    nodeId: "node-a",
    connectionId: "connection-a",
    isCurrentConnection: () => true,
    committer: { commitBatch: vi.fn(async () => []) },
    receiveCommittedEvent: () => [],
    publish: () => undefined,
    send: () => undefined,
    close: () => undefined,
    logError: () => undefined,
    logWarn: () => undefined,
    ...overrides,
  } as ConstructorParameters<typeof NodeEventIngressController>[0]);
}

function batch(firstSeq: number, count = 1): EventAppendBatch {
  return {
    type: "event_append_batch",
    protocol_version: 1,
    stream_id: STREAM_ID,
    first_seq: firstSeq,
    events: Array.from({ length: count }, (_, index) => ({
      stream_id: STREAM_ID,
      source_seq: firstSeq + index,
      session_id: "session-a",
      event_type: "assistant_message",
      payload: { type: "assistant_message", content: "done" },
      searchable_text: "done",
      created_at: "2026-08-06T00:00:00.000Z",
      semantic_dedupe_key: null,
      session_effect: null,
      payload_hash: "a".repeat(64),
    })),
  };
}
