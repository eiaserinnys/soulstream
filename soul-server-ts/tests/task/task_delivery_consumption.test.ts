import type { Logger } from "pino";
import { describe, expect, it, vi } from "vitest";

import { TaskDeliveryConsumption } from "../../src/task/task_delivery_consumption.js";
import type { InterventionMessage, Task } from "../../src/task/task_models.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

function makeTask(): Task {
  return makeTaskFixture({
    agentSessionId: "caller-1",
    prompt: "delivery turn",
    createdAt: new Date("2026-07-26T00:00:00Z"),
    lastEventId: 91,
  });
}

function makeMessage(): InterventionMessage {
  return {
    text: "child result",
    user: "agent",
    deliveryId: "88888888-8888-4888-8888-888888888888",
    deliveryIntent: "completion_notification",
  };
}

describe("TaskDeliveryConsumption", () => {
  it("records a delivery as consumed only after its foreground turn succeeds", async () => {
    const recorder = {
      recordConsumed: vi.fn().mockResolvedValue(undefined),
      recordRunnerHandoff: vi.fn(async () => undefined),
      recordTurnStarted: vi.fn().mockResolvedValue(undefined),
      discardIfConsumed: vi.fn().mockResolvedValue(false),
      recordConsumptionFailure: vi.fn().mockResolvedValue(undefined),
      recordAdmissionFailure: vi.fn().mockResolvedValue(undefined),
      recordRuntimeFollowupRelationConsumed: vi.fn().mockResolvedValue(false),
    };
    const subject = new TaskDeliveryConsumption(
      recorder,
      { warn: vi.fn() } as unknown as Logger,
    );
    const task = makeTask();
    const message = makeMessage();

    await subject.recordConsumed(task, message);

    expect(recorder.recordConsumed).toHaveBeenCalledWith(message, task);
    expect(recorder.recordTurnStarted).not.toHaveBeenCalled();
  });

  it("records delivered when the queued message becomes foreground input", async () => {
    const recorder = {
      recordConsumed: vi.fn().mockResolvedValue(undefined),
      recordRunnerHandoff: vi.fn(async () => undefined),
      recordTurnStarted: vi.fn().mockResolvedValue(undefined),
      discardIfConsumed: vi.fn().mockResolvedValue(false),
      recordConsumptionFailure: vi.fn().mockResolvedValue(undefined),
      recordAdmissionFailure: vi.fn().mockResolvedValue(undefined),
      recordRuntimeFollowupRelationConsumed: vi.fn().mockResolvedValue(false),
    };
    const subject = new TaskDeliveryConsumption(
      recorder,
      { warn: vi.fn() } as unknown as Logger,
    );
    const task = makeTask();
    const message = makeMessage();

    await expect(subject.recordTurnStarted(task, message)).resolves.toBe(true);

    expect(recorder.recordTurnStarted).toHaveBeenCalledWith(message, task);
    expect(recorder.recordConsumed).not.toHaveBeenCalled();
  });

  it("marks failed consumption bookkeeping uncertain without changing turn outcome", async () => {
    const warn = vi.fn();
    const recordConsumptionFailure = vi.fn().mockResolvedValue(undefined);
    const subject = new TaskDeliveryConsumption(
      {
        recordConsumed: vi.fn().mockRejectedValue(new Error("db unavailable")),
        recordRunnerHandoff: vi.fn(async () => undefined),
        recordTurnStarted: vi.fn().mockRejectedValue(new Error("db unavailable")),
        discardIfConsumed: vi.fn().mockRejectedValue(new Error("db unavailable")),
        recordConsumptionFailure,
        recordAdmissionFailure: vi.fn().mockResolvedValue(undefined),
        recordRuntimeFollowupRelationConsumed: vi.fn().mockRejectedValue(new Error("db unavailable")),
      },
      { warn } as unknown as Logger,
    );

    await expect(subject.recordTurnStarted(makeTask(), makeMessage())).resolves.toBe(false);
    await expect(subject.recordConsumed(makeTask(), makeMessage()))
      .resolves.toBeUndefined();
    await expect(subject.recordConsumed(makeTask(), {
      ...makeMessage(),
      completionId: "completion-child",
      relationKey: "child_session:child-1:42",
    })).resolves.toBeUndefined();
    const runtimeFollowup = {
      ...makeMessage(),
      deliveryIntent: "runtime_followup" as const,
      source: "claude_runtime_task_followup",
    };
    await expect(subject.recordTurnStarted(
      makeTask(),
      runtimeFollowup,
    )).resolves.toBe(false);
    await expect(subject.recordConsumed(
      makeTask(),
      runtimeFollowup,
    )).resolves.toBeUndefined();
    await expect(subject.discardIfConsumed(makeTask(), makeMessage()))
      .resolves.toBe(false);
    expect(recordConsumptionFailure).toHaveBeenCalledTimes(6);
    expect(recordConsumptionFailure).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryId: makeMessage().deliveryId }),
      expect.any(Error),
    );
    expect(warn).toHaveBeenCalledTimes(6);
  });
});
