import { describe, expect, it, vi } from "vitest";
import { CardDispatcher } from "../src/cards/card_dispatcher.js";
import { PendingNodeCommandRejectedError, PendingNodeCommandTimeoutError } from "../src/node/pending_commands.js";

const wakeAt = Date.parse("2026-11-17T00:00:00Z");

function fixture(connected: boolean, elapsed: number) {
  const card = { id: "card", assignee_session_id: "owner", wake_at: new Date(wakeAt), waiting_for: "확인", version: 1, status: "awaiting_verification" };
  const current = { ...card, now: null, items: [] };
  const owner = { session_id: "owner", node_id: "node", status: "completed" };
  const delivery = { exists: false, accepted: false };
  const clock = { elapsed };
  const sendMessage = vi.fn(async () => { if (!connected) throw new Error("node unavailable"); });
  const setCardStatus = vi.fn(async () => {});
  const resumeVerificationCard = vi.fn(async () => {});
  const abandonDelivery = vi.fn(async () => {});
  const dispatcher = new CardDispatcher({ defaultNodeId:()=>"node-a",
    repository: {
      limited: async () => [], awaitingVerification: async () => [card],
      ownerSession: async () => owner,
    } as never,
    cards: async () => ({ setCardStatus, resumeVerificationCard, getCard: async () => ({ card: current, questions: [] }) }) as never,
    resolveTarget: vi.fn() as never, launch: vi.fn(), sendMessage,
    deliveryExists: async (_id: string, acceptedOnly?: boolean) => acceptedOnly ? delivery.accepted : delivery.exists,
    abandonDelivery, notify: vi.fn(), warn: vi.fn(),
    now: () => wakeAt + clock.elapsed,
    isNodeConnected: () => connected,
    orchestration: { enabled: async () => true, kick: async () => {}, ownsSession: async () => false },
  });
  return { dispatcher, sendMessage, setCardStatus, resumeVerificationCard, abandonDelivery, owner, delivery, clock, current };
}

describe("verification wake after restart", () => {
  it("ignores a selected wait after a manual resume", async () => {
    const f = fixture(true, 0);
    f.current.status = "running";
    await f.dispatcher.checkLimits();
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.resumeVerificationCard).not.toHaveBeenCalled();
  });
  it("defers a disconnected node inside the grace period", async () => {
    const f = fixture(false, 60_000);
    await f.dispatcher.checkLimits();
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.setCardStatus).not.toHaveBeenCalled();
    expect(f.abandonDelivery).not.toHaveBeenCalled();
  });
  it("delivers when the node connects", async () => {
    const f = fixture(true, 60_000);
    await f.dispatcher.checkLimits();
    expect(f.sendMessage).toHaveBeenCalledOnce();
    expect(f.resumeVerificationCard).toHaveBeenCalledOnce();
  });
  it("uses the existing blocking path after five minutes", async () => {
    const f = fixture(false, 300_000);
    await f.dispatcher.checkLimits();
    expect(f.sendMessage).toHaveBeenCalledOnce();
    expect(f.abandonDelivery).toHaveBeenCalledOnce();
    expect(f.setCardStatus).toHaveBeenCalledWith(expect.objectContaining({ status: "blocked", blockedKind: "no_report" }));
  });
  it.each([
    new PendingNodeCommandTimeoutError({ commandType: "intervene", requestId: "wake", timeoutMs: 30_000 }),
    new PendingNodeCommandRejectedError({ commandType: "intervene", requestId: "wake", message: "no response" }),
  ])("keeps waiting after an uncertain send and resumes when the owner starts: %s", async error => {
    const f = fixture(true, 0);
    f.sendMessage.mockRejectedValueOnce(error);
    await f.dispatcher.checkLimits();
    expect(f.abandonDelivery).not.toHaveBeenCalled();
    expect(f.setCardStatus).not.toHaveBeenCalled();
    expect(f.resumeVerificationCard).not.toHaveBeenCalled();

    f.delivery.exists = true;
    f.owner.status = "running";
    f.clock.elapsed = 60_000;
    await f.dispatcher.checkLimits();
    expect(f.sendMessage).toHaveBeenCalledOnce();
    expect(f.resumeVerificationCard).toHaveBeenCalledOnce();
    expect(f.setCardStatus).not.toHaveBeenCalled();
    expect(f.abandonDelivery).not.toHaveBeenCalled();
  });
  it("resumes when an existing delivery is accepted", async () => {
    const f = fixture(true, 60_000);
    f.delivery.exists = true;
    f.delivery.accepted = true;
    await f.dispatcher.checkLimits();
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.resumeVerificationCard).toHaveBeenCalledOnce();
    expect(f.setCardStatus).not.toHaveBeenCalled();
  });
  it("blocks only after the grace period when the delivery and owner remain unconfirmed", async () => {
    const f = fixture(true, 0);
    f.sendMessage.mockRejectedValueOnce(new PendingNodeCommandTimeoutError({ commandType: "intervene", requestId: "wake", timeoutMs: 30_000 }));
    await f.dispatcher.checkLimits();
    expect(f.abandonDelivery).not.toHaveBeenCalled();
    expect(f.setCardStatus).not.toHaveBeenCalled();

    f.delivery.exists = true;
    f.clock.elapsed = 299_999;
    await f.dispatcher.checkLimits();
    expect(f.sendMessage).toHaveBeenCalledOnce();
    expect(f.resumeVerificationCard).not.toHaveBeenCalled();
    expect(f.abandonDelivery).not.toHaveBeenCalled();
    expect(f.setCardStatus).not.toHaveBeenCalled();

    f.clock.elapsed = 300_000;
    await f.dispatcher.checkLimits();
    expect(f.sendMessage).toHaveBeenCalledOnce();
    expect(f.resumeVerificationCard).not.toHaveBeenCalled();
    expect(f.abandonDelivery).toHaveBeenCalledOnce();
    expect(f.setCardStatus).toHaveBeenCalledWith(expect.objectContaining({ status: "blocked", blockedKind: "no_report" }));
    expect(f.abandonDelivery.mock.invocationCallOrder[0]).toBeLessThan(f.setCardStatus.mock.invocationCallOrder[0]!);
  });
});
