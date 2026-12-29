import { once } from "node:events";
import Fastify, { type FastifyInstance } from "fastify";
import { expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { registerSessionHistoryRoutes } from "../src/session/session_history_routes.js";
import { registerSseReplayRoutes } from "../src/sse/sse_replay_routes.js";
import { InMemorySseReplayBroadcaster, type SessionStreamEvent } from "../src/sse/replay_broadcaster.js";
import { NodeEventIngressController } from "../src/node/event_ingress_controller.js";
import { EventOutboxPump, type EventOutboxPumpStore } from "../../soul-server-ts/src/upstream/event_outbox_pump.js";
import { EventOutboxPumpMux } from "../../soul-server-ts/src/upstream/event_outbox_pump_mux.js";
import { buildBatch, type EventOutboxRecord } from "../../soul-server-ts/src/upstream/event_outbox.js";

async function readThrough(app: FastifyInstance, path: string, marker: string) {
  const base = await app.listen({ port: 0, host: "127.0.0.1" });
  try {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(3000) });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let body = "";
    while (!body.includes(marker)) {
      const part = await reader.read();
      if (part.done) break;
      body += decoder.decode(part.value, { stream: true });
    }
    await reader.cancel();
    expect(body.length).toBeGreaterThan(1024 * 1024);
    expect(body).toContain(marker);
    return body;
  } finally {
    app.server.closeAllConnections();
    await app.close();
  }
}

it.each([[150, 10], [600, 3]])("delivers %i history rows of %i KiB before history sync", async (count, kb) => {
  const app = Fastify();
  registerSessionHistoryRoutes(app, {
    closeAfterHistorySync: false,
    liveEvents: { subscribe: () => () => {} },
    provider: {
      readViewport: vi.fn(), readMessages: vi.fn(), readConversationContext: vi.fn(),
      readTimeline: vi.fn(), readTimelineTrace: vi.fn(), readStory: vi.fn(),
      readTurnSummaries: vi.fn(), readEvent: vi.fn(),
      readLastEventId: async () => count + 5,
      async *streamEventsRaw() {
        const payloadText = JSON.stringify({ type: "tool_result", content: "x".repeat(kb * 1024) });
        for (let i = 0; i < count; i++) yield { eventId: i + 6, eventType: "tool_result", payloadText };
      },
    },
  });
  const body = await readThrough(app, "/api/sessions/s/events?lastEventId=5", "event: history_sync");
  expect(body.match(/event: tool_result/g)).toHaveLength(count);
});

it("delivers a large feed snapshot before the event published during loading", async () => {
  const app = Fastify();
  const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>();
  registerSseReplayRoutes(app, { session: {
    broadcaster,
    filterEvent: async (_, event) => event,
    loadSnapshot: async () => {
      broadcaster.append({ type: "session_updated", n: 1 });
      return { sessions: ["x".repeat(1_200_000)] };
    },
  } });
  const body = await readThrough(app, "/api/sessions/stream", "event: session_updated");
  expect(body.match(/^event: .+$/gm)).toEqual(["event: stream_meta", "event: session_list", "event: session_updated"]);
});

function makeStore(streamId: string) {
  const events: EventOutboxRecord[] = [];
  let notify = () => {};
  return {
    streamId, ackedSeq: 0,
    onAppend(listener: () => void) { notify = listener; return () => {}; },
    append() {
      events.push({
        stream_id: streamId, source_seq: events.length + 1, session_id: streamId,
        event_type: "assistant_message", payload: { type: "assistant_message", content: "x" },
        searchable_text: "x", created_at: "2026-08-06T00:00:00.000Z",
        semantic_dedupe_key: null, session_effect: null, payload_hash: "a".repeat(64),
      });
      notify();
    },
    async readBatch() {
      const [head, ...tail] = events.slice(this.ackedSeq);
      return head ? buildBatch(streamId, [head, ...tail]) : null;
    },
    async acknowledge(_: string, through: number) { this.ackedSeq = through; },
  } satisfies EventOutboxPumpStore & { append(): void; ackedSeq: number };
}

it.each([[10, 5], [40, 1]])("drains %i multiplexed streams of %i events after reconnect", async (count, depth) => {
  const stores = Array.from({ length: count }, () => makeStore(crypto.randomUUID()));
  const errors = vi.fn();
  const pumps = stores.map(store => new EventOutboxPump(store, errors));
  const mux = new EventOutboxPumpMux(pumps[0]!);
  for (const pump of pumps.slice(1)) mux.register(pump);
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(server, "listening");
  const address = server.address();
  if (typeof address === "string" || !address) throw new Error("Missing port");
  const url = "ws://127.0.0.1:" + address.port;
  const closes = vi.fn();
  let sent = 0;
  const paused = vi.fn();
  let release!: () => void;
  const slowCommit = new Promise<void>(resolve => { release = resolve; });
  let id = 0;
  server.on("connection", socket => {
    const controller = new NodeEventIngressController({
      transport: { pause() { paused(); socket.pause(); }, resume() { socket.resume(); } },
      nodeId: "node", connectionId: crypto.randomUUID(),
      isCurrentConnection: () => socket.readyState === WebSocket.OPEN,
      committer: { commitBatch: async (_, batch) => {
        await slowCommit;
        return batch.events.map(envelope => ({
          outcome: "committed" as const, envelope, eventId: ++id, duplicateReceipt: false,
        }));
      } },
      receiveCommittedEvent: () => [], publish() {},
      send: frame => socket.send(JSON.stringify(frame)),
      close: code => { closes(code); socket.close(code); },
      logError: errors, logWarn: errors,
    });
    socket.on("message", data => { controller.enqueue(JSON.parse(String(data))); });
    socket.on("close", () => controller.stop());
  });
  const connect = async () => {
    const socket = new WebSocket(url);
    await once(socket, "open");
    socket.on("message", data => void mux.handleAck(JSON.parse(String(data))).catch(errors));
    void mux.connect(async batch => { sent++; socket.send(JSON.stringify(batch)); });
    return socket;
  };
  let client = await connect();
  try {
    for (let n = 1; n <= depth; n++) {
      for (const store of stores) store.append();
      if (n <= 4) await vi.waitFor(() => expect(sent).toBe(n * count), { interval: 2 });
    }
    await vi.waitFor(() => expect(paused).toHaveBeenCalledTimes(1));
    mux.disconnect();
    client.terminate();
    client = await connect();
    await vi.waitFor(() => expect(paused).toHaveBeenCalledTimes(2));
    release();
    await vi.waitFor(() => expect(stores.every(store => store.ackedSeq === depth)).toBe(true));
    expect(closes).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  } finally {
    release();
    mux.disconnect();
    client.terminate();
    server.close();
  }
});
