import { describe, expect, it, vi } from "vitest";

import { buildInterventionSentEvent } from "../../src/task/task_intervention_events.js";
import { buildUserMessageEvent } from "../../src/task/task_user_message_events.js";
import { AutoResumeTransition } from "../../src/task/task_auto_resume_transition.js";

describe("delivery_id on input events", () => {
  it("puts the delivery id on intervention_sent and keeps the existing identity keys", () => {
    const event = buildInterventionSentEvent({ text: "hi", user: "user-a", deliveryId: "delivery-1" });

    expect(event).toMatchObject({ type: "intervention_sent", delivery_id: "delivery-1" });
    expect(event.input_id).toEqual(expect.any(String));
    expect(event._dedupe_key).toEqual(expect.any(String));
    expect(buildInterventionSentEvent({ text: "hi", user: "user-a" })).not.toHaveProperty("delivery_id");
  });

  it("puts the delivery id on user_message", () => {
    expect(buildUserMessageEvent({ text: "hi", deliveryId: "delivery-2" }))
      .toMatchObject({ type: "user_message", delivery_id: "delivery-2" });
    expect(buildUserMessageEvent({ text: "hi" })).not.toHaveProperty("delivery_id");
  });

  it("carries the delivery id into the user_message persisted by auto-resume", async () => {
    const enqueueEvent = vi.fn(async () => { throw new Error("stop after the user_message"); });
    const transition = new AutoResumeTransition({
      logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      persistence: { enqueueEvent },
      agentRegistry: { get: () => ({ id: "agent-a" }) },
    } as never);
    const task = { agentSessionId: "session-a", status: "completed", profileId: "agent-a", lastEventId: 0 };

    await transition.resume(
      task as never,
      { text: "hi", user: "user-a", deliveryId: "delivery-3" },
      vi.fn() as never,
    ).catch(() => undefined);

    expect(enqueueEvent).toHaveBeenCalledWith(
      "session-a",
      expect.objectContaining({ type: "user_message", delivery_id: "delivery-3" }),
    );
  });
});
