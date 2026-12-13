import { describe, expect, it } from "vitest";

import {
  mapItemCompleted,
  mapItemStarted,
} from "../../../src/engine/codex_app_server/item_mapper.js";

const context = {
  method: "item/completed",
  threadId: "thread-1",
  turnId: "turn-1",
  timestamp: 123.5,
};

describe("mapItemCompleted contextCompaction", () => {
  it("maps an auto compaction item to one compact event", () => {
    expect(mapItemCompleted({ type: "contextCompaction", id: "item-1" }, context)).toEqual([
      {
        type: "compact",
        trigger: "auto",
        message: "Codex context compacted (auto)",
        timestamp: 123.5,
        raw_event_type: "item/completed",
        thread_id: "thread-1",
        turn_id: "turn-1",
      },
    ]);
  });

  it("keeps an unknown item type silent and a compaction start silent", () => {
    expect(mapItemCompleted({ type: "unknownItem", id: "item-2" }, context)).toEqual([]);
    expect(mapItemStarted({ type: "contextCompaction", id: "item-1" }, context)).toEqual([]);
  });
});

describe("sleep item mapping", () => {
  const sleep = { type: "sleep" as const, id: "sleep-1", durationMs: 3_600_000 };

  it("maps start and completion to one tool call with the same tool_use_id", () => {
    expect(
      mapItemStarted(sleep, { ...context, method: "item/started" }),
    ).toEqual([
      {
        type: "tool_start",
        tool_use_id: "sleep-1",
        tool_name: "sleep",
        tool_input: { duration_ms: 3_600_000 },
        timestamp: 123.5,
        raw_event_type: "item/started",
        thread_id: "thread-1",
        turn_id: "turn-1",
      },
    ]);

    expect(
      mapItemCompleted({ ...sleep, status: "completed" }, context),
    ).toEqual([
      {
        type: "tool_result",
        tool_use_id: "sleep-1",
        tool_name: "sleep",
        result: "slept",
        is_error: false,
        timestamp: 123.5,
        raw_event_type: "item/completed",
        thread_id: "thread-1",
        turn_id: "turn-1",
      },
    ]);
  });
});
