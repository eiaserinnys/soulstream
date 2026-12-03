import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { createNodeSessionEventBroadcasterSink } from "../src/runtime/node_session_event_dispatcher.js";
import { SessionSnapshotService } from "../src/session/session_snapshot_service.js";
import { InMemorySseReplayBroadcaster, type SessionStreamEvent } from "../src/sse/replay_broadcaster.js";
import { registerSseReplayRoutes } from "../src/sse/sse_replay_routes.js";

afterEach(() => vi.useRealTimers());

describe("last activity feed", () => {
  it("projects raw activity, throttles per session and retains the latest snapshot", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-06T12:00:00Z"));
    const registry = new InMemoryNodeRegistry();
    registry.sessionCache.upsertFromSessionCreated({ nodeId: "node", connectionId: "conn", nowMs: Date.now(), message: { agentSessionId: "s", status: "running" } });
    const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>({ instanceId: "activity" });
    const sink = createNodeSessionEventBroadcasterSink(broadcaster, registry);
    const send = (event: Record<string, unknown>) => sink([{ type: "node_session_event", nodeId: "node", data: { agentSessionId: "s", event } }]);
    const frames = () => broadcaster.bufferedEvents.map(({ payload }) => payload);
    send({ type: "thinking", thinking: "첫 줄\n  다음 줄", timestamp: 1788696000 });
    expect(frames()[0]).toMatchObject({ type: "session_updated", agent_session_id: "s", last_activity: { kind: "thinking", text: "첫 줄 다음 줄", at: "2026-09-06T12:00:00.000Z" } });
    send({ type: "tool_start", tool_name: "Bash", tool_input: { command: "git status" } });
    send({ type: "user_message", text: "ignore" });
    send({ type: "system_message", text: "ignore" });
    expect(frames()).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    expect(frames()[1]).toMatchObject({ last_activity: { kind: "tool", text: "Bash git status" } });
    send({ type: "assistant_message", content: `답변\n${"가".repeat(170)}` });
    vi.advanceTimersByTime(2000);
    expect(frames().at(-1)).toMatchObject({ last_activity: { kind: "text", text: `답변 ${"가".repeat(157)}` } });
    const snapshot = new SessionSnapshotService({ registry }).listSessions({ feed_only: true });
    expect(snapshot.sessions[0]).toMatchObject({ lastActivity: { kind: "text", text: `답변 ${"가".repeat(157)}` } });
    registry.sessionCache.replaceNodeSessions({ nodeId: "node", connectionId: "conn", sessions: [{ agentSessionId: "s", status: "running" }], nowMs: Date.now() });
    expect(new SessionSnapshotService({ registry }).listSessions({ feed_only: true }).sessions[0]).toMatchObject({ lastActivity: { kind: "text" } });
    vi.useRealTimers();
    const app = Fastify();
    registerSseReplayRoutes(app, { session: { broadcaster, loadSnapshot: async () => snapshot }, replayOnlyForTests: true });
    try {
      const response = await app.inject("/api/sessions/stream?lastEventId=0&instanceId=activity");
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('"last_activity":{"kind":"thinking","text":"첫 줄 다음 줄"');
    } finally { await app.close(); }
  });

  it("accumulates live reasoning and text fragments by item", () => {
    vi.useFakeTimers();
    const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>({ instanceId: "fragments" });
    const sink = createNodeSessionEventBroadcasterSink(broadcaster);
    const send = (event: Record<string, unknown>) => sink([{ type: "node_session_event", nodeId: "node", data: { agentSessionId: "s", event } }]);
    send({ type: "thinking", text: "생각", _live_only: true, item_id: "one" });
    send({ type: "thinking", text: " 중", _live_only: true, item_id: "one" });
    vi.advanceTimersByTime(2000);
    expect(broadcaster.bufferedEvents.at(-1)?.payload).toMatchObject({ last_activity: { kind: "thinking", text: "생각 중" } });
    send({ type: "text_delta", text: "안녕", _live_only: true, item_id: "two" });
    send({ type: "text_delta", text: "하세요", _live_only: true, item_id: "two" });
    vi.advanceTimersByTime(2000);
    expect(broadcaster.bufferedEvents.at(-1)?.payload).toMatchObject({ last_activity: { kind: "text", text: "안녕하세요" } });
  });
});
