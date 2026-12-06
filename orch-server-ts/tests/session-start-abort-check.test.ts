import { describe, expect, it, vi } from "vitest";

import {
  SESSION_START_ABORT_SOURCE,
  SessionStartAbortCheckService,
  sessionStartAbortDeliveryId,
  sessionStartAbortText,
  type SessionStartAbortCandidate,
  type SessionStartAbortStore,
} from "../src/session/session_start_abort_check.js";

function candidate(nodeId: string, sessionId: string): SessionStartAbortCandidate {
  return {
    nodeId,
    sessionId,
    updatedAt: "2026-12-06 11:53:42.115+00",
    status: "initializing",
    executionRegistrationId: null,
    executionCommandId: null,
  };
}

function build(input: {
  candidates?: SessionStartAbortCandidate[];
  notifyTargets?: Array<{ sessionId: string; callerSessionId: string }>;
  connected?: Record<string, string>;
  deliver?: (delivery: unknown) => Promise<void>;
}) {
  const connected = input.connected ?? {};
  const store: SessionStartAbortStore = {
    listCandidates: async () => input.candidates ?? [],
    listNotifyTargets: async () => input.notifyTargets ?? [],
  };
  const reconcileCandidates = vi.fn(async (..._args: unknown[]) => {});
  const deliver = vi.fn(input.deliver ?? (async () => {}));
  const warn = vi.fn();
  const service = new SessionStartAbortCheckService({
    store,
    getConnectedNode: (nodeId) => connected[nodeId] === undefined
      ? undefined
      : { connectionId: connected[nodeId]! },
    reconcileCandidates,
    deliver,
    warn,
  });
  return { service, reconcileCandidates, deliver, warn };
}

describe("SessionStartAbortCheckService", () => {
  it("asks each connected node with candidates once and skips disconnected nodes", async () => {
    const { service, reconcileCandidates } = build({
      candidates: [
        candidate("node-a", "s1"),
        candidate("node-a", "s2"),
        candidate("node-b", "s3"),
        candidate("node-off", "s4"),
      ],
      connected: { "node-a": "conn-a", "node-b": "conn-b" },
    });

    await service.checkOnce();

    expect(reconcileCandidates).toHaveBeenCalledTimes(2);
    expect(reconcileCandidates).toHaveBeenCalledWith("node-a", "conn-a", [
      expect.objectContaining({ sessionId: "s1" }),
      expect.objectContaining({ sessionId: "s2" }),
    ]);
    expect(reconcileCandidates).toHaveBeenCalledWith("node-b", "conn-b", [
      expect.objectContaining({ sessionId: "s3" }),
    ]);
    for (const call of reconcileCandidates.mock.calls as unknown as Array<[string, string, Array<Record<string, unknown>>]>) {
      expect(call[2][0]).not.toHaveProperty("nodeId");
    }
  });

  it("notifies each caller with a fixed delivery id and start-failure text, surviving one failure", async () => {
    const { service, deliver, warn } = build({
      notifyTargets: [
        { sessionId: "child-1", callerSessionId: "caller-1" },
        { sessionId: "child-2", callerSessionId: "caller-2" },
      ],
      deliver: async (delivery) => {
        if ((delivery as { sessionId: string }).sessionId === "child-1") throw new Error("boom");
      },
    });

    await service.checkOnce();

    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledWith({
      callerSessionId: "caller-1",
      sessionId: "child-1",
      deliveryId: "session_start_abort:child-1",
      text: sessionStartAbortText("child-1"),
    });
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({
      callerSessionId: "caller-2",
      deliveryId: sessionStartAbortDeliveryId("child-2"),
    }));
    expect(sessionStartAbortText("child-2")).toContain("⚠️ 에이전트 세션 시작 실패 (ID: `child-2`)");
    expect(sessionStartAbortText("child-2")).toContain("이 세션은 아무 일도 하지 않았습니다");
    expect(SESSION_START_ABORT_SOURCE).toBe("session_start_abort");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("keeps notifying when a node recheck fails", async () => {
    const { service, reconcileCandidates, deliver } = build({
      candidates: [candidate("node-a", "s1")],
      notifyTargets: [{ sessionId: "child-1", callerSessionId: "caller-1" }],
      connected: { "node-a": "conn-a" },
    });
    reconcileCandidates.mockRejectedValueOnce(new Error("inventory down"));

    await service.checkOnce();

    expect(deliver).toHaveBeenCalledTimes(1);
  });
});
