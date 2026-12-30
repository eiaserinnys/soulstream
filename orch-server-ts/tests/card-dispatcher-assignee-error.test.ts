import { describe, expect, it, vi } from "vitest";
import { CardDispatcher } from "../src/cards/card_dispatcher.js";
import { CARD_EXECUTION_START_TIMEOUT_MS } from "../src/cards/card_execution_service.js";
import type { CardReminderFacts } from "../src/cards/card_status_reminder.js";

const SESSION_ID = "session-1";
const CARD_ID = "card-1";
const pendingFallback = [{ type: "persistent_generation", value: { number: 1, pending: {
  number: 2, reason: "session_model_fallback", requested_at: "2026-11-10T00:00:00.000Z",
  target_model_preset: "codex-6.1-quebec", reset_context: false, keep_instructions: true,
} } }];

type Options = {
  work?: boolean;
  recovery?: boolean;
  openQuestion?: boolean;
  status?: string;
  reason?: string | null;
  detail?: string | null;
  metadata?: unknown;
  assignee?: string;
  unlinked?: boolean;
  attachments?: boolean;
  terminationEventId?: number | null;
  now?: () => number;
  facts?: Partial<CardReminderFacts>;
};
function makeDispatcher(options: Options = {}) {
  const terminal = {
    session_id: SESSION_ID, card_id: CARD_ID, node_id: "node", agent_id: "agent", model_preset: null,
    status: options.status ?? "error", termination_reason: options.reason === undefined ? "error_aborted" : options.reason,
    termination_detail: options.detail ?? null,
    termination_event_id: options.terminationEventId === undefined ? 17 : options.terminationEventId,
    metadata: options.metadata ?? [],
  };
  const card = { id: CARD_ID, node_id: "node", folder_id: "folder", title: "카드", status: "running",
    assignee_session_id: options.assignee ?? SESSION_ID, version: 3, items: [],
    attachments: options.attachments ? [{}] : [] };
  const events: string[] = [];
  const setCardStatus = vi.fn(async (input: { status: string }) => { events.push("block"); card.status = input.status; });
  const updateCardNow = vi.fn(async () => { events.push("now"); });
  const blockCardForLimit = vi.fn(async () => { events.push("limit"); card.status = "blocked"; });
  const getCard = vi.fn(async () => ({ card, comments: [], questions: options.openQuestion ? [{ answer: null, withdrawn_at: null }] : [] }));
  const sendMessage = vi.fn(async (_id: string, text: string) => { events.push(text); });
  const deliveryExists = vi.fn(async (_id: string) => false);
  const recoveryDeliveryState = vi.fn(async (_sessionId: string, _deliveryId: string) => "missing");
  const terminationReceivedAfterStatus = vi.fn(async (_cardId: string, _sessionId: string, _eventId: number) => true);
  const isInventoryPending = vi.fn(() => false);
  const resolveTarget = vi.fn(() => ({ available: false }));
  const repository = {
    recoveryCandidates: vi.fn(async () => options.recovery ? [card] : []),
    recoveryDeliveryState,
    terminationReceivedAfterStatus,
    hasPendingExecution: vi.fn(async () => false),
    limited: vi.fn(async () => []),
    awaitingVerification: vi.fn(async () => []),
    ownerSession: vi.fn(async () => terminal),
    endedWork: vi.fn(async () => options.work ? [{ card_id: CARD_ID, registration_id: "registration-1",
      terminal_event_id: 17, terminal_session: terminal, metadata: terminal.metadata }] : []),
    session: vi.fn(async () => options.unlinked ? null : terminal),
    assigneeErrorSession: vi.fn(async () => card.assignee_session_id === SESSION_ID ? terminal : null),
    hasExplicitWork: vi.fn(async () => Boolean(options.work)),
    reminderFacts: vi.fn(async () => { events.push("reminder_check"); return [{
      cardId: CARD_ID, cardNumber: 1, cardTitle: "카드", cardVersion: card.version, cardStatus: card.status,
      statusEpochUs: "1", rootSessionId: SESSION_ID, rootStatus: terminal.status,
      rootTerminationReason: terminal.termination_reason, rootTerminationDetail: terminal.termination_detail, rootTerminationEventId: terminal.termination_event_id,
      activeDescendants: false, activeTree: false, pendingDeliveries: false, unhandledCommentId: null,
      unregisteredCompletions: false, rootEndedAfterStatus: true, pendingExecution: false,
      unclaimed: false, lastRootTurnEndedAt: new Date(), latestRootDeliveryId: null, latestRootDeliveryConsumed: null,
      ...options.facts,
    }]; }),
    settings: vi.fn(async () => ({ nodeConcurrency: { default: 1 } })),
    queued: vi.fn(async () => []),
  };
  const dispatcher = new CardDispatcher({ defaultNodeId: ()=>"node", repository: repository as never,
    cards: async () => ({ getCard, setCardStatus, updateCardNow, blockCardForLimit }) as never,
    resolveTarget: resolveTarget as never, launch: vi.fn(async () => {}), sendMessage,
    deliveryExists, isInventoryPending, abandonDelivery: vi.fn(async () => {}),
    notify: vi.fn(async () => {}), warn: vi.fn(), now: options.now,
  });
  return { card, terminal, dispatcher, setCardStatus, updateCardNow, blockCardForLimit, sendMessage, events, resolveTarget, deliveryExists, recoveryDeliveryState, terminationReceivedAfterStatus, isInventoryPending };
}

describe.each([false, true])("담당 오류 종료 (작업 맡기기: %s)", work => {
  it("blocks the running card with the reason and a fixed board message before reminders", async () => {
    const detail = "오류 상세".repeat(60);
    const { dispatcher, setCardStatus, updateCardNow, sendMessage, events } = makeDispatcher({ work, detail });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).toHaveBeenCalledOnce();
    expect(setCardStatus).toHaveBeenCalledWith({ actorKind: "system", actorSessionId: null,
      cardId: CARD_ID, status: "blocked", blockedKind: "no_report",
      blockedDetail: `담당 세션이 오류로 끝났습니다(error_aborted): ${detail.slice(0, 200)}`, expectedVersion: 3,
      workFailure: { sessionId: SESSION_ID, terminationEventId: "17", terminationReason: "error_aborted",
        terminationDetail: detail.slice(0, 200), distinctBy: `${SESSION_ID}:17` } });
    expect(updateCardNow).toHaveBeenCalledOnce();
    expect(updateCardNow).toHaveBeenCalledWith({ actorKind: "system", actorSessionId: null,
      cardId: CARD_ID, now: "담당 세션이 오류로 끝나 멈췄습니다", turn: "outside", system: { code: "assigneeError" } });
    expect(events.slice(0, 2)).toEqual(["block", "now"]);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("keeps limit handling exclusive", async () => {
    const { dispatcher, blockCardForLimit, setCardStatus, updateCardNow, events } = makeDispatcher({ work, reason: "limit_hit" });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(blockCardForLimit).toHaveBeenCalledOnce();
    expect(setCardStatus).not.toHaveBeenCalled();
    expect(updateCardNow).not.toHaveBeenCalled();
    expect(events).toEqual(["reminder_check", "limit"]);
  });

  it("does not block an intermediate error row without a terminal event", async () => {
    const { dispatcher, setCardStatus, blockCardForLimit } = makeDispatcher({ work, reason: null, terminationEventId: null });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).not.toHaveBeenCalled();
    expect(blockCardForLimit).not.toHaveBeenCalled();
  });

  it("blocks a confirmed error before evaluating stalled reminders", async () => {
    const { dispatcher, events, sendMessage } = makeDispatcher({ work });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(events.indexOf("block")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("reminder_check")).toBeGreaterThan(events.indexOf("block"));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("blocks a directly assigned owner whose session has no card link", async () => {
    const { dispatcher, setCardStatus } = makeDispatcher({ work, unlinked: true });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).toHaveBeenCalledWith(expect.objectContaining({ cardId: CARD_ID, blockedKind: "no_report" }));
  });

  it("does not block while a model fallback is pending", async () => {
    const { dispatcher, setCardStatus, blockCardForLimit } = makeDispatcher({ work, metadata: pendingFallback });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).not.toHaveBeenCalled();
    expect(blockCardForLimit).not.toHaveBeenCalled();
  });

  it("does not block when the assignee has changed", async () => {
    const { dispatcher, setCardStatus } = makeDispatcher({ work, assignee: "new-owner" });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).not.toHaveBeenCalled();
  });

  it.each([
    { status: "completed", reason: "completed_ok" },
    { status: "interrupted", reason: "unknown" },
    { status: "error", reason: "killed" },
  ])("does not block status=$status reason=$reason", async terminal => {
    const { dispatcher, setCardStatus } = makeDispatcher({ work, ...terminal });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).not.toHaveBeenCalled();
  });

  it.each(["unknown", null])("also blocks an error with reason %s", async reason => {
    const { dispatcher, setCardStatus } = makeDispatcher({ work, reason });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).toHaveBeenCalledWith(expect.objectContaining({
      blockedDetail: `담당 세션이 오류로 끝났습니다(${reason})`,
    }));
  });
});


describe("interrupted card recovery", () => {
  it.each([
    { status: "error", reason: "error_aborted", detail: "Cannot call write after a stream was destroyed" },
    { status: "error", reason: "error_aborted", detail: "runner process exited before execution completed" },
    { status: "error", reason: "killed", detail: "node_disconnect_timeout" },
    { status: "interrupted", reason: "killed", detail: "startup_reconciliation" },
    { status: "interrupted", reason: "killed", detail: "node_disconnect_timeout" },
  ])("waits for availability and sends one recovery delivery for $detail", async (terminal) => {
    const { dispatcher, resolveTarget, recoveryDeliveryState, sendMessage, setCardStatus } =
      makeDispatcher({ ...terminal, recovery: true });
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).not.toHaveBeenCalled();
    await dispatcher.tick();
    expect(sendMessage).not.toHaveBeenCalled();
    resolveTarget.mockReturnValue({ available: true });
    await dispatcher.tick();
    recoveryDeliveryState.mockResolvedValue("waiting");
    await dispatcher.tick();
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(setCardStatus).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(SESSION_ID, expect.stringContaining("Continue the assigned card"),
      expect.objectContaining({ deliveryId: "card-interruption-recovery:card-1:session-1" }));
  });

  it("blocks a failed recovery even after the recovered turn updates the card", async () => {
    const { card, terminal, dispatcher, resolveTarget, recoveryDeliveryState, sendMessage, setCardStatus } =
      makeDispatcher({ recovery: true, detail: "Cannot call write after a stream was destroyed" });
    resolveTarget.mockReturnValue({ available: true });
    await dispatcher.sessionEnded(SESSION_ID);
    await dispatcher.tick();
    expect(sendMessage).toHaveBeenCalledOnce();
    card.version++;
    terminal.termination_event_id = 18;
    recoveryDeliveryState.mockResolvedValue("exhausted");
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).toHaveBeenCalledWith(expect.objectContaining({
      status: "blocked", blockedKind: "no_report", expectedVersion: 4,
    }));
    await dispatcher.tick();
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it("waits for reconnect inventory before recovering a provisional termination", async () => {
    const { dispatcher, isInventoryPending, resolveTarget, sendMessage } = makeDispatcher({
      recovery: true, status: "interrupted", reason: "killed", detail: "node_disconnect", terminationEventId: null,
    });
    resolveTarget.mockReturnValue({ available: true });
    isInventoryPending.mockReturnValue(true);
    await dispatcher.tick();
    expect(sendMessage).not.toHaveBeenCalled();
    isInventoryPending.mockReturnValue(false);
    await dispatcher.tick();
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it("blocks once when the assignee cannot receive the card's attachments", async () => {
    const { dispatcher, resolveTarget, sendMessage, setCardStatus } = makeDispatcher({
      recovery: true, unlinked: true, attachments: true, status: "interrupted", reason: "killed", detail: "shutdown",
    });
    resolveTarget.mockReturnValue({ available: true });
    await dispatcher.tick();
    await dispatcher.tick();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(setCardStatus).toHaveBeenCalledOnce();
    expect(setCardStatus).toHaveBeenCalledWith(expect.objectContaining({
      status: "blocked", blockedDetail: expect.stringContaining("첨부 파일"),
    }));
  });

  it.each([
    { openQuestion: true, detail: "node_disconnect" },
    { openQuestion: false, detail: "user_stop" },
  ])("leaves intentional stops alone ($detail)", async (options) => {
    const { dispatcher, resolveTarget, sendMessage } = makeDispatcher({
      ...options, status: "interrupted", reason: "killed", recovery: true,
    });
    resolveTarget.mockReturnValue({ available: true });
    await dispatcher.tick();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe("stale assignee termination", () => {
  it("keeps a re-run card running for an older termination and blocks a new one", async () => {
    const { card, terminal, dispatcher, setCardStatus, sendMessage, terminationReceivedAfterStatus } =
      makeDispatcher({ work: true, facts: { rootEndedAfterStatus: false } });
    terminationReceivedAfterStatus.mockResolvedValue(false);
    dispatcher.accept([{ type: "node_session_session_updated", nodeId: "node", committedIngress: true, data: { agentSessionId: SESSION_ID } }]);
    await dispatcher.drain();
    expect(terminationReceivedAfterStatus).toHaveBeenCalledWith(CARD_ID, SESSION_ID, 17);
    expect(setCardStatus).not.toHaveBeenCalled();
    expect(card.status).toBe("running");
    expect(sendMessage).not.toHaveBeenCalled();

    terminal.termination_event_id = 18;
    terminationReceivedAfterStatus.mockResolvedValue(true);
    await dispatcher.sessionEnded(SESSION_ID);
    expect(setCardStatus).toHaveBeenCalledOnce();
    expect(setCardStatus).toHaveBeenCalledWith(expect.objectContaining({
      cardId: CARD_ID, status: "blocked", blockedKind: "no_report", expectedVersion: 3,
      blockedDetail: "담당 세션이 오류로 끝났습니다(error_aborted)",
    }));
  });
});

describe("unconfirmed assignee error re-run", () => {
  const statusChangedAt = Date.parse("2026-12-24T12:01:39Z");
  const staleErrorFacts: Partial<CardReminderFacts> = {
    rootEndedAfterStatus: false, statusEpochUs: String(statusChangedAt * 1000),
    rootStatus: "error", rootTerminationReason: "error_aborted", rootTerminationEventId: 17,
    lastRootTurnEndedAt: new Date(statusChangedAt - 15 * 60000),
  };

  it("does not block before ten minutes from the status change", async () => {
    const now = statusChangedAt + CARD_EXECUTION_START_TIMEOUT_MS - 1;
    const { dispatcher, setCardStatus, sendMessage } = makeDispatcher({
      work: true, now: () => now, facts: staleErrorFacts,
    });
    await dispatcher.tick();
    await dispatcher.drain();
    expect(setCardStatus).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("blocks a running card after ten minutes without a new execution or termination", async () => {
    const now = statusChangedAt + CARD_EXECUTION_START_TIMEOUT_MS;
    const { dispatcher, setCardStatus, updateCardNow } = makeDispatcher({
      work: true, now: () => now, facts: staleErrorFacts,
    });
    await dispatcher.tick();
    await dispatcher.drain();
    expect(setCardStatus).toHaveBeenCalledOnce();
    expect(setCardStatus).toHaveBeenCalledWith({
      actorKind: "system", actorSessionId: null, cardId: CARD_ID, status: "blocked", blockedKind: "no_report",
      blockedDetail: "담당 세션 재개가 확인되지 않았습니다.", expectedVersion: 3,
      liveness: { now, root: SESSION_ID, terminationEventId: 17 },
    });
    expect(updateCardNow).toHaveBeenCalledWith({
      actorKind: "system", actorSessionId: null, cardId: CARD_ID,
      now: "담당 세션 재개가 확인되지 않았습니다.", turn: "outside", system: { code: "stalledNoReport" },
    });
  });
});

describe("card dispatcher node concurrency saturation", () => {
  function makeQueueFixture(options: {
    isNodeSaturated?: (nodeId: string) => boolean;
    launchError?: unknown;
  } = {}) {
    const initialCard = {
      id: "card-queued-1",
      number: 1,
      folder_id: "folder-1",
      folder_name: "folder",
      title: "대기 카드",
      request: "요청",
      brief: "",
      status: "queued",
      assignee_kind: "agent",
      assignee_agent_id: "agent-1",
      assignee_session_id: null,
      version: 1,
      node_id: null,
      items: [],
      attachments: [],
      archived: false,
    };
    let current = { ...initialCard } as Record<string, unknown>;
    const getCard = vi.fn(async () => ({
      card: current,
      comments: [],
      questions: [],
      sessions: [],
    }));
    const recordDispatch = vi.fn(async (input: { sessionId: string; nodeId: string }) => {
      current = {
        ...current,
        status: "running",
        version: 2,
        node_id: input.nodeId,
      };
      return {};
    });
    const setCardStatus = vi.fn(async (input: { status: string }) => {
      current = { ...current, status: input.status, version: Number(current.version) + 1 };
      return {};
    });
    const launch = vi.fn(async () => {
      if (options.launchError !== undefined) throw options.launchError;
      return {};
    });
    const warn = vi.fn();
    const isNodeSaturated = options.isNodeSaturated;
    const repository = {
      settings: vi.fn(async () => ({ nodeConcurrency: { default: 4 } })),
      queued: vi.fn(async () => current.status === "queued" ? [current] : []),
      occupancy: vi.fn(async () => ({})),
      running: vi.fn(async () => []),
      rejectionReason: vi.fn(async () => null),
      session: vi.fn(async () => null),
      limited: vi.fn(async () => []),
      awaitingVerification: vi.fn(async () => []),
      hasPendingExecution: vi.fn(async () => false),
      dependents: vi.fn(async () => []),
    };
    const dispatcher = new CardDispatcher({
      defaultNodeId: () => "node-a",
      repository: repository as never,
      cards: async () => ({
        getCard,
        recordDispatch,
        setCardStatus,
        noteMissingAssignee: vi.fn(),
        blockCardForLimit: vi.fn(),
        resumeLimitedCard: vi.fn(),
        resumeDispatchedCard: vi.fn(),
        resumeVerificationCard: vi.fn(),
      }) as never,
      resolveTarget: vi.fn(() => ({
        nodeId: "node-a",
        agentId: "agent-1",
        modelPreset: null,
        available: true,
        reason: null,
      })),
      launch,
      sendMessage: vi.fn(async () => {}),
      deliveryExists: vi.fn(async () => false),
      abandonDelivery: vi.fn(async () => {}),
      notify: vi.fn(async () => {}),
      warn,
      isNodeSaturated,
    });
    return {
      dispatcher,
      card: () => current,
      recordDispatch,
      setCardStatus,
      launch,
      warn,
      isNodeSaturated,
    };
  }

  it("leaves queued cards unlaunched on a saturated node", async () => {
    const isNodeSaturated = vi.fn(() => true);
    const fixture = makeQueueFixture({ isNodeSaturated });
    await fixture.dispatcher.dispatch();
    await fixture.dispatcher.drain();

    expect(isNodeSaturated).toHaveBeenCalledWith("node-a");
    expect(fixture.recordDispatch).not.toHaveBeenCalled();
    expect(fixture.launch).not.toHaveBeenCalled();
    expect(fixture.setCardStatus).not.toHaveBeenCalled();
    expect(fixture.card().status).toBe("queued");
  });

  it("returns the card to queued when launch fails with NODE_CONCURRENCY_LIMIT from selector or node rejection", async () => {
    const { SessionCreateNodeSelectionError } = await import("../src/session/session_create_node_selector.js");
    const { RecurringSessionCreateError } = await import("../src/session/recurring_session_creation.js");
    const errors = [
      { label: "selector", error: new SessionCreateNodeSelectionError({
        statusCode: 429,
        code: "NODE_CONCURRENCY_LIMIT",
        message: "All compatible nodes are at capacity",
      }) },
      { label: "node rejection", error: new RecurringSessionCreateError(
        "NODE_REJECTED",
        "Node concurrency limit reached (2/2)",
        "after_send",
        { type: "error", code: "NODE_CONCURRENCY_LIMIT", message: "Node concurrency limit reached (2/2)" },
      ) },
    ];
    for (const { error } of errors) {
      const fixture = makeQueueFixture({ launchError: error });
      await fixture.dispatcher.dispatch();
      await fixture.dispatcher.drain();

      expect(fixture.recordDispatch).toHaveBeenCalledTimes(1);
      expect(fixture.launch).toHaveBeenCalledTimes(1);
      expect(fixture.setCardStatus).toHaveBeenCalledWith({
        actorKind: "system",
        actorSessionId: null,
        cardId: "card-queued-1",
        status: "queued",
        expectedVersion: 2,
      });
      expect(fixture.card().status).toBe("queued");
      expect(fixture.warn).toHaveBeenCalled();
    }
  });
});

it("blocks a claimed auth failure without requeueing", async () => {
  const f = makeDispatcher({ reason: "auth_required" });
  await f.dispatcher.sessionEnded(SESSION_ID);
  expect(f.updateCardNow).toHaveBeenCalledWith(expect.objectContaining({ system: { code: "authWait" } }));
  expect(f.setCardStatus).toHaveBeenCalledWith(expect.objectContaining({ blockedKind: "no_report", blockedDetail: expect.stringContaining("로그인") }));
  expect(f.setCardStatus).toHaveBeenCalledOnce();
  expect(f.setCardStatus).toHaveBeenCalledWith(expect.objectContaining({ status: "blocked", expectedVersion: 3 }));
  expect(f.sendMessage).not.toHaveBeenCalled();
});
