import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { findNodeAgentProfile } from "../src/node/agent_profile_lookup.js";
import { registerAgentProfileRoutes, type AgentProfileRecord, type AgentProfileRepository } from "../src/node/agent_profile_routes.js";
import { createLiveNodeAgentProfileRouteProviders } from "../src/runtime/live_node_agent_profile_route_provider.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";

const profile: AgentProfileRecord = {
  agentId: "agent-a", name: "Agent A", contextBundles: [], atomContexts: [], defaultPreset: "preset-base", aliases: [],
  allowedTools: null, disallowedTools: null, claudePermissionMode: null, hasPortrait: false, portrait: null,
  node_bindings: [
    { node_id: "node-a", workspace_dir: "/workspace/a", overrides: { default_preset: "preset-node-a" } },
    { node_id: "node-b", workspace_dir: "/workspace/b", overrides: {} },
  ],
  version: 1, createdAt: "", updatedAt: "",
};
const snapshot = (nodeId: string) => ({ nodeId, agents: [{ id: "agent-a", backend: "claude", default_preset: "preset-from-node" }] }) as never;

describe("agent profile node overrides", () => {
  it("rejects unknown override keys and null values with 400 without writing", async () => {
    let writes = 0;
    const repository: AgentProfileRepository = {
      snapshot: () => [profile], list: async () => [profile], get: async () => profile,
      put: async () => { writes++; return profile; }, delete: async () => false,
    };
    const app = Fastify();
    registerAgentProfileRoutes(app, { repository, bundleRepository: { list: async () => [] } as never, portraits: createFakeAgentPortraits() });
    for (const overrides of [{ workspace_dir: "/workspace/x" }, { max_turns: null }, { model: "model-a" }, { max_turns: 0 }, null]) {
      const response = await app.inject({ method: "PUT", url: "/api/agent-profiles/agent-a", payload: {
        expected_version: 1, node_bindings: [{ node_id: "node-a", workspace_dir: "/workspace/a", overrides }],
      } });
      expect(response.statusCode).toBe(400);
    }
    expect(writes).toBe(0);
    await app.close();
  });

  it("resolves the overridden default preset for that node only", async () => {
    expect(findNodeAgentProfile(snapshot("node-a"), "agent-a", [profile])).toMatchObject({ defaultPreset: "preset-node-a", agent: { default_preset: "preset-node-a" } });
    expect(findNodeAgentProfile(snapshot("node-b"), "agent-a", [profile])).toMatchObject({ defaultPreset: "preset-base", agent: { default_preset: "preset-base" } });

    const { nodeAgentProfileRoutes: { provider } } = createLiveNodeAgentProfileRouteProviders({
      registry: { getConnectedNode: snapshot } as never, bridge: {} as never, nodeHttpClient: {} as never,
      agentProfileRepository: { list: async () => [profile] },
    });
    await expect(provider.listAgentProfiles("node-a")).resolves.toMatchObject({ "agent-a": { default_preset: "preset-node-a" } });
    await expect(provider.listAgentProfiles("node-b")).resolves.toMatchObject({ "agent-a": { default_preset: "preset-base" } });
  });
});
