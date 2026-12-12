import { describe, expect, it, vi } from "vitest";

import {
  InMemoryNodeRegistry,
  LiveNodeHttpClientError,
  createApp,
  createLiveNodeAgentProfileRouteProviders,
  parseOrchServerConfig,
} from "../src/index.js";
import { PendingNodeCommandRejectedError } from "../src/node/pending_commands.js";
import { signJwt, verifySignedJwt } from "../src/runtime/live_auth_route_provider.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

type ProviderOptions = Parameters<typeof createLiveNodeAgentProfileRouteProviders>[0];

describe("live node agent profile route provider", () => {
  it("projects connected registry agent snapshots and filters invalid ids", async () => {
    const { provider } = createFixture({
      agents: [
        {
          id: "agent-a",
          name: "Agent A",
          portrait_url: "/api/agents/agent-a/portrait",
          max_turns: 8,
          backend: "codex",
          aliases: [{ id: "agent-a-opus", default_preset: "claude-sigma" }],
        },
        { id: 123, name: "Invalid" },
        { id: "agent-b", name: "Agent B" },
      ],
    });

    await expect(provider.listAgentProfiles("node-a")).resolves.toEqual({
      "agent-a": {
        name: "Agent A",
        portrait_url: "/api/agents/agent-a/portrait",
        max_turns: 8,
        backend: "codex",
        source: "yaml",
      },
      "agent-b": {
        name: "Agent B",
        portrait_url: undefined,
        max_turns: undefined,
        backend: undefined,
        source: "yaml",
      },
    });
    await expect(provider.listAgentProfiles("missing-node")).resolves.toBeUndefined();
  });

  it("marks agents backed by a central profile row as source db and overlays its identity fields", async () => {
    const { provider } = createFixture({
      agents: [{ id: "agent-a", name: "YAML Name", default_preset: "yaml-preset" }],
      agentProfileRepository: {
        list: async () => [{
          agentId: "agent-a",
          name: "DB Name",
          contextBundles: [],
          atomContexts: [],
          defaultPreset: "db-preset",
          aliases: ["agent-a-alias"],
          allowedTools: null,
          disallowedTools: null,
          claudePermissionMode: null,
          hasPortrait: false,
          portrait: null,
          version: 2,
          createdAt: "2026-11-15T00:00:00.000Z",
          updatedAt: "2026-11-15T00:00:00.000Z",
        }],
      },
    });

    await expect(provider.listAgentProfiles("node-a")).resolves.toEqual({
      "agent-a": {
        name: "DB Name",
        portrait_url: undefined,
        max_turns: undefined,
        backend: undefined,
        default_preset: "db-preset",
        aliases: ["agent-a-alias"],
        source: "db",
      },
    });
  });

  it("requests user portraits with forwarded auth headers as binary live node HTTP responses", async () => {
    const portraitBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]);
    const { provider, requestNode } = createFixture({
      agents: [{ id: "remote agent" }],
      requestNode: vi.fn(async () => ({
        statusCode: 200,
        headers: { "content-type": "image/png" },
        body: portraitBytes,
      })),
    });

    await expect(
      provider.getUserPortrait("node-a", {
        headers: { cookie: "session=abc" },
      }),
    ).resolves.toEqual({
      status: "upstream",
      statusCode: 200,
      body: portraitBytes,
      contentType: "image/png",
    });
    expect(requestNode).toHaveBeenLastCalledWith({
      nodeId: "node-a",
      method: "GET",
      path: "/api/dashboard/portrait/user",
      headers: { cookie: "session=abc" },
      responseType: "arrayBuffer",
    });
  });

  it("returns portrait miss/failure statuses without creating a user cache", async () => {
    const { provider, requestNode } = createFixture({
      requestNode: vi.fn(async () => {
        throw new LiveNodeHttpClientError(
          "NODE_HTTP_REQUEST_FAILED",
          "network failed",
          { nodeId: "node-a" },
        );
      }),
    });

    await expect(provider.getUserPortrait("node-a")).resolves.toEqual({
      status: "requestFailure",
    });
    expect(requestNode).toHaveBeenCalledTimes(1);
  });

  it("sends context previews as a node command without cookie or authorization", async () => {
    const preview = {
      manifest: { sources: [{ id: "profile:0", status: "ok", chars: 3, token_estimate: 1 }] },
      assembled: "abc",
      sections: [{ spec_index: 0, title: "t", markdown: "abc" }],
      atom_base_url: "https://atom.test",
    };
    const { provider, requestNode, sendPendingCommand } = createFixture({
      commandResponse: { type: "preview_agent_context", success: true, data: preview },
    });
    const app = createApp({ config, nodeAgentProfileRoutes: { provider } });

    const response = await app.inject({
      method: "POST",
      url: "/api/nodes/node-a/agents/context-preview",
      payload: { agent_id: "agent-a", session: { source: "browser" } },
      headers: { authorization: "Bearer caller-token", cookie: "session=abc" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(preview);
    expect(sendPendingCommand).toHaveBeenCalledTimes(1);
    const routed = sendPendingCommand.mock.calls[0]![0] as unknown as { command: { message: Record<string, unknown>; timeoutMs: number } };
    expect(routed.command.message).toMatchObject({
      type: "preview_agent_context",
      agent_id: "agent-a",
      session: { source: "browser" },
    });
    expect(JSON.stringify(routed.command.message)).not.toMatch(/caller-token|session=abc/);
    expect(routed.command.timeoutMs).toBe(10_000);
    expect(requestNode).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns the node's reason when the node rejects the preview command", async () => {
    const { provider } = createFixture({
      commandError: new PendingNodeCommandRejectedError({
        commandType: "preview_agent_context",
        requestId: "req-1",
        message: "Unknown agent profile: missing",
        response: { type: "error", code: "CONTEXT_PREVIEW_AGENT_NOT_FOUND" } as never,
      }),
    });
    const app = createApp({ config, nodeAgentProfileRoutes: { provider } });

    const response = await app.inject({
      method: "POST",
      url: "/api/nodes/node-a/agents/context-preview",
      payload: { agent_id: "missing" },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: {
      code: "NODE_AGENT_CONTEXT_PREVIEW_FAILED",
      message: "Unknown agent profile: missing",
    } });
    await app.close();
  });

  it("answers 503 when the node is not connected", async () => {
    const { provider } = createFixture();
    await expect(provider.previewAgentContext("missing-node", { agent_id: "a" })).rejects.toMatchObject({
      code: "NODE_AGENT_CONTEXT_PREVIEW_UNAVAILABLE", statusCode: 503,
    });
  });

  it("mints the node dashboard cookie for portraits when a Tailscale user has no cookie or authorization", async () => {
    const { provider, requestNode } = createFixture({
      requestNode: vi.fn(async () => ({
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: {},
      })),
      forwardAuth: {
        resolveUser: async (headers) => headers["tailscale-user-login"] === "owner@example.com"
          ? { payload: { email: "owner@example.com", name: "owner@example.com" }, carrier: "tailscale" }
          : null,
        readJwtSecret: async () => "provider-test-secret",
        signJwt,
      },
    });

    await provider.getUserPortrait("node-a", { headers: { "tailscale-user-login": "owner@example.com" } });

    expect(requestNode).toHaveBeenCalledTimes(1);
    const request = (vi.mocked(requestNode).mock.calls[0] as unknown as Parameters<ProviderOptions["nodeHttpClient"]["requestNode"]>)[0];
    expect(Object.keys(request.headers ?? {})).toEqual(["cookie"]);
    const token = request.headers?.cookie?.match(/^soul_dashboard_auth=(.+)$/)?.[1];
    expect(verifySignedJwt(token ?? "", "provider-test-secret", Math.floor(Date.now() / 1000))).toMatchObject({
      email: "owner@example.com",
    });
    expect(request.path).toBe("/api/dashboard/portrait/user");
  });

});

function createFixture(input: {
  agents?: unknown[];
  requestNode?: ProviderOptions["nodeHttpClient"]["requestNode"];
  agentProfileRepository?: ProviderOptions["agentProfileRepository"];
  forwardAuth?: ProviderOptions["forwardAuth"];
  commandResponse?: Record<string, unknown>;
  commandError?: Error;
} = {}) {
  const registry = new InMemoryNodeRegistry({
    nowMs: () => 1_700_000_000_000,
    requestIdGenerator: ({ sequence, commandType }) =>
      `req-${sequence}-${commandType}`,
  });
  registry.registerNode({
    type: "node_register",
    node_id: "node-a",
    host: "127.0.0.1",
    port: 4105,
    agents: input.agents ?? [{ id: "agent-a" }],
  });

  const requestNode =
    input.requestNode ??
    vi.fn(async () => ({
      statusCode: 200,
      headers: { "content-type": "image/png" },
      body: Buffer.from("portrait"),
    }));
  const sendPendingCommand = vi.fn(async (routed: { command: { requestId: string } }) => {
    if (input.commandError) throw input.commandError;
    return { requestId: routed.command.requestId, success: true, ...input.commandResponse };
  });
  const bundle = createLiveNodeAgentProfileRouteProviders({
    registry,
    bridge: { sendPendingCommand } as unknown as ProviderOptions["bridge"],
    nodeHttpClient: { requestNode },
    agentProfileRepository: input.agentProfileRepository ?? {
      list: async () => [],
    },
    ...(input.forwardAuth ? { forwardAuth: input.forwardAuth } : {}),
  });
  return {
    provider: bundle.nodeAgentProfileRoutes.provider,
    requestNode,
    sendPendingCommand,
  };
}
