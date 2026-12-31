import { describe, expect, it, vi } from "vitest";

import { createFakeAgentPortraits } from "./fake_agent_portraits.js";
import {
  createApp,
  loadContractFixtures,
  nodeAgentProfileRouteAuthRequirements,
  parseOrchServerConfig,
  resolveProductionRouteAuthRequirement,
  type NodeAgentProfileProvider,
} from "../src/index.js";

const config = parseOrchServerConfig({
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
});

type ProviderCall =
  | ["listAgents", string]
  | ["userPortrait", string]
  | ["preview", string, unknown];

function createProvider(overrides: Partial<NodeAgentProfileProvider> = {}) {
  const calls: ProviderCall[] = [];
  const provider: NodeAgentProfileProvider = {
    async listAgentProfiles(nodeId) {
      calls.push(["listAgents", nodeId]);
      if (nodeId === "missing-node") return undefined;
      return {
        "agent-a": {
          name: "Alpha",
          portrait_url: "/api/agents/agent-a/portrait",
          max_turns: 8,
          default_preset: "claude-sigma",
          aliases: [
            {
              id: "alpha-opus",
              default_preset: "claude-sigma",
            },
          ],
        },
        "agent-b": {
          name: "Beta",
          backend: "codex",
        },
      };
    },
    async getUserPortrait(nodeId) {
      calls.push(["userPortrait", nodeId]);
      if (nodeId === "missing-node") return { status: "missing" };
      return {
        status: "cached",
        body: Buffer.from("RIFFxxxxWEBP-user").toString("base64"),
        encoding: "base64",
      };
    },
    async previewAgentContext(nodeId, input) {
      calls.push(["preview", nodeId, input]);
      return { manifest: { sources: [] } };
    },
    ...overrides,
  };
  return { provider, calls };
}

describe("node agent/profile route harness", () => {
  const fixtures = loadContractFixtures();

  it("keeps node agent/profile routes disabled on the default app", async () => {
    const app = createApp({ config });

    for (const [method, url, payload] of [
      ["GET", "/api/nodes/node-a/agents", undefined],
      ["GET", "/api/nodes/node-a/agents/agent-a/portrait", undefined],
      [
        "POST",
        "/api/nodes/node-a/agents/context-preview",
        { atom_contexts: [] },
      ],
      ["GET", "/api/nodes/node-a/oauth-profiles", undefined],
      ["GET", "/api/nodes/node-a/user/portrait", undefined],
    ] as const) {
      expect(await app.inject({ method, url, payload })).toMatchObject({
        statusCode: 404,
      });
    }

    await app.close();
  });

  it("registers node profile and model preset auth contract rows", () => {
    expect(nodeAgentProfileRouteAuthRequirements).toEqual({
      "GET /api/nodes/:node_id/agents": true,
      "GET /api/nodes/:node_id/model-presets": true,
      "POST /api/nodes/:node_id/agents/context-preview": true,
      "GET /api/nodes/:node_id/oauth-profiles": true,
      "GET /api/nodes/:node_id/user/portrait": true,
    });

    const routeRows = fixtures.routeInventory.routes
      .filter((route) =>
        [
          "list_node_agents",
          "proxy_agent_portrait",
          "deprecated_node_oauth_profiles",
          "proxy_user_portrait",
        ].includes(route.name),
      )
      .map((route) => [route.order, route.methods[0], route.path, route.authRequired]);

    expect(routeRows).toEqual([
      [36, "GET", "/api/nodes/{node_id}/agents", true],
      [37, "GET", "/api/nodes/{node_id}/agents/{agent_id}/portrait", true],
      [42, "GET", "/api/nodes/{node_id}/oauth-profiles", true],
      [43, "GET", "/api/nodes/{node_id}/user/portrait", true],
    ]);
    expect(fixtures.routeInventory.routes.map((route) => route.path)).not.toContain(
      "/api/nodes/{node_id}/model-presets",
    );
    expect(
      resolveProductionRouteAuthRequirement({ method: "GET", routeUrl: "/api/nodes/:node_id/model-presets" }),
    ).toBe(true);
  });

  it("projects Python agent list shape and maps missing nodes to 404", async () => {
    const { provider, calls } = createProvider();
    const portraits = createFakeAgentPortraits([{
      agentId: "agent-a",
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      mime: "image/png",
      sha256: "a".repeat(64),
    }]);
    const app = createApp({ config, nodeAgentProfileRoutes: { provider, portraits } });

    const response = await app.inject({
      method: "GET",
      url: "/api/nodes/node-a/agents",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      agents: [
        {
          id: "agent-a",
          name: "Alpha",
          portraitUrl: `/api/agent-portraits/agent-a?v=${"a".repeat(64)}`,
          max_turns: 8,
          backend: "claude",
          default_preset: "claude-sigma",
          source: "yaml",
        },
        {
          id: "agent-b",
          name: "Beta",
          portraitUrl: "",
          max_turns: null,
          backend: "codex",
          source: "yaml",
        },
      ],
    });
    expect(response.json().agents[0]).not.toHaveProperty("aliases");

    const missing = await app.inject({
      method: "GET",
      url: "/api/nodes/missing-node/agents",
    });
    expect(missing.statusCode).toBe(404);
    expect(calls).toEqual([
      ["listAgents", "node-a"],
      ["listAgents", "missing-node"],
    ]);

    await app.close();
  });

  it("refreshes a stale usage sample once when refresh=1 meets a limit-held preset", async () => {
    const { provider } = createProvider();
    let observedAt = new Date(Date.now() - 61_000).toISOString();
    let available = false;
    const refreshNode = vi.fn(async () => {
      available = true;
      return usageSummary();
    });
    function usageSummary() {
      return {
        generatedAt: observedAt,
        collectedAt: observedAt,
        nodes: [{
          nodeId: "node-a",
          fetchedAt: observedAt,
          stale: false,
          staleSince: null,
          providers: {
            claude: null,
            codex: { observedAt } as never,
            antigravity: null,
            opencode_go: null,
          },
        }],
      };
    }
    const app = createApp({
      config,
      nodeAgentProfileRoutes: {
        provider,
        usageSample: { getSummary: usageSummary, refreshNode },
        modelPresetProvider: {
          isRetiredPreset: () => false,
          listForNode: () => [{
            id: "codex-max",
            label: "Codex",
            backend: "codex",
            available,
            reason: available ? null : "limit_rejected",
            reason_label: null,
            resets_at: null,
            usage_warning: false,
            weekly_headroom: null,
          }],
        },
      },
    });
    const url = "/api/nodes/node-a/model-presets";

    await app.inject({ method: "GET", url });
    expect(refreshNode).not.toHaveBeenCalled();

    const refreshed = await app.inject({ method: "GET", url: `${url}?refresh=1` });
    expect(refreshNode).toHaveBeenCalledTimes(1);
    expect(refreshNode).toHaveBeenCalledWith("node-a");
    expect(refreshed.json().model_presets[0]).toMatchObject({ available: true, reason: null });

    available = false;
    observedAt = new Date().toISOString();
    await app.inject({ method: "GET", url: `${url}?refresh=1` });
    expect(refreshNode).toHaveBeenCalledTimes(1);

    await app.close();
  });

  it("exposes resolved model preset availability without internal join fields", async () => {
    const { provider } = createProvider();
    const app = createApp({
      config,
      nodeAgentProfileRoutes: {
        provider,
        modelPresetProvider: {
          isRetiredPreset: () => false,
          listForNode: (nodeId) =>
            nodeId === "missing-node"
              ? undefined
              : [
                  {
                    id: "claude-mike",
                    label: "Claude - Mike",
                    backend: "claude",
                    available: true,
                    reason: "quota_exhausted",
                    reason_label: "5h 사용량 제한",
                    resets_at: "2026-07-28T04:00:00.000Z",
                    usage_warning: false,
                    weekly_headroom: {
                      status: "unavailable",
                      headroom: null,
                      remaining_percent: null,
                      window_remaining_percent: null,
                      resets_at: null,
                      observed_at: null,
                      quota_label: null,
                      blocking_quota: null,
                    },
                  },
                ],
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/nodes/node-a/model-presets",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      model_presets: [
        {
          id: "claude-mike",
          label: "Claude - Mike",
          backend: "claude",
          available: true,
          reason: "quota_exhausted",
          reason_label: "5h 사용량 제한",
          resets_at: "2026-07-28T04:00:00.000Z",
          usage_warning: false,
          weekly_headroom: {
            status: "unavailable",
            headroom: null,
            remaining_percent: null,
            window_remaining_percent: null,
            resets_at: null,
            observed_at: null,
            quota_label: null,
            blocking_quota: null,
          },
        },
      ],
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/nodes/missing-node/model-presets",
    })).statusCode).toBe(404);

    await app.close();
  });

  it("applies Python user portrait response policy", async () => {
    const { provider } = createProvider();
    const app = createApp({ config, nodeAgentProfileRoutes: { provider } });

    const cachedWebp = await app.inject({
      method: "GET",
      url: "/api/nodes/node-a/user/portrait",
    });
    expect(cachedWebp.statusCode).toBe(200);
    expect(cachedWebp.headers["content-type"]).toContain("image/webp");
    expect(cachedWebp.headers["cache-control"]).toBe("public, max-age=3600");
    expect(cachedWebp.body).toBe("RIFFxxxxWEBP-user");

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/nodes/missing-node/user/portrait",
        })
      ).statusCode,
    ).toBe(204);

    await app.close();
  });

  it("validates and forwards context preview input", async () => {
    const { provider, calls } = createProvider();
    const app = createApp({ config, nodeAgentProfileRoutes: { provider } });
    const input = {
      atom_contexts: [
        {
          node_id: "9e91bf3d-b682-4c12-b42e-93fcb51344a5",
          mode: "full",
          applies_when: { source: ["browser"] },
        },
      ],
      session: {
        source: "browser",
        folder_id: "folder-a",
        agent: "agent-s",
      },
    };

    const response = await app.inject({
      method: "POST",
      url: "/api/nodes/node-a/agents/context-preview",
      payload: input,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ manifest: { sources: [] } });
    expect(calls).toEqual([["preview", "node-a", input]]);

    const agentInput = { agent_id: "agent-a", session: { backend: "codex" } };
    expect((await app.inject({
      method: "POST", url: "/api/nodes/node-a/agents/context-preview", payload: agentInput,
    })).statusCode).toBe(200);
    expect(calls).toEqual([["preview", "node-a", input], ["preview", "node-a", agentInput]]);

    for (const payload of [
      { atom_contexts: "invalid" }, {}, { agent_id: "" },
      { atom_contexts: [], agent_id: "agent-a" },
    ]) {
      expect((await app.inject({
        method: "POST", url: "/api/nodes/node-a/agents/context-preview", payload,
      })).statusCode).toBe(422);
    }
    expect(calls).toHaveLength(2);
    await app.close();
  });

  it("returns deprecated oauth profile envelope without node lookup", async () => {
    const { provider, calls } = createProvider({
      async listAgentProfiles() {
        throw new Error("oauth-profiles must not lookup node state");
      },
    });
    const app = createApp({ config, nodeAgentProfileRoutes: { provider } });

    const response = await app.inject({
      method: "GET",
      url: "/api/nodes/node-a/oauth-profiles",
    });

    expect(response.statusCode).toBe(410);
    expect(response.headers["x-soulstream-deprecated-path"]).toBe(
      "/api/nodes/node-a/oauth-profiles",
    );
    expect(response.headers["x-soulstream-replacement-path"]).toBe(
      "/api/nodes/node-a/claude-auth/profiles",
    );
    expect(response.headers["x-soulstream-desktop-action"]).toBe("hard-reload");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      error: {
        code: "DEPRECATED_API_PATH",
        deprecatedPath: "/api/nodes/node-a/oauth-profiles",
        replacementPath: "/api/nodes/node-a/claude-auth/profiles",
        replacementMethod: "GET",
        desktopAction: "hard-reload",
      },
    });
    expect(calls).toEqual([]);

    await app.close();
  });
});
