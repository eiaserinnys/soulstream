import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { SessionDB, SessionRow } from "../../src/db/session_db.js";
import type { Task } from "../../src/task/task_models.js";
import { TaskManager } from "../../src/task/task_manager.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";

const logger = pino({ level: "silent" });

/**
 * A resting PAS cached on node-a, later run on another node (saved run node or a fallback)
 * and handed back to node-a. The central handoff stores a pending generation for node-a, as
 * `commitPersistentHandoff` writes it. The chat that wakes it here must start from the stored session.
 */
function setup(input: { persistent?: boolean } = {}) {
  let row = restingRow(input.persistent ?? true);
  const getSession = vi.fn(async () => structuredClone(row));
  const persistenceDouble = makeEventPersistenceTestDouble();
  const broadcaster = {
    emitEventEnvelope: vi.fn(async () => {}),
    emitSessionUpdated: vi.fn(async () => {}),
    emitSessionCreated: vi.fn(async () => {}),
    emitSessionDeleted: vi.fn(async () => {}),
    emitCatalogUpdated: vi.fn(async () => {}),
  } as unknown as SessionBroadcaster;
  const manager = new TaskManager(
    "node-a",
    { getSession } as unknown as SessionDB,
    broadcaster,
    logger,
    persistenceDouble.persistence,
  );
  const resumed: Task[] = [];
  const chat = (text: string) => manager.addIntervention(
    { agentSessionId: "pas", text, user: "operator" },
    (task, activation) => {
      resumed.push(task);
      task.status = "running";
      task.executionActivation = undefined;
      activation?.resolve();
    },
  );
  const handedBack = (targetNodeId = "node-a") => {
    row = {
      ...row, termination_event_id: 60, last_event_id: 61, claude_session_id: null,
      metadata: [...row.metadata, { type: "persistent_generation", value: { number: 3, pending: {
        number: 4, reason: "auto:fallback", requested_at: "2026-11-30T10:00:00.000Z",
        target_model_preset: "preset-a", target_reasoning_effort: "high", target_node_id: targetNodeId,
        applying_from: "cross_node_handoff", previous_model_preset: null, previous_backend: "claude",
        reset_context: false, keep_instructions: true,
      } } }],
    };
  };
  const expectedTerminalIds = () => persistenceDouble
    .enqueueRunningTransitionAndWaitForApplication.mock.calls
    .map(([, request]) => request.expectedTerminalEventId);
  return { manager, getSession, chat, resumed, handedBack, expectedTerminalIds };
}

describe("a resting PAS that comes back to a node that cached it", () => {
  it("resumes from the stored session after it ran on another node and was handed back", async () => {
    const h = setup();
    const cached = await h.manager.resolveScheduleResumeTask("pas");
    expect(cached?.terminalEventId).toBe(41);
    h.handedBack();

    await expect(h.chat("back on node-a")).resolves.toEqual({ autoResumed: true });

    expect(h.expectedTerminalIds()).toEqual([60]);
    expect(h.resumed).toHaveLength(1);
    expect(h.resumed[0]).not.toBe(cached);
    expect(h.resumed[0]?.codexThreadId).toBeUndefined();
    expect(h.resumed[0]?.persistentGeneration?.pending?.targetNodeId).toBe("node-a");
    expect(h.manager.getTask("pas")).toBe(h.resumed[0]);
  });

  it("keeps the memory task without a handoff to this node, and does not read again for other sessions", async () => {
    const pas = setup();
    const cachedPas = await pas.manager.resolveScheduleResumeTask("pas");

    await pas.chat("same node");

    expect(pas.resumed[0]).toBe(cachedPas);
    expect(pas.expectedTerminalIds()).toEqual([41]);

    const leaving = setup();
    const cachedLeaving = await leaving.manager.resolveScheduleResumeTask("pas");
    leaving.handedBack("node-b");

    await leaving.chat("handoff names another node");

    expect(leaving.resumed[0]).toBe(cachedLeaving);

    const plain = setup({ persistent: false });
    const cachedPlain = await plain.manager.resolveScheduleResumeTask("pas");
    plain.handedBack();

    await plain.chat("ordinary session");

    expect(plain.resumed[0]).toBe(cachedPlain);
    expect(plain.getSession).toHaveBeenCalledOnce();
  });
});

function restingRow(persistent: boolean): SessionRow & { metadata: unknown[] } {
  return {
    session_id: "pas",
    folder_id: null,
    display_name: null,
    node_id: "node-a",
    session_type: "claude",
    status: "completed",
    prompt: "original",
    client_id: null,
    claude_session_id: "native-a",
    last_message: null,
    metadata: persistent ? [{ type: "persistent_session", value: { enabled: true } }] : [],
    was_running_at_shutdown: false,
    last_event_id: 42,
    last_read_event_id: 42,
    created_at: new Date("2026-11-01T00:00:00Z"),
    updated_at: new Date("2026-11-01T00:01:00Z"),
    agent_id: "agent-a",
    caller_session_id: null,
    predecessor_session_id: null,
    away_summary: null,
    termination_reason: "completed_ok",
    termination_detail: null,
    termination_event_id: 41,
  };
}
