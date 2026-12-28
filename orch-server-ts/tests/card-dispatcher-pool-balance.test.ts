import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { CardDispatcher, type CardTarget } from "../src/cards/card_dispatcher.js";
import {
  readCardDispatchSettings,
  updateCardDispatchSettings,
} from "../src/cards/card_dispatch_settings.js";
import { registerCardDispatchSettingsRoutes } from "../src/cards/card_dispatch_settings_routes.js";
import type { SqlClient } from "../src/cards/control_plane/card_types.js";

type TestCard = Record<string, unknown> & {
  id: string;
  number: number;
  folder_id: string;
  node_id: string | null;
  status: string;
  version: number;
};

function testCard(overrides: Partial<TestCard> = {}): TestCard {
  return {
    id: "card-1",
    number: 1,
    folder_id: "folder-1",
    folder_name: "folder-1",
    title: "작업",
    request: "요청",
    brief: "",
    status: "queued",
    archived: false,
    assignee_kind: "agent",
    assignee_agent_id: "worker-agent",
    assignee_session_id: null,
    node_id: "worker-a",
    model_preset: null,
    version: 1,
    queue_position_key: "a",
    items: [],
    attachments: [],
    ...overrides,
  };
}

function makeDispatcher(options: {
  queuedCards?: TestCard[];
  cardsById?: Record<string, TestCard>;
  occupancy?: Record<string, number>;
  workerPools?: string[][];
  nodeConcurrency?: Record<string, number>;
  reviewMeetsDependency?: boolean;
  startReleasedDependents?: boolean;
  dependentIds?: Array<{ id: string; folder_id: string }>;
  isNodeSaturated?: (nodeId: string) => boolean;
  pickLeastLoadedNode?: (candidateNodeIds: readonly string[]) => string | undefined;
  unavailableNodes?: readonly string[];
  defaultNodeId?: string;
} = {}) {
  const defaultNodeId = options.defaultNodeId ?? "worker-a";
  const queuedCards = options.queuedCards ?? [testCard()];
  const cardsById = {
    ...Object.fromEntries(queuedCards.map(card => [card.id, card])),
    ...options.cardsById,
  };
  const dispatched = new Set<string>();
  const launch = vi.fn(async (_input: unknown) => {});
  const recordDispatch = vi.fn(async (input: { cardId: string }) => {
    dispatched.add(input.cardId);
    return {};
  });
  const cards = {
    noteMissingAssignee: vi.fn(async () => {}),
    getCard: vi.fn(async (cardId: string) => {
      const card = cardsById[cardId];
      return card ? { card, comments: [], questions: [], sessions: [] } : null;
    }),
    recordDispatch,
  };
  const repository = {
    queued: vi.fn(async () => queuedCards.filter(card => !dispatched.has(card.id))),
    occupancy: vi.fn(async () => options.occupancy ?? {}),
    settings: vi.fn(async () => ({
      key: "card_dispatch",
      nodeConcurrency: options.nodeConcurrency ?? { default: 1 },
      ...(options.workerPools === undefined ? {} : { workerPools: options.workerPools }),
      reviewMeetsDependency: options.reviewMeetsDependency ?? false,
      startReleasedDependents: options.startReleasedDependents ?? false,
      version: 1,
      updatedAt: "2026-12-01T00:00:00.000Z",
      updatedBy: "seed",
    })),
    running: vi.fn(async () => []),
    rejectionReason: vi.fn(async () => null),
    session: vi.fn(async () => null),
    awaitingVerification: vi.fn(async () => []),
    dependents: vi.fn(async () => options.dependentIds ?? []),
  };
  const unavailable = new Set(options.unavailableNodes ?? []);
  const resolveTarget = vi.fn((card: { node_id: string | null; assignee_agent_id?: string | null }): CardTarget => {
    const nodeId = card.node_id ?? defaultNodeId;
    const available = !unavailable.has(nodeId);
    return {
      nodeId,
      agentId: card.assignee_agent_id ?? "worker-agent",
      modelPreset: null,
      available,
      reason: available ? null : "unavailable",
    };
  });
  const sendMessage = vi.fn(async () => {});
  const dispatcher = new CardDispatcher({
    repository: repository as never,
    cards: async () => cards as never,
    resolveTarget: resolveTarget as never,
    launch: launch as never,
    sendMessage,
    deliveryExists: vi.fn(async () => false),
    abandonDelivery: vi.fn(async () => {}),
    notify: vi.fn(async () => {}),
    defaultNodeId: () => defaultNodeId,
    warn: vi.fn(),
    ...(options.isNodeSaturated ? { isNodeSaturated: options.isNodeSaturated } : {}),
    ...(options.pickLeastLoadedNode ? { pickLeastLoadedNode: options.pickLeastLoadedNode } : {}),
  });
  return { dispatcher, cards, repository, launch, recordDispatch, resolveTarget, sendMessage, unavailable };
}

describe("card dispatcher pool balance", () => {
  const workerPools = [["worker-a", "worker-b", "worker-c"]];
  const lowerLoadPick = () => {
    const loads: Record<string, number> = { "worker-b": 3, "worker-c": 1 };
    return vi.fn((ids: readonly string[]) =>
      [...ids].sort((a, b) => (loads[a] ?? 0) - (loads[b] ?? 0))[0]);
  };

  it.each([
    {
      cause: "saturated",
      options: { isNodeSaturated: (nodeId: string) => nodeId === "worker-a" },
    },
    {
      cause: "at its concurrency limit",
      options: { occupancy: { "worker-a": 1 } },
    },
    {
      cause: "unavailable",
      options: { unavailableNodes: ["worker-a"] },
    },
  ])("routes a designated pooled node card to the least loaded idle pool node when it is $cause", async ({ options }) => {
    const pick = lowerLoadPick();
    const f = makeDispatcher({
      queuedCards: [testCard({ node_id: "worker-a" })],
      workerPools,
      pickLeastLoadedNode: pick,
      ...options,
    });

    await f.dispatcher.dispatch();

    expect(pick).toHaveBeenCalledWith(["worker-b", "worker-c"]);
    expect(f.recordDispatch).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-1", nodeId: "worker-c" }));
    expect(f.launch).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-1", nodeId: "worker-c" }));
  });

  it("routes a released dependent to the least loaded idle pool node when its designated node is saturated", async () => {
    const pick = lowerLoadPick();
    const predecessor = testCard({ id: "card-pred", number: 3, status: "done", node_id: null });
    const waiting = testCard({ id: "card-wait", number: 4, status: "queued", node_id: "worker-a", queue_position_key: "b" });
    const f = makeDispatcher({
      queuedCards: [waiting],
      cardsById: { [predecessor.id]: predecessor },
      workerPools,
      pickLeastLoadedNode: pick,
      isNodeSaturated: nodeId => nodeId === "worker-a",
      startReleasedDependents: true,
      dependentIds: [{ id: waiting.id, folder_id: waiting.folder_id }],
    });

    f.dispatcher.acceptMutation({
      previousStatus: "running",
      result: {
        idempotent: false,
        operation: {
          id: "op-1", folder_id: "folder-1", target_kind: "card", target_id: predecessor.id,
          operation_type: "set_card_status", actor_kind: "user", actor_session_id: null,
          actor_event_id: null, actor_user_id: "director", idempotency_key: null,
          payload_json: { status: "done" }, reason: null, created_at: new Date("2026-12-01T00:00:00.000Z"),
        },
        snapshot: {} as never,
        eventId: 1,
      },
    });
    await f.dispatcher.drain();

    expect(pick).toHaveBeenCalledWith(["worker-b", "worker-c"]);
    expect(f.recordDispatch).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-wait", nodeId: "worker-c" }));
    expect(f.launch).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-wait", nodeId: "worker-c" }));
  });

  it.each([
    {
      cause: "at its concurrency limit",
      options: { occupancy: { "special-node": 1 } },
    },
    {
      cause: "saturated",
      options: { isNodeSaturated: (nodeId: string) => nodeId === "special-node" },
    },
  ])("keeps a dedicated node card queued instead of routing it into an idle pool when it is $cause", async ({ options }) => {
    const pick = lowerLoadPick();
    const f = makeDispatcher({
      queuedCards: [testCard({ node_id: "special-node" })],
      workerPools,
      pickLeastLoadedNode: pick,
      ...options,
    });

    await f.dispatcher.dispatch();

    expect(pick).not.toHaveBeenCalled();
    expect(f.recordDispatch).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
  });

  it("spreads a card without a node across the default node's pool by least loaded node", async () => {
    const pick = vi.fn((ids: readonly string[]) => ids.includes("worker-b") ? "worker-b" : ids[0]);
    const f = makeDispatcher({
      queuedCards: [testCard({ node_id: null })],
      defaultNodeId: "worker-a",
      workerPools,
      pickLeastLoadedNode: pick,
    });

    await f.dispatcher.dispatch();

    expect(pick).toHaveBeenCalledWith(["worker-a", "worker-b", "worker-c"]);
    expect(f.recordDispatch).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-1", nodeId: "worker-b" }));
    expect(f.launch).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-1", nodeId: "worker-b" }));
  });
});

function settingsSql(initial: { value: Record<string, unknown>; version: number }) {
  const state = { value: initial.value, version: initial.version };
  const row = (updatedBy: string) => [{
    value: state.value,
    version: String(state.version),
    updated_at: new Date("2026-12-01T00:00:00.000Z"),
    updated_by: updatedBy,
  }];
  const sql = async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const text = parts.join("?").trimStart();
    if (text.startsWith("SELECT value,version")) return row("seed");
    if (text.startsWith("UPDATE system_settings")) {
      const patch = values[0] as Record<string, unknown>;
      const updatedBy = values[1] as string;
      const expectedVersion = values[2] as number;
      if (state.version !== expectedVersion) return [];
      const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
      state.value = { ...state.value, ...defined };
      state.version += 1;
      return row(updatedBy);
    }
    throw new Error(`unexpected sql: ${text}`);
  };
  return { sql: Object.assign(sql, { json: (value: unknown) => value }) as unknown as SqlClient, state };
}

async function settingsApp(backing: ReturnType<typeof settingsSql>) {
  const app = Fastify();
  registerCardDispatchSettingsRoutes(app, {
    currentEmail: () => "admin@example.com",
    isAdminEmail: () => true,
    get: async () => readCardDispatchSettings(backing.sql),
    put: input => updateCardDispatchSettings(backing.sql, input),
  });
  return app;
}

describe("card dispatch worker pool settings", () => {
  it("reads a stored row without workerPools as an empty list and saves valid pools with partial updates", async () => {
    const backing = settingsSql({ value: { nodeConcurrency: { default: 1 } }, version: 1 });
    const app = await settingsApp(backing);
    try {
      const initial = await app.inject({ method: "GET", url: "/api/settings/card-dispatch" });
      expect(initial.statusCode).toBe(200);
      expect(initial.json().settings.workerPools).toEqual([]);

      const saved = await app.inject({
        method: "PUT", url: "/api/settings/card-dispatch",
        payload: { expectedVersion: 1, workerPools: [["worker-a", "worker-b"], ["worker-c", "worker-d"]] },
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().settings.workerPools).toEqual([["worker-a", "worker-b"], ["worker-c", "worker-d"]]);

      const partial = await app.inject({
        method: "PUT", url: "/api/settings/card-dispatch",
        payload: { expectedVersion: 2, nodeConcurrency: { default: 2 } },
      });
      expect(partial.statusCode).toBe(200);
      expect(partial.json().settings).toMatchObject({
        nodeConcurrency: { default: 2 },
        workerPools: [["worker-a", "worker-b"], ["worker-c", "worker-d"]],
      });
    } finally {
      await app.close();
    }
  });

  it("rejects pools with fewer than two nodes or duplicate node ids with 422", async () => {
    const backing = settingsSql({ value: { nodeConcurrency: { default: 1 } }, version: 1 });
    const app = await settingsApp(backing);
    try {
      for (const workerPools of [[["worker-a"]], [["worker-a", "worker-a"]], [["worker-a", " worker-a "]]]) {
        const response = await app.inject({
          method: "PUT", url: "/api/settings/card-dispatch",
          payload: { expectedVersion: 1, workerPools },
        });
        expect(response.statusCode).toBe(422);
        expect(response.json()).toMatchObject({ detail: { error: { code: "CARD_DISPATCH_INVALID" } } });
      }
      expect(backing.state.version).toBe(1);
      expect(backing.state.value).toEqual({ nodeConcurrency: { default: 1 } });
    } finally {
      await app.close();
    }
  });
});

it.each(["reconnect", "peer", "still available", "fallback"])("handles an unclaimed auth stop: %s", async scenario => {
  const card = testCard({ status: "running", model_preset: "codex" });
  const f = makeDispatcher({
    queuedCards: [card], unavailableNodes: scenario === "still available" ? [] : ["worker-a"],
    workerPools: scenario === "peer" ? [["worker-a", "worker-b"]] : [],
  });
  const owner = { session_id: "root", card_id: card.id, node_id: "worker-a", model_preset: "codex",
    status: "error", termination_reason: "auth_required", termination_event_id: 10, metadata: [] };
  const setCardStatus = vi.fn(async ({ status }: { status: string }) => { card.status = status; });
  const updateCardNow = vi.fn();
  Object.assign(f.cards, { setCardStatus, updateCardNow });
  Object.assign(f.repository, {
    ownerSession: async () => owner, endedWork: async () => [], session: async () => owner,
    assigneeErrorSession: async () => null, queued: async () => card.status === "queued" ? [card] : [],
    reminderFacts: async () => [{ cardId: card.id, cardStatus: card.status, cardVersion: card.version, unclaimed: true,
      rootSessionId: "root", rootStatus: "error", rootTerminationReason: "auth_required", rootTerminationEventId: 10,
      pendingModelFallback: scenario === "fallback", rootEndedAfterStatus: true }],
  });
  await f.dispatcher.sessionEnded("root");
  expect(f.sendMessage).not.toHaveBeenCalled();
  if (scenario === "fallback") {
    expect(setCardStatus).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
    return;
  }
  expect(setCardStatus).toHaveBeenCalledWith(expect.objectContaining({
    expectedVersion: 1, status: scenario === "still available" ? "blocked" : "queued",
  }));
  if (scenario === "still available") {
    expect(setCardStatus).toHaveBeenCalledWith(expect.objectContaining({
      blockedKind: "no_report", blockedDetail: "담당 세션이 오류로 끝났습니다(auth_required)",
    }));
    expect(updateCardNow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      system: { code: "assigneeError" },
    }));
    await f.dispatcher.dispatch();
    expect(f.launch).not.toHaveBeenCalled();
    return;
  }
  if (scenario === "reconnect") {
    await f.dispatcher.dispatch();
    expect(f.launch).not.toHaveBeenCalled();
    f.unavailable.clear();
    await f.dispatcher.dispatch();
  }
  expect(f.launch).toHaveBeenCalledOnce();
  expect(f.launch).toHaveBeenCalledWith(expect.objectContaining({ nodeId: scenario === "peer" ? "worker-b" : "worker-a" }));
});
