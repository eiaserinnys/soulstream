import { Readable } from "node:stream";

import type { FastifyReply } from "fastify";

export const SSE_STREAM_HIGH_WATER_MARK = 1024 * 1024;
export const SSE_STREAM_STALL_TIMEOUT_MS = 60_000;

export type SseStreamOptions = {
  readonly initialFrames?: readonly string[];
  readonly highWaterMark?: number;
  readonly stallTimeoutMs?: number;
};

export type SseStreamPush = (chunk: string | Uint8Array) => void;

export function createSseStream(
  options: SseStreamOptions = {},
): { stream: Readable; push: SseStreamPush } {
  const highWaterMark = options.highWaterMark ?? SSE_STREAM_HIGH_WATER_MARK;
  const stallTimeoutMs =
    options.stallTimeoutMs ?? SSE_STREAM_STALL_TIMEOUT_MS;
  assertPositiveInteger(highWaterMark, "highWaterMark");
  assertPositiveInteger(stallTimeoutMs, "stallTimeoutMs");

  let initialBytes = 0;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const clearStallTimer = () => {
    if (stallTimer === undefined) return;
    clearTimeout(stallTimer);
    stallTimer = undefined;
  };
  const stream = new Readable({
    highWaterMark,
    read() {
      initialBytes = 0;
      clearStallTimer();
    },
  });
  stream.on("close", clearStallTimer);

  const push: SseStreamPush = (chunk) => {
    if (stream.destroyed) return;
    // A false push result still accepts the chunk. Stop before queuing more.
    if (stream.readableLength >= initialBytes + highWaterMark) {
      stream.destroy();
      return;
    }
    const accepted = stream.push(chunk);
    if (!accepted && stallTimer === undefined) {
      stallTimer = setTimeout(() => {
        stallTimer = undefined;
        stream.destroy(new Error("sse consumer stalled"));
      }, stallTimeoutMs);
      stallTimer.unref();
    }
  };

  // Fastify starts reading only after reply.send(). Keep the finite replay
  // separate from the live budget until the reader asks for more data.
  for (const frame of options.initialFrames ?? []) {
    push(frame);
    initialBytes = stream.readableLength;
  }
  return { stream, push };
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`SSE stream ${name} must be a positive integer`);
  }
}

export function setSseHeaders(reply: FastifyReply): void {
  reply
    .header("content-type", "text/event-stream; charset=utf-8")
    .header("cache-control", "no-cache")
    .header("connection", "keep-alive");
}
