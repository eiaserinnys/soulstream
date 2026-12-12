import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpCallContext, McpHostOptions } from "../src/mcp/types.js";
import { AgentProfileVersionConflictError, registerAgentProfileRoutes, type AgentProfileRecord, type AgentProfileRepository } from "../src/node/agent_profile_routes.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";

const fields = {
  backend: "codex", model: "model-a", max_turns: 12, context_scope: "focused", dedicated_purpose: "card_orchestration_decision",
  claude_auto_memory_enabled: false, requires_trusted_execution: true,
  env: { VARIABLE_A: "value-a" }, mcp_profile: "profile-a",
  agents_sdk: { entry_agent: "agent-b", agents: [{ id: "agent-b", name: "Agent B", instructions: "Follow instructions", handoffs: [], tools: [], hosted_tools: [], mcp_servers: [] }], guardrails: { input_blocklist: [], output_blocklist: [] } },
};
const bindings = [{ node_id: "node-b", workspace_dir: "/workspace/b" }, { node_id: "node-a", workspace_dir: "/workspace/a" }];
const sortedBindings = [...bindings].reverse();

function setup() {
  let stored: AgentProfileRecord | null = null;
  const repository: AgentProfileRepository = {
    snapshot: () => stored ? [stored] : [], list: async () => stored ? [stored] : [],
    get: async () => stored,
    put: async (input) => {
      if ((stored?.version ?? null) !== input.expectedVersion) throw new AgentProfileVersionConflictError(input.agentId);
      const { expectedVersion: _, ...values } = input;
      stored = { ...values, hasPortrait: false, portrait: null, version: (stored?.version ?? 0) + 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
      return stored;
    },
    delete: async () => false,
  };
  const bundleRepository = { list: async () => [] } as never;
  const app = Fastify();
  registerProductionAuthGuard(app, {
    resolveTokenAccess: async () => ({ ok: true }),
    nodeCredentials: { resolve: (token) => ["node-a", "node-b", "node-c"].includes(token) ? { credential_id: `credential-${token}`, node_id: token, company_pc: false } : null, onRevoked: () => () => {} },
  });
  registerAgentProfileRoutes(app, { repository, bundleRepository, portraits: createFakeAgentPortraits() });
  const options = { cluster: { centralAgentProfiles: { repository, bundleRepository } } } as unknown as McpHostOptions;
  const context = { principal: "internal", callerSessionId: "session-a", nodeId: "node-a", callerInfo: { source: "agent", agent_node: "node-a", agent_id: "agent-a" } } as McpCallContext;
  const call = (name: "update_central_agent_profile" | "get_central_agent_profile", args: Record<string, unknown>) => executeMcpTool(options, name, args, context);
  const put = (payload: object) => app.inject({ method: "PUT", url: "/api/agent-profiles/agent-a", headers: { authorization: "Bearer service" }, payload });
  const get = async () => (await app.inject({ url: "/api/agent-profiles/agent-a", headers: { authorization: "Bearer service" } })).json();
  return { app, put, get, call };
}

describe("central execution fields and node bindings", () => {
  it("uses the service node header unless a node credential identifies the caller", async () => {
    const f = setup();
    await f.put({ name: "Agent A", expected_version: null, node_bindings: bindings });
    for (const [authorization, nodeHeader, binding] of [
      ["Bearer service", "node-a", { workspace_dir: "/workspace/a" }],
      ["Bearer service", undefined, null],
      ["Bearer node-b", "node-a", { workspace_dir: "/workspace/b" }],
    ] as const) {
      const response = await f.app.inject({ url: "/api/agent-profiles/runtime", headers: {
        authorization, ...(nodeHeader ? { "x-soulstream-node-id": nodeHeader } : {}),
      } });
      expect(response.statusCode).toBe(200);
      expect(response.json().profiles[0].node_binding).toEqual(binding);
    }
    await f.app.close();
  });
  it("round trips fields, preserves omitted values and clears null", async () => {
    const f = setup();
    expect((await f.put({ name: "Agent A", expected_version: null, ...fields })).statusCode).toBe(200);
    expect(await f.get()).toMatchObject({ ...fields, version: 1 });
    const runtime = await f.app.inject({ url: "/api/agent-profiles/runtime", headers: { authorization: "Bearer node-a" } });
    expect(runtime.json().profiles[0]).toMatchObject({ context_scope: "focused", dedicated_purpose: "card_orchestration_decision" });
    const list = await f.app.inject({ url: "/api/agent-profiles", headers: { authorization: "Bearer service" } });
    expect(list.json().profiles).toEqual([expect.objectContaining({ ...fields, version: 1 })]);
    expect((await f.put({ name: "Renamed", expected_version: 1 })).statusCode).toBe(200);
    expect(await f.get()).toMatchObject({ ...fields, version: 2 });
    expect((await f.put({ expected_version: 2, model: null })).statusCode).toBe(200);
    expect(await f.get()).toMatchObject({ ...fields, model: null, version: 3 });
    await f.app.close();
  });
  it("returns only the calling node binding and removes all with an empty set", async () => {
    const f = setup();
    await f.put({ name: "Agent A", expected_version: null, node_bindings: bindings });
    expect(await f.get()).toMatchObject({ node_bindings: sortedBindings });
    for (const [node, binding] of [["node-a", { workspace_dir: "/workspace/a" }], ["node-b", { workspace_dir: "/workspace/b" }], ["node-c", null]] as const) {
      const response = await f.app.inject({ url: "/api/agent-profiles/runtime", headers: { authorization: `Bearer ${node}` } });
      expect(response.statusCode).toBe(200);
      expect(response.json().profiles).toEqual([expect.objectContaining({ agent_id: "agent-a", node_binding: binding })]);
      expect(response.body).not.toContain(node === "node-a" ? "/workspace/b" : "/workspace/a");
    }
    expect((await f.put({ expected_version: 1, node_bindings: [] })).statusCode).toBe(200);
    expect(await f.get()).toMatchObject({ version: 2, node_bindings: [] });
    for (const node of ["node-a", "node-b", "node-c"]) {
      const response = await f.app.inject({ url: "/api/agent-profiles/runtime", headers: { authorization: `Bearer ${node}` } });
      expect(response.json().profiles).toEqual([expect.objectContaining({ agent_id: "agent-a", node_binding: null })]);
    }
    await f.app.close();
  });
  it("rejects invalid values atomically", async () => {
    const f = setup();
    await f.put({ name: "Agent A", expected_version: null, ...fields, node_bindings: bindings });
    const before = await f.get();
    for (const invalid of [{ backend: "unknown" }, { context_scope: "unknown" }, { dedicated_purpose: "unknown" }, { max_turns: 0 }, { env: { VARIABLE_A: 1 } }, { node_bindings: [bindings[0], bindings[0]] }]) {
      const result = await f.put({ expected_version: 1, ...invalid });
      expect(result.statusCode).toBeGreaterThanOrEqual(400);
      expect(await f.get()).toEqual(before);
    }
    await f.app.close();
  });
  it("updates and reads the same values through MCP", async () => {
    const f = setup();
    const result = await f.call("update_central_agent_profile", { agent_id: "agent-a", name: "Agent A", expected_version: null, ...fields, node_bindings: bindings });
    expect(result).toMatchObject({ structuredContent: { ...fields, node_bindings: sortedBindings } });
    expect(await f.get()).toMatchObject({ ...fields, node_bindings: sortedBindings });
    expect(await f.call("get_central_agent_profile", { agent_id: "agent-a" })).toMatchObject({ structuredContent: { ...fields, node_bindings: sortedBindings } });
    await f.app.close();
  });
});
