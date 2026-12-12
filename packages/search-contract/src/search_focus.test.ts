import { describe, expect, it } from "vitest";

import { resolveSearchChatFocus } from "./search_focus.js";

describe("resolveSearchChatFocus", () => {
  it("maps result and complete events to their visible assistant turn", () => {
    expect(resolveSearchChatFocus(42, "result")).toEqual({
      eventId: 42,
      target: "assistant_turn",
    });
    expect(resolveSearchChatFocus(43, "complete")).toEqual({
      eventId: 43,
      target: "assistant_turn",
    });
  });

  it("opens a thinking hit at the session and keeps other event IDs exact", () => {
    expect(resolveSearchChatFocus(44, "thinking")).toEqual({
      eventId: null,
      target: "session",
    });
    expect(resolveSearchChatFocus(45, "tool_use")).toEqual({
      eventId: 45,
      target: "event",
    });
  });

  it("opens the session when the hit has no event id", () => {
    expect(resolveSearchChatFocus(null, "assistant_message")).toEqual({
      eventId: null,
      target: "session",
    });
    expect(resolveSearchChatFocus(null, "result")).toEqual({
      eventId: null,
      target: "session",
    });
  });
});
