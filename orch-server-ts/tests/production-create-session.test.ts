import { dashboardAdmin, dashboardHeaders } from "./helpers/dashboard-member-fixture.js";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  createLiveProductionApplication,
  loadOrchServerEnvironment,
  type LiveDbSqlResolver,
  type LivePostgresSql,
} from "../src/index.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

import { resolveExecutionBackend } from "../src/production.js";

const catalog = sampleModelCatalogStore();

describe("existing-session execution backend", () => {
  const presets = [{ id: "current-preset", backend: "claude" }] as const;

  it("falls back to the profile backend for a removed preset", () => {
    expect(resolveExecutionBackend(presets, "removed-preset", "codex", "agent")).toBe("codex");
  });

  it("keeps the backend unresolved when the preset and profile supply none", () => {
    expect(resolveExecutionBackend(presets, "removed-preset", undefined, "agent")).toBeUndefined();
  });
});

type TestWebSocket = {
  send: (data: string) => void;
  terminate: () => void;
  on: (
    event: "message",
    handler: (data: string | Buffer | ArrayBuffer) => void,
  ) => void;
};

type WebSocketInjectableApp = {
  injectWS: (
    path: string,
    options: { headers: Record<string, string> },
  ) => Promise<TestWebSocket>;
};

type RegisteredTestNode = {
  nodeId: string;
  ws: TestWebSocket;
};

describe("production create-session route", () => {
  it("rejects malformed task containers before node selection", async () => {
    const harness = await createProductionHarness();
    try {
      for (const container of [
        {}, { kind: "runbook", id: "task-a" },
        { kind: "task" }, { kind: "task", id: "" },
        { kind: "task", id: "   " },
        { kind: "folder", id: 7 },
      ]) {
        const response = await harness.application.app.inject({
          method: "POST",
          url: "/api/sessions",
          headers: harness.authHeaders,
          payload: { prompt: "hello", profile: "agent-q_codex", container },
        });
        expect(response.statusCode).toBe(422);
        expect(response.json()).toMatchObject({ error: { code: "INVALID_REQUEST" } });
      }
      expect(harness.nodes).toHaveLength(0);
    } finally {
      await closeHarness(harness);
    }
  });

  it.each([
    { node: false, token: "system", mode: "off" },
    { node: true, token: "system", mode: "off" },
    { node: false, token: "production-service-token", mode: "on" },
  ] as const)("creates an unbound session with node header $node and switch $mode", async ({ node, token, mode }) => {
    const harness = await createProductionHarness(mode);
    try {
      await connectNode(harness, { nodeId: "node-a", agents: [{ id: "agent-q_codex", backend: "claude" }], supportedBackends: ["claude"] });
      const service = { ...harness, authHeaders: { authorization: "Bearer " + token, ...(node && { "x-soulstream-node-id": "node-a" }) } };
      const result = await requestCreateSession(service, { prompt: "hello", folderId: "folder-a", profile: "agent-q_codex", ...(token === "system" && { caller_info: { source: "agent" } }) });
      expect(result.response.statusCode).toBe(201);
      expect(result.command).toMatchObject({ caller_info: { source: "system" } });
    } finally {
      await closeHarness(harness);
    }
  });

  it.each([true, false])("refuses an ownerless service bearer with node header %s", async (node) => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, { nodeId: "node-a", agents: [{ id: "agent-q_codex", backend: "claude" }], supportedBackends: ["claude"] });
      const service = { ...harness, authHeaders: { authorization: "Bearer production-service-token", ...(node && { "x-soulstream-node-id": "node-a" }) } };
      for (const caller_info of [undefined, { email: dashboardAdmin.email }]) {
        const result = await requestCreateSession(service, { prompt: "hello", folderId: "folder-a", profile: "agent-q_codex", caller_info });
        expect(result.response.statusCode).toBe(403);
        expect(result.command).toBeUndefined();
      }
    } finally {
      await closeHarness(harness);
    }
  });

  it.each([
    ["system", undefined, "dispatched"],
    ["system", "node-session-id", "denied"],
    ["invalid-service-token", undefined, "denied"],
    ["production-service-token", undefined, "shared-bearer"],
  ] as const)("checks execute-proxy credentials with legacy access off (%s, %s)", async (token, sessionId, expected) => {
    const harness = await createProductionHarness("off");
    try {
      const node = await connectNode(harness, {
        nodeId: "node-a", agents: [{ id: "agent-q_codex", backend: "claude" }], supportedBackends: ["claude"],
      });
      const command = waitForMessageType(node.ws, "create_session");
      const response = harness.application.app.inject({
        method: "POST", url: "/api/execute",
        headers: { authorization: "Bearer " + token, ...(sessionId && { "x-soulstream-agent-session-id": sessionId }) },
        payload: { prompt: "hello", profile: "agent-q_codex", folderId: "folder-a" },
      });
      const result = await Promise.race([
        response.then(reply => ({ reply })),
        command.then(message => ({ message })),
      ]);
      if ("message" in result) {
        node.ws.send(JSON.stringify({ type: "error", requestId: result.message.requestId,
          code: "TEST_WORKER_STOP", message: "Stopped at the worker boundary" }));
        expect((await response).statusCode).toBe(503);
        expect(result.message.profile).toBe("agent-q_codex");
        expect(expected).toBe("dispatched");
      } else {
        expect(expected).not.toBe("dispatched");
        expect([401, 403]).toContain(result.reply.statusCode);
        if (expected === "shared-bearer") {
          expect(result.reply.statusCode).toBe(403);
          expect(result.reply.json()).toMatchObject({ detail: { error: { code: "PROFILE_USE_DENIED" } } });
        }
      }
    } finally {
      await closeHarness(harness);
    }
  });

  it("generates one immutable agentSessionId before dispatching create_session", async () => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, {
        nodeId: "node-a",
        agents: [{ id: "agent-q_codex", backend: "claude" }],
        supportedBackends: ["claude"],
      });

      const result = await requestCreateSession(harness, {
        prompt: "hello from dashboard",
        agentId: "agent-q_codex",
        profile: "agent-q_codex",
        folderId: "folder-a",
      });

      expect(result.command?.agentSessionId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(result.command).toMatchObject({
        type: "create_session",
        prompt: "hello from dashboard",
        profile: "agent-q_codex",
        folderId: "folder-a",
        caller_info: {
          source: "browser",
          display_name: "Dashboard User",
          user_id: "dashboard@example.com",
        },
      });
      expect(result.command).not.toHaveProperty("agentId");
      expect(result.response.statusCode).toBe(201);
      expect(result.response.json()).toEqual({
        agentSessionId: result.command?.agentSessionId,
        nodeId: "node-a",
        prompt: "hello from dashboard",
      });
    } finally {
      await closeHarness(harness);
    }
  });

  it("forces create_session onto the explicitly requested node", async () => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, {
        nodeId: "a-default-node",
        agents: [{ id: "agent-s", backend: "claude" }],
        supportedBackends: ["claude"],
      });
      await connectNode(harness, {
        nodeId: "z-requested-node",
        agents: [{ id: "agent-s", backend: "claude" }],
        supportedBackends: ["claude"],
      });

      const result = await requestCreateSession(harness, {
        prompt: "route to the requested node",
        profile: "agent-s",
        nodeId: "z-requested-node",
      });

      expect(result.routedNodeId).toBe("z-requested-node");
      expect(result.response.statusCode).toBe(201);
      expect(result.response.json()).toMatchObject({
        nodeId: "z-requested-node",
      });
    } finally {
      await closeHarness(harness);
    }
  });

  it("preserves the soul-app agentId alias instead of defaulting to the node's first profile", async () => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, {
        nodeId: "node-k",
        agents: [
          { id: "agent-s_codex", backend: "codex" },
          { id: "writer-agent-s-opus", backend: "claude" },
        ],
        supportedBackends: ["codex", "claude"],
      });

      const result = await requestCreateSession(harness, {
        prompt: "start the selected writer",
        agentId: "writer-agent-s-opus",
        nodeId: "node-k",
      });

      expect(result.routedNodeId).toBe("node-k");
      expect(result.command).toMatchObject({
        profile: "writer-agent-s-opus",
      });
      expect(result.command).not.toHaveProperty("agentId");
      expect(result.response.statusCode).toBe(201);
    } finally {
      await closeHarness(harness);
    }
  });

  it("uses the soul-app agentId alias when automatically selecting a node", async () => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, {
        nodeId: "a-codex-node",
        agents: [{ id: "agent-s_codex", backend: "codex" }],
        supportedBackends: ["codex"],
      });
      await connectNode(harness, {
        nodeId: "z-writer-node",
        agents: [{ id: "writer-agent-s-opus", backend: "claude" }],
        supportedBackends: ["claude"],
      });

      const result = await requestCreateSession(harness, {
        prompt: "find the selected writer",
        agentId: "writer-agent-s-opus",
      });

      expect(result.routedNodeId).toBe("z-writer-node");
      expect(result.command).toMatchObject({
        profile: "writer-agent-s-opus",
      });
      expect(result.command).not.toHaveProperty("agentId");
      expect(result.response.statusCode).toBe(201);
    } finally {
      await closeHarness(harness);
    }
  });

  it("returns 404 without dispatch when the requested node is not connected", async () => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, {
        nodeId: "node-a",
        agents: [{ id: "agent-s", backend: "claude" }],
        supportedBackends: ["claude"],
      });

      const result = await requestCreateSession(harness, {
        prompt: "missing target",
        profile: "agent-s",
        nodeId: "ghost-node",
      });

      expect(result.routedNodeId).toBeUndefined();
      expect(result.response.statusCode).toBe(404);
      expect(result.response.json()).toMatchObject({
        error: { code: "NODE_NOT_FOUND", nodeId: "ghost-node" },
      });
    } finally {
      await closeHarness(harness);
    }
  });

  it("returns 404 without dispatch when the profile is absent from the requested node", async () => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, {
        nodeId: "node-a",
        agents: [{ id: "other-profile", backend: "claude" }],
        supportedBackends: ["claude"],
      });

      const result = await requestCreateSession(harness, {
        prompt: "missing profile",
        profile: "agent-s",
        nodeId: "node-a",
      });

      expect(result.routedNodeId).toBeUndefined();
      expect(result.response.statusCode).toBe(404);
      expect(result.response.json()).toMatchObject({
        error: {
          code: "PROFILE_NOT_FOUND",
          nodeId: "node-a",
          profile: "agent-s",
        },
      });
    } finally {
      await closeHarness(harness);
    }
  });

  it("returns 409 without dispatch when the requested node cannot run the profile backend", async () => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, {
        nodeId: "a-compatible-node",
        agents: [{ id: "agent-s", backend: "codex" }],
        supportedBackends: ["codex"],
      });
      await connectNode(harness, {
        nodeId: "z-incompatible-node",
        agents: [{ id: "agent-s", backend: "codex" }],
        supportedBackends: ["claude"],
      });

      const result = await requestCreateSession(harness, {
        prompt: "reject incompatible target",
        profile: "agent-s",
        nodeId: "z-incompatible-node",
      });

      expect(result.routedNodeId).toBeUndefined();
      expect(result.response.statusCode).toBe(409);
      expect(result.response.json()).toMatchObject({
        error: {
          code: "BACKEND_INCOMPATIBLE",
          nodeId: "z-incompatible-node",
        },
      });
    } finally {
      await closeHarness(harness);
    }
  });

  it("chooses the least-loaded compatible node when nodeId is omitted", async () => {
    const harness = await createProductionHarness();
    try {
      const busyNode = await connectNode(harness, {
        nodeId: "a-busy-node",
        agents: [{ id: "agent-s", backend: "claude" }],
        supportedBackends: ["claude"],
      });
      await connectNode(harness, {
        nodeId: "z-idle-node",
        agents: [{ id: "agent-s", backend: "claude" }],
        supportedBackends: ["claude"],
      });
      busyNode.ws.send(JSON.stringify({
        type: "sessions_update",
        sessions: [{ agentSessionId: "existing-session", status: "running" }],
        running_session_ids: ["existing-session"],
      }));
      await waitForSessionCount(harness, "a-busy-node", 1);

      const result = await requestCreateSession(harness, {
        prompt: "choose the idle node",
        profile: "agent-s",
      });

      expect(result.routedNodeId).toBe("z-idle-node");
      expect(result.response.statusCode).toBe(201);
    } finally {
      await closeHarness(harness);
    }
  });

  it("forwards the selected node's first compatible profile when profile is omitted", async () => {
    const harness = await createProductionHarness();
    try {
      await connectNode(harness, {
        nodeId: "node-a",
        agents: [
          { id: "first-compatible", backend: "claude" },
          { id: "second-compatible", backend: "claude" },
        ],
        supportedBackends: ["claude"],
      });

      const result = await requestCreateSession(harness, {
        prompt: "choose a default profile",
      });

      expect(result.routedNodeId).toBe("node-a");
      expect(result.command).toMatchObject({ profile: "first-compatible" });
      expect(result.response.statusCode).toBe(201);
    } finally {
      await closeHarness(harness);
    }
  });
});

async function createProductionHarness(mode: "on" | "off" = "off") {
  const sql = Object.assign(
    vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join(" ");
      if (query.includes("WITH session_input AS") && typeof values[2] === "string") {
        // The production schema resolves an unbound launch starter through creation_owner.
        return [{ profile_id: values[2], principal_id: "00000000-0000-4000-8000-000000000002",
          owner_id: dashboardAdmin.id, starter_id: dashboardAdmin.id, personal: false }];
      }
      if (query.includes("a.principal_kind = 'agent_profile'") && query.includes("r.system_key = 'admin'")) return [{ is_admin: true }];
      if (query.includes("AS people")) return [{ people: 1 }];
      if (query.includes("FROM users") && query.includes("id::text") && values[0] === "") return [];
      if (query.includes("FROM users")) return [dashboardAdmin];
      if (query.includes("FROM system_settings") && query.includes("model_catalog")) {
        return [{ value: catalog.snapshot(), version: 1 }];
      }
      return [];
    }),
    {
      listen: vi.fn(),
      json: (value: unknown) => value,
      array: (values: readonly unknown[]) => values,
      begin: async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) => callback(sql),
    },
  ) as unknown as LivePostgresSql;
  const sqlResolver: LiveDbSqlResolver = {
    resolveSql: vi.fn(async () => sql),
    close: vi.fn(async () => undefined),
  };
  const application = await createLiveProductionApplication(
    loadOrchServerEnvironment({ ...minimalEnvironment(), LEGACY_SERVICE_ACCESS: mode, SYSTEM_BEARER_TOKEN: "system" }),
    { warn: vi.fn() },
    {
    sqlResolver },
  );
  await application.app.ready();
  return {
    application,
    authHeaders: await dashboardHeaders(minimalEnvironment()) as Record<string, string>,
    nodes: [] as RegisteredTestNode[],
  };
}

type ProductionHarness = Awaited<ReturnType<typeof createProductionHarness>>;

async function connectNode(
  harness: ProductionHarness,
  registration: {
    nodeId: string;
    agents: Array<{ id: string; backend: string }>;
    supportedBackends: string[];
  },
): Promise<RegisteredTestNode> {
  const ws = await (
    harness.application.app as typeof harness.application.app & WebSocketInjectableApp
  ).injectWS("/ws/node", { headers: { authorization: "Bearer production-service-token" } });
  const node = { nodeId: registration.nodeId, ws };
  harness.nodes.push(node);
  ws.send(JSON.stringify({
    type: "node_register",
    node_id: registration.nodeId,
    agents: registration.agents,
    capabilities: { max_concurrent: 8, runner_inventory_v1: true, non_admin_sandbox_v1: true },
    supported_backends: registration.supportedBackends,
    user: { email: "dashboard@example.com" },
  }));
  await waitForNode(harness, registration.nodeId);
  ws.send(JSON.stringify({
    type: "runner_inventory",
    running_session_ids: [],
  }));
  return node;
}

async function requestCreateSession(
  harness: ProductionHarness,
  payload: Record<string, unknown>,
): Promise<{
  response: Awaited<ReturnType<ProductionHarness["application"]["app"]["inject"]>>;
  routedNodeId?: string;
  command?: Record<string, unknown>;
}> {
  const responsePromise = harness.application.app.inject({
    method: "POST",
    url: "/api/sessions",
    headers: harness.authHeaders,
    payload,
  });
  const first = await Promise.race([
    responsePromise.then((response) => ({ kind: "response" as const, response })),
    waitForAnyMessageType(harness.nodes, "create_session").then((observed) => ({
      kind: "command" as const,
      ...observed,
    })),
  ]);
  if (first.kind === "response") return { response: first.response };

  const dispatchedSessionId = first.command.agentSessionId;
  first.node.ws.send(JSON.stringify({
    type: "session_created",
    requestId: first.command.requestId,
    agentSessionId:
      typeof dispatchedSessionId === "string"
        ? dispatchedSessionId
        : "legacy-node-generated-id",
  }));
  return {
    response: await responsePromise,
    routedNodeId: first.node.nodeId,
    command: first.command,
  };
}

async function waitForAnyMessageType(
  nodes: RegisteredTestNode[],
  expectedType: string,
): Promise<{ node: RegisteredTestNode; command: Record<string, unknown> }> {
  return Promise.race(
    nodes.map((node) =>
      waitForMessageType(node.ws, expectedType).then((command) => ({ node, command })),
    ),
  );
}

async function waitForMessageType(
  ws: TestWebSocket,
  expectedType: string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    ws.on("message", (data) => {
      const decoded = JSON.parse(
        Buffer.isBuffer(data) ? data.toString("utf8") : String(data),
      ) as Record<string, unknown>;
      if (decoded.type === expectedType) resolve(decoded);
    });
  });
}

async function waitForNode(
  harness: ProductionHarness,
  nodeId: string,
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 1_000) {
    const response = await harness.application.app.inject({
      method: "GET",
      url: "/api/nodes",
      headers: harness.authHeaders,
    });
    const body = response.json() as { nodes?: Array<{ nodeId?: string }> };
    if (body.nodes?.some((node) => node.nodeId === nodeId)) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Node registration timed out: ${nodeId}`);
}

async function waitForSessionCount(
  harness: ProductionHarness,
  nodeId: string,
  expectedCount: number,
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 1_000) {
    const response = await harness.application.app.inject({
      method: "GET",
      url: "/api/nodes",
      headers: harness.authHeaders,
    });
    const body = response.json() as {
      nodes?: Array<{ nodeId?: string; sessionCount?: number }>;
    };
    const node = body.nodes?.find((candidate) => candidate.nodeId === nodeId);
    if (node?.sessionCount === expectedCount) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Session count did not reach ${expectedCount} for ${nodeId}`);
}

async function closeHarness(harness: ProductionHarness): Promise<void> {
  for (const node of harness.nodes) node.ws.terminate();
  await harness.application.app.close();
  await harness.application.closeResources();
}

function minimalEnvironment(): Record<string, string> {
  return {
    HOST: "127.0.0.1",
    SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
    DATABASE_URL: "postgres://unused@localhost/unused",
    LEGACY_SERVICE_ACCESS: "off",
    ENVIRONMENT: "production",
    DASHBOARD_DIR: fileURLToPath(new URL("./fixtures/dashboard-build", import.meta.url)),
    CORS_ALLOWED_ORIGINS: "http://127.0.0.1",
    AUTH_BEARER_TOKEN: "production-service-token",
    DASHBOARD_ADMIN_PASSWORD: "test-password",
    JWT_SECRET: "production-jwt-secret",
    CLAUDE_OAUTH_CLIENT_ID: "test-client",
    CLAUDE_OAUTH_CALLBACK_URL: "http://127.0.0.1/claude/callback",
  };
}
