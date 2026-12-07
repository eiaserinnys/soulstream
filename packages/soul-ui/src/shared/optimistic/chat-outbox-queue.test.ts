import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatOutboxQueue, type ChatOutboxItem, type ChatTransportResult } from "./index";

function setup() {
  const calls: Array<{ item: ChatOutboxItem; resolve: (result: ChatTransportResult) => void }> = [];
  const queue = new ChatOutboxQueue({
    transport: (item) => new Promise((resolve) => calls.push({ item, resolve })),
  });
  const summary = () => queue.getItems("session-a").map((item) => [item.deliveryId, item.status]);
  return { queue, calls, summary };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("ChatOutboxQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("matches two identical messages one to one by deliveryId", async () => {
    const { queue, calls, summary } = setup();
    queue.enqueue("session-a", { deliveryId: "d-1", text: "same" });
    queue.enqueue("session-a", { deliveryId: "d-2", text: "same" });

    expect(summary()).toEqual([["d-1", "in_flight"], ["d-2", "queued"]]);
    calls[0]!.resolve({ kind: "success", outcome: "delivered" });
    await flush();
    expect(calls.map((call) => call.item.deliveryId)).toEqual(["d-1", "d-2"]);

    queue.reconcileIncomingEvent("session-a", { deliveryId: "d-2", text: "same" });
    expect(summary()).toEqual([["d-1", "sent"]]);
    queue.reconcileIncomingEvent("session-a", { dedupeKey: "d-1", text: "same" });
    expect(summary()).toEqual([]);
  });

  it("keeps a next-turn message queued and fails only the reported delivery", async () => {
    const { queue, calls, summary } = setup();
    queue.enqueue("session-a", { deliveryId: "d-1", text: "one" });
    queue.enqueue("session-a", { deliveryId: "d-2", text: "two" });
    calls[0]!.resolve({ kind: "success", outcome: "queued", consumeWhen: "next_turn" });
    await flush();
    calls[1]!.resolve({ kind: "success", outcome: "queued", consumeWhen: "next_turn" });
    await flush();
    expect(summary()).toEqual([["d-1", "queued_next_turn"], ["d-2", "queued_next_turn"]]);

    queue.handleDeliveryFailed("session-a", "d-2", "node_offline");

    expect(summary()).toEqual([["d-1", "queued_next_turn"], ["d-2", "failed"]]);
    expect(queue.getItems("session-a")[1]?.failureReason).toBe("node_offline");
  });

  it("resumes restored messages younger than ten minutes and fails older ones", () => {
    const nowMs = 1_000_000_000;
    const minute = 60_000;
    const source = new ChatOutboxQueue({ transport: () => new Promise(() => {}) });
    source.enqueue("session-a", { deliveryId: "old", text: "old", createdAtMs: nowMs - 11 * minute });
    source.enqueue("session-a", { deliveryId: "recent", text: "recent", createdAtMs: nowMs - 9 * minute });

    const { queue, calls, summary } = setup();
    queue.hydrate(source.serialize(), nowMs);

    expect(summary()).toEqual([["old", "failed"], ["recent", "in_flight"]]);
    expect(calls.map((call) => call.item.deliveryId)).toEqual(["recent"]);
  });
});
