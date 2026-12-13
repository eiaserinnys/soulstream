import { afterEach, describe, expect, it, vi } from "vitest";

import { createCardDispatchRuntime } from "../src/cards/card_dispatch_runtime.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import {
  DEFAULT_EXECUTION_NODE_UNSET_MESSAGE,
  DefaultExecutionNodeSettings,
} from "../src/settings/default_execution_node_settings.js";
import { defaultExecutionNodeDb } from "./helpers/default_execution_node_db.js";

const services: DefaultExecutionNodeSettings[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.close();
  vi.restoreAllMocks();
});

const queuedCard = {
  id: "card-a", version: 1, status: "queued", archived: false, node_id: null, model_preset: null,
  assignee_kind: "agent", assignee_agent_id: "agent-a", assignee_session_id: null,
  folder_id: "folder-a", folder_name: "folder", title: "card", request: "request", brief: "",
};

async function settingsFor(installNodeId: string | null) {
  const db = defaultExecutionNodeDb();
  const settings = new DefaultExecutionNodeSettings(async () => db.sql, vi.fn(), installNodeId);
  services.push(settings);
  await settings.start();
  return settings;
}

async function dispatchRuntime(settings: DefaultExecutionNodeSettings) {
  const repository = CardDispatchRepository.prototype;
  vi.spyOn(repository, "settings").mockResolvedValue({ nodeConcurrency: { default: 2 } } as never);
  vi.spyOn(repository, "queued").mockResolvedValue([queuedCard] as never);
  vi.spyOn(repository, "occupancy").mockResolvedValue({});
  vi.spyOn(repository, "running").mockResolvedValue([]);
  vi.spyOn(repository, "rejectionReason").mockResolvedValue(null as never);
  let reads = 0;
  vi.spyOn(CardControlPlaneService.prototype, "getCard").mockImplementation(async () =>
    (reads++ % 2 === 0 ? { card: queuedCard, questions: [], comments: [] } : null) as never);
  const recordDispatch = vi.spyOn(CardControlPlaneService.prototype, "recordDispatch")
    .mockResolvedValue({} as never);
  const warn = vi.fn();
  const sql = Object.assign(async () => [], {
    json: (value: unknown) => value, array: (value: unknown) => value,
    begin: async (run: (tx: unknown) => unknown) => run(sql),
  });
    const runtime = await createCardDispatchRuntime({
      resolveAccountLanguage: async () => undefined,
    defaultExecutionNodeId: settings.current,
    sqlResolver: { resolveSql: async () => sql as never, close: async () => {} },
    router: {
      selectNodeForCreate: ({ profileId }: { profileId: string }) => ({ profileId }),
      isNodeConnected: () => true,
    } as never,
    bridge: {} as never,
    availability: { resolveForNode: () => null } as never,
    notifier: {} as never,
    admin: {} as never,
    broadcaster: { append: () => {} } as never,
    warn,
    onFolderHeaderUpdated: async () => {},
    resolveSessionOwner: async () => null,
    findUserByEmail: async () => null,
  });
  const dispatch = async () => { await runtime.dispatcher.dispatch(); await runtime.dispatcher.drain(); };
  return { dispatch, recordDispatch, warn };
}

describe("dispatch of a card that names no node", () => {
  it("goes to the stored default node and follows a saved change without a restart", async () => {
    const settings = await settingsFor("node-a");
    const f = await dispatchRuntime(settings);

    await f.dispatch();
    expect(f.recordDispatch).toHaveBeenLastCalledWith(expect.objectContaining({ cardId: "card-a", nodeId: "node-a" }));

    await settings.put({ value: { nodeId: "node-b" }, expectedVersion: 1, updatedBy: "admin@example.com" });
    await f.dispatch();
    expect(f.recordDispatch).toHaveBeenLastCalledWith(expect.objectContaining({ cardId: "card-a", nodeId: "node-b" }));
  });

  it("is refused with the unset default node error while no value exists", async () => {
    const settings = await settingsFor(null);
    const f = await dispatchRuntime(settings);

    await f.dispatch();

    expect(f.recordDispatch).not.toHaveBeenCalled();
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining(DEFAULT_EXECUTION_NODE_UNSET_MESSAGE));
  });
});
