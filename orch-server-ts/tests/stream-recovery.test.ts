import Fastify, { type FastifyInstance } from "fastify";
import { expect, it, vi } from "vitest";

import { registerSessionHistoryRoutes } from "../src/session/session_history_routes.js";
import { registerSseReplayRoutes } from "../src/sse/sse_replay_routes.js";
import { InMemorySseReplayBroadcaster, type SessionStreamEvent } from "../src/sse/replay_broadcaster.js";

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
