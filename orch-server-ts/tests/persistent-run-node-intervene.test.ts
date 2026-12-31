import { describe, expect, it, vi } from "vitest";

import { createLiveAttachmentInputAdmission } from "../src/attachments/live_attachment_input_admission.js";
import {
  InMemoryNodeRegistry,
  NodeCommandTransportHub,
  SessionCommandRouter,
  SessionCommandTransportBridge,
  createApp,
  parseOrchServerConfig,
  registerSessionActionCommandRoutes,
} from "../src/index.js";
import { movePersistentSessionToRunNode } from "../src/runtime/live_execute_proxy_route_provider.js";
import { sendDurableRegisteredIntervention } from "../src/session/session_action_command_delivery.js";
import { executeInterveneCommand } from "../src/session/session_action_command_errors.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

const preset = { id: "codex-next", label: "Codex Next", backend: "codex" as const, available: true, model: "gpt-codex-next" };

/** A resting PAS on node-a whose saved default model runs on node-b, as the settings screens save it. */
function setup(input: { status?: string; profileOnNodeB?: boolean; worktreeId?: string } = {}) {
  const registry = new InMemoryNodeRegistry({
    nowMs: () => 1_700_000_000_000,
    requestIdGenerator: ({ sequence, commandType, nowMs }) => `cmd-${commandType}-${sequence}-${nowMs}`,
  });
  const transports = new NodeCommandTransportHub();
  const router = new SessionCommandRouter({ registry });
  const bridge = new SessionCommandTransportBridge({ registry, transports });
  const sent = new Map<string, Array<Record<string, unknown>>>();
  for (const nodeId of ["node-a", "node-b"]) {
    const connectionId = registry.registerNode({
      type: "node_register", node_id: nodeId, host: "127.0.0.1", port: 4105,
      agents: [{ id: "agent", backend: "codex" }],
      capabilities: { max_concurrent: 8, runner_inventory_v1: true },
      supported_backends: ["codex"],
      model_presets: [{ ...preset, usage_provider: "codex" }],
    } as never).node.connectionId;
    registry.receiveNodeMessage(nodeId, { type: "runner_inventory", running_session_ids: [] });
    const messages: Array<Record<string, unknown>> = [];
    sent.set(nodeId, messages);
    transports.attach({ nodeId, connectionId, transport: { send: (data) => {
      const message = JSON.parse(data) as Record<string, unknown>;
      messages.push(message);
      registry.receiveNodeMessage({ nodeId, connectionId }, {
        type: "intervene_ack", requestId: message.requestId, status: "ok", outcome: "queued",
      });
    } } });
    if (nodeId === "node-a") {
      registry.sessionCache.upsertFromSessionCreated({
        nodeId, connectionId,
        message: { type: "session_created", session: { agent_session_id: "pas-1", status: input.status ?? "completed" } },
        nowMs: 1_700_000_000_000,
      });
    }
  }
  const updates: Array<Record<string, unknown>> = [];
  let owner = "node-a";
  // The web and app upload a file to the node the session is on before they send the chat.
  const uploadedPath = "/tmp/soul-attachments/pas-1/sample.pdf";
  const attachments = createLiveAttachmentInputAdmission({
    repository: {
      getLegacyAlias: async (nodeId: string, path: string) =>
        nodeId === "node-a" && path === uploadedPath ? { assetId: "file-123", availability: "available" } : null,
      getAsset: async () => ({ storagePurpose: "attachment", uploadStatus: "committed" }),
    } as never,
    readService: { metadata: async () => ({ upload_status: "committed" }) } as never,
    resolveEmail: async () => "operator@example.test",
    findSessionNode: async () => owner,
  });
  const handoff = {
    registry,
    modelCatalog: sampleModelCatalogStore(),
    modelPresetAvailability: { requireAvailable: () => undefined, resolveStaticForNode: () => preset } as never,
    persistentResume: {
      getSession: async () => ({
        session_id: "pas-1", agent_id: "agent", node_id: "node-a", status: input.status ?? "completed",
        worktree_id: input.worktreeId ?? null,
        model_preset: "codex-next", model: "gpt-codex-next", reasoning_effort: "high", claude_session_id: "native-1",
        metadata: [
          { type: "persistent_session", value: { enabled: true } },
          { type: "persistent_settings", value: {
            default_model: { model_preset: "codex-next", reasoning_effort: "medium", node_id: "node-b" },
            fallback_models: [],
          } },
          { type: "persistent_generation", value: { number: 3 } },
        ],
      }),
      updateSession: async (update: Record<string, unknown>) => { updates.push(update); owner = String(update.nodeId); },
      listAgentProfiles: async (nodeId: string) => nodeId === "node-b" && input.profileOnNodeB === false ? {} : { agent: {} },
    },
  };
  const app = createApp({ config });
  registerSessionActionCommandRoutes(app, {
    router,
    bridge,
    admitAttachmentInput: attachments.forRequest,
    moveToPersistentRunNode: (sessionId) => movePersistentSessionToRunNode(handoff, sessionId),
  });
  const intervene = (attachmentPaths?: string[]) => app.inject({
    method: "POST", url: "/api/sessions/pas-1/intervene",
    payload: { text: "hello", user: "operator", ...(attachmentPaths === undefined ? {} : { attachmentPaths }) },
  });
  return { app, registry, router, bridge, handoff, sent, updates, intervene, uploadedPath };
}

describe("chat to a resting PAS whose default model runs on another node", () => {
  it("moves the session to the saved run node and delivers the message there", async () => {
    const h = setup();

    const response = await h.intervene();

    expect(response.statusCode).toBe(200);
    expect(h.updates[0]).toMatchObject({
      sessionId: "pas-1", nodeId: "node-b", modelPreset: "codex-next", reasoningEffort: "medium", claudeSessionId: null,
      metadata: expect.arrayContaining([expect.objectContaining({
        type: "persistent_generation",
        value: expect.objectContaining({ pending: expect.objectContaining({ target_node_id: "node-b", target_reasoning_effort: "medium" }) }),
      })]),
    });
    expect(h.registry.findSessionOwner("pas-1")?.nodeId).toBe("node-b");
    expect(h.sent.get("node-b")).toEqual([expect.objectContaining({ type: "intervene", agentSessionId: "pas-1" })]);
    expect(h.sent.get("node-a")).toEqual([]);
    await h.app.close();
  });

  it("hands the run node a file uploaded on the node the session left", async () => {
    const h = setup();

    const response = await h.intervene([h.uploadedPath]);

    expect(response.statusCode).toBe(200);
    expect(h.sent.get("node-b")).toEqual([expect.objectContaining({
      type: "intervene",
      attachment_ids: ["file-123"],
      attachment_bindings: [{ attachment_id: "file-123", node_id: "node-a", path: h.uploadedPath }],
    })]);
    await h.app.close();
  });

  it("leaves the session where it is when the run node lacks its profile, it is still running or it works in a worktree", async () => {
    for (const input of [{ profileOnNodeB: false }, { status: "running" }, { worktreeId: "worktree-a" }]) {
      const h = setup(input);

      const response = await h.intervene();

      expect(response.statusCode).toBe(200);
      expect(h.updates).toEqual([]);
      expect(h.sent.get("node-a")).toEqual([expect.objectContaining({ type: "intervene", agentSessionId: "pas-1" })]);
      expect(h.sent.get("node-b")).toEqual([]);
      await h.app.close();
    }
  });

  it("moves a resting PAS to its saved run node before claiming and sending a pas.node_alerts intervention", async () => {
    const h = setup();
    const deliveryId = "11111111-1111-4111-8111-111111111111";
    const row = {
      delivery_id: deliveryId,
      target_session_id: "pas-1",
      state: "pending",
      aggregate_state: "pending",
      payload_hash: "hash",
      attempt_count: 0,
    };
    const calls: string[] = [];
    const repository = {
      get: vi.fn(async () => row as never),
      claimAttemptForTarget: vi.fn(async () => {
        calls.push("claim");
        return { ...row, state: "claimed", attempt_count: 1 } as never;
      }),
      register: vi.fn(),
      beginDispatch: vi.fn(),
      markQueued: vi.fn(),
      markUncertain: vi.fn(),
    };
    const moveToPersistentRunNode = vi.fn(async (sessionId: string) => {
      calls.push("move");
      await movePersistentSessionToRunNode(h.handoff, sessionId);
    });

    const response = await sendDurableRegisteredIntervention({
      router: h.router,
      bridge: h.bridge,
      deliveryRepositoryProvider: async () => repository,
      moveToPersistentRunNode,
      warn: () => {},
    } as never, {
      type: "intervene",
      agentSessionId: "pas-1",
      text: "노드 CPU 경고",
      user: "system",
      delivery_id: deliveryId,
      delivery_intent: "durable_next_turn",
      source: "automation",
    });

    expect(response.status).toBe(200);
    expect(moveToPersistentRunNode).toHaveBeenCalledTimes(1);
    expect(moveToPersistentRunNode).toHaveBeenCalledWith("pas-1");
    expect(calls).toEqual(["move", "claim"]);
    expect(h.registry.findSessionOwner("pas-1")?.nodeId).toBe("node-b");
    expect(h.sent.get("node-b")).toEqual([expect.objectContaining({ type: "intervene", agentSessionId: "pas-1" })]);
    expect(h.sent.get("node-a")).toEqual([]);
    await h.app.close();
  });

  it("does not move a resting PAS for other intervention target bindings", async () => {
    const h = setup();
    const moveToPersistentRunNode = vi.fn((sessionId: string) => movePersistentSessionToRunNode(h.handoff, sessionId));

    const response = await executeInterveneCommand({
      router: h.router,
      bridge: h.bridge,
      moveToPersistentRunNode,
    } as never, {
      type: "intervene",
      agentSessionId: "pas-1",
      text: "다른 알림",
      user: "system",
    });

    expect(response.status).toBe(200);
    expect(moveToPersistentRunNode).not.toHaveBeenCalled();
    expect(h.registry.findSessionOwner("pas-1")?.nodeId).toBe("node-a");
    expect(h.sent.get("node-a")).toEqual([expect.objectContaining({ type: "intervene", agentSessionId: "pas-1" })]);
    expect(h.sent.get("node-b")).toEqual([]);
    await h.app.close();
  });
});
