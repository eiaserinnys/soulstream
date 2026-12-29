import { expect, it, vi } from "vitest";

import { waitForS8DurableSettle } from "./s4_new_session_full_slice_harness.js";

const incomplete = {
  status: "running",
  assistantContents: ["initial reply", "resumed reply"],
  userMessageTexts: [],
  interventionSentTexts: [],
  sessionEndedCount: 1,
  errorEventCount: 0,
  completionNotificationCount: 1,
  unfinishedDeliveryCount: 0,
  ghostRunningCount: 0,
};

it("waits past 250 ms and returns as soon as all terminal writes settle", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
  try {
    const ended = { ...incomplete, sessionEndedCount: 2 };
    const completed = { ...ended, status: "completed" };
    const settled = { ...completed, completionNotificationCount: 2 };
    let observation = incomplete;
    const result = vi.fn();
    const waiting = waitForS8DurableSettle(async () => observation).then(result);
    await vi.advanceTimersByTimeAsync(300);
    expect(result).not.toHaveBeenCalled();
    observation = ended;
    await vi.advanceTimersByTimeAsync(50);
    expect(result).not.toHaveBeenCalled();
    observation = completed;
    await vi.advanceTimersByTimeAsync(50);
    expect(result).not.toHaveBeenCalled();
    observation = settled;
    await vi.advanceTimersByTimeAsync(50);
    expect(result).toHaveBeenCalledWith(settled);
    await waiting;
  } finally {
    vi.useRealTimers();
  }
});

it("returns the latest incomplete observation at the deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
  try {
    let observation = incomplete;
    const result = vi.fn();
    const waiting = waitForS8DurableSettle(async () => observation).then(result);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(result).not.toHaveBeenCalled();
    observation = { ...incomplete, sessionEndedCount: 2 };
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toHaveBeenCalledWith(observation);
    await waiting;
  } finally {
    vi.useRealTimers();
  }
});
