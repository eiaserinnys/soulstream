import { describe, expect, it } from "vitest";
import {
  RuntimeSessionEventHub,
  type RuntimeSessionEvent,
} from "../src/index.js";

describe("RuntimeSessionEventHub Claude live text", () => {
  it("appends Claude live text fragments and retires them with the paired final", () => {
    const hub = new RuntimeSessionEventHub();
    const seen: RuntimeSessionEvent[] = [];
    hub.subscribe("sess-1", (event) => seen.push(event));
    const identity = { item_id: "claude-item-1", raw_event_type: "claude/stream_event" };

    publish(hub, { type: "text_start", _live_only: true, ...identity });
    publish(hub, { type: "text_delta", _live_only: true, text: "첫 ", ...identity });
    publish(hub, { type: "text_delta", _live_only: true, text: "둘", ...identity });

    const payloads = seen.map((event) => event.data.event as Record<string, unknown>);
    expect(new Set(payloads.map(({ streamIdentity }) => streamIdentity)).size).toBe(1);
    expect(String(payloads[0]?.streamIdentity)).toMatch(/^claude:/);
    expect(payloads.every(({ liveTextMode }) => liveTextMode === "append")).toBe(true);
    expect(hub.snapshotLiveText("sess-1").streams).toMatchObject([{
      streamIdentity: payloads[0]?.streamIdentity,
      text: "첫 둘",
      recovery: "none",
    }]);

    publish(hub, {
      type: "assistant_message",
      content: "첫 둘",
      _final_for_live_stream: true,
      item_id: "claude-item-1",
      raw_event_type: "claude/assistant_message",
    });

    expect(seen[3]?.data.event).toMatchObject({
      streamIdentity: payloads[0]?.streamIdentity,
      liveTextMode: "append",
    });
    expect(hub.snapshotLiveText("sess-1").streams).toEqual([]);
  });
});

function publish(
  hub: RuntimeSessionEventHub,
  payload: Record<string, unknown>,
  sessionId = "sess-1",
  nodeId = "node-1",
): void {
  hub.publish({
    nodeId,
    data: {
      agent_session_id: sessionId,
      event: payload,
    },
  });
}
