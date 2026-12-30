import { EMPTY_MODEL_CATALOG } from "@soulstream/model-catalog";
import { describe, expect, it, vi } from "vitest";

import {
  InMemoryNodeRegistry,
  PerNodeSessionCache,
  SessionCommandRouter,
  SessionRouteNoAvailableNodesError,
  SessionRouteNodeUnavailableError,
  SessionRouteSessionOwnerMissingError,
  loadContractFixtures,
  type AgentProfileRecord,
  type CreateSessionNodeCommandPayload,
  type NodeRegistrationPayload,
  type RespondNodeCommandPayload,
} from "../src/index.js";

describe("Session command router primitive", () => {
  const fixtures = loadContractFixtures();
  const reconnect = fixtures.fakeNodeReconnect;
  const upstream = fixtures.upstreamWsWire;

  function createRegistry(nowMs = 1_700_000_000_000): {
    registry: InMemoryNodeRegistry;
    sessionCache: PerNodeSessionCache;
  } {
    const sessionCache = new PerNodeSessionCache();
    const registry = new InMemoryNodeRegistry({
      sessionCache,
      nowMs: () => nowMs,
      requestIdGenerator: ({ sequence, commandType, nowMs }) =>
        `router-${commandType}-${sequence}-${nowMs}`,
    });
    return { registry, sessionCache };
  }

  function registerNode(
    registry: InMemoryNodeRegistry,
    nodeId: string,
  ): string {
    const connectionId = registry.registerNode({
      ...(reconnect.registration as NodeRegistrationPayload),
      node_id: nodeId,
    }).node.connectionId;
    registry.receiveNodeMessage(nodeId, {
      type: "runner_inventory",
      running_session_ids: [],
    });
    return connectionId;
  }

  const dbProfile: AgentProfileRecord = {
    agentId: "fake-agent",
    name: "DB Agent",
    atomContexts: [],
    contextBundles: [],
    defaultPreset: "db-preset",
    aliases: [{ id: "db-alias", default_preset: "alias-preset" }],
    allowedTools: null,
    disallowedTools: null,
    claudePermissionMode: null,
    hasPortrait: false,
    portrait: null,
    version: 1,
    createdAt: "2026-08-07T00:00:00.000Z",
    updatedAt: "2026-08-07T00:00:00.000Z",
  };

  async function createExistingSession(
    registry: InMemoryNodeRegistry,
    nodeId: string,
  ): Promise<void> {
    const command = registry.createCommand(
      nodeId,
      reconnect.command as CreateSessionNodeCommandPayload,
    );
    registry.receiveNodeMessage(nodeId, {
      type: "session_created",
      session: { agent_session_id: "sess-contract", status: "running" },
    });
    registry.receiveNodeMessage(nodeId, {
      ...reconnect.ack,
      requestId: command.requestId,
    });
    await expect(command.result).resolves.toMatchObject({
      type: "session_created",
      agentSessionId: "sess-contract",
    });
  }

  it("projects the destination folder before the session row exists", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "local");
    const resolveExecutionTier = vi.fn(async () => "full" as const);
    const router = new SessionCommandRouter({registry, resolveExecutionTier});
    await router.selectLaunchNode({}, "reserved", { folderId: "home", caller_session_id: "caller" });
    expect(resolveExecutionTier).toHaveBeenCalledWith("reserved",
      expect.objectContaining({ folderId: "home", callerSessionId: "caller" }), undefined, true);
  });

  it("preserves Python registration order when equally loaded nodes are compatible", () => {
    const { registry } = createRegistry();
    registerNode(registry, "z-node");
    registerNode(registry, "a-node");
    const router = new SessionCommandRouter({ registry });

    const routed = router.createSession({
      type: "create_session",
      agentSessionId: "new-session",
      prompt: "hello",
    });

    expect(routed.node.nodeId).toBe("z-node");
    expect(routed.command.message).toMatchObject({
      type: "create_session",
      agentSessionId: "new-session",
      prompt: "hello",
      requestId: "router-create_session-1-1700000000000",
    });
    expect(registry.getConnectedNode("z-node")).toMatchObject({
      pendingCommandCount: 1,
    });
    expect(registry.getConnectedNode("a-node")).toMatchObject({
      pendingCommandCount: 0,
    });
  });

  it("fails closed or selects only nodes advertising both worktree session capabilities", () => {
    const { registry } = createRegistry();
    registerNode(registry, "legacy-node");
    registry.registerNode({
      ...(reconnect.registration as NodeRegistrationPayload),
      node_id: "worktree-node",
      capabilities: {
        ...((reconnect.registration as NodeRegistrationPayload).capabilities ?? {}),
        worktree_mcp_v1: true,
        register_session_with_worktree_v1: true,
      },
    });
    registry.receiveNodeMessage("worktree-node", {
      type: "runner_inventory",
      running_session_ids: [],
    });
    const router = new SessionCommandRouter({ registry });

    expect(() => router.createSession({
      type: "create_session",
      agentSessionId: "worktree-session",
      prompt: "pwd",
      worktree_id: "worktree-1",
    })).toThrowError(/nodeId is required/);

    const routed = router.createSession({
      type: "create_session",
      agentSessionId: "worktree-session-explicit",
      prompt: "pwd",
      nodeId: "worktree-node",
      worktree_id: "worktree-1",
    });
    expect(routed.node.nodeId).toBe("worktree-node");

    expect(() => router.createSession({
      type: "create_session",
      agentSessionId: "legacy-worktree-session",
      prompt: "pwd",
      nodeId: "legacy-node",
      worktree_id: "worktree-1",
    })).toThrowError(/does not support worktree-bound sessions/);
  });

  it("keeps the alias default preset when selecting again with account scopes", async () => {
    const { registry } = createRegistry();
    registry.registerNode({
      type: "node_register",
      node_id: "db-node",
      capabilities: { runner_inventory_v1: true, max_concurrent: 8 },
      agents: [{ id: "fake-agent", name: "YAML Agent", backend: "codex" }],
      supported_backends: ["codex"],
      model_presets: [
        { id: "db-preset", backend: "codex", available: true },
        { id: "alias-preset", backend: "codex", available: true },
      ],
    });
    registry.receiveNodeMessage("db-node", { type: "runner_inventory", running_session_ids: [] });
    const resolveExecutionTier = vi.fn(async () => ({
      tier: "full" as const,
      steeringNextTurn: false,
      backend: "codex",
      accounts: {
        scopes: { claude: { kind: "all" }, codex: { kind: "all" }, antigravity: { kind: "all" } } as const,
        customEndpoint: () => false,
        reportDenied: vi.fn(),
      },
    }));
    const router = new SessionCommandRouter({
      registry,
      agentProfiles: () => [dbProfile],
      resolveExecutionTier,
    });

    await expect(router.selectLaunchNode({ profileId: "db-alias" }, "alias-session", {}))
      .resolves.toMatchObject({ profileId: "fake-agent", modelPresetId: "alias-preset" });
    expect(resolveExecutionTier).toHaveBeenCalledOnce();
  });

  it("uses DB aliases and default presets over the node YAML registration", () => {
    const { registry } = createRegistry();
    registry.registerNode({
      ...(reconnect.registration as NodeRegistrationPayload),
      node_id: "db-node",
      agents: [{
        id: "fake-agent",
        name: "YAML Agent",
        backend: "codex",
        default_preset: "yaml-preset",
        aliases: ["yaml-alias"],
      }],
      supported_backends: ["codex"],
      model_presets: [
        { id: "yaml-preset", backend: "codex", available: true },
        { id: "db-preset", backend: "codex", available: true },
        { id: "alias-preset", backend: "codex", available: true },
      ],
    });
    registry.receiveNodeMessage("db-node", {
      type: "runner_inventory",
      running_session_ids: [],
    });
    const router = new SessionCommandRouter({
      registry,
      agentProfiles: () => [dbProfile],
    });

    const canonical = router.createSession({
      type: "create_session",
      agentSessionId: "canonical-session",
      prompt: "hello",
      profile: "fake-agent",
    });
    const alias = router.createSession({
      type: "create_session",
      agentSessionId: "alias-session",
      prompt: "hello",
      profile: "db-alias",
    });

    expect(canonical.command.message).toMatchObject({
      profile: "fake-agent",
      model_preset: "db-preset",
    });
    expect(alias.command.message).toMatchObject({
      profile: "fake-agent",
      model_preset: "alias-preset",
    });
    expect(() => router.createSession({
      type: "create_session",
      agentSessionId: "stale-yaml-alias-session",
      prompt: "hello",
      profile: "yaml-alias",
    })).toThrowError(/not registered/);
  });

  it("routes respond to the fresh connected owner and preserves inputRequestId separately", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "fake-node");
    await createExistingSession(registry, "fake-node");
    const router = new SessionCommandRouter({ registry });

    const routed = await router.respond({
      type: "respond",
      agentSessionId: upstream.outbound.respond.agentSessionId,
      inputRequestId: upstream.outbound.respond.inputRequestId,
      answers: upstream.outbound.respond.answers,
    });

    expect(routed.node.nodeId).toBe("fake-node");
    expect(routed.command.message).toMatchObject({
      type: "respond",
      agentSessionId: "sess-contract",
      inputRequestId: "input-req-contract",
      answers: { choice: "yes" },
      requestId: "router-respond-2-1700000000000",
    });
    expect(routed.command.message.requestId).not.toBe(
      routed.command.message.inputRequestId,
    );
  });

  it("routes persistent instruction commands by agentSessionId", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "fake-node");
    await createExistingSession(registry, "fake-node");
    const router = new SessionCommandRouter({ registry });

    const routed = await router.routeExistingSessionPendingCommand({
      type: "apply_persistent_session_instructions",
      agentSessionId: "sess-contract",
      origin: "extracted",
      ops: [{ op: "add", text: "항상 간결하게 답한다.", source_turns: ["T1"], source_event_ids: [10] }],
    });

    expect(routed.node.nodeId).toBe("fake-node");
    expect(routed.command.message).toMatchObject({
      type: "apply_persistent_session_instructions",
      agentSessionId: "sess-contract",
      origin: "extracted",
      ops: [{ op: "add", text: "항상 간결하게 답한다." }],
    });
    expect(routed.command.message).not.toHaveProperty("session_id");
  });

  it("keeps subscribe_events fire-and-forget and leaves no pending entry", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "fake-node");
    await createExistingSession(registry, "fake-node");
    const router = new SessionCommandRouter({ registry });

    const routed = await router.subscribeEvents({
      type: "subscribe_events",
      agentSessionId: upstream.outbound.subscribeEvents.agentSessionId,
      subscribeId: upstream.outbound.subscribeEvents.subscribeId,
    });

    expect(routed.node.nodeId).toBe("fake-node");
    expect(routed.command).toEqual({
      fireAndForget: true,
      message: {
        type: "subscribe_events",
        agentSessionId: "sess-contract",
        subscribeId: "<uuid>",
      },
    });
    expect(registry.getConnectedNode("fake-node")).toMatchObject({
      pendingCommandCount: 0,
    });
  });

  it("rescues a timed-out create only when the durable execution owner matches the selected node", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "selected-node");
    const findRescuableSessionOwnerNodeId = vi.fn(async (agentSessionId: string) => {
      if (agentSessionId === "registered-session") return "selected-node";
      if (agentSessionId === "wrong-node-session") return "other-node";
      return null;
    });
    const router = new SessionCommandRouter({
      registry,
      findRescuableSessionOwnerNodeId,
    });

    await expect(router.waitForCreatedSession(
      "registered-session",
      "selected-node",
      { timeoutMs: 50 },
    )).resolves.toBe(true);
    await expect(router.waitForCreatedSession(
      "wrong-node-session",
      "selected-node",
      { timeoutMs: 20 },
    )).resolves.toBe(false);
    await expect(router.waitForCreatedSession(
      "missing-session",
      "selected-node",
      { timeoutMs: 20 },
    )).resolves.toBe(false);
    expect(findRescuableSessionOwnerNodeId.mock.calls).toEqual([
      ["registered-session"],
      ["wrong-node-session"],
      ["missing-session"],
    ]);
  });

  it("does not hide a durable owner lookup failure during timeout reconciliation", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "selected-node");
    const router = new SessionCommandRouter({
      registry,
      findRescuableSessionOwnerNodeId: async () => {
        throw new Error("database unavailable");
      },
    });

    await expect(router.waitForCreatedSession(
      "unknown-session",
      "selected-node",
      { timeoutMs: 50 },
    )).rejects.toThrow("database unavailable");
  });

  it("bounds a never-resolving durable lookup inside the total reconcile budget", async () => {
    vi.useFakeTimers();
    try {
      const { registry } = createRegistry();
      registerNode(registry, "selected-node");
      const findRescuableSessionOwnerNodeId = vi.fn(
        async () => await new Promise<string | null>(() => undefined),
      );
      const router = new SessionCommandRouter({
        registry,
        findRescuableSessionOwnerNodeId,
      });

      let settled = false;
      const reconciliation = router.waitForCreatedSession(
        "stalled-lookup-session",
        "selected-node",
        { timeoutMs: 5_000 },
      ).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      await expect(reconciliation).resolves.toBe(false);
      expect(findRescuableSessionOwnerNodeId).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes an expired cache entry through the durable session owner", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "durable-node");
    const findSessionOwnerNodeId = vi.fn(async (agentSessionId: string) =>
      agentSessionId === "expired-session" ? "durable-node" : null
    );
    const router = new SessionCommandRouter({
      registry,
      findSessionOwnerNodeId,
    });

    const routed = await router.respond({
      type: "respond",
      agentSessionId: "expired-session",
      inputRequestId: "input-req-contract",
      answers: { choice: "yes" },
    });

    expect(findSessionOwnerNodeId).toHaveBeenCalledWith("expired-session");
    expect(routed.node.nodeId).toBe("durable-node");
    expect(routed.command.message).toMatchObject({
      type: "respond",
      agentSessionId: "expired-session",
      inputRequestId: "input-req-contract",
      answers: { choice: "yes" },
    });
  });

  it("routes a stale cache entry through the connected durable session owner", async () => {
    const { registry } = createRegistry();
    const firstConnectionId = registerNode(registry, "cached-node");
    await createExistingSession(registry, "cached-node");
    const findSessionOwnerNodeId = vi.fn(async (agentSessionId: string) =>
      agentSessionId === "sess-contract" ? "durable-node" : null
    );
    const router = new SessionCommandRouter({
      registry,
      findSessionOwnerNodeId,
    });

    expect(registry.disconnectNode("cached-node", "network close")).toMatchObject({
      type: "node_unregistered",
      connectionId: firstConnectionId,
    });
    registerNode(registry, "cached-node");
    const durableConnectionId = registerNode(registry, "durable-node");

    const routed = await router.respond({
      type: "respond",
      agentSessionId: "sess-contract",
      inputRequestId: "input-req-contract",
      answers: { choice: "yes" },
    });

    expect(findSessionOwnerNodeId).toHaveBeenCalledWith("sess-contract");
    expect(routed.node).toMatchObject({
      nodeId: "durable-node",
      connectionId: durableConnectionId,
    });
  });

  it("routes through the durable owner when a fresh cache entry names another node", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "cached-node");
    await createExistingSession(registry, "cached-node");
    const durableConnectionId = registerNode(registry, "durable-node");
    const findSessionOwnerNodeId = vi.fn(async (agentSessionId: string) =>
      agentSessionId === "sess-contract" ? "durable-node" : null
    );
    const router = new SessionCommandRouter({
      registry,
      findSessionOwnerNodeId,
    });

    const routed = await router.respond({
      type: "respond",
      agentSessionId: "sess-contract",
      inputRequestId: "input-req-contract",
      answers: { choice: "yes" },
    });

    expect(findSessionOwnerNodeId).toHaveBeenCalledWith("sess-contract");
    expect(routed.node).toMatchObject({
      nodeId: "durable-node",
      connectionId: durableConnectionId,
    });
  });

  it("falls back to the fresh cache owner when the database has no session row", async () => {
    const { registry } = createRegistry();
    const cachedConnectionId = registerNode(registry, "cached-node");
    await createExistingSession(registry, "cached-node");
    const findSessionOwnerNodeId = vi.fn(async () => null);
    const router = new SessionCommandRouter({
      registry,
      findSessionOwnerNodeId,
    });

    const routed = await router.subscribeEvents({
      type: "subscribe_events",
      agentSessionId: upstream.outbound.subscribeEvents.agentSessionId,
      subscribeId: upstream.outbound.subscribeEvents.subscribeId,
    });

    expect(findSessionOwnerNodeId).toHaveBeenCalledWith("sess-contract");
    expect(routed.node).toMatchObject({
      nodeId: "cached-node",
      connectionId: cachedConnectionId,
    });
  });

  it("reports the durable owner node as unavailable when a stale cache entry cannot route to it", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "cached-node");
    await createExistingSession(registry, "cached-node");
    registry.disconnectNode("cached-node", "network close");
    registerNode(registry, "cached-node");
    const router = new SessionCommandRouter({
      registry,
      findSessionOwnerNodeId: async () => "offline-durable-node",
    });

    await expect(
      router.respond({
        type: "respond",
        agentSessionId: "sess-contract",
        inputRequestId: "input-req-contract",
        answers: {},
      }),
    ).rejects.toMatchObject({
      name: "SessionRouteNodeUnavailableError",
      code: "NODE_UNAVAILABLE",
      agentSessionId: "sess-contract",
      nodeId: "offline-durable-node",
    });
  });

  it("reports a missing durable owner when a stale cache entry has no database row", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "cached-node");
    await createExistingSession(registry, "cached-node");
    registry.disconnectNode("cached-node", "network close");
    registerNode(registry, "cached-node");
    const router = new SessionCommandRouter({
      registry,
      findSessionOwnerNodeId: async () => null,
    });

    await expect(
      router.respond({
        type: "respond",
        agentSessionId: "sess-contract",
        inputRequestId: "input-req-contract",
        answers: {},
      }),
    ).rejects.toMatchObject({
      name: "SessionRouteSessionOwnerMissingError",
      code: "SESSION_OWNER_MISSING",
      agentSessionId: "sess-contract",
    });
  });

  it("uses explicit error types for no node, missing owner, and unavailable owner", async () => {
    const { registry, sessionCache } = createRegistry();
    const router = new SessionCommandRouter({
      registry,
      findSessionOwnerNodeId: async (agentSessionId) => {
        if (agentSessionId === "offline-durable-session") return "offline-node";
        if (agentSessionId === "ghost-session") return "ghost-node";
        return null;
      },
    });

    expect(() =>
      router.createSession({
        type: "create_session",
        agentSessionId: "new-session",
        prompt: "hello",
      }),
    ).toThrow(SessionRouteNoAvailableNodesError);
    await expect(
      router.respond({
        type: "respond",
        agentSessionId: "missing-session",
        inputRequestId: "input-req-contract",
        answers: {},
      }),
    ).rejects.toThrow(SessionRouteSessionOwnerMissingError);
    await expect(
      router.respond({
        type: "respond",
        agentSessionId: "offline-durable-session",
        inputRequestId: "input-req-contract",
        answers: {},
      }),
    ).rejects.toThrow(SessionRouteNodeUnavailableError);

    registerNode(registry, "fresh-node");
    await createExistingSession(registry, "fresh-node");
    registry.disconnectNode("fresh-node", "network close");

    sessionCache.replaceNodeSessions({
      nodeId: "ghost-node",
      connectionId: "ghost-node:1",
      sessions: [
        {
          agentSessionId: "ghost-session",
          status: "running",
          last_event_id: 1,
        },
      ],
      nowMs: 1_700_000_000_000,
    });

    await expect(
      router.respond({
        type: "respond",
        agentSessionId: "ghost-session",
        inputRequestId: "input-req-contract",
        answers: {},
      }),
    ).rejects.toThrow(SessionRouteNodeUnavailableError);
  });

  it("uses the durable owner when a fresh cache entry belongs to an older connection", async () => {
    const { registry, sessionCache } = createRegistry();
    const activeConnectionId = registerNode(registry, "fresh-node");
    sessionCache.replaceNodeSessions({
      nodeId: "fresh-node",
      connectionId: "old-connection",
      sessions: [{ agent_session_id: "sess-contract", status: "running" }],
      nowMs: 1_700_000_000_000,
    });
    const router = new SessionCommandRouter({
      registry,
      findSessionOwnerNodeId: async () => "fresh-node",
    });

    const routed = await router.subscribeEvents({
      type: "subscribe_events",
      agentSessionId: upstream.outbound.subscribeEvents.agentSessionId,
      subscribeId: upstream.outbound.subscribeEvents.subscribeId,
    });

    expect(routed.node.connectionId).toBe(activeConnectionId);
  });

  it("does not leave pending entries when command creation rejects an invalid payload", async () => {
    const { registry } = createRegistry();
    registerNode(registry, "fake-node");
    await createExistingSession(registry, "fake-node");
    const router = new SessionCommandRouter({ registry });

    await expect(
      router.respond({
        type: "respond",
        agentSessionId: "sess-contract",
        inputRequestId: "input-req-contract",
        answers: {},
        requestId: "input-req-contract",
      } as unknown as RespondNodeCommandPayload),
    ).rejects.toThrow(
      "requestId is reserved for node command correlation; use inputRequestId",
    );
    expect(registry.getConnectedNode("fake-node")).toMatchObject({
      pendingCommandCount: 0,
    });
  });
});

it("checks account permission before worker support and sandbox isolation", async () => {
  const registry = new InMemoryNodeRegistry();
  registry.registerNode({type:"node_register", node_id:"local", supported_backends:["claude","codex","antigravity"]});
  const node = registry.getConnectedNode("local")!;
  const payload = {type:"ensure_session_running", agentSessionId:"test"};
  const run = (backend:string, scope:import("@soulstream/wire-schema/account-scope").AccountScope, admin=false, custom=false) =>
    new SessionCommandRouter({registry, resolveExecutionTier:async () => ({
      backend, tier:admin ? "full" : "restricted", steeringNextTurn:false,
      accounts:{scopes:{claude:scope,codex:scope,antigravity:scope}, customEndpoint:()=>custom, reportDenied:vi.fn()},
    })}).prepareExecutionCommand(node,payload);
  node.capabilities.non_admin_sandbox_v1 = true;
  const except = {kind:"all_except" as const, deniedAccountIds:["b"]};
  const list = {kind:"accounts" as const, accountIds:["a"]};
  for (const scope of [except,list]) {
    await expect(run("claude",scope)).rejects.toMatchObject({code:"WORKER_ACCOUNT_SCOPE_UNSUPPORTED"});
  }
  await expect(run("claude",except,false,true)).resolves.toBeDefined();
  await expect(run("claude",list,false,true)).rejects.toMatchObject({code:"BACKEND_ACCOUNT_USE_DENIED"});
  await expect(run("claude",{kind:"all"})).resolves.toBeDefined();
  for (const backend of ["claude","codex","antigravity"]) {
    await expect(run(backend,{kind:"all"},true)).resolves.toBeDefined();
  }
  node.capabilities.account_scope_v1 = true;
  for (const backend of ["codex","antigravity"]) {
    await expect(run(backend,{kind:"accounts",accountIds:["node:other"]})).rejects.toMatchObject({code:"BACKEND_ACCOUNT_USE_DENIED"});
    await expect(run(backend,{kind:"accounts",accountIds:["node:local"]})).rejects.toMatchObject({
      code:"SESSION_ISOLATION_UNAVAILABLE",message:expect.stringMatching(/permission.*sandbox/),
    });
  }
});

it.each([
  ["BACKEND_ACCOUNT_USE_DENIED", 403],
  ["WORKER_ACCOUNT_SCOPE_UNSUPPORTED", 503],
  ["NODE_UNAVAILABLE", 200],
] as const)("handles durable intervention failure %s", async (code, status) => {
  const { executeInterveneCommand } = await import("../src/session/session_action_command_errors.js");
  const { SessionCommandRouteError } = await import("../src/session/session_command_router.js");
  const settle = vi.fn();
  const error = new SessionCommandRouteError({code, message:"Dispatch failed"});
  const response = await executeInterveneCommand({
    router:{routeExistingSessionPendingCommand:async()=>({})} as never,
    bridge:{sendPendingCommand:async()=>{throw error;}} as never,
  },{type:"intervene",agentSessionId:"s",user:"sender",text:"hi"},"rejected",settle);
  if (code === "NODE_UNAVAILABLE") {
    expect(response).toMatchObject({status:200, body:{outcome:"queued"}});
    expect(settle).not.toHaveBeenCalled();
    return;
  }
  expect(response).toMatchObject({status,body:{error:{code:error.code}}});
  expect(settle).toHaveBeenCalledExactlyOnceWith({resumeRejected:error.message});
});

describe("Claude endpoint environment precedence", () => {
  const pool = { id: "pool", label: "Pool", backend: "claude" as const, model: "claude-test" };
  const env = { ANTHROPIC_BASE_URL: "https://example.test" };
  const presets = [pool, { ...pool, id: "empty", env: {} }, { ...pool, id: "custom", env },
    { ...pool, id: "kimi", provider: "kimi" as const }];

  it("uses only the resolved preset environment for selected, stored and default presets", async () => {
    const { claudeEndpointClassifier } = await import("../src/production.js");
    const profile = { env, defaultPreset: "custom" };
    const selected = claudeEndpointClassifier(presets, EMPTY_MODEL_CATALOG, profile, "custom");
    expect(selected("local", "pool")).toBe(false);
    expect(selected("local", "empty")).toBe(false);
    expect(claudeEndpointClassifier(presets, EMPTY_MODEL_CATALOG, profile, "pool")("local")).toBe(false);
    expect(claudeEndpointClassifier(presets, EMPTY_MODEL_CATALOG, { env, defaultPreset: "pool" })("local")).toBe(false);
  });

  it("uses profile environment without a preset and honors preset endpoints and Kimi", async () => {
    const { claudeEndpointClassifier } = await import("../src/production.js");
    const plain = claudeEndpointClassifier(presets, EMPTY_MODEL_CATALOG, { defaultPreset: null });
    expect(plain("local")).toBe(false);
    expect(plain("local", "custom")).toBe(true);
    expect(plain("local", "kimi")).toBe(true);
    expect(claudeEndpointClassifier(presets, EMPTY_MODEL_CATALOG, { env, defaultPreset: null })("local")).toBe(true);
  });

  it("uses a literal model ahead of the default, while keeping explicit and stored presets", async () => {
    const { claudeEndpointClassifier } = await import("../src/production.js");
    const catalog = { ...EMPTY_MODEL_CATALOG, presets: [{ ...presets[3]!, model: "kimi-literal" }] };
    const profile = { defaultPreset: "custom" };
    const literal = claudeEndpointClassifier(presets, catalog, profile, null, "claude-test");
    expect(literal("local")).toBe(false);
    expect(literal("local", "custom")).toBe(true);
    expect(claudeEndpointClassifier(presets, catalog, profile, "custom", "claude-test")("local")).toBe(true);
    expect(claudeEndpointClassifier(presets, catalog, profile, null, "kimi-literal")("local")).toBe(true);
  });

  it("checks literal models on create, existing dispatch and turn access", async () => {
    const { claudeEndpointClassifier } = await import("../src/production.js");
    const { requireWorkerScope } = await import("../src/session/session_command_router.js");
    const registry = new InMemoryNodeRegistry();
    registry.registerNode({
      type: "node_register", node_id: "local", supported_backends: ["claude"],
      agents: [{ id: "profile", name: "Profile", backend: "claude" }],
    });
    const node = registry.getConnectedNode("local")!;
    node.capabilities.non_admin_sandbox_v1 = true;
    const model = "claude-test";
    const makeAccounts = (literalModel?: string) => ({
      scopes,
      customEndpoint: claudeEndpointClassifier(presets, EMPTY_MODEL_CATALOG, profile, null, literalModel),
      reportDenied: vi.fn(),
    });
    let profile: { defaultPreset: string; env?: Record<string, string> } = { defaultPreset: "custom" };
    const scopes: import("../src/session/session_command_router.js").ExecutionAccounts["scopes"] = {
      claude: { kind: "all_except", deniedAccountIds: ["b"] },
      codex: { kind: "all" },
      antigravity: { kind: "all" },
    };
    const router = new SessionCommandRouter({ registry, resolveExecutionTier: async (_id, launch) => ({
      tier: "restricted", backend: "claude", steeringNextTurn: false,
      accounts: makeAccounts(launch ? launch.model : model),
    }) });
    const create = () => router.prepareExecutionCommand(node, { type: "create_session", agentSessionId: "s", profile: "profile", model });
    const unsupported = { code: "WORKER_ACCOUNT_SCOPE_UNSUPPORTED" };
    await expect(create()).rejects.toMatchObject(unsupported);
    await expect(router.prepareExecutionCommand(node, { type: "intervene", agentSessionId: "s" }))
      .rejects.toMatchObject(unsupported);
    expect(() => requireWorkerScope(makeAccounts(model), "claude", node)).toThrow(expect.objectContaining(unsupported));

    node.capabilities.account_scope_v1 = true;
    profile = { defaultPreset: "pool", env };
    scopes.claude = { kind: "accounts", accountIds: ["a"] };
    await expect(create()).rejects.toMatchObject({ code: "BACKEND_ACCOUNT_USE_DENIED" });
  });

  it("enforces pool limits at dispatch and turn access despite a profile endpoint", async () => {
    const { claudeEndpointClassifier } = await import("../src/production.js");
    const { requireWorkerScope, sessionCommandRouteErrorResponse } = await import("../src/session/session_command_router.js");
    const registry = new InMemoryNodeRegistry();
    registry.registerNode({ type: "node_register", node_id: "local", supported_backends: ["claude"] });
    const node = registry.getConnectedNode("local")!;
    node.capabilities.non_admin_sandbox_v1 = true;
    const accounts: import("../src/session/session_command_router.js").ExecutionAccounts = {
      scopes: { claude: { kind: "all_except", deniedAccountIds: ["b"] }, codex: { kind: "all" }, antigravity: { kind: "all" } },
      customEndpoint: claudeEndpointClassifier(presets, EMPTY_MODEL_CATALOG, { env, defaultPreset: null }, "pool"),
      reportDenied: vi.fn(),
    };
    const router = new SessionCommandRouter({ registry, resolveExecutionTier: async () => ({
      tier: "restricted", backend: "claude", steeringNextTurn: false, accounts,
    }) });
    const dispatch = () => router.prepareExecutionCommand(node, { type: "intervene", agentSessionId: "s" });
    const refusal = { status: 503, body: { error: { code: "WORKER_ACCOUNT_SCOPE_UNSUPPORTED" } } };
    expect(await dispatch().catch(sessionCommandRouteErrorResponse)).toMatchObject(refusal);
    expect(await Promise.resolve().then(() => requireWorkerScope(accounts, "claude", node))
      .catch(sessionCommandRouteErrorResponse)).toMatchObject(refusal);
    node.capabilities.account_scope_v1 = true;
    accounts.scopes.claude = { kind: "accounts", accountIds: ["a"] };
    await expect(dispatch()).resolves.toMatchObject({ required_execution_tier: "restricted" });
  });
});

it("holds narrower steering for restricted execution", async () => {
  const { steeringNextTurn } = await import("../src/session/session_command_router.js");
  const teammate = [{ kind: "user" as const, userId: "teammate" }];
  expect(steeringNextTurn(true, "session", "member", teammate)).toBe(true);
  expect(steeringNextTurn(true, "session", "admin", teammate)).toBe(true);
  expect(steeringNextTurn(true, "session", "teammate", teammate)).toBe(false);
  expect(steeringNextTurn(false, "session", "admin", [{ kind: "user", userId: "admin2" }])).toBe(false);
});

describe("SessionCommandRouter node concurrency saturation", () => {
  function createRegistry(nowMs = 1_700_000_000_000): { registry: InMemoryNodeRegistry } {
    const sessionCache = new PerNodeSessionCache();
    const registry = new InMemoryNodeRegistry({
      sessionCache,
      nowMs: () => nowMs,
      requestIdGenerator: ({ sequence, commandType, nowMs }) =>
        `router-${commandType}-${sequence}-${nowMs}`,
    });
    return { registry };
  }

  function registerBareNode(
    registry: InMemoryNodeRegistry,
    nodeId: string,
    maxConcurrent: number,
    running: number,
  ): void {
    registry.registerNode({
      type: "node_register",
      node_id: nodeId,
      agents: [{ id: "fake-agent", backend: "codex" }],
      supported_backends: ["codex"],
      capabilities: { runner_inventory_v1: true, max_concurrent: maxConcurrent },
    });
    registry.receiveNodeMessage(nodeId, {
      type: "runner_inventory",
      running_session_ids: Array.from(
        { length: running },
        (_, index) => `${nodeId}-running-${index}`,
      ),
    });
  }

  it("reports saturated nodes and maps capacity exhaustion to 429 in createSession", () => {
    const { registry } = createRegistry();
    registerBareNode(registry, "node-full", 2, 2);
    const router = new SessionCommandRouter({ registry });

    expect(router.isNodeAtCapacity("node-full")).toBe(true);
    expect(router.isNodeAtCapacity("node-missing")).toBe(false);
    expect(() => router.createSession({
      type: "create_session",
      agentSessionId: "sess-blocked",
      prompt: "hello",
      profile: "fake-agent",
    })).toThrowError(expect.objectContaining({
      code: "NODE_CONCURRENCY_LIMIT",
      statusCode: 429,
    }));
  });

  it("reports resource overload as capacity even below the session limit", () => {
    const { registry } = createRegistry();
    const resources = (availableBytes: number, loadAvg1m: number) => ({
      collectedAt: "2026-12-26T00:00:00.000Z",
      cpu: { usagePercent: 50, cores: 4, loadAvg1m },
      memory: {
        usagePercent: 50,
        usedBytes: 8 * 1024 ** 3 - availableBytes,
        availableBytes,
        totalBytes: 8 * 1024 ** 3,
      },
      disk: null,
      diskQueue: null,
    });
    const registerNodeWithResources = (
      nodeId: string,
      nodeResources: ReturnType<typeof resources>,
    ) => {
      registry.registerNode({
        type: "node_register",
        node_id: nodeId,
        agents: [{ id: "fake-agent", backend: "codex" }],
        supported_backends: ["codex"],
        capabilities: { runner_inventory_v1: true, max_concurrent: 8 },
        resources: nodeResources,
      });
      registry.receiveNodeMessage(nodeId, {
        type: "runner_inventory",
        running_session_ids: [`${nodeId}-running-0`],
      });
    };
    registerNodeWithResources("node-cpu-overloaded", resources(4 * 1024 ** 3, 6));
    registerNodeWithResources("node-memory-low", resources(512 * 1024 ** 2, 1));
    registerNodeWithResources("node-resource-healthy", resources(2 * 1024 ** 3, 1));
    const router = new SessionCommandRouter({ registry });

    expect(router.isNodeAtCapacity("node-cpu-overloaded")).toBe(true);
    expect(router.isNodeAtCapacity("node-memory-low")).toBe(true);
    expect(router.isNodeAtCapacity("node-resource-healthy")).toBe(false);
    expect(router.isNodeAtCapacity("node-missing")).toBe(false);
  });

  it("reports CPU usage and load-per-core thresholds as capacity", () => {
    const { registry } = createRegistry();
    const registerNodeWithCpu = (
      nodeId: string,
      cpu: { usagePercent: number; cores: number; loadAvg1m: number },
    ) => {
      registry.registerNode({
        type: "node_register",
        node_id: nodeId,
        agents: [{ id: "fake-agent", backend: "codex" }],
        supported_backends: ["codex"],
        capabilities: { runner_inventory_v1: true, max_concurrent: 8 },
        resources: {
          collectedAt: "2026-12-26T00:00:00.000Z",
          cpu,
          memory: {
            usagePercent: 50,
            usedBytes: 4 * 1024 ** 3,
            availableBytes: 4 * 1024 ** 3,
            totalBytes: 8 * 1024 ** 3,
          },
          disk: null,
          diskQueue: null,
        },
      });
      registry.receiveNodeMessage(nodeId, {
        type: "runner_inventory",
        running_session_ids: [`${nodeId}-running-0`],
      });
    };
    registerNodeWithCpu("node-usage-limit", { usagePercent: 85, cores: 4, loadAvg1m: 0.4 });
    registerNodeWithCpu("node-load-limit", { usagePercent: 30, cores: 2, loadAvg1m: 2.0 });
    registerNodeWithCpu("node-below-limits", { usagePercent: 84, cores: 4, loadAvg1m: 3.6 });
    const router = new SessionCommandRouter({ registry });

    expect(router.isNodeAtCapacity("node-usage-limit")).toBe(true);
    expect(router.isNodeAtCapacity("node-load-limit")).toBe(true);
    expect(router.isNodeAtCapacity("node-below-limits")).toBe(false);
  });

  it("routes bypass_concurrency_limit payloads and createSession options to a saturated node", () => {
    const { registry } = createRegistry();
    registerBareNode(registry, "node-full", 2, 2);
    const router = new SessionCommandRouter({ registry });

    const viaPayload = router.createSession({
      type: "create_session",
      agentSessionId: "sess-bypass-payload",
      prompt: "hello",
      profile: "fake-agent",
      bypass_concurrency_limit: true,
    } as CreateSessionNodeCommandPayload);
    expect(viaPayload.node.nodeId).toBe("node-full");
    expect(viaPayload.command.message).toMatchObject({ bypass_concurrency_limit: true });

    const viaOption = router.createSession({
      type: "create_session",
      agentSessionId: "sess-bypass-option",
      prompt: "hello",
      profile: "fake-agent",
    }, { bypassConcurrencyLimit: true } as never);
    expect(viaOption.node.nodeId).toBe("node-full");
    expect(viaOption.command.message).toMatchObject({ bypass_concurrency_limit: true });
  });
});

describe("SessionCommandRouter least loaded candidate node", () => {
  function registryWithNodes(nodes: Array<{
    nodeId: string;
    maxConcurrent: number;
    running: number;
    resources?: { cores: number; loadAvg1m: number | null; availableBytes?: number; usagePercent?: number };
  }>): InMemoryNodeRegistry {
    const registry = new InMemoryNodeRegistry();
    for (const node of nodes) {
      const totalBytes = 8 * 1024 ** 3;
      const availableBytes = node.resources?.availableBytes ?? 4 * 1024 ** 3;
      registry.registerNode({
        type: "node_register",
        node_id: node.nodeId,
        agents: [{ id: "fake-agent", backend: "codex" }],
        supported_backends: ["codex"],
        capabilities: { runner_inventory_v1: true, max_concurrent: node.maxConcurrent },
        ...(node.resources ? { resources: {
          collectedAt: "2026-12-26T00:00:00.000Z",
          cpu: {
            usagePercent: node.resources.usagePercent ?? 50,
            cores: node.resources.cores,
            loadAvg1m: node.resources.loadAvg1m,
          },
          memory: { usagePercent: 50, usedBytes: totalBytes - availableBytes, availableBytes, totalBytes },
          disk: null,
          diskQueue: null,
        } } : {}),
      });
      registry.receiveNodeMessage(node.nodeId, {
        type: "runner_inventory",
        running_session_ids: Array.from({ length: node.running }, (_, index) => `${node.nodeId}-running-${index}`),
      });
    }
    return registry;
  }

  it("picks the least loaded candidate only inside the candidate list", () => {
    const registry = registryWithNodes([
      { nodeId: "worker-a", maxConcurrent: 8, running: 4 },
      { nodeId: "worker-b", maxConcurrent: 8, running: 1 },
      { nodeId: "worker-idle-outside", maxConcurrent: 8, running: 0 },
    ]);
    const router = new SessionCommandRouter({ registry });

    expect(router.pickLeastLoadedNode(["worker-a", "worker-b"])).toBe("worker-b");
  });

  it("prefers the candidate with lower cpu load per core at the same session ratio", () => {
    const registry = registryWithNodes([
      { nodeId: "worker-hot", maxConcurrent: 8, running: 1, resources: { cores: 2, loadAvg1m: 1.2 } },
      { nodeId: "worker-cool", maxConcurrent: 8, running: 1, resources: { cores: 2, loadAvg1m: 0.4 } },
    ]);
    const router = new SessionCommandRouter({ registry });

    expect(router.pickLeastLoadedNode(["worker-hot", "worker-cool"])).toBe("worker-cool");
  });

  it("excludes overloaded, saturated, and disconnected candidates and returns undefined when none remain", () => {
    const registry = registryWithNodes([
      { nodeId: "worker-overloaded", maxConcurrent: 8, running: 0, resources: { cores: 2, loadAvg1m: 3 } },
      { nodeId: "worker-full", maxConcurrent: 2, running: 2 },
      { nodeId: "worker-idle", maxConcurrent: 8, running: 0 },
    ]);
    const router = new SessionCommandRouter({ registry });

    expect(router.pickLeastLoadedNode(["worker-overloaded", "worker-full", "worker-missing"])).toBeUndefined();
    expect(router.pickLeastLoadedNode(["worker-overloaded", "worker-full", "worker-missing", "worker-idle"]))
      .toBe("worker-idle");
  });

  it("excludes candidates at or above the CPU usage and load-per-core thresholds", () => {
    const registry = registryWithNodes([
      {
        nodeId: "worker-usage-limit",
        maxConcurrent: 8,
        running: 1,
        resources: { cores: 4, loadAvg1m: 0.4, usagePercent: 85 },
      },
      {
        nodeId: "worker-load-limit",
        maxConcurrent: 8,
        running: 1,
        resources: { cores: 2, loadAvg1m: 2.0, usagePercent: 30 },
      },
      {
        nodeId: "worker-below-limits",
        maxConcurrent: 8,
        running: 1,
        resources: { cores: 4, loadAvg1m: 0.4, usagePercent: 40 },
      },
    ]);
    const router = new SessionCommandRouter({ registry });

    expect(router.pickLeastLoadedNode(["worker-usage-limit", "worker-load-limit"]))
      .toBeUndefined();
    expect(router.pickLeastLoadedNode(["worker-usage-limit", "worker-load-limit", "worker-below-limits"]))
      .toBe("worker-below-limits");
  });
});

it("honors explicit sandbox readiness before delivering to an existing session", async () => {
  const registry = new InMemoryNodeRegistry();
  const capabilities: Record<string, unknown> = { non_admin_sandbox_v1: true };
  registry.registerNode({ type: "node_register", node_id: "local", capabilities });
  const node = registry.getConnectedNode("local")!;
  const reportIsolationRefusal = vi.fn();
  let backend = "claude";
  let tier: "restricted" | "full" = "restricted";
  const router = new SessionCommandRouter({
    registry,
    reportIsolationRefusal,
    resolveExecutionTier: async () => ({ tier, backend, steeringNextTurn: false }),
  });
  const deliver = () => router.prepareExecutionCommand(node, { type: "intervene", agentSessionId: "test" });
  await expect(deliver()).resolves.toMatchObject({ required_execution_tier: "restricted" });

  node.capabilities.non_admin_sandbox_backends_v1 = [];
  await expect(deliver()).rejects.toMatchObject({ code: "SESSION_ISOLATION_UNAVAILABLE" });
  node.capabilities.non_admin_sandbox_backends_v1 = ["claude", "codex"];
  await expect(deliver()).resolves.toMatchObject({ required_execution_tier: "restricted" });
  backend = "codex";
  await expect(deliver()).rejects.toMatchObject({ code: "SESSION_ISOLATION_UNAVAILABLE" });
  expect(reportIsolationRefusal).toHaveBeenCalledTimes(2);

  tier = "full";
  await expect(deliver()).resolves.toMatchObject({ required_execution_tier: "full" });
});

it.each(["intervene", "ensure_session_running"])(
  "routes %s for an unresolved backend only when a verified sandbox is ready",
  async type => {
    const registry = new InMemoryNodeRegistry();
    registry.registerNode({
      type: "node_register", node_id: "local", capabilities: { non_admin_sandbox_v1: true },
    });
    const node = registry.getConnectedNode("local")!;
    const reportIsolationRefusal = vi.fn();
    const router = new SessionCommandRouter({
      registry,
      reportIsolationRefusal,
      resolveExecutionTier: async () => ({ tier: "restricted", steeringNextTurn: false }),
    });
    const followUp = () => router.prepareExecutionCommand(node, { type, agentSessionId: "legacy" });

    await expect(followUp()).resolves.toMatchObject({ required_execution_tier: "restricted" });
    node.capabilities.non_admin_sandbox_backends_v1 = ["claude"];
    await expect(followUp()).resolves.toMatchObject({ required_execution_tier: "restricted" });
    node.capabilities.non_admin_sandbox_backends_v1 = ["codex"];
    await expect(followUp()).rejects.toMatchObject({ code: "SESSION_ISOLATION_UNAVAILABLE" });
    expect(reportIsolationRefusal).toHaveBeenCalledWith("legacy", undefined);
  },
);
